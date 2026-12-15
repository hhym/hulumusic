//go:build windows

package qianqian

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
)

/* 用一段 .cmd 完成"换掉自己"。

   顺序：等 3 秒（本进程彻底退出）→ move 覆盖（最多重试十次）→ 起新版 → 删脚本自己。
   脚本按 GBK 落盘（见 update_swap_script.go），所以路径里有中文也不会乱码，
   不再靠 chcp——3.3.92 就是栽在"无控制台时 chcp 无效"上。

   覆盖几次都不成功就保持原样，最坏结果只是"没更新成"，不会把程序弄坏；
   全过程写在 <exe>.update.log，用户发日志过来就能定位。 */

func swapAndRestart(exe, newPath string) error {
	logPath := exe + ".update.log"
	body, err := encodeSwapScript(updateSwapScript(exe, newPath, logPath))
	if err != nil {
		return fmt.Errorf("脚本里有 GBK 编不出来的字符：%w", err)
	}
	script := filepath.Join(os.TempDir(), fmt.Sprintf("hulu-update-%d.cmd", time.Now().UnixNano()))
	if err := os.WriteFile(script, body, 0o644); err != nil {
		return err
	}
	cmd := exec.Command("cmd.exe", "/c", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: 0x00000008, // DETACHED_PROCESS：不跟着本进程一起死
	}
	return cmd.Start()
}
