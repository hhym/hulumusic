package qianqian

import "time"

const (
	fitMinW = 300 // 关歌词收单列时的最窄宽度，比 minW(460) 还窄，所以要先放开最小尺寸
)

// FitWindowWidth 前端关掉歌词秀时把窗口收成一列（320），重新打开时把之前的
// 宽度传回来。只改宽度，高度不变。
//
// 320 低于主界面的最小宽度 460，直接 SetSize 会被系统夹住，所以窄于 minW 时
// 先 SetMinimumSize(0,0) 放开；回到 ≥minW 时再把 460 的下限装回去。
func (a *App) FitWindowWidth(w int) string {
	if a.win == nil {
		return "窗口还没准备好"
	}
	if w < fitMinW {
		w = fitMinW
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
