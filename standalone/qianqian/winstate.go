package qianqian

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/egoist/mygo"
)

// 窗口状态记忆：重启后回到上次的大小、位置，最大化状态也记着。
//
// 无边框透明窗口没有系统标题栏，用户拉过一次尺寸就是他的习惯，每次启动
// 都回到 1190×780 居中很烦。存在 dataDir/window.json，跟 settings 分开，
// 免得被「恢复默认设置」连带清掉。
//
// 按显示器分开记：以前只有一组 x/y/w/h，笔记本外接 4K 屏时，最后一次是在
// 外接屏上拉的窗口，拔掉线再开机就会把窗口放到不存在的坐标上。现在 map 的
// key 由显示器标签+分辨率+缩放算出来，每块屏各记一套；启动时按「鼠标所在
// 那块屏」取对应的一套，取不到才退回最近一次的状态，并把坐标夹回该屏可见
// 范围。
type winState struct {
	X   int  `json:"x"`
	Y   int  `json:"y"`
	W   int  `json:"w"`
	H   int  `json:"h"`
	Max bool `json:"max"`
}

type winStore struct {
	Version  int                 `json:"version"`
	Last     *winState           `json:"last,omitempty"`
	Displays map[string]winState `json:"displays,omitempty"`
}

const winStoreVersion = 2

func winStatePath() string { return filepath.Join(dataDir(), "window.json") }

// displayKey 用显示器标签 + 分辨率 + 缩放拼 key。不直接用 ID：Windows 上的
// 显示器 ID 会随驱动重装、换口变化，而「同一块屏、同样的分辨率」才是用户认
// 的那块屏。拿不到显示器信息（无头环境、测试）时返回空串。
func displayKey(d mygo.Display) string {
	if d.Bounds.Width <= 0 || d.Bounds.Height <= 0 {
		return ""
	}
	tag := d.Label
	if tag == "" {
		tag = fmt.Sprintf("#%d", d.ID)
	}
	return fmt.Sprintf("%s@%dx%d@%.2f", tag, d.Bounds.Width, d.Bounds.Height, d.ScaleFactor)
}

// displayAt 把窗口矩形落到具体的显示器上。任何 panic（例如测试环境里没有
// 应用实例）都吃掉，返回空 Display —— 调用方按「不知道在哪块屏」处理。
func displayAt(r mygo.Rectangle) (d mygo.Display) {
	defer func() {
		if recover() != nil {
			d = mygo.Display{}
		}
	}()
	if r.Width <= 0 {
		r.Width = 1
	}
	if r.Height <= 0 {
		r.Height = 1
	}
	return mygo.Screen.DisplayMatching(r)
}

// displayUnderCursor 是启动时的猜测：还没建窗，只能按鼠标位置判断用户现在
// 在哪块屏上，多半就是他接下来要用的那块。
func displayUnderCursor() (d mygo.Display) {
	defer func() {
		if recover() != nil {
			d = mygo.Display{}
		}
	}()
	return mygo.Screen.DisplayNearestPoint(mygo.Screen.CursorScreenPoint())
}

func loadWinStore() winStore {
	st := winStore{Version: winStoreVersion, Displays: map[string]winState{}}
	b, err := os.ReadFile(winStatePath())
	if err != nil || len(b) > 16384 {
		return st
	}
	// 先看 version 字段：旧格式是平铺的 x/y/w/h，没有 version，两头都要能读。
	var probe struct {
		Version int `json:"version"`
	}
	_ = json.Unmarshal(b, &probe)
	if probe.Version == 0 {
		var legacy winState
		if json.Unmarshal(b, &legacy) == nil {
			st.Last = &legacy
		}
		st.Displays = map[string]winState{}
		return st
	}
	if err := json.Unmarshal(b, &st); err != nil {
		return winStore{Version: winStoreVersion, Displays: map[string]winState{}}
	}
	if st.Displays == nil {
		st.Displays = map[string]winState{}
	}
	return st
}

