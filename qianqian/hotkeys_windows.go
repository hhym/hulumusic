//go:build windows

package qianqian

import (
	"fmt"
	"sync"
	"syscall"
	"time"
)

/* 全局媒体键。

   WebView2 里的 navigator.mediaSession 只在窗口活着、且系统把这个进程当
   当前媒体会话时才收到硬件键；缩到迷你窗、或者被别的播放器抢了会话之后，
   键盘上的 ⏯ / ⏮ / ⏭ 就没反应了。这里用 GetAsyncKeyState 轮询这四个键的
   物理状态，按下沿推一次给前端，跟窗口焦点无关。

   为什么不用 RegisterHotKey：它要一个消息循环接收 WM_HOTKEY，而主窗口的
   消息循环在 mygo 里面，掺不进去；轮询 90ms 一次、四个键，代价可以忽略。 */

var (
	hkUser32           = syscall.NewLazyDLL("user32.dll")
	hkGetAsyncKeyState = hkUser32.NewProc("GetAsyncKeyState")
)

// 媒体键虚拟码
var hkKeys = []struct {
	vk   uintptr
	name string
}{
	{0xB3, "playpause"}, // VK_MEDIA_PLAY_PAUSE
	{0xB1, "prev"},      // VK_MEDIA_PREV_TRACK
	{0xB0, "next"},      // VK_MEDIA_NEXT_TRACK
	{0xB2, "stop"},      // VK_MEDIA_STOP
}

const hkTick = 90 * time.Millisecond

var hkOnce sync.Once

func hkDown(vk uintptr) bool {
	r, _, _ := hkGetAsyncKeyState.Call(vk)
	// 返回值的最高位是「当前按下」，低 15 位是「上次查询后按过」
	return int16(r) < 0
}

// startHotkeys 起一个常驻轮询协程。进程退出即结束，不需要显式停。
func (a *App) startHotkeys() {
	hkOnce.Do(func() {
		go func() {
			prev := make([]bool, len(hkKeys))
			for {
				time.Sleep(hkTick)
				for i := range hkKeys {
					down := hkDown(hkKeys[i].vk)
					// 只在按下那一刻触发，长按不会连发
					if down && !prev[i] {
						a.emitHotkey(hkKeys[i].name)
					}
					prev[i] = down
				}
			}
		}()
	})
}

// emitHotkey 把按键名推给主窗口页面，前端在 window.__hk 里接。
func (a *App) emitHotkey(name string) {
	a.mu.Lock()
	w := a.win
	a.mu.Unlock()
	if w == nil {
		return
	}
	p := w.Page()
	if p == nil {
		return
	}
	if _, err := p.Eval(fmt.Sprintf("window.__hk && window.__hk(%q)", name)); err != nil {
		return
	}
	BootLine("媒体键 " + name)
}
