package qianqian

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

/* 本地曲目缺歌词时，直接补一份。

   歌词插件的契约是读整份曲库索引、按标题排序一轮只处理 25 首（还要再撞上
   1 分钟间隔），所以「刚点开的那首」按它的节奏可能几十分钟都轮不到。这里给
   当前曲目补一条快路径：拿曲目自带的 标题/艺人/专辑/时长 问 LRCLib，命中就
   把 .lrc 写到音频旁边 —— 和插件写的是同一种文件、同一个位置，于是内置本地
   音源下一次读 Lyric 就上屏了，也不覆盖用户原有的 .lrc。

   只对正在播的那一首发一次请求，失败按 minutes 级退避，不会把 1659 首全打一遍。 */

const lrclibEndpoint = "https://lrclib.net"

var (
	localLrcMu   sync.Mutex
	localLrcSeen = map[string]time.Time{} // id → 上次尝试时间
)

// localLrcBackoff 同一首多久内不再重试（LRCLib 查不到是常态，别反复打）
const localLrcBackoff = 30 * time.Minute

type lrclibRecord struct {
	TrackName    string  `json:"trackName"`
	ArtistName   string  `json:"artistName"`
	AlbumName    string  `json:"albumName"`
	Duration     float64 `json:"duration"`
	Instrumental bool    `json:"instrumental"`
	SyncedLyrics string  `json:"syncedLyrics"`
	PlainLyrics  string  `json:"plainLyrics"`
}

// kickLocalLyricFetch 给一首本地曲目在后台补歌词，同一首在一个退避窗口内只跑一次。
func kickLocalLyricFetch(id, p string) {
	if p == "" {
		return
	}
	stem := strings.TrimSuffix(p, filepath.Ext(p))
	for _, ext := range []string{".lrc", ".LRC", ".Lrc"} {
		if _, e := os.Stat(stem + ext); e == nil {
			return // 已经有歌词，不动
		}
	}
	if t := localTrack(p); t.Name == "" {
		BootLine("本地歌词补 跳过（曲名解析失败）" + filepath.Base(p))
		return
	}
	localLrcMu.Lock()
	if at, ok := localLrcSeen[id]; ok && time.Since(at) < localLrcBackoff {
		localLrcMu.Unlock()
		return
	}
	localLrcSeen[id] = time.Now()
	localLrcMu.Unlock()

	go func() {
		t := localTrack(p)
		BootLine(fmt.Sprintf("本地歌词补 查询 %q / %q", t.Name, t.Artist))
		lrc, ok := lookupLRCLib(t)
		if !ok || strings.TrimSpace(lrc) == "" {
			BootLine("本地歌词补 未找到 " + filepath.Base(stem))
			return
		}
		if err := os.WriteFile(stem+".lrc", []byte(lrc), 0o644); err != nil {
			BootLine("本地歌词写入失败: " + err.Error())
			return
		}
		BootLine(fmt.Sprintf("本地歌词已补 %s", filepath.Base(stem)))
	}()
}

func lrclibClient() *http.Client {
	return &http.Client{Timeout: 8 * time.Second}
}

