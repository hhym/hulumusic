package qianqian

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"
)

// 启动时写一次、每播一首再写一次，两次撞在一起会各自写同一个 .tmp 再各自改名，
// 后改名的那次必然报「找不到文件」。串行化 + 唯一临时名，两个问题一起消掉。
var lyricBridgeMu sync.Mutex
var lyricBridgeSeq int64

// 上一次写出去的字节数，用来估「同一份索引现在大概多大」——预分配就靠它，
// 不用为了量体积去 Stat 一次磁盘。
var lyricBridgeLastSize atomic.Int64

const lyricBridgeMinCap = 256 << 10

// 上一份索引的磁盘内容与 size/mod 表，进程内缓存一份。
//
// 实测（PXOS，3.3.87）单次写盘拆开是「读上一份 464ms / 组装 166ms / 写盘 80ms」：
// 真正的成本在把 400 KB 索引从磁盘读回来（Windows 上这段被 Defender 摸一遍）。
// 每个进程只需要读一次，之后切歌、重扫都直接比内存里的那份。
var (
	lyricBridgePrevBytes []byte
	lyricBridgePrevMap   map[string][2]int64
)

// 插件配置只点一次（见 writeLyricBridgeIndex 里的说明）。
var lyricBridgePointed atomic.Bool

/* 本地曲库 ↔ 歌词插件的桥。

   LRCLib 歌词这类插件不吃「当前曲目」，它的契约是：读一份 MyGo 格式的本地
   曲库索引（local/index.json，{version:2,tracks:[{path,size,mod,title,artist,
   album,duration}]}），自己按 标题/艺人/时长 去 LRCLib 匹配，再把命中的歌词
   写成音频文件旁边的同名 .lrc —— 这样内置本地音源播放时直接能读到。

   独立版以前既不写这份索引（我们的库是 library-index.json，结构完全不同），
   也从不调用插件的 played()，所以歌词插件对本地音乐完全无反应。

   这里补两件事：
     1. 把合并后的曲库写成一份独立索引 <dataDir>/local/hulu-index.json。
        不写 local/index.json，那份是 MyGo Music 自己的库，不能覆盖。
     2. 把 LRCLib 插件的 library 设置指向这份索引（只在用户没自己配过时写），
        并把后台同步间隔设成 1 分钟，让播放时能真的触发同步。

   顺序上正在播放的那首排最前：插件的后台同步每轮只处理有限几首，排第一
   才能保证「刚放的这首」这一轮就拿到 .lrc。 */

func lyricBridgeDir() string  { return filepath.Join(dataDir(), "local") }
func lyricBridgePath() string { return filepath.Join(lyricBridgeDir(), "hulu-index.json") }

type lyricBridgeTrack struct {
	Path        string `json:"path"`
	Size        int64  `json:"size"`
	Mod         int64  `json:"mod"`
	Title       string `json:"title"`
	Artist      string `json:"artist"`
	Album       string `json:"album"`
	AlbumArtist string `json:"albumArtist,omitempty"`
	Duration    int64  `json:"duration"`
	Cover       string `json:"cover,omitempty"`
}

type lyricBridgeIndex struct {
	Version int                `json:"version"`
	Tracks  []lyricBridgeTrack `json:"tracks"`
}

// lyricBridgeSource 取当前曲库：优先用扫描后留在内存里的快照。
//
// 以前这里直接调 LocalLibrary(false)，每切一首歌就重新读一遍 751 KB 的
// library-index.json 再遍历目录树做签名校验，实测「写索引耗时 4596ms」
// 有 3 秒多耗在这条链上，而不是写 JSON 本身。快照为空（冷启动、刚清缓存）
// 才退回真正的扫库。
func lyricBridgeSource() []Track {
	libSnapMu.Lock()
	snap := libSnap
	libSnapMu.Unlock()
	if len(snap) > 0 {
		return snap
	}
	return (&App{}).LocalLibrary(false).Tracks
}

