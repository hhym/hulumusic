package qianqian

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

/* 音频代理。
   前端 <audio> 直接拉三方地址会被 Referer/防盗链拦（网易云、QQ 都要特定头），
   而且跨域 m3u8 也麻烦。所以本地起一个 HTTP 服务，把目标 URL 编码进 query，
   由 Go 带上正确的头去取，再原样转发给播放器。 */

// pageServeLog 保证「首页送达」那行诊断日志只打一次。
var pageServeLog atomic.Bool

var (
	proxyOnce  sync.Once
	proxyBase  string
	proxyRoot  string
	proxyToken string // 进程内随机口令：/a 与 /t 必须带 t= 才能访问
)

func (a *App) ensureProxy() string {
	proxyOnce.Do(func() {
		proxyToken = newProxyToken()
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			return
		}
		port := ln.Addr().(*net.TCPAddr).Port
		mux := http.NewServeMux()
		mux.HandleFunc("/a", handleAudioProxy)
		// 浏览器放不了的封装（ALAC / APE 等）走这里用内置 ffmpeg 现转成 mp3
		mux.HandleFunc("/t", handleTranscode)
		// 前端启动计时：走 HTTP 而不是桥接（桥接对新方法有过静默失败）
		mux.HandleFunc("/timing", handleTiming)
		// 桌面歌词窗滚轮调字号 / 双击关窗：那扇窗是另一个页面，窄口子最稳
		mux.HandleFunc("/desklrc/zoom", handleDlZoom)
		mux.HandleFunc("/desklrc/off", handleDlOff)
		// 内置黑胶封面池：前端 cover 为空时按曲目 id 挑一张（/cover/vinyl-0N.jpg）
		mux.HandleFunc("/raise", a.handleRaise)
		mux.HandleFunc("/cover/loc", handleLocalCover)
		mux.HandleFunc("/cover/", handleCover)
		// 界面也从这个真实 origin 提供。about:blank（NavigateToString）
		// 的 localStorage 会被 WebView2 拒绝，React 一读就白屏。
		mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Vary", "Accept-Encoding")
			// 带 gzip 的请求给压缩版（只压一次，见 PageGzip），其余给原始字节。
			gz := PageGzip()
			useGzip := len(gz) > 0 && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip")
			// 只在第一次请求时记一行：WebView 到底支不支持 gzip，得从真机日志看，
			// 不能靠猜（不支持的话这行会明确写“未声明”）。
			if pageServeLog.CompareAndSwap(false, true) {
				if useGzip {
					BootLine(fmt.Sprintf("首页送达 首次请求：gzip %d KB（原文 %d KB，Accept-Encoding=%q）",
						len(gz)/1024, len(PageBytes())/1024, r.Header.Get("Accept-Encoding")))
				} else {
					BootLine(fmt.Sprintf("首页送达 首次请求：未声明 gzip（Accept-Encoding=%q），发原始 %d KB",
						r.Header.Get("Accept-Encoding"), len(PageBytes())/1024))
				}
			}
			if useGzip {
				w.Header().Set("Content-Encoding", "gzip")
				_, _ = w.Write(gz)
				return
			}
			_, _ = w.Write(PageBytes())
		})
		srv := &http.Server{Handler: mux}
		go srv.Serve(ln)
		proxyRoot = fmt.Sprintf("http://127.0.0.1:%d", port)
		proxyBase = proxyRoot + "/a"
	})
	return proxyBase
}

// newProxyToken 生成本次进程的随机口令。/a、/t 虽然只听 127.0.0.1，
// 同机其它进程照样能连；带上只有本进程知道的口令，外部就拿不到可用的
// 取流/转码地址（这两个口子能带任意头去请求任意地址）。
func newProxyToken() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%x", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

// proxyGuard 校验 t= 参数；不对就 403。缺口令时一律拒绝，不 fail-open。
func proxyGuard(w http.ResponseWriter, r *http.Request) bool {
	t := r.URL.Query().Get("t")
	if proxyToken == "" || subtle.ConstantTimeCompare([]byte(t), []byte(proxyToken)) != 1 {
		http.Error(w, "forbidden", http.StatusForbidden)
		return false
	}
	return true
}

