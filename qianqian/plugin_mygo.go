package qianqian

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

/* MyGo Music 插件支持。

   MyGo 的插件是一个目录：plugin.json（清单）+ index.js（ESM 导出）+ locales 等附属文件。
   index.js 里用 `export async function search({query, kind, offset}) {…}` 这种写法，
   网络请求直接用全局 fetch，持久化用全局 host.storage —— 所以真正执行仍然在前端，
   后端只负责：把目录原样落盘、按需把文件读给前端、给 host.storage 提供落盘能力。 */

// PluginManifest 是 plugin.json 的内容，只取桌面版用得上的字段。
type PluginManifest struct {
	ID            string              `json:"id"`
	Name          string              `json:"name"`
	Version       string              `json:"version"`
	MinAppVersion string              `json:"minAppVersion"`
	Main          string              `json:"main"`
	Author        string              `json:"author"`
	Description   string              `json:"description"`
	Homepage      string              `json:"homepage"`
	Playback      string              `json:"playback"`
	Icon          string              `json:"icon"`
	Permissions   map[string][]string `json:"permissions"`
	Navigation    []map[string]any    `json:"navigation"`
	Settings      []map[string]any    `json:"settings"`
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
// 类型以 pluginKind 为准：万一同 id 目录和 <id>.js 并存，也能读到该读的那份。
func pluginEntryFile(id string) (string, bool) {
	if pluginKind(id) == "musicfree" {
		p := filepath.Join(pluginsDir(), id+".js")
		if _, err := os.Stat(p); err == nil {
			return p, true
		}
	}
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

// ---------- 插件类型记录 ----------
//
// 光看文件形态判断类型会踩坑：同一个 id 有可能既留着早前装失败的目录，
// 又有后来装好的 <id>.js。这时按「目录存在就是 MyGo」去判，单文件插件会被
// 当成 MyGo 执行，最后报「插件只支持相对路径 import：axios」。
// 所以把「这个 id 是用哪种方式装的」落盘记下来，判定一律以记录为准，
// 没有记录才回退到文件形态（老数据自愈）。

func pluginKindsPath() string { return filepath.Join(dataDir(), "plugin-kinds.json") }

func loadPluginKinds() map[string]string {
	m := map[string]string{}
	if b, err := os.ReadFile(pluginKindsPath()); err == nil {
		json.Unmarshal(b, &m)
	}
	return m
}

func savePluginKinds(m map[string]string) {
	b, _ := json.MarshalIndent(m, "", "  ")
	os.WriteFile(pluginKindsPath(), b, 0o644)
}

func setPluginKind(id, kind string) {
	m := loadPluginKinds()
	m[id] = kind
	savePluginKinds(m)
}

func forgetPluginKind(id string) {
	m := loadPluginKinds()
	if _, ok := m[id]; ok {
		delete(m, id)
		savePluginKinds(m)
	}
}

// pluginKind 报给前端：mygo（目录型）/ musicfree（单文件）。记录优先。
func pluginKind(id string) string {
	if k := strings.TrimSpace(loadPluginKinds()[id]); k == "mygo" || k == "musicfree" {
		return k
	}
	if mygoManifest(id) != nil {
		return "mygo"
	}
	return "musicfree"
}

// PluginKind 让前端按 id 精确问一次插件类型，不用整份列表去反查。
func (a *App) PluginKind(id string) (string, error) {
	if !safePluginID(id) {
		return "", fmt.Errorf("插件 id 不合法")
	}
	return pluginKind(id), nil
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

// musicFreeMeta 从单文件插件源码里抠出 platform / version 当作显示名。
// 只看 module.exports 之后的部分（对象字面量在文件末尾），先认 platform、再退回 name。
func musicFreeMeta(code string) (string, string) {
	tail := code
	if i := strings.LastIndex(code, "module.exports"); i >= 0 {
		tail = code[i:]
	}
	pick := func(key string) string {
		re := regexp.MustCompile(`(?s)` + key + `\s*:\s*['\"]([^'\"]{1,40})['\"]`)
		if m := re.FindStringSubmatch(tail); len(m) > 1 {
			return strings.TrimSpace(m[1])
		}
		return ""
	}
	name := pick("platform")
	if name == "" {
		name = pick("name")
	}
	ver := ""
	rv := regexp.MustCompile(`version\s*:\s*['\"]([0-9][0-9.\-a-zA-Z]{0,20})['\"]`)
	if m := rv.FindStringSubmatch(tail); len(m) > 1 {
		ver = strings.TrimSpace(m[1])
	}
	return name, ver
}

// sanitizeFileID 给单文件插件做文件名消毒：只留字母、数字、-、_ 和常用汉字，
// 空格、括号、全角标点这类会在 Windows 路径里添麻烦的字符一律去掉。
func sanitizeFileID(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == '-' || r == '_':
			b.WriteRune(r)
		case r >= 0x4E00 && r <= 0x9FFF: // CJK 统一表意文字
			b.WriteRune(r)
		}
	}
	return b.String()
}

// installPluginJS 装一个 MusicFree 单文件插件：源码写到 plugins/<id>.js。
// id 由文件名消毒得到（中文保留，空格/括号去掉），空名时用时间戳兜底。
func (a *App) installPluginJS(name string, code []byte) (string, error) {
	if strings.TrimSpace(string(code)) == "" {
		return "", fmt.Errorf("插件源码是空的")
	}
	base := filepath.Base(strings.TrimSpace(name))
	id := sanitizeFileID(strings.TrimSuffix(base, filepath.Ext(base)))
	if id == "" {
		id = "mf-" + strconv.FormatInt(time.Now().Unix(), 10)
	}
	if !safePluginID(id) {
		return "", fmt.Errorf("插件文件名不太合适：只允许字母、数字、下划线、减号、空格和中文")
	}
	os.MkdirAll(pluginsDir(), 0o755)
	if err := os.WriteFile(filepath.Join(pluginsDir(), id+".js"), code, 0o644); err != nil {
		return "", err
	}
	state := loadPluginState()
	state[id] = true
	savePluginState(state)
	setPluginKind(id, "musicfree")
	return id, nil
}

// ---------- host.storage 落盘 ----------

func pluginDataDir() string {
	dir := filepath.Join(dataDir(), "plugin-data")
	os.MkdirAll(dir, 0o755)
	return dir
}

func pluginDataPath(id string) string {
	return filepath.Join(pluginDataDir(), sanitizeID(id)+".json")
}

// PluginWorkDir 返回插件自己的可写目录 <dataDir>/plugin-data/<id>，并保证它已存在。
// 插件（比如 85 听书）会把转码/缓存文件直接写到这个目录，目录不在 ffmpeg 会报
// "Error opening output …: No such file or directory"，所以由宿主负责建好。
func (a *App) PluginWorkDir(id string) (string, string) {
	if !safePluginID(id) {
		return "", "插件 id 不合法"
	}
	dir := filepath.Join(pluginDataDir(), sanitizeID(id))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err.Error()
	}
	return dir, ""
}

