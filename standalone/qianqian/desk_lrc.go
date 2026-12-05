package qianqian

// 桌面歌词：一个独立的小窗口，无边框、透明、置顶、不进任务栏。
//
// 分工照 mygo-music / 葫芦音乐 3.1.2 的做法：歌词解析只在前端做一份，
// 主窗口每换一行就调 DeskLrcText 推过来，这里只负责 Eval 一句
// window.__dl(line, title)。两个 WebView 是两个页面，localStorage 和音频
// 都不共享，所以这扇窗纯粹是显示器。

import (
	"encoding/json"
	"fmt"
	"sync"
	"time"

	"github.com/egoist/mygo"
)

const (
	// 110px 只放得下一行；现在长句会折成两行，默认高一点才不切字
	dlW, dlH = 620, 134
	// 记住的窗口尺寸只在合理范围内才认：小到看不见 / 大到铺满屏幕的一律
	// 退回默认（桌面歌词就是一横条，用户不会真把它调成整屏）。
	dlWMin, dlWMax = 320, 1600
	dlHMin, dlHMax = 100, 320
	// 歌词字号的可调范围和默认值：桌面上看得清又不至于一行塞不下几个字
	dlFMin, dlFMax, dlFSDefault = 18, 48, 30
	// 桌面歌词窗的页面地址参数：main.tsx 靠它决定画 DeskLrc 还是画整个主界面
	dlQuery = "?desklrc=1"
	// 主窗底部播放条的高度（进度条 + 播放键那一整条），桌面歌词窗让位时按它算
	dlBarBand = 140
)

// dlLineHeight 一行歌词占的高度，跟 style.css 里 .dl-line 的 line-height:1.2 对齐。
func dlLineHeight(fs int) int { return (fs*12 + 9) / 10 }

// dlHeightFor 装得下「标题 + lines 行歌词」的窗口高度：
// 上下 6px（.dl-root 的 padding）+ 8px（.dl-plate 的 padding）各两遍，加 14px
// 标题、2px 行间距、4px 余量。字号调大时窗口跟着长高，不然第二行会被切掉。
func dlHeightFor(fs, lines int) int {
	if lines < 1 {
		lines = 1
	}
	if lines > 2 {
		lines = 2
	}
	h := 6*2 + 8*2 + 14 + 2 + lines*dlLineHeight(fs) + 4
	if h < dlHMin {
		h = dlHMin
	}
	if h > dlHMax {
		h = dlHMax
	}
	return h
}

// dlURL 拼桌面歌词页的地址：主页面地址 + ?desklrc=1 + 字号。
func dlURL(base string, fs int) string {
	if fs < dlFMin || fs > dlFMax {
		fs = dlFSDefault
	}
	return fmt.Sprintf("%s%s&fs=%d", base, dlQuery, fs)
}

// newWindowSafe 兜住 mygo.NewWindow 的 panic（WebView2 缺失时会 panic）。
func newWindowSafe(opts mygo.WindowOptions) (w *mygo.Window, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("%v", r)
		}
	}()
	return mygo.NewWindow(opts), nil
}

// deskClose 是「关掉桌面歌词窗」的当前实现。页面双击走 HTTP（/desklrc/off），
// 那条路拿不到 *App，只能转一道。
var deskClose func()

// deskFit 按当前字号把窗口拉到「装得下两行」的高度（HTTP 调字号那条路用）。
var deskFit func() int

