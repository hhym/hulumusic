package qianqian

/* 换壳脚本的生成与编码（不涉及进程操作，任何平台都能编、都能测）。

   3.3.92 用 .cmd + chcp 65001 换壳，真机上没成：脚本被 DETACHED_PROCESS 拉起来时
   根本没有控制台，chcp 改不动代码页，于是脚本里的中文路径按 936 读成乱码，
   move 报"找不到文件"，脚本自己删干净、现场什么都没留下。

   3.3.93 试过 PowerShell -EncodedCommand，真机验证发现进程压根没起来
   （GUI 子系统的父进程 + DETACHED 下 powershell.exe 活不下来），于是回到被真机
   验证过能启动的 cmd.exe，改从根上解决编码：整份脚本按系统 ANSI 代码页
   （简体中文 = GBK）落盘，一次 chcp 都不用。GBK 编不出来的字符（生僻字、emoji
   路径）直接报错——宁可不换，也不冒着乱码覆盖错文件。 */

import (
	"strings"

	"golang.org/x/text/encoding/simplifiedchinese"
)

// updateSwapScript 生成换壳用的 .cmd 文本。
// 每一步都往 logPath 追加一行，换壳失败时能直接看出卡在哪一步。
func updateSwapScript(exe, newPath, logPath string) string {
	q := func(p string) string { return `"` + p + `"` }
	var b strings.Builder
	b.WriteString("@echo off\r\n")
	b.WriteString("setlocal enabledelayedexpansion\r\n")
	b.WriteString(`set "LOG=` + logPath + `"` + "\r\n")
	b.WriteString(`>>"%LOG%" echo [%date% %time%] 脚本启动，等待旧进程退出` + "\r\n")
	// ping 当 sleep 用，比 timeout 稳（timeout 需要控制台输入句柄）
	b.WriteString("ping -n 4 127.0.0.1 >nul\r\n")
	b.WriteString("set /a n=0\r\n")
	b.WriteString(":retry\r\n")
	b.WriteString("move /y " + q(newPath) + " " + q(exe) + " >nul 2>&1\r\n")
	// .new 没了就说明移过去了；还在就再等一会儿重试
	b.WriteString("if not exist " + q(newPath) + " goto moved\r\n")
	b.WriteString("set /a n+=1\r\n")
	b.WriteString(`>>"%LOG%" echo [%date% %time%] 第 !n! 次覆盖失败` + "\r\n")
	b.WriteString("if !n! geq 10 goto failed\r\n")
	b.WriteString("ping -n 2 127.0.0.1 >nul\r\n")
	b.WriteString("goto retry\r\n")
	b.WriteString(":moved\r\n")
	b.WriteString(`>>"%LOG%" echo [%date% %time%] 覆盖成功` + "\r\n")
	b.WriteString(`start "" ` + q(exe) + "\r\n")
	b.WriteString(`>>"%LOG%" echo [%date% %time%] 已启动新版` + "\r\n")
	b.WriteString("goto done\r\n")
	b.WriteString(":failed\r\n")
	b.WriteString(`>>"%LOG%" echo [%date% %time%] 覆盖十次都失败，原程序保持不动` + "\r\n")
	b.WriteString(":done\r\n")
	b.WriteString(`del "%~f0"` + "\r\n")
	return b.String()
}

// encodeSwapScript 把脚本按系统 ANSI 代码页编码。简体中文环境下就是 GBK，
// cmd.exe 读批处理用的正是这个代码页，所以不需要 chcp。
func encodeSwapScript(script string) ([]byte, error) {
	return simplifiedchinese.GBK.NewEncoder().Bytes([]byte(script))
}
