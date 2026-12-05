package qianqian

import (
	"strings"
	"testing"
)

// 桌面歌词页的地址：主页面地址不能被动，参数得能被 main.tsx 认出来。
func TestDLURL(t *testing.T) {
	got := dlURL("http://127.0.0.1:61687/", 34)
	if !strings.HasPrefix(got, "http://127.0.0.1:61687/?desklrc=1&fs=34") {
		t.Fatalf("地址拼错：%s", got)
	}
	// 越界字号按默认来，别把 300px 的字带进窗口
	if got := dlURL("http://x/", 999); !strings.HasSuffix(got, "&fs=30") {
		t.Fatalf("越界字号应回落默认：%s", got)
	}
}

// 位置记忆：写进去能读回来，这是「拖到哪儿下次还在那儿」的全部逻辑。
func TestDLWinRoundTrip(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	saveDlWin(dlWin{X: 100, Y: 60, W: 620, H: 110, FS: 34})
	got := loadDlWin()
	if got != (dlWin{X: 100, Y: 60, W: 620, H: 110, FS: 34}) {
		t.Fatalf("读回来不一致：%+v", got)
	}
	// 0,0 是「没记过」，交给 mygo 居中，不能被夹成别的值
	if c := clampDlWin(dlWin{}); c.X != 0 || c.Y != 0 {
		t.Fatalf("0,0 不该被夹：%+v", c)
	}
}

// 被最大化过的尺寸不许回灌：1936×1056 这种「整屏」尺寸一旦记下来，
// 下次开歌词窗就是铺满屏幕的一整块，只能删配置才能救回来。
func TestDLWinDropsFullscreenSize(t *testing.T) {
	got := clampDlWin(dlWin{X: 0, Y: 0, W: 1936, H: 1056, FS: 38})
	if got.W != 0 || got.H != 0 {
		t.Fatalf("整屏尺寸应被丢弃：%+v", got)
	}
	if got.FS != 38 {
		t.Fatalf("字号不该被顺手清掉：%+v", got)
	}
	// 正常尺寸原样保留
	if c := clampDlWin(dlWin{W: 620, H: 110}); c.W != 620 || c.H != 110 {
		t.Fatalf("正常尺寸不该动：%+v", c)
	}
}

// 窗口高度必须跟着字号长：字号调到 48 时两行歌词要 164px，还按旧的 110 就切字。
func TestDLHeightFor(t *testing.T) {
	// 一行时会被 dlHMin 夹住，所以只有字号够大（不触底）时才等于一行行高
	// fs=48 的一行已经高过 dlHMin，不会被夹，可以直接验差值
	if got := dlHeightFor(48, 2) - dlHeightFor(48, 1); got != dlLineHeight(48) {
		t.Fatalf("两行比一行高 %d，应等于一行行高 %d", got, dlLineHeight(48))
	}
	for _, fs := range []int{18, 30, 38, 48} {
		h2 := dlHeightFor(fs, 2)
		if h2 < dlHMin || h2 > dlHMax {
			t.Fatalf("fs=%d 两行要 %d，越界 [%d,%d]", fs, h2, dlHMin, dlHMax)
		}
		// 字号很小的时候两行也装得进 dlHMin，此时不比一行高是正常的
		if h2 <= dlHeightFor(fs, 1) && h2 != dlHMin {
			t.Fatalf("fs=%d 两行不比一行高（%d vs %d）", fs, h2, dlHeightFor(fs, 1))
		}
	}
	if dlHeightFor(48, 2) <= dlHeightFor(30, 2) {
		t.Fatal("字号大了高度没变")
	}
}
