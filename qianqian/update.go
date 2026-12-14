package qianqian

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

/* 更新检查（3.3.82）。

   程序是免安装的绿色 exe，没有安装器管升级，所以至少要做到：
   点一下「检查更新」能告诉我仓库里最新是哪个版本、去哪儿下。

   约定一个极简的 version.json 放在仓库根目录：
       {"version":"3.3.82","url":"https://github.com/hhym/hulumusic/releases","notes":"..."}
   地址可以在设置里改（自己搭个静态页也行），默认读 GitHub raw。
   连不上（仓库私有 / 没网 / 地址写错）就原样把错误交给界面显示，
   绝不假装"已是最新版"。 */

const defaultUpdateURL = "https://raw.githubusercontent.com/hhym/hulumusic/main/version.json"

// UpdateInfo 是一次检查的结果，前端只用这一个结构。
type UpdateInfo struct {
	Current   string `json:"current"`
	Latest    string `json:"latest"`
	URL       string `json:"url"`
	Notes     string `json:"notes"`
	HasNew    bool   `json:"hasNew"`
	// 下面两项有值才说明"能一键更新"（只告诉你地址的那条老路还在）。
	Pkg       string `json:"pkg"`
	SHA256    string `json:"sha256"`
	CanAuto   bool   `json:"canAuto"`
	CheckedAt string `json:"checkedAt"`
	Err       string `json:"err"`
}

type updateManifest struct {
	Version string `json:"version"`
	URL     string `json:"url"`
	Notes   string `json:"notes"`
	// 可选：新版 exe 直链与它的 sha256。都给了才能一键更新。
	Pkg    string `json:"pkg"`
	SHA256 string `json:"sha256"`
}

// CheckUpdate 拉取 version.json 并与当前版本比较。
func (a *App) CheckUpdate() UpdateInfo {
	info := UpdateInfo{Current: appVersion, CheckedAt: time.Now().Format("2006-01-02 15:04:05")}

	url := defaultUpdateURL
	if st, err := a.loadSettingsRaw(); err == nil && strings.TrimSpace(st.UpdateURL) != "" {
		url = strings.TrimSpace(st.UpdateURL)
	}
	info.URL = url

	client := &http.Client{Timeout: 8 * time.Second}
	resp, err := client.Get(url)
	if err != nil {
		info.Err = "连不上更新地址：" + trimErr(err)
		return info
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		info.Err = fmt.Sprintf("更新地址返回 %d（仓库可能不是公开的）", resp.StatusCode)
		return info
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		info.Err = "读取更新信息失败：" + trimErr(err)
		return info
	}
	var m updateManifest
	if err := json.Unmarshal(body, &m); err != nil {
		info.Err = "更新信息不是合法 JSON"
		return info
	}
	if strings.TrimSpace(m.Version) == "" {
		info.Err = "更新信息里没有 version 字段"
		return info
	}
	info.Latest = strings.TrimSpace(m.Version)
	info.URL = strings.TrimSpace(m.URL)
	if info.URL == "" {
		info.URL = url
	}
	info.Notes = strings.TrimSpace(m.Notes)
	info.Pkg = strings.TrimSpace(m.Pkg)
	info.SHA256 = strings.ToLower(strings.TrimSpace(m.SHA256))
	info.HasNew = verLess(appVersion, info.Latest)
	info.CanAuto = info.HasNew && info.Pkg != "" && info.SHA256 != ""
	a.lastUpd.Store(info)
	return info
}

// OpenUpdate 用系统浏览器打开下载地址（设置里填的那个）。
func (a *App) OpenUpdate() string {
	url := defaultUpdateURL
	if st, err := a.loadSettingsRaw(); err == nil && strings.TrimSpace(st.UpdateURL) != "" {
		url = strings.TrimSpace(st.UpdateURL)
	}
	if info := a.lastUpd.Load(); info != nil {
		if u := info.(UpdateInfo).URL; strings.HasPrefix(u, "http") {
			url = u
		}
	}
	return a.OpenExternal(url)
}

// loadSettingsRaw 只读不写，避免检查更新时触发"老用户迁移"写盘。
func (a *App) loadSettingsRaw() (Settings, error) {
	var s Settings
	b, err := os.ReadFile(settingsPath())
	if err != nil {
		return s, err
	}
	err = json.Unmarshal(b, &s)
	return s, err
}

func trimErr(err error) string {
	s := err.Error()
	if i := strings.LastIndex(s, ": "); i >= 0 && i < len(s)-2 {
		s = s[i+2:]
	}
	if len(s) > 120 {
		s = s[:120] + "…"
	}
	return s
}

// verLess 比较 "3.3.9" 与 "3.3.10" 这类版本串；非数字段按数字 0 处理，
// 段数不同时缺的段算 0，所以 "3.3" == "3.3.0"。
func verLess(a, b string) bool {
	as := strings.Split(strings.TrimPrefix(strings.TrimSpace(a), "v"), ".")
	bs := strings.Split(strings.TrimPrefix(strings.TrimSpace(b), "v"), ".")
	n := len(as)
	if len(bs) > n {
		n = len(bs)
	}
	for i := 0; i < n; i++ {
		av, bv := 0, 0
		if i < len(as) {
			av = numOf(as[i])
		}
		if i < len(bs) {
			bv = numOf(bs[i])
		}
		if av != bv {
			return av < bv
		}
	}
	return false
}

func numOf(s string) int {
	n := 0
	for _, c := range s {
		if c < '0' || c > '9' {
			break
		}
		n = n*10 + int(c-'0')
	}
	if n == 0 {
		// 允许 "3.3.82-beta" 里的 82 已经被读到；真的没有数字就按 0
		if v, err := strconv.Atoi(strings.TrimSpace(s)); err == nil {
			return v
		}
	}
	return n
}