// proxyURL 拼一个带口令的代理地址；所有 /a、/t 的地址都从这里过，
// 避免哪一处漏加 t= 就被 403。
func proxyURL(path string, q url.Values) string {
	q.Set("t", proxyToken)
	return proxyRoot + path + "?" + q.Encode()
}

// proxyBase 返回已启动的代理基址（未启动则为空）。
func (a *App) proxyBase() string {
	a.ensureProxy()
	return proxyBase
}

func encodeTarget(u string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(u))
}

func decodeTarget(s string) (string, error) {
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// 音频接口给前端 WebAudio（均衡器）用，必须允许跨源读取。Wails 页面在
// wails.localhost，音频在 127.0.0.1 的另一端口，属于跨源；不带这些头，
// createMediaElementSource 拿到的会是静音。
func allowAudioCORS(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Range, Content-Type")
	w.Header().Set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, Content-Type")
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return true
	}
	return false
}

// proxyReqHeaders 统一构造去上游的请求头：UA、各家防盗链 Referer/Cookie，
// 以及插件用 h=<base64url(referer)> 自带的 Referer（覆盖默认值）。
// 分块缓存和整段转发共用这一份，避免两条路径的头对不上。
func proxyReqHeaders(target string, r *http.Request) http.Header {
	// 哪家站点要什么头，全在 source_rule.go 的表里；这里只负责取规则、
	// 再让插件自带的 h=<referer> 覆盖默认值。
	h := matchSource(target).headers()
	if encH := r.URL.Query().Get("h"); encH != "" {
		if ref, err := decodeTarget(encH); err == nil && ref != "" {
			h.Set("Referer", ref)
		}
	}
	return h
}

func handleAudioProxy(w http.ResponseWriter, r *http.Request) {
	if allowAudioCORS(w, r) {
		return
	}
	if !proxyGuard(w, r) {
		return
	}
	enc := r.URL.Query().Get("u")
	target, err := decodeTarget(enc)
	if err != nil || target == "" {
		http.Error(w, "bad url", 400)
		return
	}
	u, err := url.Parse(target)
	if err != nil {
		http.Error(w, "bad url", 400)
		return
	}
	// 插件把音频转码到本地后会返回 file:// 地址（蜻蜓的 HE-AAC 就是这么处理的），
	// 这种不走 HTTP，直接从磁盘读，并且只认数据目录下的文件。
	if u.Scheme == "file" {
		serveLocalAudio(w, r, u)
		return
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		http.Error(w, "bad url", 400)
		return
	}

	// 电台直播：m3u8 分片是 MPEG-TS，<audio> 放不了，就地转成 ADTS（见 hls.go）
	if isHLSTarget(target) {
		ref := ""
		if encH := r.URL.Query().Get("h"); encH != "" {
			if h, err := decodeTarget(encH); err == nil {
				ref = h
			}
		}
		serveHLS(w, r, target, ref)
		return
	}

	// 点播先试分块缓存：上游支持 Range 的话，拖动进度条只补缺的那几块。
	// 直播（r=1）不适用——无限流没有总长，也不该缓存。
	if r.URL.Query().Get("r") != "1" && serveCached(w, r, target, proxyReqHeaders(target, r)) {
		return
	}

	req, err := http.NewRequest("GET", target, nil)
	if err != nil {
		http.Error(w, "bad request", 400)
		return
	}
	req.Header = proxyReqHeaders(target, r)

	// Range 透传，播放器拖动进度条要靠它
	if rng := r.Header.Get("Range"); rng != "" {
		req.Header.Set("Range", rng)
	}

	// 点播用超时 client；直播流是无限长连接，必须用无整体超时的 client，
	// 否则 30 秒一到就被掐断（听起来像「播一会儿就停」）
	isLive := r.URL.Query().Get("r") == "1"
	var client *http.Client
	if isLive {
		client = &http.Client{Transport: &http.Transport{ResponseHeaderTimeout: 15 * time.Second}}
	} else {
		client = &http.Client{Timeout: 30 * time.Second}
	}
	res, err := client.Do(req)
	if err != nil {
		http.Error(w, "upstream error", 502)
		return
	}
	defer res.Body.Close()

	// 网易云/QQ 对无版权曲会 302 到一个 HTML 页，这里直接当失败处理
	ct := res.Header.Get("Content-Type")
	if strings.Contains(ct, "text/html") {
		http.Error(w, "版权受限，无可用音频", http.StatusNotFound)
		return
	}

	liveMP3 := r.URL.Query().Get("r") == "1" && strings.Contains(ct, "mpeg")

	for _, h := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Content-Disposition"} {
		if liveMP3 && (h == "Content-Length" || h == "Content-Range") {
			continue // 直播是无限流，带长度会让浏览器一直等
		}
		if v := res.Header.Get(h); v != "" {
			w.Header().Set(h, v)
		}
	}
	// 有的站点（B 站 m4s、部分网盘直链）不给 Content-Type 或只给
	// application/octet-stream。这时别一律当 mp3——mp4/flac 被标成 audio/mpeg
	// 会让 WebView2 直接报「The element has no supported sources」。
	br := bufio.NewReader(res.Body)
	if c := strings.ToLower(strings.TrimSpace(ct)); c == "" || strings.Contains(c, "octet-stream") {
		if b, err := br.Peek(16); err == nil {
			if s2 := sniffAudioCT(b); s2 != "" {
				w.Header().Set("Content-Type", s2)
			}
		}
	}
	// 汽水这类抖音音源给的是纯音频 M4A，但上游 Content-Type 写 video/mp4。
	// <audio> 收 video/* 在部分 WebView 上会不认（表现就是「点了没声音」），
	// 看到 ftypM4A 就正名成 audio/mp4
	if strings.HasPrefix(strings.ToLower(w.Header().Get("Content-Type")), "video/") {
		if b, err := br.Peek(16); err == nil && bytes.Contains(b, []byte("ftypM4A")) {
			w.Header().Set("Content-Type", "audio/mp4")
		}
	}
	if w.Header().Get("Content-Type") == "" {
		w.Header().Set("Content-Type", "audio/mpeg")
	}
	w.WriteHeader(res.StatusCode)

	// 电台直播流：剥掉 junk 头与 ICY 元数据，输出干净 MP3
	if liveMP3 {
		copyMP3Clean(w, br, w.(flusher))
		return
	}
	io.Copy(w, br)
}

