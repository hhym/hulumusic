package qianqian

import (
	"context"

	"encoding/json"
	"fmt"
	"github.com/egoist/mygo"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Quit 供迷你卡右上角的关闭按钮用：直接退出进程，不是把窗口还原回桌面。
// 关窗前会走 OnBeforeClose，日志里能看到「窗口被要求关闭」这一行。
func (a *App) Quit() {
	// 退出前把插件拉起来的子进程（ffmpeg、各家辅助程序）收掉，不然窗口没了
	// 它们还在后台跑，任务管理器里能看到一堆孤儿进程。
	killAllPluginProcs()
	mygo.App.Quit()
}

// FocusWindow 把窗口提到前面：第二次启动程序时（单实例把指令转给已有实例）
// 用它把窗口叫出来，而不是弹一句「已经在运行了」让用户自己找。
func (a *App) FocusWindow() {
	if a.win == nil {
		return
	}
	if a.win.IsMinimized() {
		a.win.Restore()
	}
	a.win.Show()
	a.win.Focus()
}

// WinMinimize 供页面自绘的最小化按钮用：无边框窗口没有系统标题栏了。
func (a *App) WinMinimize() {
	if a.win != nil {
		a.win.Minimize()
	}
}

// ToggleMax 最大化 / 还原这扇窗口，返回切换后的状态。
//
// 无边框窗口没有系统标题栏，最大化按钮是页面画的，之前前端调的是一个
// 根本没绑定的 ToggleMax，所以点了没反应。这里补上真实现：mygo 的
// ToggleMaximize 走系统原生的最大化，页面上再把圆角去掉。
func (a *App) ToggleMax() bool {
	if a.win == nil {
		return false
	}
	// 按操作前的状态决定方向，再自己把结果推给页面：ToggleMaximize 之后
	// 立刻查 IsMaximized 有可能还是旧值（窗口消息要绕到 UI 线程）。
	if a.win.IsMaximized() {
		a.win.Unmaximize()
		a.PushMax(false)
		return false
	}
	a.win.Maximize()
	a.PushMax(true)
	return true
}

// WinMaximized 给页面初次渲染时问一句现在是不是最大化（还原后重开会用到）。
func (a *App) WinMaximized() bool {
	if a.win == nil {
		return false
	}
	return a.win.IsMaximized()
}

// notifyMax 把最大化状态推给页面：无边框窗口最大化后四角圆角要收掉，
// 否则屏幕上会露出四块透明缺口。
// PushMax 把最大化状态推给页面（main 包的窗口事件回调也用它）。
func (a *App) PushMax(on bool) { a.notifyMax(on) }

func (a *App) notifyMax(on bool) {
	if a.win == nil {
		return
	}
	page := a.win.Page()
	if page == nil {
		return
	}
	js := "window.dispatchEvent(new CustomEvent('qqjt-max',{detail:false}))"
	if on {
		js = "window.dispatchEvent(new CustomEvent('qqjt-max',{detail:true}))"
	}
	_, _ = page.Eval(js)
}

// WinClose 关掉这个窗口。无边框窗口没有系统关闭按钮，页面自己画的那个走这里。
func (a *App) WinClose() {
	if a.win != nil {
		a.win.Close()
	}
}

// App 是 Wails 绑定到前端的入口。所有首字母大写的方法前端都能直接调。
type App struct {
	win *mygo.Window
	// desk 是桌面歌词那扇独立小窗（desk_lrc.go 建/关），关掉时置空
	desk   *mygo.Window
	ctx    context.Context
	mu     sync.Mutex
	lib    []Track
	libPth string
}

func NewApp() *App { return &App{} }

// AttachWindow 把 MyGo 的窗口交给 App：迷你模式要改它的尺寸与置顶。
func (a *App) AttachWindow(w *mygo.Window) { a.win = w }

// appLog 往数据目录下追加一行日志（带毫秒时间戳）。出错就静默返回，绝不影响主流程。
func appLog(name string, msg string) {
	path := filepath.Join(dataDir(), name)
	RotateLog(path, MaxLogBytes)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintln(f, time.Now().Format("2006-01-02 15:04:05.000"), msg)
}

// OpenExternal 用系统默认浏览器打开外部网页（设置页里的平台主页入口）。
func (a *App) OpenExternal(url string) string {
	if !strings.HasPrefix(url, "http://") && !strings.HasPrefix(url, "https://") {
		return "只允许打开 http/https 地址"
	}
	if err := mygo.Shell.OpenExternal(url); err != nil {
		return err.Error()
	}
	return ""
}

// SetMiniMode 切换「迷你播放器」窗口形态：缩成一条小窗并置顶，方便挂在桌面角落看歌词。
// 具体 Win32 细节在 win_floating.go（miniOn / miniOff）里，顺序是「先缩尺寸、再按尺寸裁轮廓」。
func (a *App) SetMiniMode(on bool) string {
	if a.ctx == nil {
		return "窗口还没准备好"
	}
	if on {
		return a.miniOn()
	}
	return a.miniOff()
}

// Start 在窗口建好后调一次，把目录、收藏、代理准备好。
func (a *App) Start() { a.startup(context.Background()) }

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	a.ensureProxy()
	a.libPth = filepath.Join(dataDir(), "library.json")
	a.loadLibrary()
	// 本地乐库：把上次授权过的音乐目录装进代理白名单
	setLocalRoots(a.loadSettings().LocalDirs)
}

