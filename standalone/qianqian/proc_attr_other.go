//go:build !windows

package qianqian

import "os/exec"

// hideWindow 在非 Windows 平台没有「控制台窗口」这回事，空实现。
func hideWindow(cmd *exec.Cmd) {}
