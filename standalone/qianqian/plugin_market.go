package qianqian

// 插件市场：从磁盘目录读，不再内嵌进 exe。
//
// 早先的做法是 //go:embed all:market，把约 17M 的插件包塞进 exe，代价是包体
// 从 21M 涨到 38M，而且换市场内容必须重新发版。现在改成读数据目录：
//
//	<数据目录>/market/catalog.json   清单
//	<数据目录>/market/<zip>          插件包（catalog 里的 zip 字段相对这个目录）
//
// 目录不存在就是空市场，前端会拿到一句说明，不是报错弹窗。要发布市场内容，
// 把 catalog.json 和 zip 丢进这个目录（或随安装包预置到同一位置）即可。

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
)

// MarketPlugin 是市场里的一条插件条目（catalog.json 的结构）。
type MarketPlugin struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Version     string   `json:"version"`
	Author      string   `json:"author"`
	Description string   `json:"description"`
	Tags        []string `json:"tags"`
	Zip         string   `json:"zip"`
	Size        int64    `json:"size"`
	Installed   bool     `json:"installed"`
}

type marketCatalog struct {
	Version int            `json:"version"`
	Updated string         `json:"updated"`
	Plugins []MarketPlugin `json:"plugins"`
}

// MarketDir 市场目录的绝对路径（不保证存在）。
func marketDir() string { return filepath.Join(dataDir(), "market") }

// PluginMarket 返回市场里的全部插件，并标出哪些已经装过了。
// 市场目录或清单不存在时返回空列表 + 一句说明，前端按「空市场」展示。
func (a *App) PluginMarket() ([]MarketPlugin, string) {
	cat, err := loadMarketCatalog()
	if err != nil {
		return []MarketPlugin{}, err.Error()
	}
	list := cat.Plugins
	for i := range list {
		if list[i].Size == 0 {
			if st, err := os.Stat(filepath.Join(marketDir(), list[i].Zip)); err == nil {
				list[i].Size = st.Size()
			}
		}
		list[i].Installed = a.PluginExists(list[i].ID)
	}
	if list == nil {
		list = []MarketPlugin{}
	}
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].Installed != list[j].Installed {
			return !list[i].Installed // 没装的排前面，装过的沉底
		}
		return strings.ToLower(list[i].Name) < strings.ToLower(list[j].Name)
	})
	return list, ""
}

// InstallMarketPlugin 市场里点「安装」：从市场目录取 zip 装上，装完返回最新插件列表。
func (a *App) InstallMarketPlugin(id string) PickResult {
	pid := strings.TrimSpace(id)
	if pid == "" {
		return PickResult{Plugins: a.scanPlugins(), Err: "没有指定插件"}
	}
	cat, err := loadMarketCatalog()
	if err != nil {
		return PickResult{Plugins: a.scanPlugins(), Err: err.Error()}
	}
	var hit *MarketPlugin
	for i := range cat.Plugins {
		if cat.Plugins[i].ID == pid {
			hit = &cat.Plugins[i]
			break
		}
	}
	if hit == nil {
		return PickResult{Plugins: a.scanPlugins(), Err: "市场里没有这个插件：" + pid}
	}
	if strings.TrimSpace(hit.Zip) == "" {
		return PickResult{Plugins: a.scanPlugins(), Err: "这条市场记录没有插件包：" + pid}
	}
	data, err := os.ReadFile(filepath.Join(marketDir(), hit.Zip))
	if err != nil {
		return PickResult{Plugins: a.scanPlugins(), Err: "读不到插件包：" + err.Error()}
	}
	gotID, err := a.installPluginZip(data)
	if err != nil {
		return PickResult{Plugins: a.scanPlugins(), Err: err.Error()}
	}
	return PickResult{Plugins: a.scanPlugins(), Err: "", InstalledID: gotID}
}

// OpenMarketDir 打开市场目录（没有就建一个），前端提示用户往里放插件。
func (a *App) OpenMarketDir() string {
	dir := marketDir()
	_ = os.MkdirAll(dir, 0o755)
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("explorer", dir)
	case "darwin":
		cmd = exec.Command("open", dir)
	default:
		cmd = exec.Command("xdg-open", dir)
	}
	if err := cmd.Start(); err != nil {
		return "打开市场目录失败：" + err.Error()
	}
	return ""
}

func loadMarketCatalog() (marketCatalog, error) {
	var cat marketCatalog
	p := filepath.Join(marketDir(), "catalog.json")
	b, err := os.ReadFile(p)
	if err != nil {
		if os.IsNotExist(err) {
			return cat, fmt.Errorf("还没有插件市场：把 catalog.json 和插件包放进 %s 就行", marketDir())
		}
		return cat, fmt.Errorf("市场清单读不出来：%w", err)
	}
	if err := json.Unmarshal(b, &cat); err != nil {
		return cat, fmt.Errorf("市场清单解析失败：%w", err)
	}
	// 目录名统一成 posix 形式，避免在 Windows 上手写时写反斜杠
	for i := range cat.Plugins {
		cat.Plugins[i].Zip = path.Clean(strings.ReplaceAll(cat.Plugins[i].Zip, "\\", "/"))
	}
	return cat, nil
}

// ── 绑定层 ──────────────────────────────────────────────────────────────

// OpenMarketDir 打开市场目录，返回错误串。
func (x API) OpenMarketDir() string { return x.App.OpenMarketDir() }
