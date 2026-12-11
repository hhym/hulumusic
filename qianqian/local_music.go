package qianqian

import (
	"encoding/base64"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

/* 本地乐库。

   用户挑一个放音乐的文件夹，这里递归扫音频文件做成 Track 列表。
   播放走本地代理（file:// 通道），但代理原先只认数据目录里的文件，
   所以要把用户点过「授权」的目录登记成白名单，否则扫出来的歌点了会 403。 */

var audioExts = map[string]bool{
	".mp3": true, ".flac": true, ".m4a": true, ".aac": true,
	".wav": true, ".ogg": true, ".opus": true, ".wma": true, ".ape": true,
}

// minAudioSize 小于这个字节数的音频文件直接当坏文件跳过。1 秒的 mp3 也有
// 十几 KB，4KB 以下基本只能是没下完或占位空文件。
const minAudioSize = 4096

var localMu sync.RWMutex
var localRoots []string

func setLocalRoots(dirs []string) {
	localMu.Lock()
	defer localMu.Unlock()
	clean := make([]string, 0, len(dirs))
	for _, d := range dirs {
		d = strings.TrimSpace(d)
		if d == "" {
			continue
		}
		if abs, err := filepath.Abs(d); err == nil {
			clean = append(clean, abs)
		}
	}
	localRoots = clean
}

func localRootsSnapshot() []string {
	localMu.RLock()
	defer localMu.RUnlock()
	out := make([]string, len(localRoots))
	copy(out, localRoots)
	return out
}

// within 判断 abs 是否在 root 目录之下（按目录边界比，避免 /a/bc 命中 /a/b）。
func within(abs, root string) bool {
	abs = strings.ToLower(filepath.Clean(abs))
	root = strings.ToLower(filepath.Clean(root))
	if abs == root {
		return true
	}
	return strings.HasPrefix(abs, root+string(os.PathSeparator))
}

// pathAllowed 媒体代理的放行规则：数据目录内，或用户授权过的音乐目录内。
func pathAllowed(abs string) bool {
	if within(abs, dataDir()) {
		return true
	}
	for _, r := range localRootsSnapshot() {
		if within(abs, r) {
			return true
		}
	}
	return false
}

// PickLocalDir 弹目录选择框。返回空字符串表示用户取消。
func (a *App) PickLocalDir() (string, string) {
	if a.ctx == nil {
		return "", "窗口还没就绪"
	}
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent:    a.win,
		Title:     "选择放音乐的文件夹",
		Directory: true,
	})
	if err != nil {
		return "", err.Error()
	}
	if len(paths) == 0 {
		return "", ""
	}
	dir := strings.TrimSpace(paths[0])
	if dir == "" {
		return "", ""
	}
	a.addLocalRoot(dir)
	return dir, ""
}

// LocalDirs 已授权的音乐目录。
func (a *App) LocalDirs() []string {
	return localRootsSnapshot()
}

// ForgetLocalDir 移除一个目录（只是不再扫描，不清用户的歌）。
func (a *App) ForgetLocalDir(dir string) []string {
	abs, _ := filepath.Abs(strings.TrimSpace(dir))
	keep := make([]string, 0, len(localRoots))
	for _, d := range localRootsSnapshot() {
		if !strings.EqualFold(filepath.Clean(d), filepath.Clean(abs)) {
			keep = append(keep, d)
		}
	}
	a.persistLocalRoots(keep)
	return localRootsSnapshot()
}

func (a *App) addLocalRoot(dir string) {
	abs, err := filepath.Abs(strings.TrimSpace(dir))
	if err != nil {
		return
	}
	keep := make([]string, 0, len(localRoots)+1)
	keep = append(keep, abs)
	for _, d := range localRootsSnapshot() {
		if !strings.EqualFold(filepath.Clean(d), filepath.Clean(abs)) {
			keep = append(keep, d)
		}
	}
	a.persistLocalRoots(keep)
}

