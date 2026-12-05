//go:build windows

package qianqian

import (
	"os/exec"
	"syscall"
)

// explorerSelect 用 explorer 的 /select 选中文件。
// 命令行必须手写：路径带空格时 exec.Command("explorer", "/select,"+p) 会把
// 整个参数再套一层引号，explorer 认不出来就退化成打开「文档」目录
// （beta141 真机就是这个表现）。CmdLine 只允许在 Windows 构建里用，
// 所以单独放这个文件。
func explorerSelect(p string) *exec.Cmd {
	c := exec.Command("explorer.exe")
	c.SysProcAttr = &syscall.SysProcAttr{CmdLine: `explorer.exe /select,"` + p + `"`}
	return c
}