// 独立版用自己的数据目录，和加装版（~/.hulu-music-desktop）分开，
// 免得两个程序的插件、歌单、设置在同一个文件夹里打架。
// 需要换位置时设 HULU_DATA_DIR 即可。
func dataDir() string {
	dir := os.Getenv("HULU_DATA_DIR")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			home = "."
		}
		dir = filepath.Join(home, ".hulu-music")
	}
	os.MkdirAll(dir, 0o755)
	return dir
}

func (a *App) loadLibrary() {
	b, err := os.ReadFile(a.libPth)
	if err != nil {
		return
	}
	json.Unmarshal(b, &a.lib)
}

func (a *App) saveLibrary() {
	b, _ := json.MarshalIndent(a.lib, "", "  ")
	os.WriteFile(a.libPth, b, 0o644)
}

// ---------- 搜索（legacy） ----------

// Search 聚合搜索，sources 可传 ["ne","qq"]，为空则两个都搜。
//
// [legacy] 保留但不扩展：音源已全部由插件提供，内置 ne/qq 搜索只在显式传
// sources 时才能走到，正常界面不会调用。改动前先看 README「遗留接口」。
func (a *App) Search(query string, sources []string) SearchResult {
	t0 := time.Now()
	if strings.TrimSpace(query) == "" {
		return SearchResult{Tracks: []Track{}}
	}
	// 音源已全部改为插件提供（前端在 WebView 里执行插件），
	// 内置的 ne/qq 只保留给 StreamURL/Lyric 用来播旧收藏，不再参与搜索。
	if len(sources) == 0 {
		return SearchResult{Tracks: []Track{}, Error: "音源已改为插件：请装一个 MyGo 插件后在「插件」页搜索", Source: "plugin"}
	}

	type chunk struct {
		src    string
		tracks []Track
		err    error
	}
	ch := make(chan chunk, len(sources))
	for _, s := range sources {
		go func(src string) {
			switch src {
			case "ne":
				t, err := searchNetease(query, 20)
				ch <- chunk{"ne", t, err}
			case "qq":
				t, err := searchQQ(query, 20)
				ch <- chunk{"qq", t, err}
			default:
				ch <- chunk{src, nil, fmt.Errorf("未知源 %s", src)}
			}
		}(s)
	}

	merged := make([]Track, 0, 40)
	var errs []string
	for i := 0; i < len(sources); i++ {
		c := <-ch
		if c.err != nil {
			errs = append(errs, c.src+": "+c.err.Error())
			continue
		}
		merged = append(merged, c.tracks...)
	}
	return SearchResult{
		Tracks: merged,
		Error:  strings.Join(errs, " | "),
		MS:     int(time.Since(t0).Milliseconds()),
	}
}

// ---------- 榜单（legacy） ----------

// Charts 返回 QQ 音乐榜单列表。
// [legacy] 音源插件化后不再维护，仅供老收藏/调试用；新界面不要接。
func (a *App) Charts() []Chart {
	out := make([]Chart, 0, len(qqCharts))
	for _, c := range qqCharts {
		cc := c
		cc.Cover = "https://y.gtimg.cn/music/photo_new/T003R300x300M000" + strings.TrimPrefix(c.ID, "qqc:") + ".jpg"
		out = append(out, cc)
	}
	return out
}

// ChartTracks 取某个榜单的曲目。
// [legacy] 同 Charts：不再维护，只为兼容老调用保留。
func (a *App) ChartTracks(id string) ([]Track, string) {
	topid := strings.TrimPrefix(id, "qqc:")
	t, err := qqChartTracks(topid)
	if err != nil {
		return []Track{}, err.Error()
	}
	return t, ""
}

// ---------- 取流 ----------