// BuiltinFFmpegPath 播放器自带 ffmpeg 的落盘路径（非 Windows 或解压失败返回空串）。
func (a *App) BuiltinFFmpegPath() (string, string) {
	p := ensureBuiltinFFmpeg()
	if p == "" {
		return "", "内置 ffmpeg 只支持 Windows"
	}
	return p, ""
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

// ---------- 安装：目录 / zip ----------

// installPluginDir 把一个 MyGo 插件目录整体复制进插件目录。
func (a *App) installPluginDir(src string) (string, error) {
	b, err := os.ReadFile(filepath.Join(src, "plugin.json"))
	if err != nil {
		return "", fmt.Errorf("这个文件夹里没有 plugin.json")
	}
	var m PluginManifest
	if err := json.Unmarshal(b, &m); err != nil {
		return "", fmt.Errorf("plugin.json 解析失败：%w", err)
	}
	id := strings.TrimSpace(m.ID)
	if id == "" {
		if m.Name != "" {
			id = sanitizeID(m.Name)
		}
	}
	if id == "" {
		return "", fmt.Errorf("plugin.json 里没有 id")
	}
	id = sanitizeID(id)
	if !safePluginID(id) {
		return "", fmt.Errorf("plugin.json 里的 id 不合法：只允许字母、数字、下划线、减号和中文")
	}
	// 上游规范里的 minAppVersion：比本机版本还新的插件装上也是白装，
	// 直接说清楚要更新，而不是等它跑起来才报 undefined is not a function。
	if need := strings.TrimSpace(m.MinAppVersion); need != "" && versionLess(appVersion, need) {
		return "", fmt.Errorf("这个插件要求 %s 以上，当前是 %s，先更新程序", need, appVersion)
	}
	dst := pluginDir(id)
	if err := os.RemoveAll(dst); err != nil {
		return "", err
	}
	os.MkdirAll(dst, 0o755)
	err = filepath.Walk(src, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		if rel == "." {
			return nil
		}
		// 源码目录里的 node_modules / .git 之类不搬
		base := filepath.Base(rel)
		if info.IsDir() && (base == "node_modules" || base == ".git") {
			return filepath.SkipDir
		}
		out := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(out, 0o755)
		}
		in, err := os.Open(p)
		if err != nil {
			return err
		}
		defer in.Close()
		of, err := os.OpenFile(out, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			return err
		}
		defer of.Close()
		_, err = io.Copy(of, io.LimitReader(in, 32<<20))
		return err
	})
	if err != nil {
		return "", err
	}
	state := loadPluginState()
	state[id] = true
	savePluginState(state)
	// 装的是目录型，同 id 的单文件就没用了，清掉并记成 mygo，免得两份打起来
	_ = os.Remove(filepath.Join(pluginsDir(), id+".js"))
	setPluginKind(id, "mygo")
	return id, nil
}

