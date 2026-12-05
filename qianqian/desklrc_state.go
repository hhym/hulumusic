package qianqian

/* 桌面歌词窗的位置、尺寸和字号记忆。

   以前这扇窗每次开都落在屏幕正中，用户把它拖到屏幕最上面（歌词的常见位置），
   关一次再开又回中间，每次都得重拖。现在开窗时读回上次的坐标，关窗时写回。

   和 window.json 分开存：那是主窗口的（还按显示器分组），桌面歌词是另一扇窗，
   两边的尺寸、位置互不相干，混在一起改起来容易互相踩。
   坐标落盘前夹回最近显示器的工作区，拔掉外接屏后不会把这扇窗放到不存在的
   位置上（拖丢了就再也点不到，只能删配置文件）。
*/

import (
	"encoding/json"
	"os"
	"path/filepath"

	"github.com/egoist/mygo"
)

type dlWin struct {
	X  int `json:"x"`
	Y  int `json:"y"`
	W  int `json:"w"`
	H  int `json:"h"`
	FS int `json:"fs"` // 基准字号（px），滚轮调完记下来
}

func dlWinPath() string { return filepath.Join(dataDir(), "desklrc-win.json") }

func loadDlWin() dlWin {
	var s dlWin
	b, err := os.ReadFile(dlWinPath())
	if err != nil {
		return s
	}
	_ = json.Unmarshal(b, &s)
	return s
}

func saveDlWin(s dlWin) {
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return
	}
	p := dlWinPath()
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		os.Remove(tmp)
		return
	}
	// Windows 上 Rename 不能覆盖已存在文件，先删后改
	os.Remove(p)
	_ = os.Rename(tmp, p)
}

// clampDlWin 把坐标夹回它所在那块屏的工作区，顺便丢掉明显不合理的尺寸。
// 0,0 表示「还没记过」，交给 mygo 居中，不参与夹取。
//
// 尺寸这一关是补的一个真事：整窗设了拖动区域后，双击会被 Windows 当成点
// 标题栏而先最大化，那张 1936×1056 的「最大化尺寸」就这么被记了盘，下次开
// 歌词窗直接铺满屏幕。所以超范围的一律当作没记过（置 0 由开窗处填默认值）。
func clampDlWin(s dlWin) dlWin {
	if s.W < dlWMin || s.W > dlWMax {
		s.W = 0
	}
	if s.H < dlHMin || s.H > dlHMax {
		s.H = 0
	}
	if s.X == 0 && s.Y == 0 {
		return s
	}
	d := mygo.Screen.DisplayNearestPoint(mygo.Point{X: s.X + s.W/2, Y: s.Y + s.H/2})
	wa := d.WorkArea
	if wa.Width <= 0 || wa.Height <= 0 {
		return s
	}
	if s.X < wa.X {
		s.X = wa.X
	}
	if s.Y < wa.Y {
		s.Y = wa.Y
	}
	if s.X+s.W > wa.X+wa.Width {
		s.X = wa.X + wa.Width - s.W
	}
	if s.Y+s.H > wa.Y+wa.Height {
		s.Y = wa.Y + wa.Height - s.H
	}
	if s.X < wa.X {
		s.X = wa.X
	}
	if s.Y < wa.Y {
		s.Y = wa.Y
	}
	return s
}

// SaveDeskLrcState 把当前桌面歌词窗的位置写回。窗口没开就什么都不做。
// 主窗口关闭时调一次（非主窗口在进程退出时不一定有机会自己存）。
func (a *App) SaveDeskLrcState() {
	a.mu.Lock()
	w := a.desk
	a.mu.Unlock()
	if w == nil {
		return
	}
	x, y := w.Position()
	cw, ch := w.Size()
	fs := loadDlWin().FS
	saveDlWin(clampDlWin(dlWin{X: x, Y: y, W: cw, H: ch, FS: fs}))
}
