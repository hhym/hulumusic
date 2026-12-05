package qianqian

import (
	"encoding/json"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

// Settings 是桌面版的可配置项，持久化在 <数据目录>/settings.json。
type Settings struct {
	Theme       string   `json:"theme"`       // dark | light | amber | teal
	Volume      float64  `json:"volume"`      // 0 - 1
	AutoPlay    bool     `json:"autoPlay"`    // 选中即播
	ShowLyric   bool     `json:"showLyric"`   // 播放条显示歌词行
	DefaultTab  string   `json:"defaultTab"`  // 启动落到哪个页（默认 local = 本地音乐）
	PoolCovers  bool     `json:"poolCovers"`  // 空封面用内置黑胶兜底，默认开
	Sources     []string `json:"sources"`     // 参与聚合搜索的源
	SearchLimit int      `json:"searchLimit"` // 每源取多少条
	LastTrackID string   `json:"lastTrackId"`
	LocalDirs   []string `json:"localDirs"` // 本地乐库授权的音乐目录

	// AllowPluginProcess 允许插件运行 ffmpeg 之外的本机程序（node 等）。
	// 默认关闭：汽水音乐这类插件要跑 node + Electron 才能扫码登录，但等于把
	// 任意命令执行交给插件，所以必须由用户在设置里显式打开。
	AllowPluginProcess bool `json:"allowPluginProcess"`

	// LookMigrated 记录「默认外观已迁到 2.7.14 那套（桌面橘黄）」，只跑一次，
	// 之后用户自己选的主题不再被覆盖。
	LookMigrated bool `json:"lookMigrated"`

	// StartTabMigrated 记录「启动页迁移成 本地音乐」已跑过。只改 DefaultTab 的
	// 默认值对老用户无效 —— 他们 settings.json 里存着 "search"，所以按这个标记
	// 迁一次；用户一旦在设置页按过保存（saveSettings 里会置 true），就不再动。
	StartTabMigrated bool `json:"startTabMigrated"`

	// poolKey 记录「这份 JSON 里到底有没有 poolCovers 这个键」。前端保存设置时
	// 是整包回传，页面上没渲染到的字段（老版本设置页、或者某个调用只传了半截）
	// 就会缺键，缺键被反序列化成 false —— 表现就是「封面开关自己做回关了」。
	// 见 UnmarshalJSON 与 saveSettings。
	poolKey bool

	// 只读，回填给前端展示用
	// 下面两个是运行时值（每次启动现算），不写进 settings.json：以前它们跟着
	// 用户设置一起落盘，用户一打开文件就会疑惑「我什么时候设过端口和目录」，
	// 而且换机/换版本后旧值会误导排查。
	ProxyPort int    `json:"-"`
	DataDir   string `json:"-"`
	Version   string `json:"version"`
}

const appVersion = "3.0.50-beta152"

func defaultSettings() Settings {
	return Settings{
		Theme:       "amber", // 2.7.14 起桌面默认橘黄
		Volume:      0.8,
		AutoPlay:    true,
		ShowLyric:   true,
		DefaultTab:  "local", // 多数人开机就是想先放自己库里的歌
		PoolCovers:  true,
		Sources:     []string{"ne", "qq"},
		SearchLimit: 20,
	}
}

func settingsPath() string { return filepath.Join(dataDir(), "settings.json") }

// UnmarshalJSON 在标准解码之外记下 poolCovers 键是否存在。
//
// 用别名类型解码，先拷一份现有的 s 当下限：标准库对「缺键」的处理本来就是
// 保留原值，这里不能因为自定义解码把它清零，否则 loadSettings 里先铺好的
// 默认值会全军覆没。
func (s *Settings) UnmarshalJSON(b []byte) error {
	type alias Settings
	a := alias(*s)
	if err := json.Unmarshal(b, &a); err != nil {
		return err
	}
	var probe map[string]json.RawMessage
	_ = json.Unmarshal(b, &probe)
	*s = Settings(a)
	_, s.poolKey = probe["poolCovers"]
	return nil
}

func (a *App) loadSettings() Settings {
	s := defaultSettings()
	b, err := os.ReadFile(settingsPath())
	var raw map[string]json.RawMessage
	if err == nil {
		json.Unmarshal(b, &s)
		json.Unmarshal(b, &raw) // 只知道字段在不在，用来判断「没写过」和「写了 false」
	}
	if s.Volume <= 0 || s.Volume > 1 {
		s.Volume = 0.8
	}
	if s.SearchLimit <= 0 || s.SearchLimit > 200 {
		s.SearchLimit = 20
	}
	if len(s.Sources) == 0 {
		s.Sources = []string{"ne", "qq"}
	}
	// 老用户的 settings.json 里存的是旧默认主题，只改 defaultSettings 对他们永远不生效，
	// 所以这里补一次迁移：标记没写过就按新默认写回一次，之后不再动。
	migrated := false
	if !s.LookMigrated {
		s.Theme = "amber"
		s.LookMigrated = true
		migrated = true
	}
	// 启动页迁移：老用户存的是旧默认 "search"，这里迁到 "local"（本地音乐）。
	// 空值也算没设过。用户后来在设置里选过别的页，saveSettings 已经把
	// StartTabMigrated 置 true，这段就不再执行。
	if !s.StartTabMigrated {
		if s.DefaultTab == "" || s.DefaultTab == "search" {
			s.DefaultTab = "local"
		}
		s.StartTabMigrated = true
		migrated = true
	}
	// 版本号是历史遗留字段（fillRuntime 展示时也会覆盖），但文件里留着
	// beta56 这种对不上的值很误导人。只要和构建号不一致就归一，不依赖迁移标记
	// ——beta74 真机上就是因为「迁移标记早就 true」而永远不写回。
	if s.Version != appVersion {
		s.Version = appVersion
		migrated = true
	}
	// poolCovers 是新字段：老文件里根本没这个键。默认 true 只活在内存里，
	// 用户第一次打开设置页之前文件里看不到它，看着像「开关没存住」。
	// 这里把缺省值落盘一次，之后就以文件为准（显式 false 不会被当成缺省）。
	if !s.poolKey && raw != nil {
		s.PoolCovers = true
		migrated = true
	}
	if migrated {
		if b2, e2 := json.MarshalIndent(s, "", "  "); e2 == nil {
			_ = os.WriteFile(settingsPath(), b2, 0o644)
		}
	}
	return s
}

func (a *App) saveSettings(s Settings) error {
	// 整包回传但没带 poolCovers：当成「没表态」，按默认的开存，别把它写成关。
	if !s.poolKey {
		s.PoolCovers = true
	}
	// 用户按过一次保存，说明启动页是明确选过的，迁移不该再覆盖他。
	s.StartTabMigrated = true
	s.Version = appVersion // 同上：落盘版本号永远跟构建号一致
	b, _ := json.MarshalIndent(s, "", "  ")
	return os.WriteFile(settingsPath(), b, 0o644)
}

// fillRuntime 把端口、数据目录这些运行时信息补进去，前端只读展示。
func (a *App) fillRuntime(s Settings) Settings {
	s.DataDir = dataDir()
	s.Version = appVersion
	if base := a.proxyBase(); base != "" {
		if u, err := url.Parse(base); err == nil {
			if p := u.Port(); p != "" {
				if n, err := atoiSafe(p); err == nil {
					s.ProxyPort = n
				}
			}
		}
	}
	return s
}

func atoiSafe(s string) (int, error) {
	n := 0
	for _, c := range s {
		if c < '0' || c > '9' {
			return 0, os.ErrInvalid
		}
		n = n*10 + int(c-'0')
	}
	return n, nil
}

// ---------- 绑定给前端的方法 ----------

func (a *App) GetSettings() Settings {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.fillRuntime(a.loadSettings())
}

func (a *App) SaveSettings(s Settings) (Settings, string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.saveSettings(s); err != nil {
		return a.fillRuntime(a.loadSettings()), err.Error()
	}
	return a.fillRuntime(a.loadSettings()), ""
}

func (a *App) ResetSettings() (Settings, string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := a.saveSettings(defaultSettings()); err != nil {
		return a.fillRuntime(defaultSettings()), err.Error()
	}
	return a.fillRuntime(a.loadSettings()), ""
}

// OpenDataDir 在资源管理器里打开数据目录，方便用户自己看配置和插件。
func (a *App) OpenDataDir() (string, string) {
	dir := dataDir()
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
		return dir, err.Error()
	}
	return dir, ""
}

// ClearLibrary 清空收藏。
func (a *App) ClearLibrary() ([]Track, string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.lib = []Track{}
	a.saveLibrary()
	return a.lib, ""
}
