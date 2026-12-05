package qianqian

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

/* MyGo Music 插件支持。

   MyGo 的插件是一个目录：plugin.json（清单）+ index.js（ESM 导出）+ locales 等附属文件。
   index.js 里用 `export async function search({query, kind, offset}) {…}` 这种写法，
   网络请求直接用全局 fetch，持久化用全局 host.storage —— 所以真正执行仍然在前端，
   后端只负责：把目录原样落盘、按需把文件读给前端、给 host.storage 提供落盘能力。

   这个文件只管「清单与路径」；安装、storage、扫描、版本比较分别在
   plugin_mygo_install.go / plugin_mygo_storage.go / plugin_mygo_scan.go / plugin_mygo_version.go。 */

// PluginManifest 是 plugin.json 的内容，只取桌面版用得上的字段。
type PluginManifest struct {
	ID            string           `json:"id"`
	Name          string           `json:"name"`
	Version       string           `json:"version"`
	MinAppVersion string           `json:"minAppVersion"`
	Main          string           `json:"main"`
	Author        string           `json:"author"`
	Description   string           `json:"description"`
	Homepage      string           `json:"homepage"`
	Playback      string           `json:"playback"`
	Icon          string           `json:"icon"`
	Permissions   PermSpec         `json:"permissions"`
	Navigation    []map[string]any `json:"navigation"`
	Settings      []map[string]any `json:"settings"`
}

// PermSpec 兼容 plugin.json 里 permissions 的两种写法：
//
//	"process": true            → 全部可执行程序（上游 MyGo 的写法）
//	"process": ["ffmpeg"]      → 白名单
//
// 以前这里声明成 map[string][]string，遇到 true 会让整个 manifest 解析失败，
// 插件直接变成「不兼容」——测出来的样子就是插件列表里少了一行。
type PermSpec map[string]json.RawMessage

// List 取某个权限项展开成字符串列表；true 归一成 ["*"]。
func (ps PermSpec) List(key string) []string {
	raw, ok := ps[key]
	if !ok || len(raw) == 0 {
		return nil
	}
	var arr []string
	if err := json.Unmarshal(raw, &arr); err == nil {
		out := make([]string, 0, len(arr))
		for _, v := range arr {
			if v = strings.TrimSpace(v); v != "" {
				out = append(out, v)
			}
		}
		return out
	}
	var b bool
	if err := json.Unmarshal(raw, &b); err == nil && b {
		return []string{"*"}
	}
	return nil
}

func pluginDir(id string) string { return filepath.Join(pluginsDir(), id) }

// safePluginID 校验来自前端的插件 id：只允许一层普通目录名，挡住 ../ 与绝对路径。
func safePluginID(id string) bool {
	id = strings.TrimSpace(id)
	if id == "" || id == "." || id == ".." {
		return false
	}
	if strings.ContainsAny(id, "/\\") || strings.Contains(id, "..") {
		return false
	}
	if filepath.IsAbs(id) || filepath.VolumeName(id) != "" {
		return false
	}
	return true
}

// mygoManifest 读取目录型插件的清单；不是目录型插件就返回 nil。
func mygoManifest(id string) *PluginManifest {
	b, err := os.ReadFile(filepath.Join(pluginDir(id), "plugin.json"))
	if err != nil {
		return nil
	}
	var m PluginManifest
	if err := json.Unmarshal(b, &m); err != nil {
		return nil
	}
	if m.Main == "" {
		m.Main = "index.js"
	}
	return &m
}

// pluginEntryFile 返回插件主文件路径（目录型返回 index.js 一类，单文件型返回 <id>.js）。
func pluginEntryFile(id string) (string, bool) {
	if m := mygoManifest(id); m != nil {
		p := filepath.Join(pluginDir(id), filepath.FromSlash(m.Main))
		if _, err := os.Stat(p); err == nil {
			return p, true
		}
		p = filepath.Join(pluginDir(id), "index.js")
		if _, err := os.Stat(p); err == nil {
			return p, true
		}
		return "", false
	}
	p := filepath.Join(pluginsDir(), id+".js")
	if _, err := os.Stat(p); err == nil {
		return p, true
	}
	return "", false
}

// pluginKind 报给前端：mygo（目录型）/ musicfree（单文件）。
func pluginKind(id string) string {
	if mygoManifest(id) != nil {
		return "mygo"
	}
	return "musicfree"
}

// PluginDir 把插件的安装目录告诉前端：插件的 host.dir 就是它，
// 插件自带的程序（如 bin/win32-amd64/ffmpeg.exe）靠这个路径拼出来。
func (a *App) PluginDir(id string) string {
	if mygoManifest(id) == nil {
		return pluginsDir()
	}
	return pluginDir(id)
}

// PluginFile 读插件目录里的任意文件，供前端解析 index.js 里的相对 import。
func (a *App) PluginFile(id, rel string) (string, string) {
	if !safePluginID(id) {
		return "", "插件 id 不合法"
	}
	rel = strings.TrimPrefix(strings.ReplaceAll(rel, "\\", "/"), "./")
	if rel == "" || strings.Contains(rel, "..") {
		return "", "路径不合法"
	}
	base := pluginDir(id)
	if mygoManifest(id) == nil {
		base = pluginsDir()
		rel = id + ".js"
	}
	p := filepath.Join(base, filepath.FromSlash(rel))
	clean := filepath.Clean(p)
	if !strings.HasPrefix(clean, filepath.Clean(base)+string(os.PathSeparator)) && clean != filepath.Clean(p) {
		return "", "路径不合法"
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return "", "读不到文件：" + err.Error()
	}
	return string(b), ""
}

func navigationJSON(m *PluginManifest) string {
	if len(m.Navigation) == 0 {
		return ""
	}
	b, _ := json.Marshal(m.Navigation)
	return string(b)
}