// sniffAudioCT 按文件头猜音频类型，猜不出返回空串。
func sniffAudioCT(b []byte) string {
	if len(b) >= 12 && string(b[4:8]) == "ftyp" {
		return "audio/mp4"
	}
	switch {
	case len(b) >= 3 && string(b[:3]) == "ID3":
		return "audio/mpeg"
	case len(b) >= 4 && b[0] == 0xFF && b[1]&0xF6 == 0xF0:
		return "audio/aac"
	case len(b) >= 4 && b[0] == 0xFF && b[1]&0xE0 == 0xE0:
		return "audio/mpeg"
	case len(b) >= 4 && string(b[:4]) == "fLaC":
		return "audio/flac"
	case len(b) >= 4 && string(b[:4]) == "OggS":
		return "audio/ogg"
	case len(b) >= 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WAVE":
		return "audio/wav"
	case len(b) >= 4 && string(b[:4]) == "FORM":
		return "audio/aiff"
	}
	return ""
}

// ---------------- 歌词 ----------------

type neLyricResp struct {
	Lrc struct {
		Lyric string `json:"lyric"`
	} `json:"lrc"`
	Code int `json:"code"`
}

func lyricNetease(id string) ([]LyricLine, error) {
	u := "https://music.163.com/api/song/lyric?id=" + url.QueryEscape(id) + "&lv=-1&kv=-1&tv=-1"
	txt, err := getText(u, map[string]string{
		"Referer": "https://music.163.com/",
		"Cookie":  "NMTID=1; os=pc",
	})
	if err != nil {
		return nil, err
	}
	var j neLyricResp
	if err := json.Unmarshal([]byte(txt), &j); err != nil {
		return nil, fmt.Errorf("歌词返回不是 JSON")
	}
	return parseLRC(j.Lrc.Lyric), nil
}

type qqLyricResp struct {
	Code  int    `json:"code"`
	Lyric string `json:"lyric"`
}

