package qianqian

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

/* 扫描已安装的目录型插件，并读它的中文语言包、从入口源码探测可用入口。 */

// scanMyGoPlugins 列出所有目录型插件。
func scanMyGoPlugins(state map[string]bool) []Plugin {
	dir := pluginsDir()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []Plugin{}
	}
	out := make([]Plugin, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		id := e.Name()
		m := mygoManifest(id)
		if m == nil {
			continue
		}
		var size int64
		filepath.Walk(pluginDir(id), func(p string, info os.FileInfo, err error) error {
			if err == nil && !info.IsDir() {
				size += info.Size()
			}
			return nil
		})
		name := m.Name
		if name == "" {
			name = id
		}
		ver := m.Version
		if ver == "" {
		}
		desc := m.Description
		if desc == "" {
			desc = "MyGo 插件"
		}
		fi, _ := e.Info()
		installed := ""
		if fi != nil {
			installed = fi.ModTime().Format("2006-01-02 15:04")
		}
		out = append(out, Plugin{
			ID:          id,
			Name:        name,
			Version:     ver,
			Author:      m.Author,
			Homepage:    m.Homepage,
			Description: desc,
			Enabled:     state[id],
			Compatible:  true,
			Size:        size,
			InstalledAt: installed,
			File:        m.Main,
			Kind:        "mygo",
			Navigation:  navigationJSON(m),
			Actions:     actionList(m, id),
			MinVersion:  m.MinAppVersion,
			PermNet:     m.Permissions.List("network"),
			PermProc:    m.Permissions.List("process"),
			Locale:      pluginLocale(id),
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// pluginLocale 读插件自带的中文语言包。按文件名挑：zh-CN / zh-Hans 优先，
// 其次是 zh / zh_CN / zh-Hant 这些变体；只收短条目，别让某个插件把整本
// 翻译塞进 IPC 里。
func pluginLocale(id string) map[string]string {
	dir := filepath.Join(pluginDir(id), "locales")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var best string
	pri := func(name string) int {
		n := strings.ToLower(strings.TrimSuffix(name, ".json"))
		switch n {
		case "zh-cn", "zh_cn", "zh-hans", "zh-hans-cn", "zh":
			return 1
		case "zh-tw", "zh-hk", "zh-hant":
			return 2
		}
		return 0
	}
	rank := 3
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".json") {
			continue
		}
		if r := pri(e.Name()); r > 0 && r < rank {
			best, rank = filepath.Join(dir, e.Name()), r
		}
	}
	if best == "" {
		return nil
	}
	b, err := os.ReadFile(best)
	if err != nil || len(b) > 512*1024 {
		return nil
	}
	var raw map[string]string
	if json.Unmarshal(b, &raw) != nil {
		return nil
	}
	out := make(map[string]string, len(raw))
	for k, v := range raw {
		if k == "" || v == "" || len(k) > 300 || len(v) > 2000 {
			continue
		}
		out[k] = v
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// actionList 把插件支持的入口列出来，界面上按这个决定给不给搜/播放/登录。
//
// plugin.json 只声明了 playback 和 navigation，像 signIn / account 这类
// 是插件直接导出的函数，manifest 里根本不提。所以这里读一遍入口文件，
// 看看实际导出名，否则「扫码登录」按钮永远不出现。
func actionList(m *PluginManifest, id string) []string {
	out := []string{}
	if m.Playback != "" {
		out = append(out, "stream")
	}
	if len(m.Navigation) > 0 {
		out = append(out, "nav")
	}

	entry, ok := pluginEntryFile(id)
	if !ok {
		return out
	}
	src, err := os.ReadFile(entry)
	if err != nil {
		return out
	}
	body := string(src)
	for _, a := range detectActions(body) {
		if !actionHas(out, a) {
			out = append(out, a)
		}
	}
	return out
}

// detectActions 从插件源码里找它导出了哪些能力。
//
// 匹配几种常见写法：export function signIn / export const signIn = /
// signIn: async (啊对象字面量) / "signIn" 字符串键。插件名是死的，够用。
func detectActions(body string) []string {
	probes := []struct{ name, action string }{
		{"signIn", "signIn"},
		{"account", "account"},
		{"search", "search"},
		{"stream", "stream"},
		{"lyrics", "lyrics"},
		{"home", "home"},
		{"stations", "stations"},
		{"browse", "browse"},
	}
	out := []string{}
	for _, p := range probes {
		if strings.Contains(body, p.name+"(") ||
			strings.Contains(body, p.name+":") ||
			strings.Contains(body, p.name+" =") ||
			strings.Contains(body, "\""+p.name+"\"") ||
			strings.Contains(body, "'"+p.name+"'") {
			out = append(out, p.action)
		}
	}
	return out
}

func actionHas(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}
