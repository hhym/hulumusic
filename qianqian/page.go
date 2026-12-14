package qianqian

import (
	"bytes"
	"compress/gzip"
	_ "embed"
	"sync"
)

// Page 是打完包的整个界面：index.html 里已经内联了全部 JS 与 CSS，
// 一个 <embed> 文件就是全部前端。
//
//go:embed page.html
var page string

func Page() string { return page }

// 页面要经本地 HTTP 服务发给 WebView，每次请求都 []byte(page) 会白拷 1.8 MB。
// 下面两份缓存都只算一次：原始字节给回退路径用，gzip 给带 Accept-Encoding 的请求用。
var (
	pageBytesOnce sync.Once
	pageBytes     []byte
	pageGzipOnce  sync.Once
	pageGzip      []byte
)

// PageBytes 是整页原始字节（只转换一次）。
func PageBytes() []byte {
	pageBytesOnce.Do(func() { pageBytes = []byte(page) })
	return pageBytes
}

// PageGzip 是整页的 gzip 版本。压缩只做一次：1.8 MB 的 HTML 里大量重复的
// 类名和转义字符，压完通常只剩一成左右，回环传输省的不多，但 WebView 那边
// 的解析入口小了，首帧更稳。
func PageGzip() []byte {
	pageGzipOnce.Do(func() {
		var buf bytes.Buffer
		buf.Grow(len(page) / 4)
		zw, err := gzip.NewWriterLevel(&buf, gzip.BestCompression)
		if err != nil {
			pageGzip = nil
			return
		}
		if _, err := zw.Write(PageBytes()); err != nil {
			pageGzip = nil
			return
		}
		if err := zw.Close(); err != nil {
			pageGzip = nil
			return
		}
		pageGzip = buf.Bytes()
	})
	return pageGzip
}

// IconPNG 是应用图标（葫芦音乐图标），透明底，600×600。
//
//go:embed icon.png
var iconPNG []byte

func IconPNG() []byte { return iconPNG }