func saveWinStore(st winStore) {
	st.Version = winStoreVersion
	if st.Displays == nil {
		st.Displays = map[string]winState{}
	}
	b, err := json.Marshal(st)
	if err != nil {
		return
	}
	_ = os.MkdirAll(dataDir(), 0o755)
	p := winStatePath()
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		os.Remove(tmp)
		return
	}
	// Windows 上 Rename 不能覆盖已存在文件，先删后改
	os.Remove(p)
	if err := os.Rename(tmp, p); err != nil {
		os.Remove(tmp)
	}
}

// saneWinState 把明显不像话的值丢掉：尺寸低于最小窗口就没意义；坐标如果
// 完全落在显示器之外（拔了外接屏），保留尺寸但把位置挪回屏内。
func saneWinState(s winState, d mygo.Display) (winState, bool) {
	if s.W < 460 || s.H < 560 || s.W > 10000 || s.H > 10000 {
		return winState{}, false
	}
	if d.Bounds.Width > 0 && d.Bounds.Height > 0 {
		b := d.Bounds
		// 窗口和显示器几乎没有交集：当成「上次在别的屏」，居中开
		if s.X+s.W <= b.X+8 || s.X >= b.X+b.Width-8 || s.Y+s.H <= b.Y+8 || s.Y >= b.Y+b.Height-8 {
			s.X = b.X + (b.Width-s.W)/2
			s.Y = b.Y + (b.Height-s.H)/2
			return s, true
		}
		// 拖出去一半的窗口也夹回来，留 200px 抓得住
		if s.X+s.W > b.X+b.Width {
			s.X = b.X + b.Width - s.W
		}
		if s.Y+s.H > b.Y+b.Height {
			s.Y = b.Y + b.Height - s.H
		}
		return s, true
	}
	// 没有显示器信息时沿用旧的可信区间判断
	if s.X < -2000 || s.Y < -2000 || s.X > 20000 || s.Y > 20000 {
		return winState{}, false
	}
	return s, true
}

// loadWinState 读上次的窗口状态：先找当前鼠标所在那块的记录，没有就用最近
// 一次保存的状态（并夹回屏内）。都没有就当没存过。
func loadWinState() (winState, bool) {
	st := loadWinStore()
	d := displayUnderCursor()
	if key := displayKey(d); key != "" {
		if s, ok := st.Displays[key]; ok {
			if v, good := saneWinState(s, d); good {
				return v, true
			}
		}
	}
	if st.Last != nil {
		if v, good := saneWinState(*st.Last, d); good {
			return v, true
		}
	}
	return winState{}, false
}

// saveWinState 记下当前窗口状态。最大化时只记 Max：那次量出来的宽高是
// 铺满屏幕的，存了下次还原就没法回到原来的小窗。
func saveWinState(w *mygo.Window, maxed bool) {
	if w == nil {
		return
	}
	st := loadWinStore()
	d := displayAt(w.Bounds())
	key := displayKey(d)

	next := winState{Max: maxed}
	if !maxed {
		next.W, next.H = w.Size()
		next.X, next.Y = w.Position()
		if next.W < 460 || next.H < 560 {
			return // 迷你模式下量出来的尺寸不能存，否则下次开机是个小条
		}
	} else {
		// 保留这块屏上次的普通尺寸，只翻 Max 标记
		prev := winState{}
		if key != "" {
			if old, ok := st.Displays[key]; ok {
				prev = old
			} else if st.Last != nil {
				prev = *st.Last
			}
		} else if st.Last != nil {
			prev = *st.Last
		}
		next.X, next.Y, next.W, next.H = prev.X, prev.Y, prev.W, prev.H
		if next.W < 460 || next.H < 560 {
			return // 没攒下可还原的尺寸，就别写一条全是 0 的记录
		}
	}
	if key != "" {
		st.Displays[key] = next
	}
	st.Last = &next
	saveWinStore(st)
}

// ---- 给 main 包用的导出包装（main 只做窗口装配，不碰内部结构） ----

// WinState 是一次记下来的窗口状态。
type WinState = winState

// LoadWinState 读上次的窗口状态，第二个返回值表示有没有存过。
func LoadWinState() (WinState, bool) { return loadWinState() }

// SaveWinState 记下当前窗口状态；maxed 表示现在是最大化。
func SaveWinState(w *mygo.Window, maxed bool) { saveWinState(w, maxed) }
