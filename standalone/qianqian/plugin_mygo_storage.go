package qianqian

import (
	"encoding/json"
	"os"
	"path"
	"path/filepath"
	"strings"
)

/* host.storage 的落盘：一个插件一份 <id>.json，外加增量补丁写入。 */

func pluginDataDir() string {
	dir := filepath.Join(dataDir(), "plugin-data")
	os.MkdirAll(dir, 0o755)
	return dir
}

func pluginDataPath(id string) string {
	return filepath.Join(pluginDataDir(), sanitizeID(id)+".json")
}

// PluginStorage 读回插件自己的持久化数据（host.storage 的底层）。
func (a *App) PluginStorage(id string) (string, string) {
	b, err := os.ReadFile(pluginDataPath(id))
	if err != nil {
		if os.IsNotExist(err) {
			return "{}", ""
		}
		return "{}", err.Error()
	}
	return string(b), ""
}

// SavePluginStorage 覆盖写入插件数据。
func (a *App) SavePluginStorage(id, data string) string {
	if !json.Valid([]byte(data)) {
		return "数据不是合法 JSON"
	}
	if err := os.WriteFile(pluginDataPath(id), []byte(data), 0o600); err != nil {
		return err.Error()
	}
	return ""
}

// RemovePluginDataDir 清掉插件自己的持久化数据（host.storage 的 removeDataDir）。
func (a *App) RemovePluginDataDir(id, name string) string {
	if !safePluginID(id) {
		return "插件 id 不合法"
	}
	name = strings.TrimPrefix(strings.ReplaceAll(name, "\\", "/"), "./")
	if name == "" {
		if err := os.Remove(pluginDataPath(id)); err != nil && !os.IsNotExist(err) {
			return err.Error()
		}
		return ""
	}
	if strings.Contains(name, "..") || path.IsAbs(name) {
		return "路径不合法"
	}
	p := filepath.Join(pluginDataDir(), sanitizeID(id), filepath.FromSlash(name))
	if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
		return err.Error()
	}
	return ""
}

// SavePluginStoragePatch 增量写插件数据：只带变化的那几个键。
// 阿B听书的 storage 已经涨到 22M（370 张 base64 封面），原来每存一次都要把
// 整个对象 stringify 一遍、再经 IPC 传一次，改一个键就卡半秒。
// patch 里某个键的值为 null 表示删除该键。
func (a *App) SavePluginStoragePatch(id, patch string) string {
	var p map[string]json.RawMessage
	if err := json.Unmarshal([]byte(patch), &p); err != nil {
		return "补丁不是合法 JSON"
	}
	cur := map[string]json.RawMessage{}
	if b, err := os.ReadFile(pluginDataPath(id)); err == nil && len(b) > 0 {
		if err := json.Unmarshal(b, &cur); err != nil {
			cur = map[string]json.RawMessage{}
		}
	}
	for k, v := range p {
		if string(v) == "null" {
			delete(cur, k)
			continue
		}
		cur[k] = v
	}
	b, err := json.Marshal(cur)
	if err != nil {
		return err.Error()
	}
	if err := os.WriteFile(pluginDataPath(id), b, 0o600); err != nil {
		return err.Error()
	}
	return ""
}