func lrclibGet(path string, q url.Values, out any) error {
	u := lrclibEndpoint + path
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	req, err := http.NewRequest(http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "HuluMusic/"+appVersion+" (local lyrics)")
	req.Header.Set("Accept", "application/json")
	resp, err := lrclibClient().Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("lrclib %d", resp.StatusCode)
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

// lookupLRCLib 先用 /api/get 精确问（标题 + 艺人 [+ 专辑 + 时长]），
// 不行再退到 /api/search 取时长最接近的一条。
func lookupLRCLib(t Track) (string, bool) {
	title := cleanLyricTitle(t.Name)
	artist := strings.TrimSpace(t.Artist)
	if title == "" {
		return "", false
	}
	sec := t.Duration / 1000

	// 1) 精确 get：带专辑/时长，再退到只带标题艺人
	tries := []url.Values{}
	if artist != "" && t.Album != "" && sec > 0 {
		q := url.Values{}
		q.Set("track_name", title)
		q.Set("artist_name", artist)
		q.Set("album_name", t.Album)
		q.Set("duration", strconv.Itoa(sec))
		tries = append(tries, q)
	}
	if artist != "" {
		q := url.Values{}
		q.Set("track_name", title)
		q.Set("artist_name", artist)
		tries = append(tries, q)
	}
	for _, q := range tries {
		var rec lrclibRecord
		if err := lrclibGet("/api/get", q, &rec); err != nil {
			BootLine("本地歌词补 接口错误 get: " + err.Error())
		} else {
			if lrc := pickLRC(rec); lrc != "" {
				return lrc, true
			}
		}
	}

	// 2) search：取时长最接近、且有同步歌词的那条；
	// 艺人写着「英文歌 / 纯音乐 / 群星」这种占位词时，带艺人反而搜不到，去掉再试一次
	if lrc, ok := searchLRCLib(title, artist, sec); ok {
		return lrc, true
	}
	if artist != "" && genericArtist(artist) {
		if lrc, ok := searchLRCLib(title, "", sec); ok {
			return lrc, true
		}
	}
	return "", false
}

// genericArtist 判断艺人名是不是「英文歌 / 纯音乐 / 未知」这类占位标签。
func genericArtist(a string) bool {
	a = strings.TrimSpace(a)
	if a == "" {
		return true
	}
	for _, w := range []string{"英文歌", "纯音乐", "未知", "群星", "网络歌手", "经典", "怀旧", "影视", "dj", "DJ", "伴奏"} {
		if a == w {
			return true
		}
	}
	return false
}

func searchLRCLib(title, artist string, sec int) (string, bool) {
	q := url.Values{}
	q.Set("track_name", title)
	if artist != "" {
		q.Set("artist_name", artist)
	}
	var list []lrclibRecord
	if err := lrclibGet("/api/search", q, &list); err != nil {
		BootLine("本地歌词补 接口错误 search: " + err.Error())
	} else {
		best := -1
		bestDiff := 1 << 30
		for i, r := range list {
			if r.SyncedLyrics == "" || r.Instrumental {
				continue
			}
			diff := 999
			if sec > 0 && r.Duration > 0 {
				diff = int(r.Duration) - sec
				if diff < 0 {
					diff = -diff
				}
			}
			if diff < bestDiff {
				bestDiff, best = diff, i
			}
		}
		if best >= 0 {
			return strings.TrimSpace(list[best].SyncedLyrics), true
		}
	}
	return "", false
}

// pickLRC 只要同步歌词（逐行的 .lrc）；纯文本歌词没法跟播放进度对齐，不写。
func pickLRC(r lrclibRecord) string {
	if r.Instrumental {
		return ""
	}
	lrc := strings.TrimSpace(r.SyncedLyrics)
	if lrc == "" {
		return ""
	}
	return lrc
}

// cleanLyricTitle 去掉文件名里常见的「序号 - 」「[标签]」噪音，提高匹配率。
func cleanLyricTitle(s string) string {
	s = strings.TrimSpace(s)
	// 去掉开头的序号，如 "0103" / "01 " / "1."
	for len(s) > 1 && s[0] >= '0' && s[0] <= '9' {
		s = s[1:]
	}
	s = strings.TrimLeft(s, " .-_、")
	// 去掉前导的中括号标签，如 "[国产007]"
	for strings.HasPrefix(s, "[") {
		if i := strings.Index(s, "]"); i > 0 {
			s = strings.TrimSpace(s[i+1:])
		} else {
			break
		}
	}
	return strings.TrimSpace(s)
}

// FetchLocalLyric 给界面上的「找歌词」按钮用：同步问一次 LRCLib，
// 命中就把同名 .lrc 写到音频旁边，并把结果（中文）返回给前端弹提示。
func (a *App) FetchLocalLyric(id string) string {
	BootLine("手动补词 进入 id=" + id)
	if !strings.HasPrefix(id, "loc:") {
		return "只有本地曲目才需要这样补歌词"
	}
	p, err := localTrackPath(id)
	if err != nil || p == "" {
		return "找不到这首歌的文件"
	}
	stem := strings.TrimSuffix(p, filepath.Ext(p))
	for _, ext := range []string{".lrc", ".LRC", ".Lrc"} {
		if _, e := os.Stat(stem + ext); e == nil {
			return "这首歌已经有同名 .lrc 了"
		}
	}
	t := localTrack(p)
	if t.Name == "" {
		return "曲名解析不出来，没法查"
	}
	BootLine(fmt.Sprintf("手动补词 查询 %q / %q", t.Name, t.Artist))
	lrc, ok := lookupLRCLib(t)
	if !ok || strings.TrimSpace(lrc) == "" {
		BootLine("手动补词 未找到 " + filepath.Base(stem))
		return "LRCLib 上没有这首歌的同步歌词"
	}
	if err := os.WriteFile(stem+".lrc", []byte(lrc), 0o644); err != nil {
		BootLine("手动补词 写入失败: " + err.Error())
		return "歌词拿到了，但写不进文件（目录可能没权限）"
	}
	BootLine("手动补词 已写入 " + filepath.Base(stem) + ".lrc")
	return "歌词已补好：" + filepath.Base(stem) + ".lrc"
}

// DebugFetchLyric 只给 main 的调试钩子用：立刻给这一个文件补一次歌词。
func DebugFetchLyric(p string) {
	t := localTrack(p)
	BootLine(fmt.Sprintf("调试补词 曲目 %q / %q", t.Name, t.Artist))
	lrc, ok := lookupLRCLib(t)
	if !ok || strings.TrimSpace(lrc) == "" {
		BootLine("调试补词 未找到")
		return
	}
	stem := strings.TrimSuffix(p, filepath.Ext(p))
	if err := os.WriteFile(stem+".lrc", []byte(lrc), 0o644); err != nil {
		BootLine("调试补词 写入失败: " + err.Error())
		return
	}
	BootLine("调试补词 已写入 " + filepath.Base(stem) + ".lrc")
}
