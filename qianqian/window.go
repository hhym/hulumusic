package qianqian

import "time"

// 迷你浮卡：窗口缩成 348x124 并置顶。MyGo 的窗口是透明无边框的，
// 圆角与阴影交给页面里的 CSS（.mini-card / .mini-player），不再像
// Win32 那版那样用 SetWindowRgn 裁轮廓。

const (
	miniW, miniH = 348, 124
	deskW, deskH = 1190, 780
	// 主界面的最小尺寸。窗口创建时按这个下限建，缩迷你之前必须先放开，
	// 否则 SetSize(348,124) 会被系统按 900x560 夹住 —— 结果就是迷你卡
	// 孤零零贴在左上角、窗口还是原来那么大。
	minW, minH = 460, 560
	// 抓左右边缘能拉多宽。上限按 4K 屏的 3/4 留余量，再宽不如直接最大化。
	maxW = 2600
)

// MiniWidth, MiniHeight 是迷你卡片的窗口尺寸。宿主（原生
// 界面）要另外开一个迷你窗口时照这个开，和前端 .mini-player 的尺寸对上。
func MiniWidth() int  { return miniW }
func MiniHeight() int { return miniH }

func (a *App) miniOn() string {
	if a.win == nil {
		return "窗口还没准备好"
	}
	a.win.SetMinimumSize(0, 0)
	a.win.SetSize(miniW, miniH)
	a.win.SetAlwaysOnTop(true)
	return ""
}

func (a *App) miniOff() string {
	if a.win == nil {
		return "窗口还没准备好"
	}
	a.win.SetAlwaysOnTop(false)
	a.win.SetSize(deskW, deskH)
	a.win.SetMinimumSize(minW, minH)
	return ""
}

// Wails 那版叫 WinMoveBy；这里做同样的换算，给页面拖动迷你卡用。
func (a *App) WinMoveBy(dx, dy int) string {
	if a.win == nil {
		return "窗口还没准备好"
	}
	x, y := a.win.Position()
	a.win.SetPosition(x+dx, y+dy)
	return ""
}

// ResizeEdge 给页面自绘的左右拖边用：dir 是 "left" / "right"，w 是目标窗口宽度。
// 拖左边时窗口的 x 要跟着挪，右边保持不动 —— 所以先 SetPosition 再 SetSize。
// 高度一直不动，宽度夹在 minW..maxW 之间。
func (a *App) ResizeEdge(w int, dir string) string {
	if a.win == nil {
		return "窗口还没准备好"
	}
	if w < minW {
		w = minW
	}
	if w > maxW {
		w = maxW
	}
	cw, h := a.win.Size()
	x, y := a.win.Position()
	if dir == "left" && cw != w {
		a.win.SetPosition(x+(cw-w), y)
	}
	a.win.SetSize(w, h)
	return ""
}

// FitWindowWidth 把窗口宽度改到 w（高度不动），页面关掉歌词秀时收成一列 320 用。
// w 小于最小宽度时会临时放开下限，宽度回到常规档时再恢复。
func (a *App) FitWindowWidth(w int) string {
	if a.win == nil {
		return "窗口还没准备好"
	}
	if w < 240 {
		w = 240
	}
	if w > maxW {
		w = maxW
	}
	narrow := w < minW
	if narrow {
		a.win.SetMinimumSize(0, 0)
	} else {
		a.win.SetMinimumSize(minW, minH)
	}
	_, h := a.win.Size()
	if h <= 0 {
		h = deskH
	}
	a.win.SetSize(w, h)
	if narrow {
		// 放开最小尺寸后系统有时还把第一次 SetSize 夹回 460，隔一拍再来一次就老实了
		go func() {
			time.Sleep(120 * time.Millisecond)
			a.win.SetSize(w, h)
		}()
	}
	return ""
}
