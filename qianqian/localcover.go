package qianqian

import (
	"bytes"
	"crypto/sha1"
	"encoding/hex"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

/* 本地曲目封面。

   标签里带图（ID3 APIC / FLAC PICTURE / M4A covr / OGG 的
   METADATA_BLOCK_PICTURE），以前一律丢掉，列表里就是一排灰块。现在：

   1. 扫描曲库时只标记「这张有图」，不读图本身——1658 首全读会吃掉几百 MB；
   2. 曲目 Cover 写成相对地址 /cover/loc?id=<trackID>，前端不用管端口；
   3. 图第一次上屏时才现解，解完缩到 480px 存 JPEG 到 <dataDir>/covers/，
      下次直接读文件。缓存按 id 的 sha1 命名，一个文件一首歌，好清也好查。

   为什么缩图：APE/FLAC 里 1200×1200 的原图动辄 1.5 MB，1658 首就是 2.4 GB；
   缩完一般 40~70 KB，列表和播放页都够看。 */

const (
	coverCacheMax   = 480  // 长边上限（像素）
	coverJPEGQ      = 88   // 缩图后质量
	coverCacheLimit = 1800 // 缓存文件数上限，超了按修改时间清旧的
)

func coverCacheDir() string {
	dir := filepath.Join(dataDir(), "covers")
	os.MkdirAll(dir, 0o755)
	return dir
}

// localCoverKey 用 track id 算缓存名：同一首歌无论路径怎么被 URL 编码都稳定。
func localCoverKey(id string) string {
	sum := sha1.Sum([]byte(id))
	return hex.EncodeToString(sum[:])
}

// findCachedCover 在缓存目录里找这个 key 已经落盘的文件。
func findCachedCover(key string) (string, bool) {
	for _, ext := range []string{".jpg", ".png", ".webp", ".gif", ".bmp"} {
		p := filepath.Join(coverCacheDir(), key+ext)
		if st, err := os.Stat(p); err == nil && st.Size() > 0 {
			return p, true
		}
	}
	return "", false
}

// handleLocalCover 提供 /cover/loc?id=loc:<base64路径>。
// 只认数据目录与已授权音乐目录里的文件，且必须能被标签解析出图。
func handleLocalCover(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	if id == "" {
		http.NotFound(w, r)
		return
	}
	key := localCoverKey(id)
	if p, ok := findCachedCover(key); ok {
		serveCoverFile(w, r, p)
		return
	}
	path, err := localTrackPath(id)
	if err != nil || !pathAllowed(path) {
		http.NotFound(w, r)
		return
	}
	tg := readFileWithCover(path)
	if !tg.HasCover || len(tg.Cover) == 0 {
		http.NotFound(w, r)
		return
	}
	data, ext := shrinkCover(tg.Cover)
	dst := filepath.Join(coverCacheDir(), key+ext)
	// 先写临时文件再改名：两个窗口同时要图时不会读到写了一半的文件
	tmp := dst + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err == nil {
		os.Rename(tmp, dst)
	}
	w.Header().Set("Content-Type", mimeOfExt(ext))
	w.Header().Set("Cache-Control", "public, max-age=2592000")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Write(data)
	trimCoverCache()
}

func serveCoverFile(w http.ResponseWriter, r *http.Request, p string) {
	b, err := os.ReadFile(p)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", mimeOfExt(filepath.Ext(p)))
	w.Header().Set("Cache-Control", "public, max-age=2592000")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Write(b)
}

func mimeOfExt(ext string) string {
	switch strings.ToLower(ext) {
	case ".png":
		return "image/png"
	case ".webp":
		return "image/webp"
	case ".gif":
		return "image/gif"
	case ".bmp":
		return "image/bmp"
	}
	return "image/jpeg"
}

// shrinkCover 解码后按长边缩到 coverCacheMax 再编成 JPEG；
// 解不动的（CMYK、奇怪编码）原样返回，扩展名按 MIME 猜。
func shrinkCover(raw []byte) ([]byte, string) {
	img, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return raw, ".jpg"
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	if w <= 0 || h <= 0 {
		return raw, ".jpg"
	}
	long := w
	if h > long {
		long = h
	}
	if long > coverCacheMax {
		nw := w * coverCacheMax / long
		nh := h * coverCacheMax / long
		if nw < 1 {
			nw = 1
		}
		if nh < 1 {
			nh = 1
		}
		img = areaResize(img, nw, nh)
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: coverJPEGQ}); err != nil {
		return raw, ".jpg"
	}
	return out.Bytes(), ".jpg"
}

// areaResize 用区域平均缩图。
// 标准库没有缩放，这里自己做一个：每个目标像素取源图对应方块的平均色。
// 缩小时效果比最近邻好得多（封面缩略图最怕锯齿），代码也就几十行。
func areaResize(src image.Image, nw, nh int) image.Image {
	sb := src.Bounds()
	sw, sh := sb.Dx(), sb.Dy()
	dst := image.NewRGBA(image.Rect(0, 0, nw, nh))
	for y := 0; y < nh; y++ {
		y0 := sb.Min.Y + y*sh/nh
		y1 := sb.Min.Y + (y+1)*sh/nh
		if y1 <= y0 {
			y1 = y0 + 1
		}
		for x := 0; x < nw; x++ {
			x0 := sb.Min.X + x*sw/nw
			x1 := sb.Min.X + (x+1)*sw/nw
			if x1 <= x0 {
				x1 = x0 + 1
			}
			var r, g, b, a, n uint32
			for yy := y0; yy < y1; yy++ {
				for xx := x0; xx < x1; xx++ {
					cr, cg, cb, ca := src.At(xx, yy).RGBA()
					r += cr >> 8
					g += cg >> 8
					b += cb >> 8
					a += ca >> 8
					n++
				}
			}
			if n == 0 {
				continue
			}
			dst.Set(x, y, color.RGBA{R: uint8(r / n), G: uint8(g / n), B: uint8(b / n), A: uint8(a / n)})
		}
	}
	return dst
}

// trimCoverCache 缓存文件超过上限时按修改时间删掉最旧的一批。
func trimCoverCache() {
	dir := coverCacheDir()
	ents, err := os.ReadDir(dir)
	if err != nil || len(ents) <= coverCacheLimit {
		return
	}
	type item struct {
		p   string
		mod int64
	}
	list := make([]item, 0, len(ents))
	for _, e := range ents {
		if e.IsDir() || strings.HasSuffix(e.Name(), ".tmp") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		list = append(list, item{filepath.Join(dir, e.Name()), info.ModTime().Unix()})
	}
	if len(list) <= coverCacheLimit {
		return
	}
	sort.Slice(list, func(i, j int) bool { return list[i].mod < list[j].mod })
	drop := len(list) - coverCacheLimit + coverCacheLimit/10
	for i := 0; i < drop && i < len(list); i++ {
		os.Remove(list[i].p)
	}
}