// WriteLyricIndex 把本地曲库写给歌词插件；first 是正在播放的曲目 id（可空），
// 会排到列表最前面。返回写入的曲目数。
func (a *App) WriteLyricIndex(first string) int {
	n, err := writeLyricBridgeIndex(lyricBridgeSource(), first)
	BootLine(fmt.Sprintf("歌词索引 first=%q 写入 %d 首 %s", first, n, err))
	if err != "" {
		BootLine("歌词索引: " + err)
	}
	return n
}

// writeLyricBridgeIndex 是真正干活的那层：曲库一加载完就调一次（不依赖播放），
// 播放时再调一次把当前这首提到最前。
func writeLyricBridgeIndex(tracks []Track, first string) (int, string) {
	t0 := time.Now()
	lyricBridgeMu.Lock()
	defer lyricBridgeMu.Unlock()
	var readMs, buildMs, writeMs int64
	skipped := false
	defer func() {
		// 一行打完三段：读上一份 / 组装（含 marshal）/ 写盘。真机上只看总耗时
		// 分不清是磁盘慢还是拼接慢（3.3.85 的 4596 ms 就是这么糊涂了半个月）。
		if skipped {
			BootLine(fmt.Sprintf("歌词索引 内容无变化，跳过写入（读上一份 %dms，组装 %dms，%d 首）", readMs, buildMs, len(tracks)))
			return
		}
		BootLine(fmt.Sprintf("歌词索引 写索引耗时 %dms（%d 首，读上一份 %dms，组装 %dms，写盘 %dms）",
			time.Since(t0).Milliseconds(), len(tracks), readMs, buildMs, writeMs))
	}()
	// 上一份索引里的 size/mod 直接复用：插件只拿它们做「文件变没变」的粗判断，
	// 没必要每次启动对 1657 个文件逐个 Stat（真机上这一串 hit 磁盘能拖住
	// 后续好几个方法调用，beta148 日志里 5 秒的空白就是它）。
	readT0 := time.Now()
	prevBytes, prev := lyricBridgePrevBytes, lyricBridgePrevMap
	if prev == nil {
		prevBytes, _ = os.ReadFile(lyricBridgePath())
		prev = make(map[string][2]int64, len(prevBytes)/240+8)
		if prevBytes != nil {
			var old lyricBridgeIndex
			if json.Unmarshal(prevBytes, &old) == nil {
				for _, r := range old.Tracks {
					if r.Path != "" {
						prev[r.Path] = [2]int64{r.Size, r.Mod}
					}
				}
			}
		}
		lyricBridgePrevBytes, lyricBridgePrevMap = prevBytes, prev
	}
	readMs = time.Since(readT0).Milliseconds()
	buildT0 := time.Now()
	stats := 0

	rows := make([]lyricBridgeTrack, 0, len(tracks)+1)
	var head *lyricBridgeTrack
	for _, t := range tracks {
		p, err := localTrackPath(t.ID)
		if err != nil || p == "" {
			continue
		}
		row := lyricBridgeTrack{
			Path:     p,
			Title:    t.Name,
			Artist:   t.Artist,
			Album:    t.Album,
			Duration: int64(t.Duration),
			Cover:    t.Cover,
		}
		if v, ok := prev[p]; ok {
			row.Size, row.Mod = v[0], v[1]
		} else if st, e := os.Stat(p); e == nil {
			stats++
			row.Size = st.Size()
			row.Mod = st.ModTime().UnixNano()
		}
		if first != "" && t.ID == first && head == nil {
			head = &row
			continue
		}
		rows = append(rows, row)
	}
	if head != nil {
		rows = append([]lyricBridgeTrack{*head}, rows...)
	}
	if len(rows) == 0 {
		// 曲库还没扫出来（或在重扫）：不要用空索引覆盖上一份可用的，
		// 否则插件这一分钟会把库当成空的。
		return 0, "曲库为空，保留上一份索引"
	}

	// 预分配 + 顺序编码：1658 首的索引约 400 KB，靠 json.Marshal 反复扩容
	// 会有十几次字节切片拷贝，真机上这段是可见的。
	capHint := lyricBridgeLastSize.Load() + lyricBridgeLastSize.Load()/8
	if capHint < lyricBridgeMinCap {
		capHint = lyricBridgeMinCap
	}
	buf := bytes.NewBuffer(make([]byte, 0, capHint))
	enc := json.NewEncoder(buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(lyricBridgeIndex{Version: 2, Tracks: rows}); err != nil {
		return 0, err.Error()
	}
	b := bytes.TrimRight(buf.Bytes(), "\n")
	lyricBridgeLastSize.Store(int64(len(b)))
	rememberLyricBridgePrev(b, rows)
	buildMs = time.Since(buildT0).Milliseconds()
	// 内容和上一份完全一样就什么都不做：插件那边看到的是同一份索引，
	// 重写一遍只会让它在读盘的瞬间拿到半截文件再回退成空库缓存一分钟。
	if len(prevBytes) > 0 && bytes.Equal(prevBytes, b) {
		skipped = true
		return len(rows), ""
	}
	if err := os.MkdirAll(lyricBridgeDir(), 0o755); err != nil {
		return 0, err.Error()
	}
	// 先写临时文件再换名：插件可能正好在读，半截 JSON 会被它当成空库缓存一分钟
	tmp := fmt.Sprintf("%s.%d-%d.tmp", lyricBridgePath(), os.Getpid(), atomic.AddInt64(&lyricBridgeSeq, 1))
	// 同目录内的临时文件走同步写：正常退出被用户点掉时，索引也不会留在磁盘缓存里丢掉
	f, err := os.Create(tmp)
	if err != nil {
		return 0, err.Error()
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		os.Remove(tmp)
		return 0, err.Error()
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return 0, err.Error()
	}
	if err := os.Rename(tmp, lyricBridgePath()); err != nil {
		return 0, err.Error()
	}
	writeMs = time.Since(buildT0).Milliseconds() - buildMs
	if lyricBridgePointed.CompareAndSwap(false, true) {
		// 每个进程只点一次：这两项设置要么已经有了、要么本来就该写一次，
		// 每切一首歌都去读一遍插件设置纯属白花 0.5 秒（实测 536ms）。
		plgT0 := time.Now()
		pointLyricPluginsAtBridge()
		BootLine(fmt.Sprintf("歌词索引 插件配置耗时 %dms", time.Since(plgT0).Milliseconds()))
	}
	if stats > 0 {
		// 只有增量补测过 Stat 才记一行，稳态（复用上一份）不刷日志
		BootLine(fmt.Sprintf("歌词索引 复用 %d 首的 size/mod，新测 %d 首", len(rows)-stats, stats))
	}
	return len(rows), ""
}

// rememberLyricBridgePrev 把刚写出去的这份记进内存缓存，下次切歌不用再读盘。
// 只存 size/mod，和插件关心的字段一致。
func rememberLyricBridgePrev(b []byte, rows []lyricBridgeTrack) {
	m := make(map[string][2]int64, len(rows))
	for _, r := range rows {
		if r.Path != "" {
			m[r.Path] = [2]int64{r.Size, r.Mod}
		}
	}
	lyricBridgePrevBytes, lyricBridgePrevMap = b, m
}

// pointLyricPluginsAtBridge 让已知的歌词插件读这份索引。只在用户没设置过
// library 时写，不覆盖手动配置。改动会写进引导日志，用户能在插件设置页看到
// 这两项，也能自己改回来（我们不再重复覆盖）。
func pointLyricPluginsAtBridge() {
	p := lyricBridgePath()
	for _, id := range []string{"lrclib-lyrics", "lrclib"} {
		cur, _ := (&App{}).PluginSettings(id)
		if cur == nil {
			continue
		}
		if v, ok := cur["library"]; !ok || v == "" {
			(&App{}).SavePluginSetting(id, "library", p)
			BootLine(fmt.Sprintf("歌词插件 %s: library 未设置过，指向 %s", id, p))
		}
		if v, ok := cur["syncIntervalMinutes"]; !ok || v == "" {
			// 默认 15 分钟才同步一轮，等于用户放一首新歌基本等不到歌词
			(&App{}).SavePluginSetting(id, "syncIntervalMinutes", "1")
			BootLine(fmt.Sprintf("歌词插件 %s: syncIntervalMinutes 未设置过，设为 1 分钟（可在插件设置里改回）", id))
		}
	}
}
