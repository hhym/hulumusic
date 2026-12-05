package qianqian

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
)

// 旧格式（平铺 x/y/w/h、没有 version）要能读进来，不能因为升级就丢用户尺寸。
func TestWinStoreLegacy(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	old := `{"x":300,"y":140,"w":1280,"h":820,"max":false}`
	if err := os.WriteFile(winStatePath(), []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	st := loadWinStore()
	if st.Last == nil || st.Last.W != 1280 || st.Last.X != 300 {
		t.Fatalf("旧格式没读进来：%+v", st.Last)
	}
}

// 每块屏一套记录：写进 map 再读回来，key 与内容都不能丢。
func TestWinStorePerDisplay(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	st := loadWinStore()
	st.Displays["主屏@1920x1080@1.00"] = winState{X: 100, Y: 80, W: 1200, H: 760}
	st.Displays["外接@3840x2160@1.50"] = winState{X: 2600, Y: 200, W: 1800, H: 1000}
	last := st.Displays["外接@3840x2160@1.50"]
	st.Last = &last
	saveWinStore(st)

	got := loadWinStore()
	if len(got.Displays) != 2 {
		t.Fatalf("应有 2 块屏的记录，实际 %d", len(got.Displays))
	}
	if got.Displays["外接@3840x2160@1.50"].W != 1800 {
		t.Fatalf("外接屏尺寸不对：%+v", got.Displays["外接@3840x2160@1.50"])
	}
	if got.Last == nil || got.Last.X != 2600 {
		t.Fatalf("last 没记下来：%+v", got.Last)
	}
}

// 记在别的屏上的坐标，在已拔掉那块屏之后要夹回当前屏内，而不是开在看不见的地方。
func TestSaneWinStateClampsToDisplay(t *testing.T) {
	d := mygo.Display{Bounds: mygo.Rectangle{X: 0, Y: 0, Width: 1920, Height: 1040}, ScaleFactor: 1}
	// 完全在屏幕右边外面
	s, ok := saneWinState(winState{X: 3800, Y: 200, W: 800, H: 600}, d)
	if !ok {
		t.Fatal("尺寸合法就应该接受")
	}
	if s.X+s.W > 1920 || s.Y+s.H > 1040 {
		t.Fatalf("没夹回屏内：%+v", s)
	}
	// 拖出去一半
	s2, _ := saneWinState(winState{X: 1700, Y: 900, W: 800, H: 600}, d)
	if s2.X+s2.W > 1920 || s2.Y+s2.H > 1040 {
		t.Fatalf("部分出屏没夹回：%+v", s2)
	}
	// 尺寸小于最小窗口直接丢弃
	if _, ok := saneWinState(winState{X: 10, Y: 10, W: 300, H: 120}, d); ok {
		t.Fatal("迷你卡的尺寸不该被当成主窗口状态")
	}
}

// 拿不到显示器信息时（无头环境）不能 panic，也要能给出结论。
func TestWinStateWithoutDisplay(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	s, ok := saneWinState(winState{X: 120, Y: 90, W: 1100, H: 700}, mygo.Display{})
	if !ok || s.W != 1100 {
		t.Fatalf("没显示器信息时该原样接受，实际 ok=%v %+v", ok, s)
	}
	if !samePath(filepath.Clean(winStatePath()), filepath.Join(dataDir(), "window.json")) {
		t.Fatal("window.json 路径不对")
	}
}
