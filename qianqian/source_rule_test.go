package qianqian

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// 这次重构不许改变现有行为：网易云、QQ 音乐必须拿到和以前一模一样的头，
// 其他站点只带默认 UA，一个多余 Referer 都不能有。
func TestSourceRuleMatchesLegacyBehavior(t *testing.T) {
	cases := []struct {
		target  string
		id      string
		referer string
		cookie  string
	}{
		{"https://m8.music.126.net/a/b.mp3", "netease", "https://music.163.com/", "NMTID=1; os=pc; appver=8.9.70"},
		{"https://music.163.com/api/song/enhance/player/url", "netease", "https://music.163.com/", "NMTID=1; os=pc; appver=8.9.70"},
		{"https://isure.stream.qqmusic.qq.com/C400.mp3", "qqmusic", "https://y.qq.com/", ""},
		{"https://dl.stream.qqmusic.qq.com/x.flac", "qqmusic", "https://y.qq.com/", ""},
		{"https://example.com/a.mp3", "generic", "", ""},
		{"https://cdn.bilivideo.com/x.m4s", "generic", "", ""}, // 未启用的规则不该生效
	}
	for _, c := range cases {
		if got := sourceID(c.target); got != c.id {
			t.Errorf("sourceID(%s)=%s want %s", c.target, got, c.id)
		}
		h := matchSource(c.target).headers()
		if got := h.Get("Referer"); got != c.referer {
			t.Errorf("%s Referer=%q want %q", c.target, got, c.referer)
		}
		if got := h.Get("Cookie"); got != c.cookie {
			t.Errorf("%s Cookie=%q want %q", c.target, got, c.cookie)
		}
		if h.Get("User-Agent") != uaDesktop {
			t.Errorf("%s UA 应为默认桌面 UA，实际 %q", c.target, h.Get("User-Agent"))
		}
	}
}

// 插件用 h=<base64url(referer)> 指定的 Referer 必须覆盖表里的默认值。
func TestProxyReqHeadersHonorsPluginReferer(t *testing.T) {
	ref := "https://plugin.example/play"
	req := httptest.NewRequest(http.MethodGet, "/a?u="+encodeTarget("https://m8.music.126.net/a.mp3")+"&h="+encodeTarget(ref), nil)
	h := proxyReqHeaders("https://m8.music.126.net/a.mp3", req)
	if got := h.Get("Referer"); got != ref {
		t.Fatalf("Referer 应被插件覆盖成 %q，实际 %q", ref, got)
	}
	// 覆盖 Referer 不该把网易云那条 Cookie 也弄丢
	if h.Get("Cookie") == "" {
		t.Fatal("覆盖 Referer 时 Cookie 应保留")
	}

	// h 参数是坏 base64 时忽略它，回到表里的默认值
	req2 := httptest.NewRequest(http.MethodGet, "/a?h=!!!notbase64!!!", nil)
	if got := proxyReqHeaders("https://isure.stream.qqmusic.qq.com/a.mp3", req2).Get("Referer"); got != "https://y.qq.com/" {
		t.Fatalf("坏 h 参数应回退到默认 Referer，实际 %q", got)
	}
}

// 空串/大小写都要稳，别因为 URL 里域名带大写就漏掉规则。
func TestMatchSourceCaseInsensitive(t *testing.T) {
	if got := sourceID(""); got != "generic" {
		t.Fatalf("空目标应为 generic，实际 %s", got)
	}
	if got := sourceID("HTTPS://MUSIC.163.COM/x"); got != "netease" {
		t.Fatalf("大写域名应命中 netease，实际 %s", got)
	}
	if got := sourceID("https://QQMusic.qq.com/x"); got != "qqmusic" {
		t.Fatalf("大写域名应命中 qqmusic，实际 %s", got)
	}
}
