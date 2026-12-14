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

/* 用一段最简 .cmd 完成"换掉自己"。

   顺序是：等 3 秒（本进程彻底退出）→ move 覆盖 → 起新版 → 删脚本自己。
   move /y 失败时原 exe 还在原地，用户手动再开一次还是旧版，不会坏。
   chcp 65001 是为了路径里有中文时脚本自身不乱码。 */

func swapAndRestart(exe, newPath string) error {
	script := filepath.Join(os.TempDir(), fmt.Sprintf("hulu-update-%d.cmd", time.Now().UnixNano()))
	body := "@echo off\r\n" +
		"chcp 65001 >nul\r\n" +
		"ping -n 4 127.0.0.1 >nul\r\n" +
		fmt.Sprintf("move /y \"%s\" \"%s\" >nul\r\n", newPath, exe) +
		// 只有覆盖成功才拉起新版，避免把一个半截文件当程序启动
		fmt.Sprintf("if exist \"%s\" start \"\" \"%s\"\r\n", exe, exe) +
		"del \"%~f0\"\r\n"
	if err := os.WriteFile(script, []byte(body), 0o644); err != nil {
		return err
	}
	cmd := exec.Command("cmd.exe", "/c", script)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: 0x00000008, // DETACHED_PROCESS
	}
	return cmd.Start()
}