// DeskLrc 开关桌面歌词窗口，返回开关后的状态。
//
// 用 a.mu 守 a.desk：主窗口的 DeskLrcText 会并发读它，关窗时先把它置空再
// Close，避免 Eval 打到已经销毁的 Page 上。
func (a *App) DeskLrc(on bool) (bool, error) {
	a.mu.Lock()
	defer a.mu.Unlock()

	if !on {
		if a.desk != nil {
			w := a.desk
			stopDeskPassThrough()
			deskClose = nil
			deskFit = nil
			// 先记位置再置空关窗：Close 之后 Position 可能已经拿不到了
			a.saveDeskLrcLocked(w)
			a.desk = nil
			w.Close()
			appLog("desklrc.log", "桌面歌词窗已关")
		}
		return false, nil
	}
	if a.desk != nil {
		a.desk.Focus()
		a.desk.Show()
		return true, nil
	}
	u := a.PageURL()
	if u == "" {
		return false, fmt.Errorf("界面地址还没准备好，稍后再试")
	}
	// 上次拖到哪儿、多大、多大字，照原样还原；没记过就让 mygo 居中
	st := clampDlWin(loadDlWin())
	if st.W <= 0 {
		st.W = dlW
	}
	if st.FS < dlFMin || st.FS > dlFMax {
		st.FS = dlFSDefault
	}
	// 记下的高度是旧版（只够一行）的：按字号补到装得下两行，免得第二行被切
	if need := dlHeightFor(st.FS, 2); st.H < need {
		st.H = need
	}
	// 别压住主窗口右下角那排按钮（歌词/待播/音效/歌单）：老位置正好盖住 T 歌词，
	// 点不到也看不出来是谁挡的。挪开一点即可，用户之后照样能拖。
	if moved, ok := a.avoidMainCorner(st); ok {
		st = moved
		saveDlWin(st)
	}
	w, err := newWindowSafe(mygo.WindowOptions{
		Title:       "桌面歌词",
		URL:         dlURL(u, st.FS),
		Width:       st.W,
		Height:      st.H,
		X:           st.X,
		Y:           st.Y,
		Frameless:   true,
		Transparent: true,
		AlwaysOnTop: true,
		SkipTaskbar: true,
	})
	if err != nil {
		return false, err
	}
	a.desk = w
	a.watchDeskPassThrough(w)
	deskClose = func() { _, _ = a.DeskLrc(false) }
	deskFit = a.DeskLrcFitHeight
	appLog("desklrc.log", fmt.Sprintf("桌面歌词窗已开 %dx%d @ %d,%d fs=%d", st.W, st.H, st.X, st.Y, st.FS))
	return true, nil
}

// 桌面歌词窗是置顶窗：它和主窗重叠的那一块，点击全被它吃掉，
// 表现就是「侧栏右键没反应 / 行内 T 点了没动静 / 列表点歌不播」。
//
// 按指针位置做穿透，规则只有一条：指针落在主窗范围内、且不在歌词窗自己的
// 「可操作热区」（左边拖条 / 右上角 × ）上，就让歌词窗鼠标穿透，点击落回主窗。
// 早期版本还要求「主窗是活动窗」才穿透，结果切到资源管理器时（主窗还在下面）
// 歌词窗又变回可点，把资源管理器的点击吃了；现在只看主窗是否可见，不看焦点。
// 拖条和 × 永远可点，所以拖窗、滚轮调字号、收窗在任何时候都能用。
var (
	deskPassMu   sync.Mutex
	deskPassStop chan struct{}
)

// 热区尺寸，跟 style.css 的 .dl-grip（width:16px）和 .dl-x（20x20、
// right:5px 居中）对齐，外面各留一点余量好点。
const (
	dlGripHotW = 20
	dlXHotW    = 32
	dlXHotH    = 30
)

func stopDeskPassThrough() {
	deskPassMu.Lock()
	if deskPassStop != nil {
		close(deskPassStop)
		deskPassStop = nil
	}
	deskPassMu.Unlock()
}

