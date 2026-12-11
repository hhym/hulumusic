package qianqian

import (
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

/* 点播音频的分块缓存。

   以前 /a 是把上游响应整段 io.Copy 给播放器，拖动进度条就得重新握手、
   重新带上 Referer/Cookie 去要那一段，插件音源和网盘直链尤其慢。

   现在改成：先探一次 Range（bytes=0-0）确认上游支持分段，然后按 256 KiB
   切块缓存在内存里，播放头前后各预取两块。拖动到已缓存的位置直接命中，
   没缓存的只补缺的那几块——上游带宽只花在真正要听的部分上。

   上游不支持 Range（返回 200 全量）、超过 64 MiB、直播流（r=1）一律退回
   旧的整段转发，行为跟以前完全一致。设置里给了 HULU_PROXY_CACHE=0 的开关。 */

const (
	cacheChunkSize = 256 << 10        // 单块 256 KiB
	cacheMaxChunks = 384              // 总上限约 96 MiB
	cacheMaxFile   = 64 << 20         // 超过 64 MiB 不缓存，直接转发
	cachePreFetch  = 2                // 播放头后面预取几块
	cacheMetaTTL   = 10 * time.Minute // 元信息过期，避免长期占着老地址
)

func audioCacheEnabled() bool {
	return strings.TrimSpace(os.Getenv("HULU_PROXY_CACHE")) != "0"
}

type chunkKey struct {
	target string
	idx    int
}

type cacheMeta struct {
	size   int64
	ctype  string
	at     time.Time
	noCast bool // 探过但不可缓存，别再探
}

type audioChunkCache struct {
	mu       sync.Mutex
	chunks   map[chunkKey][]byte
	order    []chunkKey
	inflight map[chunkKey]chan struct{}
	meta     map[string]*cacheMeta
}

var audioCache = &audioChunkCache{
	chunks:   map[chunkKey][]byte{},
	inflight: map[chunkKey]chan struct{}{},
	meta:     map[string]*cacheMeta{},
}

// probe 用 bytes=0-0 探一次上游：能不能分段、总长多少、什么类型。
// 探不动就记一笔 noCast，后面同地址直接走老路，不做无谓的重试。
func (c *audioChunkCache) probe(target string, hdr http.Header) *cacheMeta {
	c.mu.Lock()
	if m := c.meta[target]; m != nil && time.Since(m.at) < cacheMetaTTL {
		c.mu.Unlock()
		if m.noCast {
			return nil
		}
		return m
	}
	c.mu.Unlock()

	req, err := http.NewRequest("GET", target, nil)
	if err != nil {
		return nil
	}
	for k, v := range hdr {
		req.Header[k] = v
	}
	req.Header.Set("Range", "bytes=0-0")
	cl := &http.Client{Timeout: 12 * time.Second}
	res, err := cl.Do(req)
	if err != nil {
		c.putMeta(target, &cacheMeta{at: time.Now(), noCast: true})
		return nil
	}
	defer res.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 1<<16))

	m := &cacheMeta{at: time.Now()}
	if res.StatusCode != http.StatusPartialContent {
		m.noCast = true
		c.putMeta(target, m)
		return nil
	}
	// Content-Range: bytes 0-0/12345678
	cr := res.Header.Get("Content-Range")
	slash := strings.LastIndex(cr, "/")
	if slash < 0 {
		m.noCast = true
		c.putMeta(target, m)
		return nil
	}
	total, err := strconv.ParseInt(strings.TrimSpace(cr[slash+1:]), 10, 64)
	if err != nil || total <= 0 || total > cacheMaxFile {
		m.noCast = true
		c.putMeta(target, m)
		return nil
	}
	m.size = total
	m.ctype = res.Header.Get("Content-Type")
	c.putMeta(target, m)
	return m
}

func (c *audioChunkCache) putMeta(target string, m *cacheMeta) {
	c.mu.Lock()
	c.meta[target] = m
	c.mu.Unlock()
}

func (c *audioChunkCache) get(key chunkKey) ([]byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	b, ok := c.chunks[key]
	return b, ok
}

func (c *audioChunkCache) put(key chunkKey, b []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, ok := c.chunks[key]; ok {
		return
	}
	c.chunks[key] = b
	c.order = append(c.order, key)
	for len(c.order) > cacheMaxChunks {
		old := c.order[0]
		c.order = c.order[1:]
		if _, busy := c.inflight[old]; !busy {
			delete(c.chunks, old)
		}
	}
}

// fetch 取一块：命中缓存直接返回；没有就占一个 in-flight 位去拉，同块并发
// 请求排队等第一个结果，避免一次拖动把同一段重复拉好几遍。
func (c *audioChunkCache) fetch(target string, hdr http.Header, idx int, size int64) ([]byte, error) {
	key := chunkKey{target, idx}
	if b, ok := c.get(key); ok {
		return b, nil
	}

	c.mu.Lock()
	if ch, busy := c.inflight[key]; busy {
		c.mu.Unlock()
		<-ch
		if b, ok := c.get(key); ok {
			return b, nil
		}
		return nil, io.ErrUnexpectedEOF
	}
	ch := make(chan struct{})
	c.inflight[key] = ch
	c.mu.Unlock()

	defer func() {
		c.mu.Lock()
		delete(c.inflight, key)
		c.mu.Unlock()
		close(ch)
	}()

	start := int64(idx) * cacheChunkSize
	end := start + cacheChunkSize - 1
	if end >= size {
		end = size - 1
	}
	req, err := http.NewRequest("GET", target, nil)
	if err != nil {
		return nil, err
	}
	for k, v := range hdr {
		req.Header[k] = v
	}
	req.Header.Set("Range", "bytes="+strconv.FormatInt(start, 10)+"-"+strconv.FormatInt(end, 10))
	cl := &http.Client{Timeout: 30 * time.Second}
	res, err := cl.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusPartialContent && res.StatusCode != http.StatusOK {
		return nil, io.ErrUnexpectedEOF
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, cacheChunkSize+1))
	if err != nil {
		return nil, err
	}
	if len(b) == 0 {
		return nil, io.ErrUnexpectedEOF
	}
	c.put(key, b)
	return b, nil
}