// persistLocalRoots 写回 settings.json 并同步白名单。
func (a *App) persistLocalRoots(dirs []string) {
	setLocalRoots(dirs)
	s := a.loadSettings()
	s.LocalDirs = localRootsSnapshot()
	_ = a.saveSettings(s)
}

// ScanLocalMusic 递归扫一个目录，返回曲目列表。同名 .lrc 会被 Lyric 读到。
// LocalScan 扫描结果。带统计是为了能回答「为什么扫不到歌」：
// 是目录没读到、全是图片，还是真的空。
type LocalScan struct {
	Tracks  []Track `json:"tracks"`
	Root    string  `json:"root"`
	Scanned int     `json:"scanned"` // 遍历过的文件总数
	Audio   int     `json:"audio"`   // 命中音频扩展名的数量
	Dirs    int     `json:"dirs"`    // 遍历过的目录数
	Skipped int     `json:"skipped"` // 读不进去的目录/文件
	Cached  bool    `json:"cached"`  // true = 直接读的 library-index.json，没遍历
	BuiltAt int64   `json:"builtAt"` // 缓存生成时间（Unix 秒），cached 时有效
	Err     string  `json:"err"`
	Total   int     `json:"total"` // 整个曲库有多少首（分页时 Tracks 只是其中一页）
}

// ScanLocalMusic 递归扫一个目录，返回曲目列表 + 扫描统计。同名 .lrc 会被 Lyric 读到。
func (a *App) ScanLocalMusic(dir string) LocalScan {
	res := LocalScan{Tracks: []Track{}}
	dir = strings.TrimSpace(dir)
	if dir == "" {
		res.Err = "先选一个音乐文件夹"
		return res
	}
	abs, err := filepath.Abs(dir)
	if err != nil {
		res.Err = err.Error()
		return res
	}
	res.Root = abs
	fi, err := os.Stat(abs)
	if err != nil {
		res.Err = "这个目录打不开：" + err.Error()
		return res
	}
	if !fi.IsDir() {
		res.Err = "选中的不是文件夹"
		return res
	}
	// 扫过就记住，方便下次直接放行
	a.addLocalRoot(abs)

	w := walkAudio(abs, true, nil)
	w.Root = abs
	if w.Err != "" {
		res.Err = "扫描中断：" + w.Err
	}
	res.Skipped = w.Skipped
	res.Scanned = w.Scanned
	res.Dirs = w.Dirs
	sort.Slice(w.Tracks, func(i, j int) bool { return strings.ToLower(w.Tracks[i].Name) < strings.ToLower(w.Tracks[j].Name) })
	res.Tracks = w.Tracks
	res.Audio = len(w.Tracks)
	if res.Err == "" && len(w.Tracks) > 0 {
		// 扫成了就顺手落索引，下次启动直接拿这份（见 local_index.go）
		rememberScanTree(abs, w.Tracks)
	}
	return res
}