func (a *App) watchDeskPassThrough(w *mygo.Window) {
	main := a.win
	if w == nil || main == nil {
		return
	}
	deskPassMu.Lock()
	if deskPassStop != nil {
		close(deskPassStop)
	}
	stop := make(chan struct{})
	deskPassStop = stop
	deskPassMu.Unlock()
	go func() {
		pass := false
		for {
			select {
			case <-stop:
				return
			case <-time.After(120 * time.Millisecond):
			}
			if !w.IsVisible() {
				return
			}
			cp := mygo.Screen.CursorScreenPoint()
			// 热区：左边拖条整高，右边关闭键那一小块
			dx, dy := w.Position()
			dw, dh := w.Size()
			hot := dw > 0 && dh > 0 && cp.X >= dx && cp.X < dx+dw && cp.Y >= dy && cp.Y < dy+dh &&
				(cp.X < dx+dlGripHotW ||
					(cp.X >= dx+dw-dlXHotW && cp.Y >= dy+dh/2-dlXHotH/2 && cp.Y < dy+dh/2+dlXHotH/2))
			inside := false
			if !hot && main.IsVisible() {
				mx, my := main.Position()
				mw, mh := main.Size()
				inside = mw > 0 && mh > 0 && cp.X >= mx && cp.X < mx+mw && cp.Y >= my && cp.Y < my+mh
			}
			if inside != pass {
				w.SetIgnoreMouseEvents(inside)
				pass = inside
				if inside {
					appLog("desklrc.log", "指针在主窗内且不在拖条/关闭键上，桌面歌词窗改为鼠标穿透")
				} else {
					appLog("desklrc.log", "指针离开可穿透区，桌面歌词窗恢复可点")
				}
			}
		}
	}()
}

// avoidMainCorner 把桌面歌词窗从主窗口的「控件区」让开。
// 控件区有两块：右下角按钮区（T/列表/主题/文件夹），以及底部整宽播放条（进度条+播放键）。
// 只处理确实压住这两块的情况；先往左让出按钮区，若仍压播放条就整窗上移到播放条上沿。
func (a *App) avoidMainCorner(st dlWin) (dlWin, bool) {
	if a.win == nil || st.W <= 0 || st.H <= 0 {
		return st, false
	}
	mx, my := a.win.Position()
	mw, mh := a.win.Size()
	if mw <= 0 || mh <= 0 {
		return st, false
	}
	//按钮区：主窗右侧 300px、底部 170px；播放条：主窗底部 dlBarBand 高的整条
	btnX, btnY := mx+mw-300, my+mh-170
	barTop := my + mh - dlBarBand
	inside := st.X+st.W > mx && st.X < mx+mw && st.Y < my+mh && st.Y+st.H > my
	if !inside {
		return st, false
	}
	coverBtn := st.X+st.W > btnX && st.Y+st.H > btnY
	coverBar := st.Y+st.H > barTop
	if !coverBtn && !coverBar {
		return st, false
	}
	wa := mygo.Screen.DisplayNearestPoint(mygo.Point{X: st.X + st.W/2, Y: st.Y + st.H/2}).WorkArea
	moved := st
	if coverBtn {
		moved.X = btnX - st.W - 8
	}
	// 夹回屏幕工作区（横向）
	if wa.Width > 0 {
		if lim := wa.X + wa.Width - st.W; moved.X > lim {
			moved.X = lim
		}
		if moved.X < wa.X {
			moved.X = wa.X
		}
	}
	// 还压着播放条，就整窗上移到播放条上沿
	if moved.X+st.W > mx && moved.X < mx+mw && moved.Y+st.H > barTop {
		moved.Y = barTop - st.H - 8
		if wa.Height > 0 && moved.Y < wa.Y {
			moved.Y = wa.Y
		}
	}
	appLog("desklrc.log", fmt.Sprintf("桌面歌词窗压住按钮区/播放条，已让到 %d,%d", moved.X, moved.Y))
	return moved, true
}

// saveDeskLrcLocked 在已持 a.mu 的前提下把窗口位置写盘。
func (a *App) saveDeskLrcLocked(w *mygo.Window) {
	if w == nil {
		return
	}
	x, y := w.Position()
	cw, ch := w.Size()
	// 窗口最小化时 Position 是 -32000 那种哨兵值，尺寸也只剩标题栏大小。
	// 这种读数不能当真记下来，否则下次开窗就回屏幕正中（真机上踩过）。
	if x <= -10000 || y <= -10000 || cw <= 0 || ch <= 0 {
		return
	}
	saveDlWin(clampDlWin(dlWin{X: x, Y: y, W: cw, H: ch, FS: loadDlWin().FS}))
}

// DeskLrcZoom 调整桌面歌词字号（滚轮调完由页面调过来），返回夹取后的字号。
// 字号存在 desklrc-win.json，下次开窗按 URL 参数原样带给页面。
func (a *App) DeskLrcZoom(fs int) int { return setDeskLrcFont(fs) }