// prefetch 从某个位置往后预取几块，异步、失败无所谓。
func (c *audioChunkCache) prefetch(target string, hdr http.Header, from, size int64) {
	total := int((size + cacheChunkSize - 1) / cacheChunkSize)
	base := int(from / cacheChunkSize)
	for i := 1; i <= cachePreFetch; i++ {
		idx := base + i
		if idx >= total {
			return
		}
		if _, ok := c.get(chunkKey{target, idx}); ok {
			continue
		}
		go func(i int) {
			_, _ = c.fetch(target, hdr, i, size)
		}(idx)
	}
}

// serveCached 尝试用分块缓存服务一次请求；返回 false 表示"这次不归我管"，
// 调用方继续走原来的整段转发。
func serveCached(w http.ResponseWriter, r *http.Request, target string, hdr http.Header) bool {
	if !audioCacheEnabled() {
		return false
	}
	m := audioCache.probe(target, hdr)
	if m == nil {
		return false
	}
	size := m.size

	// 类型：上游给的不靠谱时用第一块嗅一下（m4a 被标 video/mp4 在这里纠正）
	ctype := m.ctype
	if ctype == "" || strings.Contains(strings.ToLower(ctype), "octet-stream") || strings.HasPrefix(strings.ToLower(ctype), "video/") {
		if b, err := audioCache.fetch(target, hdr, 0, size); err == nil {
			if s := sniffAudioCT(b); s != "" {
				ctype = s
			} else if strings.HasPrefix(strings.ToLower(ctype), "video/") {
				ctype = "audio/mp4"
			}
		}
	}
	if ctype == "" {
		ctype = "audio/mpeg"
	}

	start, end, partial := int64(0), size-1, false
	if rng := r.Header.Get("Range"); rng != "" {
		s, e, ok := parseByteRange(rng, size)
		if !ok {
			w.Header().Set("Content-Range", "bytes */"+strconv.FormatInt(size, 10))
			w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
			return true
		}
		start, end, partial = s, e, true
	}
	if r.Method == http.MethodHead {
		w.Header().Set("Content-Type", ctype)
		w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
		w.Header().Set("Accept-Ranges", "bytes")
		w.WriteHeader(http.StatusOK)
		return true
	}

	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("Content-Length", strconv.FormatInt(end-start+1, 10))
	if partial {
		w.Header().Set("Content-Range", "bytes "+strconv.FormatInt(start, 10)+"-"+strconv.FormatInt(end, 10)+"/"+strconv.FormatInt(size, 10))
		w.WriteHeader(http.StatusPartialContent)
	} else {
		w.WriteHeader(http.StatusOK)
	}

	idx := int(start / cacheChunkSize)
	want := start
	for want <= end {
		b, err := audioCache.fetch(target, hdr, idx, size)
		if err != nil {
			return true // 头已经发出去了，只能断开让播放器自己重试
		}
		off := want - int64(idx)*cacheChunkSize
		if off >= int64(len(b)) {
			return true
		}
		chunkEnd := int64(idx+1) * cacheChunkSize
		if chunkEnd > end+1 {
			chunkEnd = end + 1
		}
		n := chunkEnd - want
		if off+n > int64(len(b)) {
			n = int64(len(b)) - off
		}
		if _, err := w.Write(b[off : off+n]); err != nil {
			return true
		}
		if f, ok := w.(flusher); ok {
			f.Flush()
		}
		want += n
		idx++
	}
	audioCache.prefetch(target, hdr, end+1, size)
	return true
}

// parseByteRange 只处理单段范围（播放器就只发这种）。
func parseByteRange(s string, size int64) (int64, int64, bool) {
	if !strings.HasPrefix(s, "bytes=") {
		return 0, 0, false
	}
	s = strings.TrimPrefix(s, "bytes=")
	if i := strings.IndexByte(s, ','); i >= 0 {
		s = s[:i]
	}
	dash := strings.IndexByte(s, '-')
	if dash < 0 {
		return 0, 0, false
	}
	a, b := strings.TrimSpace(s[:dash]), strings.TrimSpace(s[dash+1:])
	if a == "" {
		// bytes=-N：最后 N 字节
		n, err := strconv.ParseInt(b, 10, 64)
		if err != nil || n <= 0 {
			return 0, 0, false
		}
		if n > size {
			n = size
		}
		return size - n, size - 1, true
	}
	start, err := strconv.ParseInt(a, 10, 64)
	if err != nil || start < 0 || start >= size {
		return 0, 0, false
	}
	end := size - 1
	if b != "" {
		if v, err := strconv.ParseInt(b, 10, 64); err == nil && v < end {
			end = v
		}
	}
	if end < start {
		return 0, 0, false
	}
	return start, end, true
}
