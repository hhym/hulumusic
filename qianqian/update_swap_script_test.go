package qianqian

// 换壳脚本的生成与编码（纯字符串处理，任何平台都能跑）。
// 真机那条链路在 Windows 上靠真机探针验，这里守三件最容易回归的事：
// 脚本内容别丢步骤、GBK 编码别把中文丢掉、编不出来的字符要报错而不是静默替换。

import (
	"strings"
	"testing"
)

// 脚本必须包含"等 → 重试覆盖 → 落日志 → 起新版"四件事。
func TestUpdateSwapScriptContent(t *testing.T) {
	s := updateSwapScript(`C:\x\葫芦音乐.exe`, `C:\x\葫芦音乐.exe.new`, `C:\x\葫芦音乐.exe.update.log`)
	for _, want := range []string{
		"ping -n 4 127.0.0.1 >nul",
		`move /y "C:\x\葫芦音乐.exe.new" "C:\x\葫芦音乐.exe"`,
		"goto retry",
		"if !n! geq 10 goto failed",
		`start "" "C:\x\葫芦音乐.exe"`,
		`del "%~f0"`,
		`>>"%LOG%" echo`,
	} {
		if !strings.Contains(s, want) {
			t.Errorf("脚本里缺少：%s", want)
		}
	}
	// chcp 在无控制台的 DETACHED_PROCESS 下无效，就是 3.3.92 的坑，不能再回来
	if strings.Contains(s, "chcp") {
		t.Error("不该再依赖 chcp")
	}
	if strings.Index(s, `set "LOG=`) > strings.Index(s, `>>"%LOG%"`) {
		t.Error("LOG 必须在写日志之前赋值")
	}
}

// GBK 落盘后，中文路径必须原样读得回来（cmd.exe 就是按 GBK 读批处理的）。
func TestEncodeSwapScriptGBK(t *testing.T) {
	s := updateSwapScript(`C:\hulu\葫芦音乐-3.3.93-win64.exe`, `C:\hulu\葫芦音乐-3.3.93-win64.exe.new`, `C:\hulu\a.log`)
	b, err := encodeSwapScript(s)
	if err != nil {
		t.Fatalf("编不出来：%v", err)
	}
	if !strings.Contains(string(b), "\xba\xf9\xc2\xab\xd2\xf4\xc0\xd6") {
		t.Errorf("GBK 里找不到“葫芦音乐”的正确字节")
	}
	if !strings.Contains(string(b), "move /y ") {
		t.Errorf("ASCII 部分被改坏了")
	}
}

// 生僻字/emoji 这类 GBK 表示不了的路径：必须报错，不能替换成 ? 再拿去 move。
func TestEncodeSwapScriptRejectsUnsupported(t *testing.T) {
	s := updateSwapScript(`C:\x\🎵音乐.exe`, `C:\x\🎵音乐.exe.new`, `C:\x\a.log`)
	if _, err := encodeSwapScript(s); err == nil {
		t.Fatal("emoji 路径应当编码失败")
	}
}