// installPluginZip 解出压缩包里的所有 MyGo 插件目录再逐个安装。
//
// 一个包里可能装着好几个插件（官方发布的 plugins.zip 就有十几个），也可能只有
// 一个；plugin.json 既可能在压缩包根目录（正式发布包都是这样），也可能在
// xxx-main/ 这种一层目录里。早先的实现用「前缀为空」同时表示「在根目录」和
// 「没找到」，导致根目录型压缩包全被误判成「不是插件包」——绝大多数官方发布包
// 都是根目录型，这就是「zip 装不上」的真正原因。
func (a *App) installPluginZip(data []byte) (string, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return "", fmt.Errorf("压缩包解析失败：%w", err)
	}

	// 收集所有 plugin.json 所在目录，按层级从浅到深。「.」表示在压缩包根目录。
	var dirs []string
	seen := map[string]bool{}
	for _, f := range zr.File {
		if !strings.EqualFold(path.Base(f.Name), "plugin.json") {
			continue
		}
		d := path.Dir(f.Name)
		if d == "." {
			d = ""
		}
		if seen[d] {
			continue
		}
		seen[d] = true
		dirs = append(dirs, d)
	}
	if len(dirs) == 0 {
		return "", fmt.Errorf("压缩包里没有 plugin.json，不是 MyGo 插件包（MyGo 插件要有 plugin.json + index.js）")
	}
	sort.Slice(dirs, func(i, j int) bool {
		if len(dirs[i]) == len(dirs[j]) {
			return dirs[i] < dirs[j]
		}
		return len(dirs[i]) < len(dirs[j])
	})

	var ids, errs []string
	for _, d := range dirs {
		id, err := a.extractPluginDir(zr, d)
		if err != nil {
			errs = append(errs, err.Error())
			continue
		}
		if id != "" {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		if len(errs) > 0 {
			return "", fmt.Errorf("%s", strings.Join(errs, "；"))
		}
		return "", fmt.Errorf("压缩包里的插件都没装成功")
	}
	return ids[0], nil
}

// extractPluginDir 把压缩包里 prefix 这一层（prefix 为空表示根目录）解到临时
// 目录，再按目录型插件安装。同一个包里根目录和 dist/ 各有一份清单时，先装根
// 再装 dist，最后留下的是 dist 里的构建产物。
func (a *App) extractPluginDir(zr *zip.Reader, prefix string) (string, error) {
	tmp, err := os.MkdirTemp("", "hulu-plugin-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	for _, f := range zr.File {
		name := strings.TrimPrefix(f.Name, "./")
		rel := name
		if prefix != "" {
			if !strings.HasPrefix(name, prefix+"/") {
				continue
			}
			rel = strings.TrimPrefix(name, prefix+"/")
		}
		if rel == "" || filepath.IsAbs(rel) || strings.Contains(rel, "..") {
			continue
		}
		out := filepath.Join(tmp, filepath.FromSlash(rel))
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(out, 0o755); err != nil {
				return "", err
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
			return "", err
		}
		rc, err := f.Open()
		if err != nil {
			return "", err
		}
		of, err := os.OpenFile(out, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			rc.Close()
			return "", err
		}
		_, err = io.Copy(of, io.LimitReader(rc, 32<<20))
		of.Close()
		rc.Close()
		if err != nil {
			return "", err
		}
	}
	return a.installPluginDir(tmp)
}