// walkAudio 扫音频：descend=true 递归整棵子树（用户点「重扫」走这条），
// false 只看 dir 直属文件 —— 分段缓存里「根目录自己放的那些散歌」就是这一段，
// 子目录交给各自的分段去扫，免得同一批文件被扫两遍。
// onEach 非空时每收一首调一次，供分段缓存顺手记账（可为 nil）。
func walkAudio(dir string, descend bool, onEach func(parent string, t Track)) LocalScan {
	res := LocalScan{Tracks: []Track{}, Root: dir}
	if !descend {
		ents, err := os.ReadDir(dir)
		if err != nil {
			res.Err = err.Error()
			return res
		}
		paths := make([]string, 0, len(ents))
		for _, e := range ents {
			if e.IsDir() {
				continue
			}
			p := filepath.Join(dir, e.Name())
			res.Scanned++
			if !audioExts[strings.ToLower(filepath.Ext(p))] {
				continue
			}
			if info, ierr := e.Info(); ierr == nil && info.Size() < minAudioSize {
				res.Skipped++
				continue
			}
			paths = append(paths, p)
		}
		tracks := parseTracksParallel(paths)
		res.Audio = len(tracks)
		res.Tracks = tracks
		if onEach != nil {
			for i, t := range tracks {
				onEach(filepath.Dir(paths[i]), t)
			}
		}
		return res
	}
	paths := make([]string, 0, 256)
	walkErr := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			// 根目录都读不了，必须让用户看到原因，不能静默返回空列表
			if p == dir {
				res.Err = err.Error()
				return err
			}
			res.Skipped++
			return nil
		}
		if d.IsDir() {
			res.Dirs++
			name := d.Name()
			if p != dir && (name == "node_modules" || name == "__MACOSX" || strings.HasPrefix(name, "$RECYCLE.BIN")) {
				return filepath.SkipDir
			}
			return nil
		}
		res.Scanned++
		if len(paths) >= 20000 {
			return filepath.SkipAll
		}
		if !audioExts[strings.ToLower(filepath.Ext(p))] {
			return nil
		}
		// 0 字节 / 明显截断的文件（下载中断、占位空文件）不该进曲库：
		// 看着能点，一点就报错，还占着一个歌名（如「黄英华 - 1st Half.mp3」1 字节）。
		if fi, e := d.Info(); e == nil && fi.Size() < minAudioSize {
			res.Skipped++
			return nil
		}
		paths = append(paths, p)
		return nil
	})
	_ = walkErr
	// 解析放到 WalkDir 外面并发做：遍历只是目录项，解析才是真正慢的那步
	// （开文件读标签），几千首串行要几秒，并发后一般只受磁盘/杀软限制。
	res.Tracks = parseTracksParallel(paths)
	res.Audio = len(res.Tracks)
	if onEach != nil {
		for i, t := range res.Tracks {
			onEach(filepath.Dir(paths[i]), t)
		}
	}
	return res
}

// LocalLibrary 启动时把本地曲库摆出来：有可信缓存就直接返回，不遍历目录。
// force=true 是用户点「重新扫描」，跳过签名检查、真扫一遍。
func (a *App) LocalLibrary(force bool) LocalScan {
	roots := localRootsSnapshot()
	if len(roots) == 0 {
		res := LocalScan{Tracks: []Track{}}
		res.Err = "还没选音乐文件夹"
		return res
	}
	// 多个音乐文件夹要合并成一个曲库：以前只取 roots[0]，
	// 用户加第二个文件夹后，第一个目录的歌会整片消失（1020 首变 639 首）。
	started := time.Now()
	all := make([]Track, 0, 2048)
	seen := make(map[string]struct{}, 2048)
	allCached := true
	var builtAt int64
	var firstErr string
	for _, dir := range roots {
		var tracks []Track
		var at int64
		var ok bool
		// 分段缓存：根目录自己和每个一级子目录各存一段，只有签名变了的那段重扫。
		// 「往库里加一首歌」不再触发整库 13 秒遍历，只重扫那一个子目录。
		rootT0 := time.Now()
		tracks, at, ok, e := scanRootParts(dir, force)
		// 每个根单独计时：真机上出现过一次「扫描耗时 255 秒」，
		// 只有分根日志才能看出是哪个盘（D: 网盘/杀软）在拖。
		BootLine(fmt.Sprintf("本地曲库 根 %s：%d 首 %dms", filepath.Base(dir), len(tracks), time.Since(rootT0).Milliseconds()))
		if !ok {
			allCached = false
		}
		if e != "" && firstErr == "" {
			firstErr = e
		}
		if at > builtAt {
			builtAt = at
		}
		for _, t := range tracks {
			if _, dup := seen[t.ID]; dup {
				continue
			}
			seen[t.ID] = struct{}{}
			all = append(all, t)
		}
	}
	sort.Slice(all, func(i, j int) bool { return strings.ToLower(all[i].Name) < strings.ToLower(all[j].Name) })
	// 扫描本身到底占多少秒：前端只报「cached=x t=ms」看不出是扫描慢还是渲染慢，
	// 真机上这条能把两者区分开（beta145）。
	BootLine(fmt.Sprintf("本地曲库 读取 %d 首，扫描耗时 %dms（缓存=%v）", len(all), time.Since(started).Milliseconds(), allCached))
	res := LocalScan{Tracks: all, Root: roots[0], Audio: len(all), Cached: allCached, BuiltAt: builtAt, Total: len(all)}
	rememberLibSnap(all)
	if len(all) == 0 && firstErr != "" {
		res.Err = firstErr
	}
	// 曲库一变就把索引写给歌词插件（LRCLib 等靠它给本地歌补 .lrc）。
	// 异步：1659 首要逐个 Stat 一遍，不能卡在首屏。
	if len(all) > 0 {
		go writeLyricBridgeIndex(all, "")
	}
	return res
}