func lyricQQ(songMid string) ([]LyricLine, error) {
	u := "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?" + url.Values{
		"songmid":     {songMid},
		"format":      {"json"},
		"inCharset":   {"utf8"},
		"outCharset":  {"utf-8"},
		"notice":      {"0"},
		"platform":    {"yqq.json"},
		"needNewCode": {"0"},
	}.Encode()
	txt, err := getText(u, map[string]string{
		"Referer": "https://y.qq.com/",
	})
	if err != nil {
		return nil, err
	}
	var j qqLyricResp
	if err := json.Unmarshal([]byte(txt), &j); err != nil {
		return nil, fmt.Errorf("QQ 歌词返回不是 JSON")
	}
	// QQ 的 lyric 字段是 base64 存的，先解码
	if dec, err := base64.StdEncoding.DecodeString(strings.TrimSpace(j.Lyric)); err == nil {
		return parseLRC(string(dec)), nil
	}
	if dec, err := base64.RawStdEncoding.DecodeString(strings.TrimSpace(j.Lyric)); err == nil {
		return parseLRC(string(dec)), nil
	}
	return parseLRC(j.Lyric), nil
}

func parseLRC(s string) []LyricLine {
	lines := make([]LyricLine, 0, 128)
	for _, line := range strings.Split(s, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "[") {
			continue
		}
		rb := strings.Index(line, "]")
		if rb < 0 {
			continue
		}
		stamp := line[1:rb]
		text := strings.TrimSpace(line[rb+1:])
		parts := strings.Split(stamp, ":")
		if len(parts) < 2 {
			continue
		}
		var m, sec float64
		fmt.Sscanf(parts[0], "%f", &m)
		fmt.Sscanf(parts[1], "%f", &sec)
		ms := int(m*60*1000 + sec*1000)
		if text == "" {
			continue
		}
		lines = append(lines, LyricLine{Time: ms, Text: text})
	}
	return lines
}

/* 本地音频文件服务。

   只允许读「数据目录」内的文件（插件转码产物存在 <dataDir>/plugin-data/<id>/），
   别的路径一律拒绝，避免被构造成任意文件读取。支持 Range，播放器可以拖动进度。 */

func serveLocalAudio(w http.ResponseWriter, r *http.Request, u *url.URL) {
	if allowAudioCORS(w, r) {
		return
	}
	native := u.Path
	if native == "" {
		native = u.Opaque
	}
	// file:///C:/x 在 Windows 上是 /C:/x，盘符前的斜杠要去掉；Unix 的 /home/x 保持原样
	if len(native) >= 3 && native[0] == '/' && native[2] == ':' {
		native = native[1:]
	}
	native = strings.ReplaceAll(native, "/", string(os.PathSeparator))

	abs, err := filepath.Abs(native)
	if err != nil {
		http.Error(w, "bad path", 400)
		return
	}
	// 放行范围：数据目录（插件转码产物）+ 用户授权过的本地音乐目录
	if !pathAllowed(abs) {
		http.Error(w, "forbidden", 403)
		return
	}
	fi, err := os.Stat(abs)
	if err != nil || fi.IsDir() {
		http.Error(w, "not found", 404)
		return
	}

	ext := strings.ToLower(filepath.Ext(abs))
	ct := "audio/mpeg"
	switch ext {
	case ".m4a", ".mp4", ".aac":
		ct = "audio/mp4"
	case ".ogg", ".opus":
		ct = "audio/ogg"
	case ".flac":
		ct = "audio/flac"
	case ".wav":
		ct = "audio/wav"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Accept-Ranges", "bytes")

	f, err := os.Open(abs)
	if err != nil {
		http.Error(w, "not found", 404)
		return
	}
	defer f.Close()

	// Range 交给标准库的 ServeContent 处理
	http.ServeContent(w, r, filepath.Base(abs), fi.ModTime(), f)
}

// fileURL 把本地路径转成 file:// 地址。Windows 的 C:\x 要写成 file:///C:/x，
// serveLocalAudio 那边会把盘符前的斜杠去掉。
func fileURL(abs string) string {
	p := filepath.ToSlash(abs)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return "file://" + p
}