// scanMyGoPlugins 列出所有目录型插件。
func scanMyGoPlugins(state map[string]bool) []Plugin {
	dir := pluginsDir()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []Plugin{}
	}
	out := make([]Plugin, 0)
	for _, e := range entries {
		if !e.IsDir() {
			// 单文件 MusicFree 插件：plugins/<id>.js
			name := e.Name()
			if !strings.HasSuffix(strings.ToLower(name), ".js") {
				continue
			}
			id := strings.TrimSuffix(name, filepath.Ext(name))
			if !safePluginID(id) {
				continue
			}
			// 老数据没有类型记录，而同一 id 又留着目录：单文件更新更可能是用户
			// 真正在用的那个，补一条 musicfree 记录，目录 Entry 那边会被跳过。
			if k := loadPluginKinds()[id]; k == "" {
				setPluginKind(id, "musicfree")
			}
			fi, _ := e.Info()
			size := int64(0)
			installed := ""
			if fi != nil {
				size = fi.Size()
				installed = fi.ModTime().Format("2006-01-02 15:04")
			}
			// 名称/版本尽量读插件自己声明的 platform / version，读不到就退回文件名
			title, ver := id, ""
			if b, rerr := os.ReadFile(filepath.Join(dir, name)); rerr == nil {
				title, ver = musicFreeMeta(string(b))
			}
			out = append(out, Plugin{
				ID:          id,
				Name:        title,
				Version:     ver,
				Enabled:     state[id],
				Compatible:  true,
				Size:        size,
				InstalledAt: installed,
				File:        name,
				Kind:        "musicfree", // 单文件插件恒为 MusicFree
				Description: "MusicFree 单文件插件",
			})
			continue
		}
		id := e.Name()
		// 同 id 的单文件插件优先（见 pluginKind 的说明）：目录这份不再重复出现在列表里。
		// ReadDir 按名字排序，目录「GD音乐台」会排在「GD音乐台.js」之前，所以这里要主动判一次。
		if _, err := os.Stat(filepath.Join(dir, id+".js")); err == nil {
			if k := loadPluginKinds()[id]; k != "mygo" {
				setPluginKind(id, "musicfree")
				continue
			}
		}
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
		minV := strings.TrimSpace(m.MinAppVersion)
		out = append(out, Plugin{
			ID:          id,
			Name:        name,
			Version:     ver,
			Author:      m.Author,
			Homepage:    m.Homepage,
			Description: desc,
			Enabled:     state[id],
			Compatible:  true,
			MinVersion:  minV,
			NeedUpdate:  minV != "" && versionLess(appVersion, minV),
			Size:        size,
			InstalledAt: installed,
			File:        m.Main,
			Kind:        pluginKind(id),
			Navigation:  navigationJSON(m),
			Locale:      pluginLocale(id),
			Actions:     actionList(m, id),
		})
	}
	// 同名插件（比如两个都叫 QQ 的源）在列表里分不出来，补上 id 后缀
	count := map[string]int{}
	for _, p := range out {
		count[p.Name]++
	}
	for i := range out {
		if count[out[i].Name] > 1 {
			out[i].Name = out[i].Name + "（" + out[i].ID + "）"
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// pluginLocale 读插件自带的 zh-CN 词表：MyGo 插件的 title / desc 是英文，
// 插件目录里的 locales/zh-CN.json 就是给它做中文映射的，侧栏直接拿来用。
func pluginLocale(id string) map[string]string {
	for _, name := range []string{"zh-CN.json", "zh_CN.json", "zh.json"} {
		b, err := os.ReadFile(filepath.Join(pluginsDir(), id, "locales", name))
		if err != nil {
			continue
		}
		m := map[string]string{}
		if json.Unmarshal(b, &m) == nil && len(m) > 0 {
			return m
		}
	}
	return nil
}

func navigationJSON(m *PluginManifest) string {
	if len(m.Navigation) == 0 {
		return ""
	}
	b, _ := json.Marshal(m.Navigation)
	return string(b)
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
