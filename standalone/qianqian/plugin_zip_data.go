package qianqian

/* 页面里选出来的 zip。

   Windows 上的「选 zip」原来是走 mygo.Dialog（COM 的文件对话框），WebView2
   拖进来的文件也没有磁盘路径。这两条在用户那边都不可靠，于是改成：页面用
   <input type=file> / HTML5 drop 拿到 File，读成 base64 交给这里解包。
   走的是和 installPluginZip 完全一样的逻辑，只是不再依赖任何原生对话框。 */

import (
	"bytes"
	"encoding/base64"
	"strings"
)

// InstallPluginZipData 装一个前端读上来的 zip（base64，data URL 也认）。
func (a *App) InstallPluginZipData(b64 string) PickResult {
	s := strings.TrimSpace(b64)
	if i := strings.Index(s, "base64,"); i >= 0 && strings.HasPrefix(s, "data:") {
		s = s[i+len("base64,"):]
	}
	s = strings.NewReplacer("\n", "", "\r", "", " ", "").Replace(s)
	if s == "" {
		return PickResult{Plugins: a.scanPlugins(), Err: "没读到文件内容"}
	}
	var data []byte
	var err error
	for _, enc := range []*base64.Encoding{
		base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding,
	} {
		if data, err = enc.DecodeString(s); err == nil {
			break
		}
	}
	if err != nil {
		return PickResult{Plugins: a.scanPlugins(), Err: "这个文件读不出 zip 内容（base64 解不开）"}
	}
	if len(data) > 120<<20 {
		return PickResult{Plugins: a.scanPlugins(), Err: "插件包太大了（超过 120 MB）"}
	}
	if !bytes.HasPrefix(data, []byte("PK\x03\x04")) && !bytes.HasPrefix(data, []byte("PK\x05\x06")) {
		return PickResult{Plugins: a.scanPlugins(), Err: "这不是 zip（MyGo 插件要打成含 plugin.json 的压缩包）"}
	}
	id, e := a.installPluginZip(data)
	if e != nil {
		return PickResult{Plugins: a.scanPlugins(), Err: e.Error()}
	}
	return PickResult{Plugins: a.scanPlugins(), InstalledID: id}
}

// ── 绑定层 ──────────────────────────────────────────────────────────────

func (x API) InstallPluginZipData(b64 any) PickResult {
	return x.App.InstallPluginZipData(asStr(b64))
}
