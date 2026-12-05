//go:build windows

package qianqian

import (
	"os/exec"
	"syscall"
)

// hideWindow 让子进程不弹控制台窗口。
//
// 千千静听是 -H windowsgui 的图形程序，自己没控制台。这时启动一个控制台
// 程序（ffmpeg、node、electron，甚至某些插件自带的 helper）Windows 会给它
// 新分配一个黑框，用户看到的就是「点一下设置，蹦出个黑窗口」。带上
// HideWindow + CREATE_NO_WINDOW 之后子进程在后台跑，只在管道里出结果。
func hideWindow(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
	cmd.SysProcAttr.CreationFlags |= 0x08000000 // CREATE_NO_WINDOW
}
