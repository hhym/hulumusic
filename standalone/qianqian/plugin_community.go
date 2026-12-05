package qianqian

/* 在线插件市场：跟上游 mygo-music 的 community 一个思路，
   GitHub 上带 mygo-music-plugin 话题的仓库就是可装的插件。

   原来这里的市场只认本地 <数据目录>/market/catalog.json，装新插件得自己
   下载 zip 丢进去。现在多一条在线路：
     PluginMarketOnline(query, page)  搜索（按 star 排序，匿名限速 60 次/时，带 5 分钟缓存）
     InstallPluginRepo("owner/name")  直接从仓库下 main/master 分支的 zip 装

   GitHub token 可选：环境变量 MYGO_GITHUB_TOKEN 或 GITHUB_TOKEN，带了限速放宽。 */

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

const mygoPluginTopic = "mygo-music-plugin"

// OnlinePlugin 是在线市场的一条（GitHub 仓库）。
type OnlinePlugin struct {
	Repo        string `json:"repo"` // owner/repo，装的时候用这个
	ID          string `json:"id"`   // 仓库名（去掉前缀），只用来对一下是不是装过
	Name        string `json:"name"`
	Owner       string `json:"owner"`
	Avatar      string `json:"avatar"`
	Description string `json:"description"`
	URL         string `json:"url"`
	Stars       int    `json:"stars"`
	Installed   bool   `json:"installed"`
}

// OnlinePluginPage 是一页在线插件。用结构体而不是三个返回值：
// Wails 绑定只认 (值, error)，多返回值会在启动时直接 panic。
type OnlinePluginPage struct {
	List []OnlinePlugin `json:"list"`
	More bool           `json:"more"`
	Err  string         `json:"err"`
}

type onlineCache struct {
	at   time.Time
	key  string
	list []OnlinePlugin
	more bool
}

var (
	onlineMu    sync.Mutex
	onlineEntry onlineCache
)

func githubToken() string {
	for _, k := range []string{"MYGO_GITHUB_TOKEN", "GITHUB_TOKEN"} {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			return v
		}
	}
	return ""
}

// PluginMarketOnline 搜 GitHub 上的 MyGo 插件，page 从 1 开始，每页 30 条。
func (a *App) PluginMarketOnline(query string, page int) OnlinePluginPage {
	q := strings.TrimSpace(query)
	if page < 1 {
		page = 1
	}
	key := fmt.Sprintf("%s|%d", q, page)
	onlineMu.Lock()
	if onlineEntry.key == key && time.Since(onlineEntry.at) < 5*time.Minute {
		l, m := onlineEntry.list, onlineEntry.more
		onlineMu.Unlock()
		return OnlinePluginPage{List: l, More: m}
	}
	onlineMu.Unlock()

	var answer struct {
		Total int `json:"total_count"`
		Items []struct {
			FullName    string `json:"full_name"`
			Name        string `json:"name"`
			Description string `json:"description"`
			HTMLURL     string `json:"html_url"`
			Stars       int    `json:"stargazers_count"`
			Owner       struct {
				Login  string `json:"login"`
				Avatar string `json:"avatar_url"`
			} `json:"owner"`
		} `json:"items"`
	}
	search := q + " topic:" + mygoPluginTopic + " archived:false"
	u := fmt.Sprintf("https://api.github.com/search/repositories?q=%s&sort=stars&order=desc&per_page=30&page=%d",
		url.QueryEscape(strings.TrimSpace(search)), page)
	req, err := http.NewRequest("GET", u, nil)
	if err != nil {
		return OnlinePluginPage{Err: "地址拼错了：" + err.Error()}
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", uaDesktop)
	if t := githubToken(); t != "" {
		req.Header.Set("Authorization", "Bearer "+t)
	}
	res, err := (&http.Client{Timeout: 25 * time.Second}).Do(req)
	if err != nil {
		return OnlinePluginPage{Err: "连不上 GitHub：" + err.Error()}
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if res.StatusCode == 403 || res.StatusCode == 429 {
		return OnlinePluginPage{Err: "GitHub 限速了：等几分钟再刷，或设环境变量 MYGO_GITHUB_TOKEN"}
	}
	if res.StatusCode != 200 {
		return OnlinePluginPage{Err: fmt.Sprintf("GitHub 返回 HTTP %d", res.StatusCode)}
	}
	if err := json.Unmarshal(body, &answer); err != nil {
		return OnlinePluginPage{Err: "GitHub 返回的不是 JSON：" + err.Error()}
	}

	list := make([]OnlinePlugin, 0, len(answer.Items))
	for _, it := range answer.Items {
		name := strings.TrimSpace(it.Name)
		desc := strings.TrimSpace(it.Description)
		list = append(list, OnlinePlugin{
			Repo:        it.FullName,
			ID:          strings.ToLower(name),
			Name:        name,
			Owner:       it.Owner.Login,
			Avatar:      it.Owner.Avatar,
			Description: desc,
			URL:         it.HTMLURL,
			Stars:       it.Stars,
			Installed:   a.PluginExists(strings.ToLower(name)),
		})
	}
	more := answer.Total > page*30
	onlineMu.Lock()
	onlineEntry = onlineCache{at: time.Now(), key: key, list: list, more: more}
	onlineMu.Unlock()
	return OnlinePluginPage{List: list, More: more}
}

// InstallPluginRepo 从 GitHub 仓库直接装：main 分支不行就试 master。
func (a *App) InstallPluginRepo(repo string) PickResult {
	r := strings.TrimSpace(strings.Trim(repo, "/"))
	r = strings.TrimPrefix(r, "https://github.com/")
	parts := strings.Split(r, "/")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return PickResult{Plugins: a.scanPlugins(), Err: "仓库地址要写成 owner/名字"}
	}
	lastErr := ""
	for _, br := range []string{"main", "master"} {
		u := fmt.Sprintf("https://codeload.github.com/%s/%s/zip/refs/heads/%s", parts[0], parts[1], br)
		req, err := http.NewRequest("GET", u, nil)
		if err != nil {
			lastErr = err.Error()
			continue
		}
		req.Header.Set("User-Agent", uaDesktop)
		if t := githubToken(); t != "" {
			req.Header.Set("Authorization", "Bearer "+t)
		}
		res, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
		if err != nil {
			lastErr = err.Error()
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(res.Body, 60<<20))
		res.Body.Close()
		if res.StatusCode != 200 {
			lastErr = fmt.Sprintf("%s 分支 HTTP %d", br, res.StatusCode)
			continue
		}
		id, err := a.installPluginZip(body)
		if err != nil {
			return PickResult{Plugins: a.scanPlugins(), Err: err.Error()}
		}
		onlineMu.Lock()
		onlineEntry = onlineCache{} // 装完让列表下次重查，把「已装」标上
		onlineMu.Unlock()
		return PickResult{Plugins: a.scanPlugins(), Err: "", InstalledID: id}
	}
	return PickResult{Plugins: a.scanPlugins(), Err: "装不上 " + r + "：" + lastErr}
}
