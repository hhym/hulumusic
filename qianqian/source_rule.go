package qianqian

import (
	"net/http"
	"strings"
)

/* 音源适配表（3.3.84）。

   以前「某家站点要不要求 Referer / 带什么 Cookie / 用什么 UA」是散在
   proxyReqHeaders 里的 if-else：接一个新源就得往那条链上再挂一个
   case，分支越来越多，越改越怕碰坏旧源。

   现在把"哪家站点、要什么头"收成一张表，匹配按 Hosts 子串从上往下走，
   命中第一条。加新源只往表里加一行，不动请求逻辑。
   匹配不到就只带默认桌面 UA，行为和老代码的"都没命中"完全一致。 */

// uaDesktop / uaMobile 定义在 http.go，全程序共用一份。

// sourceRule 一条音源规则。Hosts 为空表示"兜底规则"（不参与匹配）。
type sourceRule struct {
	ID      string   // 诊断里显示的名字
	Hosts   []string // 目标 URL 里出现任一子串即命中
	UA      string   // 空 = uaDesktop
	Referer string
	Cookie  string
}

// sourceRules 从上往下匹配，先命中先用。顺序有意义：把更具体的域名放前面。
var sourceRules = []sourceRule{
	{
		ID:      "netease",
		Hosts:   []string{"music.163.com", "music.126.net"},
		Referer: "https://music.163.com/",
		Cookie:  "NMTID=1; os=pc; appver=8.9.70",
	},
	{
		ID:      "qqmusic",
		Hosts:   []string{"qqmusic", "gtimg"},
		Referer: "https://y.qq.com/",
	},
	// 下面几条是老 if-else 里没有的。表格已经给它们留好位置，但**默认不开**：
	// 给本来不需要 Referer 的源硬塞一个 Referer 有可能从"能播"变成 403，
	// 这种改动必须一家一家实测后再逐条打开，不能随重构一起悄悄上线。
	//
	// {ID: "douyin",  Hosts: []string{"douyin.com", "douyinvod.com", "snssdk.com"}, UA: uaMobile, Referer: "https://www.douyin.com/"},
	// {ID: "bilibili", Hosts: []string{"bilivideo.com", "bilibili.com", "hdslb.com"}, Referer: "https://www.bilibili.com/"},
	// {ID: "kuwo",   Hosts: []string{"kuwo.cn", "kwimgs.com"}, Referer: "https://www.kuwo.cn/"},
	// {ID: "kugou",  Hosts: []string{"kugou.com", "kgimg.com"}, Referer: "https://www.kugou.com/"},
	// {ID: "migu",   Hosts: []string{"migu.cn", "migucloud.com"}, Referer: "https://music.migu.cn/"},
}

// matchSource 返回命中的规则；没命中返回 nil（调用方只带默认 UA）。
func matchSource(target string) *sourceRule {
	if target == "" {
		return nil
	}
	t := strings.ToLower(target)
	for i := range sourceRules {
		for _, h := range ruleHosts(&sourceRules[i]) {
			if strings.Contains(t, h) {
				return &sourceRules[i]
			}
		}
	}
	return nil
}

// ruleHosts 允许 Hosts 里写大写，比较时统一小写。
func ruleHosts(r *sourceRule) []string {
	out := make([]string, len(r.Hosts))
	for i, h := range r.Hosts {
		out[i] = strings.ToLower(h)
	}
	return out
}

// headers 按规则生成去上游的请求头。
func (r *sourceRule) headers() http.Header {
	h := http.Header{}
	ua := uaDesktop
	if r != nil {
		if r.UA != "" {
			ua = r.UA
		}
		if r.Referer != "" {
			h.Set("Referer", r.Referer)
		}
		if r.Cookie != "" {
			h.Set("Cookie", r.Cookie)
		}
	}
	h.Set("User-Agent", ua)
	return h
}

// sourceID 给诊断/日志用：没命中就是 "generic"。
func sourceID(target string) string {
	if r := matchSource(target); r != nil {
		return r.ID
	}
	return "generic"
}
