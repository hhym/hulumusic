package qianqian

import (
	"errors"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

// webSignInReq 是插件 host.webSignIn({...}) 的入参，字段名跟 MyGo 插件协议对齐。
type webSignInReq struct {
	// URL 是要打开的登录页（115 / 这类没有开放接口、只能网页扫码登录的服务）。
	URL string `json:"url"`
	// CookiesOf 是“登录成功后该带上哪些 Cookie”的参照地址。
	CookiesOf string `json:"cookiesOf"`
	// Until 是登录完成的标志 Cookie 名：这几个都在，就算登录成功。
	Until []string `json:"until"`
	// UserAgent 覆盖页面 UA，个别站点会按 UA 拒掉不认识的客户端。
	UserAgent string `json:"userAgent"`
}

const (
	signInPoll = 400 * time.Millisecond
	signInWait = 5 * time.Minute
)

// WebSignIn 开一扇独立隔离会话窗口给插件登录：跟主窗口、本机浏览器登录态都不互通，
// 关掉即遗忘。页面带到 Until 列出的 Cookie 后，把整段 Cookie 头返回给插件。
func (a *App) WebSignIn(o webSignInReq) (string, error) {
	if o.URL == "" {
		return "", errors.New("网页登录缺少登录页地址")
	}
	if len(o.Until) == 0 {
		return "", errors.New("网页登录缺少判定登录完成的 Cookie 名")
	}
	if !mygo.WebViewAvailable() {
		return "", errors.New("这台电脑缺少 WebView2 运行时，弹不出登录窗口")
	}

	session := mygo.NewEphemeralSession()
	win := mygo.NewWindow(mygo.WindowOptions{
		Title:     "登录",
		URL:       o.URL,
		Width:     480,
		Height:    680,
		MinWidth:  360,
		MinHeight: 480,
		Parent:    a.win,
		Page: mygo.PageOptions{
			Session:   session,
			UserAgent: o.UserAgent,
		},
	})

	closed := make(chan struct{})
	win.OnClosed(func() { close(closed) })

	tick := time.NewTicker(signInPoll)
	defer tick.Stop()
	timeout := time.NewTimer(signInWait)
	defer timeout.Stop()

	for {
		select {
		case <-closed:
			return "", errors.New("登录窗口在完成前被关闭")
		case <-timeout.C:
			win.Close()
			return "", errors.New("登录超时，请重试")
		case <-tick.C:
			cookies, err := session.Cookies.List(mygo.CookieFilter{URL: o.CookiesOf})
			if err != nil {
				continue
			}
			if header, ok := cookieHeader(cookies, o.Until); ok {
				win.Close()
				return header, nil
			}
		}
	}
}

// cookieHeader 把一组 Cookie 拼成 Cookie 头；Until 里的名字缺一个都不算成功。
func cookieHeader(cookies []mygo.Cookie, until []string) (string, bool) {
	have := map[string]bool{}
	parts := make([]string, 0, len(cookies))
	for _, c := range cookies {
		if c.Value == "" {
			continue
		}
		have[c.Name] = true
		parts = append(parts, c.Name+"="+c.Value)
	}
	for _, name := range until {
		if !have[name] {
			return "", false
		}
	}
	return strings.Join(parts, "; "), true
}

// 绑定层：WebSignIn(url, cookiesOf, until, userAgent) → (Cookie 头, 错误)
func (x API) WebSignIn(url, cookiesOf, until, userAgent any) (string, error) {
	var untilL []string
	switch v := until.(type) {
	case []any:
		for _, it := range v {
			if sv, ok := it.(string); ok && strings.TrimSpace(sv) != "" {
				untilL = append(untilL, strings.TrimSpace(sv))
			}
		}
	case []string:
		untilL = v
	case string:
		for _, it := range strings.Split(v, ",") {
			if t := strings.TrimSpace(it); t != "" {
				untilL = append(untilL, t)
			}
		}
	}
	c, err := x.App.WebSignIn(webSignInReq{
		URL:       asStr(url),
		CookiesOf: asStr(cookiesOf),
		Until:     untilL,
		UserAgent: asStr(userAgent),
	})
	return c, err
}
