//go:build !windows

package qianqian

import "fmt"

// swapAndRestart 只在 Windows 上实现。其它平台（CI 跑 Linux 测试）留个明确报错，
// 免得测试用例里调用时拿到一个看不懂的 nil。
func swapAndRestart(exe, newPath string) error {
	return fmt.Errorf("自动安装仅在 Windows 上提供")
}