/* 本地曲库分页。

   真机数据（beta147 日志）：LocalLibrary 里日志打出来到前端收到，中间隔着
   6~7 秒——瓶颈不在扫描（1.4 秒）也不在渲染（120 行只要 0.4 秒），而在
   整库 1657 条一次过桥。所以拆成「首屏一页 + 后台按页补」：
   LocalLibraryHead 先把前 limit 首给前端（约 1 秒），剩下用 LocalPage 从
   上一次扫描的内存快照里切，扫一次库只扫一次。 */

var (
	libSnapMu sync.Mutex
	libSnap   []Track
)

func rememberLibSnap(all []Track) {
	libSnapMu.Lock()
	libSnap = all
	libSnapMu.Unlock()
}

// LocalLibraryHead 扫库（走缓存）但只返回前 limit 首，整库留内存给 LocalPage。
func (a *App) LocalLibraryHead(limit int) LocalScan {
	scan := a.LocalLibrary(false)
	out := scan
	if limit <= 0 {
		limit = 150
	}
	if len(out.Tracks) > limit {
		out.Tracks = out.Tracks[:limit]
	}
	if out.Total == 0 {
		out.Total = len(scan.Tracks)
	}
	return out
}

// LocalPage 从上次扫描的快照里取一页；快照没有了就现场扫一次（少见）。
func (a *App) LocalPage(offset int, limit int) LocalScan {
	libSnapMu.Lock()
	snap := libSnap
	libSnapMu.Unlock()
	if len(snap) == 0 {
		scan := a.LocalLibrary(false)
		libSnapMu.Lock()
		snap = libSnap
		libSnapMu.Unlock()
		if len(snap) == 0 {
			return scan
		}
	}
	if offset < 0 {
		offset = 0
	}
	if limit <= 0 {
		limit = 300
	}
	total := len(snap)
	if offset >= total {
		return LocalScan{Tracks: []Track{}, Total: total}
	}
	end := offset + limit
	if end > total {
		end = total
	}
	return LocalScan{Tracks: snap[offset:end], Total: total}
}

// stripTrackNo 去掉文件名前面的序号前缀。
// 只认「补零的序号」（0160、002、07）和「数字+分隔符」（1. / 03- / 12_），
// 「2002年的第一场雪」「2046」这类年份/数字开头不动。
func stripTrackNo(s string) string {
	if s == "" {
		return s
	}
	// 补零序号：0 开头，后接 1~3 位数字
	i := 0
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	if i >= 2 && s[0] == '0' && i <= 4 {
		rest := strings.TrimLeft(s[i:], " .、_-·")
		if rest != "" {
			return rest
		}
	}
	// 数字 + 分隔符：1. 03- 12_ 7、
	r := []rune(s)
	if i > 0 && i <= 3 && i < len(r) {
		switch r[i] {
		case '.', '、', '_', '-', '．', '。':
			rest := strings.TrimLeft(string(r[i+1:]), " .、_-·")
			if rest != "" {
				return rest
			}
		}
	}
	return s
}

