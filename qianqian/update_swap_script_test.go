package qianqian

// 换壳脚本的编码/转义（纯字符串处理，任何平台都能跑）。
// 真机那条链路在 Windows 上靠真机探针验，这里守的是"别把路径写坏"。

import (
	"encoding/base64"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestPSQuote(t *testing.T) {
	cases := map[string]string{
		`C:\a\b.exe`:               `'C:\a\b.exe'`,
		`C:\It's here\x.exe`:       `'C:\It''s here\x.exe'`,
		`C:\葫芦音乐-3.3.92-win64.exe`: `'C:\葫芦音乐-3.3.92-win64.exe'`,
		`C:\$a$(b).exe`:            `'C:\$a$(b).exe'`, // 单引号里 $ 不会再展开
	}
	for in, want := range cases {
		if got := psQuote(in); got != want {
			t.Errorf("psQuote(%q)=%s want %s", in, got, want)
		}
	}
}

// -EncodedCommand 只吃 base64(UTF-16LE)，解回来必须一字不差，
// 中文、单引号、换行都不能丢。
func TestEncodePowerShellRoundTrip(t *testing.T) {
	script := updateSwapScript(`C:\hulu\葫芦音乐-3.3.93-win64.exe`,
		`C:\hulu\葫芦音乐-3.3.93-win64.exe.new`, `C:\hulu\葫芦音乐-3.3.93-win64.exe.update.log`)
	raw, err := base64.StdEncoding.DecodeString(encodePowerShell(script))
	if err != nil {
		t.Fatalf("不是合法 base64：%v", err)
	}
	if len(raw)%2 != 0 {
		t.Fatalf("UTF-16LE 字节数应为偶数，实际 %d", len(raw))
	}
	u := make([]uint16, len(raw)/2)
	for i := range u {
		u[i] = uint16(raw[2*i]) | uint16(raw[2*i+1])<<8
	}
	if got := string(utf16.Decode(u)); got != script {
		t.Fatalf("解码后与原文不一致")
	}
}

// 脚本必须包含"重试覆盖 + 落日志 + 起新版"三件事，缺一就等于换壳会静默失败。
func TestUpdateSwapScriptContent(t *testing.T) {
	s := updateSwapScript(`C:\x\a.exe`, `C:\x\a.exe.new`, `C:\x\a.exe.update.log`)
	for _, want := range []string{
		"Move-Item -LiteralPath $new -Destination $exe -Force",
		"Start-Sleep -Seconds 3",
		"for ($i = 1; $i -le 10; $i++)",
		"Add-Content -LiteralPath $log",
		"Start-Process -FilePath $exe",
	} {
		if !strings.Contains(s, want) {
			t.Errorf("脚本里缺少：%s", want)
		}
	}
	// 不能再用 chcp / .cmd 那套（无控制台时无效）
	if strings.Contains(s, "chcp") {
		t.Error("不该再依赖 chcp")
	}
}