// StreamURL 返回一个本地代理地址，前端直接丢给 <audio>。
func (a *App) StreamURL(id string) (string, string) {
	a.ensureProxy()
	if proxyRoot == "" {
		return "", "本地代理没起来"
	}
	var target string
	var err error
	live := false

	switch {
	case strings.HasPrefix(id, "qq:"):
		target, err = qqStreamURL(strings.TrimPrefix(id, "qq:"))
	case strings.HasPrefix(id, "ne:"):
		neID := strings.TrimPrefix(id, "ne:")
		target = "https://music.163.com/song/media/outer/url?id=" + neID + ".mp3"
	case strings.HasPrefix(id, "radio:"):
		st := stationByID(id)
		if st == nil {
			return "", "没有这个电台"
		}
		target = st.URL
		live = true
	case strings.HasPrefix(id, "loc:"):
		p, e := localTrackPath(id)
		if e != nil {
			return "", e.Error()
		}
		if !pathAllowed(p) {
			return "", "这个文件不在已授权的音乐目录里，重选一次文件夹"
		}
		target = fileURL(p)
	case strings.HasPrefix(id, "pode:"):
		target, err = decodeTarget(strings.TrimPrefix(id, "pode:"))
	default:
		return "", "不认识的曲目 id"
	}
	if err != nil {
		return "", err.Error()
	}
	q := url.Values{}
	q.Set("u", encodeTarget(target))
	if live {
		q.Set("r", "1") // 直播流要过 MP3 帧净化器，剥掉 junk 头和 ICY 元数据
	}
	return proxyURL("/a", q), ""
}

// ---------- 本地文件 ----------

// RevealTrack 在系统文件管理器里定位本地歌曲：Windows 选中文件，
// macOS 在 Finder 里显示，Linux 直接打开所在目录。
func (a *App) RevealTrack(id string) string {
	p, e := localTrackPath(id)
	if e != nil {
		return e.Error()
	}
	if !pathAllowed(p) {
		return "这个文件不在已授权的音乐目录里，重选一次文件夹再试"
	}
	if _, err := os.Stat(p); err != nil {
		return "文件不在了：" + filepath.Base(p)
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		// 见 reveal_windows.go：/select 的命令行必须手写，否则带空格的路径会失效
		cmd = explorerSelect(p)
	case "darwin":
		cmd = exec.Command("open", "-R", p)
	default:
		cmd = exec.Command("xdg-open", filepath.Dir(p))
	}
	if err := cmd.Start(); err != nil {
		return "打不开文件管理器：" + err.Error()
	}
	return ""
}

// DropLocalTrack 把一首在磁盘上已经找不到的本地曲目从曲库索引里摘掉。
// 前端在「定位文件」失败（文件不在了）时给个「从曲库移除」按钮，走这里。
// 返回摘掉之后的曲库总条数。
func (a *App) DropLocalTrack(id string) int {
	return dropLibTrack(id)
}

// ---------- 歌词 ----------

func (a *App) Lyric(id string) ([]LyricLine, string) {
	var lines []LyricLine
	var err error
	switch {
	case strings.HasPrefix(id, "qq:"):
		lines, err = lyricQQ(strings.TrimPrefix(id, "qq:"))
	case strings.HasPrefix(id, "ne:"):
		lines, err = lyricNetease(strings.TrimPrefix(id, "ne:"))
	case strings.HasPrefix(id, "loc:"):
		if p, e := localTrackPath(id); e == nil {
			lines = localLyric(p)
			if len(lines) == 0 {
				// 本地曲目没有 .lrc：后台找一份（插件同一套 LRCLib 数据源），
				// 写回同名 .lrc 后前端下次重读就能上屏
				kickLocalLyricFetch(id, p)
			}
		}
	default:
		return []LyricLine{}, "不认识的曲目 id"
	}
	if err != nil {
		return []LyricLine{}, err.Error()
	}
	return lines, ""
}

// ---------- 收藏 ----------

func (a *App) Library() []Track {
	t0 := time.Now()
	a.mu.Lock()
	out := make([]Track, len(a.lib))
	copy(out, a.lib)
	a.mu.Unlock()
	if d := time.Since(t0).Milliseconds(); d > 150 {
		BootLine(fmt.Sprintf("Library 取收藏 %d 首耗时 %dms（等锁）", len(out), d))
	}
	return out
}

func (a *App) ToggleLibrary(t Track) []Track {
	a.mu.Lock()
	defer a.mu.Unlock()
	for i, x := range a.lib {
		if x.ID == t.ID {
			a.lib = append(a.lib[:i], a.lib[i+1:]...)
			a.saveLibrary()
			return a.lib
		}
	}
	a.lib = append(a.lib, t)
	a.saveLibrary()
	return a.lib
}

func (a *App) InLibrary(id string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, x := range a.lib {
		if x.ID == id {
			return true
		}
	}
	return false
}
