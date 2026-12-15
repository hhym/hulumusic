//go:build windows

package qianqian

import (
	"os/exec"
	"syscall"
)

/* 用一段 PowerShell 完成"换掉自己"。

   顺序：等 3 秒（本进程彻底退出）→ 覆盖 → 起新版。
   脚本通过 -EncodedCommand 传入（见 update_swap_script.go）：参数全是 ASCII，
   路径在脚本内部按 UTF-16 还原，不再受代码页影响——3.3.92 的 .cmd + chcp
   在无控制台的 DETACHED_PROCESS 下就是栽在这上面。

   覆盖失败会重试十次并把每次失败写进 <exe>.update.log；全失败就保持原样，
   最坏结果只是"没更新成"，不会把程序弄坏。 */

func swapAndRestart(exe, newPath string) error {
	logPath := exe + ".update.log"
	script := updateSwapScript(exe, newPath, logPath)
	cmd := exec.Command("powershell.exe",
		"-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden",
		"-EncodedCommand", encodePowerShell(script))
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: 0x00000008, // DETACHED_PROCESS：不跟着本进程一起死
	}
	return cmd.Start()
}