// setDeskLrcFont 夹取并落盘字号。HTTP 那条路（/desklrc/zoom）不经过 App，
// 直接调这个。
func setDeskLrcFont(fs int) int {
	if fs < dlFMin {
		fs = dlFMin
	}
	if fs > dlFMax {
		fs = dlFMax
	}
	st := loadDlWin()
	if st.FS == fs {
		return fs
	}
	st.FS = fs
	saveDlWin(st)
	return fs
}

// DeskLrcFitHeight 按当前字号把歌词窗拉到装得下两行的最小高度。
// 只增不减：每换一句歌词窗口就上下跳一下比留点空更难看。返回最终高度。
func (a *App) DeskLrcFitHeight() int {
	a.mu.Lock()
	w := a.desk
	a.mu.Unlock()
	if w == nil {
		return 0
	}
	st := loadDlWin()
	fs := st.FS
	if fs < dlFMin || fs > dlFMax {
		fs = dlFSDefault
	}
	need := dlHeightFor(fs, 2)
	cw, ch := w.Size()
	if cw <= 0 {
		cw = dlW
	}
	if ch >= need {
		return ch
	}
	w.SetSize(cw, need)
	st.W, st.H = cw, need
	if st.X == 0 && st.Y == 0 {
		st.X, st.Y = w.Position()
	}
	saveDlWin(clampDlWin(st))
	appLog("desklrc.log", fmt.Sprintf("桌面歌词窗高度调到 %d（fs=%d 两行）", need, fs))
	return need
}

// DeskLrcState 回读开关状态。
func (a *App) DeskLrcState() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.desk != nil
}

// DeskLrcText 把当前歌词行推给桌面歌词窗口。窗口没开就静默返回。
func (a *App) DeskLrcText(line string, title string) error {
	a.mu.Lock()
	w := a.desk
	a.mu.Unlock()
	if w == nil {
		return nil
	}
	p := w.Page()
	if p == nil {
		return nil
	}
	bLine, _ := json.Marshal(line)
	bTitle, _ := json.Marshal(title)
	_, err := p.Eval(fmt.Sprintf("window.__dl && window.__dl(%s, %s)", bLine, bTitle))
	return err
}

// IsAlwaysOnTop 读主窗口当前是不是置顶（切皮肤、重开窗口时同步按钮状态）。
func (a *App) IsAlwaysOnTop() bool {
	a.mu.Lock()
	w := a.win
	a.mu.Unlock()
	if w == nil {
		return false
	}
	return w.IsAlwaysOnTop()
}

// SetAlwaysOnTop 主窗口置顶开关，返回设置后的状态。
func (a *App) SetAlwaysOnTop(on bool) bool {
	a.mu.Lock()
	w := a.win
	a.mu.Unlock()
	if w == nil {
		return false
	}
	w.SetAlwaysOnTop(on)
	return w.IsAlwaysOnTop()
}

// ── 绑定层 ──────────────────────────────────────────────────────────────

// DeskLrc 给前端：DeskLrc(true/false) → (是否打开, 错误)。
func (x API) DeskLrc(on any) (bool, error) { return x.App.DeskLrc(as[bool](on)) }

// DeskLrcState 回读开关状态。
func (x API) DeskLrcState() bool { return x.App.DeskLrcState() }

// DeskLrcZoom 给桌面歌词窗调字号（滚轮），返回夹取后的值。
func (x API) DeskLrcZoom(fs any) (int, error) { return x.App.DeskLrcZoom(as[int](fs)), nil }

// DeskLrcText 推送一行歌词（仅在窗口开着时有效）。
func (x API) DeskLrcText(line any, title any) (bool, error) {
	if err := x.App.DeskLrcText(as[string](line), as[string](title)); err != nil {
		return false, err
	}
	return true, nil
}

// SetAlwaysOnTop 给前端用：主窗口置顶开关。
func (x API) SetAlwaysOnTop(on any) bool { return x.App.SetAlwaysOnTop(as[bool](on)) }

// IsAlwaysOnTop 给前端用：读一下当前是不是置顶。
func (x API) IsAlwaysOnTop() bool { return x.App.IsAlwaysOnTop() }