// plausibleArtist 判断拆出来的左边像不像艺人名。
// 无空格连字符最容易误伤（A-Lin / B-Side / TV-Show），所以要求：
// 带空格分隔的随便认；"艺人-歌名""艺人_歌名" 则左边至少 2 个字，
// 且要么含中文、要么本身带空格，纯英文单字（A、B、TV）不认。
func plausibleArtist(a, sep string) bool {
	if sep == " - " {
		return true
	}
	r := []rune(a)
	if len(r) < 2 {
		return false
	}
	if strings.ContainsAny(a, " ") {
		return true
	}
	for _, c := range a {
		if c > 0x2E80 && c < 0xA000 {
			return true
		}
	}
	return false
}

// localTrack 从文件名推标题：优先按「艺人 - 歌名」拆，拆不出就当整段是歌名。
func localTrack(p string) Track {
	base := filepath.Base(p)
	stem := strings.TrimSuffix(base, filepath.Ext(base))
	stem = stripTrackNo(strings.TrimSpace(stem))
	// 先统一各种连接符成半角 " - "，再按它拆
	norm := stem
	for _, sep := range []string{" – ", " — ", " ― ", "－", "—", "–"} {
		norm = strings.ReplaceAll(norm, sep, " - ")
	}
	artist, title := "", strings.TrimSpace(stem)
	// 带空格的最可靠，其次再试 "艺人-歌名" / "艺人_歌名"
	for _, sep := range []string{" - ", "-", "_"} {
		if i := strings.Index(norm, sep); i > 0 {
			a := strings.TrimSpace(norm[:i])
			t := strings.TrimSpace(norm[i+len(sep):])
			// 两侧都得有内容，且艺人不像纯数字/纯符号，才认
			if a != "" && t != "" && len([]rune(a)) <= 40 && plausibleArtist(a, sep) {
				artist, title = a, t
				break
			}
		}
	}
	// 去掉尾部挂着的分隔符（「xx - .mp3」这种）和多余空格
	title = strings.TrimRight(strings.TrimSpace(title), " -_·、,，")
	if title == "" {
		title = strings.TrimSpace(stem)
	}
	if artist != "" && artist == title {
		artist = ""
	}
	// 文件名推出来的是兜底：有真标签就以标签为准（「01.flac」这类只有靠它）
	album := filepath.Base(filepath.Dir(p))
	cover := ""
	if tg := readFileTags(p); tg.Title != "" || tg.Artist != "" || tg.Album != "" || tg.HasCover {
		if tg.Title != "" {
			title = tg.Title
		}
		if tg.Artist != "" {
			artist = tg.Artist
		}
		if tg.Album != "" {
			album = tg.Album
		}
		if tg.HasCover {
			// 图不进索引，只记一个按需取图的地址；真解码发生在第一次上屏
			cover = "/cover/loc?id=loc:" + base64.RawURLEncoding.EncodeToString([]byte(p))
		}
	}
	return Track{
		ID:     "loc:" + base64.RawURLEncoding.EncodeToString([]byte(p)),
		Name:   title,
		Artist: artist,
		Album:  album,
		Cover:  cover,
		Source: "local",
	}
}

// localTrackPath 从 loc: id 还原文件路径。
func localTrackPath(id string) (string, error) {
	p, err := decodeTarget(strings.TrimPrefix(id, "loc:"))
	if err != nil || strings.TrimSpace(p) == "" {
		return "", fmt.Errorf("本地曲目 id 损坏")
	}
	return p, nil
}

// localLyric 找同名 .lrc（同一目录、同基名）。
func localLyric(p string) []LyricLine {
	stem := strings.TrimSuffix(p, filepath.Ext(p))
	for _, ext := range []string{".lrc", ".LRC", ".Lrc"} {
		if b, err := os.ReadFile(stem + ext); err == nil {
			if lines := parseLRC(string(b)); len(lines) > 0 {
				return lines
			}
		}
	}
	return []LyricLine{}
}
