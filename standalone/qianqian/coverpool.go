package qianqian

/* 内置图床：11 张黑胶唱机封面（380x380 JPEG，总计约 370 KB）。

   用途是给「没有封面」的曲目兜底：插件、电台、本地文件都经常只回来一个空
   artwork，界面上就是一排灰色空方块（或 ♪ 占位）。这里把 11 张配色不同的
   黑胶图嵌进 exe，由本地页面服务挂在 /cover/ 下；前端按曲目 id 的哈希挑一张，
   同一首歌每次开机都是同一张，不会闪烁。图片不带 token —— 它们只是静态图，
   给同机其它进程拿去也无所谓，而 /a 与 /t 才需要口令。

   为什么是 JPEG 而不是原始 PNG：原图 1024×1024 带 alpha，11 张共 11.9 MB，
   缩放后 PNG 也有 5 MB 左右，塞进 exe 太重。原图其实是不透明方图，JPEG 384px
   质量 88 一共 370 KB，界面最大按 200px 显示，肉眼看不出差别。 */

import (
	"embed"
	"net/http"
	"path"
	"strings"
)

//go:embed covers/*.jpg
var coverFS embed.FS

// CoverNames 是内置封面文件名列表（按名称升序），给前端/测试对齐用。
// 顺序变化不影响前端：前端按哈希取下标，只要张数不变，同一首歌还是同一张。
func CoverNames() []string {
	ents, err := coverFS.ReadDir("covers")
	if err != nil {
		return nil
	}
	out := make([]string, 0, len(ents))
	for _, e := range ents {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".jpg") {
			out = append(out, e.Name())
		}
	}
	return out
}

// coverCount 是内置封面张数（前端池大小由这里同步）。
func coverCount() int { return len(CoverNames()) }

// handleCover 提供 /cover/vinyl-07.jpg。
// 只认「covers 目录下、以 .jpg 结尾」的固定文件名：path.Clean 之后再做前缀
// 与后缀检查，杜绝 ../ 穿越和任意扩展名。
func handleCover(w http.ResponseWriter, r *http.Request) {
	name := path.Clean(strings.TrimPrefix(r.URL.Path, "/cover/"))
	if name == "" || strings.Contains(name, "/") || !strings.HasSuffix(name, ".jpg") {
		http.NotFound(w, r)
		return
	}
	b, err := coverFS.ReadFile("covers/" + name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	// 内置图片跟着版本走，版本变了文件名也可能变，放心长缓存
	w.Header().Set("Cache-Control", "public, max-age=2592000")
	_, _ = w.Write(b)
}
