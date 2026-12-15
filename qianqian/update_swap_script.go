package qianqian

/* 换壳脚本的生成与编码（不涉及进程操作，任何平台都能编、都能测）。

   3.3.92 用的是 .cmd + chcp 65001，真机上换壳没成：脚本被拉起来时是
   DETACHED_PROCESS，没有控制台，chcp 改不动代码页，于是路径里的中文
   按 ANSI（936）读成了乱码，move 找不到文件，静默失败，脚本自己倒是
   删干净了——现场什么都没留下。

   3.3.93 改成把整段 PowerShell 用 -EncodedCommand（UTF-16LE + base64）
   传进去：参数是纯 ASCII，路径按 UTF-16 解码，跟代码页彻底无关。 */

import (
	"encoding/base64"
	"strings"
	"unicode/utf16"
)

// psQuote 把一段文本变成 PowerShell 单引号字面量。单引号内的单引号要写两遍。
func psQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

// updateSwapScript 拼接换壳脚本。exe 是当前程序，newPath 是新版文件，
// logPath 是给用户和排查看的过程记录。
func updateSwapScript(exe, newPath, logPath string) string {
	var b strings.Builder
	b.WriteString("$ErrorActionPreference = 'Stop'\n")
	b.WriteString("$log = " + psQuote(logPath) + "\n")
	b.WriteString("$exe = " + psQuote(exe) + "\n")
	b.WriteString("$new = " + psQuote(newPath) + "\n")
	// 日志写不进去也不能让脚本挂掉，所以每一步都自己兜住异常
	b.WriteString("function Note($m) { try { Add-Content -LiteralPath $log -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $m) -Encoding utf8 } catch {} }\n")
	b.WriteString("Note '脚本启动，等旧进程退出'\n")
	b.WriteString("Start-Sleep -Seconds 3\n")
	// 旧进程偶尔要两三秒才彻底卸载映像，move 会撞"正在使用"，重试几次再放弃
	b.WriteString("$ok = $false\n")
	b.WriteString("for ($i = 1; $i -le 10; $i++) {\n")
	b.WriteString("  try { Move-Item -LiteralPath $new -Destination $exe -Force; $ok = $true; Note ('第 ' + $i + ' 次覆盖成功'); break }\n")
	b.WriteString("  catch { Note ('第 ' + $i + ' 次覆盖失败：' + $_.Exception.Message); Start-Sleep -Milliseconds 700 }\n")
	b.WriteString("}\n")
	b.WriteString("if (-not $ok) { Note '覆盖最终失败，原程序保持不动'; exit 1 }\n")
	b.WriteString("try { Start-Process -FilePath $exe; Note '已启动新版' } catch { Note ('启动新版失败：' + $_.Exception.Message) }\n")
	return b.String()
}

// encodePowerShell 把脚本编成 powershell.exe -EncodedCommand 要的 base64(UTF-16LE)。
func encodePowerShell(script string) string {
	u := utf16.Encode([]rune(script))
	buf := make([]byte, 0, len(u)*2)
	for _, r := range u {
		buf = append(buf, byte(r), byte(r>>8))
	}
	return base64.StdEncoding.EncodeToString(buf)
}
