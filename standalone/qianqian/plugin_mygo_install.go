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
	"sort"
	"strings"
)

/* MyGo 插件的安装：目录型 / zip 包型。
   一个 zip 里可能装多个插件，安装顺序按 plugin.json 的层级从浅到深。 */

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
