package qianqian

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 造一张「像 JPEG」的字节串：只要求非空且能被 base64 往返，解码失败也没关系
func fakeJPEG() []byte {
	return append([]byte{0xFF, 0xD8, 0xFF, 0xE0}, bytes.Repeat([]byte{0x42}, 600)...)
}

// id3APIC 造一个 2.3 的 APIC 帧
func id3APIC(mime string, img []byte) []byte {
	payload := []byte{3} // UTF-8
	payload = append(payload, []byte(mime)...)
	payload = append(payload, 0)               // MIME 结束
	payload = append(payload, 3)               // 图片类型：封面（正面）
	payload = append(payload, []byte("封面")...) // 描述
	payload = append(payload, 0)
	payload = append(payload, img...)

	var b bytes.Buffer
	b.WriteString("APIC")
	var sz [4]byte
	binary.BigEndian.PutUint32(sz[:], uint32(len(payload)))
	b.Write(sz[:])
	b.Write([]byte{0, 0})
	b.Write(payload)
	return b.Bytes()
}

func TestID3Cover(t *testing.T) {
	img := fakeJPEG()
	p := id3File(t, id3Frame23("TIT2", "有封面的歌"), id3APIC("image/jpeg", img))

	lite := readFileTags(p)
	if !lite.HasCover {
		t.Fatal("scan 阶段应该标出「有封面」")
	}
	if len(lite.Cover) != 0 {
		t.Fatal("scan 阶段不该把图读进内存")
	}

	full := readFileWithCover(p)
	if !full.HasCover || !bytes.Equal(full.Cover, img) {
		t.Fatalf("取图失败：%d 字节", len(full.Cover))
	}
	if full.CoverMIME != "image/jpeg" {
		t.Fatalf("MIME 解错：%q", full.CoverMIME)
	}
}

func flacPictureBlob(img []byte, mime string) []byte {
	var b bytes.Buffer
	var n [4]byte
	binary.BigEndian.PutUint32(n[:], 3) // 类型：封面
	b.Write(n[:])
	binary.BigEndian.PutUint32(n[:], uint32(len(mime)))
	b.Write(n[:])
	b.WriteString(mime)
	binary.BigEndian.PutUint32(n[:], 0) // 描述长度
	b.Write(n[:])
	for _, v := range []uint32{600, 600, 24, 0} { // 宽 高 色深 色数
		binary.BigEndian.PutUint32(n[:], v)
		b.Write(n[:])
	}
	binary.BigEndian.PutUint32(n[:], uint32(len(img)))
	b.Write(n[:])
	b.Write(img)
	return b.Bytes()
}

func TestFLACCover(t *testing.T) {
	img := fakeJPEG()
	blob := flacPictureBlob(img, "image/png")
	sz := len(blob)
	f := []byte("fLaC")
	f = append(f, 0x80|6, byte(sz>>16), byte(sz>>8), byte(sz))
	f = append(f, blob...)
	p := filepath.Join(t.TempDir(), "c.flac")
	if err := os.WriteFile(p, f, 0o644); err != nil {
		t.Fatal(err)
	}
	tg := readFileWithCover(p)
	if !tg.HasCover || !bytes.Equal(tg.Cover, img) {
		t.Fatalf("FLAC 封面解错：has=%v len=%d", tg.HasCover, len(tg.Cover))
	}
	if tg.CoverMIME != "image/png" {
		t.Fatalf("FLAC 封面 MIME = %q", tg.CoverMIME)
	}
}

func TestOggOpus(t *testing.T) {
	img := fakeJPEG()
	blob := flacPictureBlob(img, "image/jpeg")

	var vc bytes.Buffer
	var n [4]byte
	vendor := "libopus"
	binary.LittleEndian.PutUint32(n[:], uint32(len(vendor)))
	vc.Write(n[:])
	vc.WriteString(vendor)
	entries := []string{"TITLE=暗涌", "ARTIST=王菲", "METADATA_BLOCK_PICTURE=" + base64.StdEncoding.EncodeToString(blob)}
	binary.LittleEndian.PutUint32(n[:], uint32(len(entries)))
	vc.Write(n[:])
	for _, e := range entries {
		binary.LittleEndian.PutUint32(n[:], uint32(len(e)))
		vc.Write(n[:])
		vc.WriteString(e)
	}

	var f bytes.Buffer
	f.Write([]byte("OggS\x00\x02")) // 页头开头（后面随手补几个 0 让结构像样）
	f.Write(bytes.Repeat([]byte{0}, 20))
	f.WriteString("OpusHead")
	f.Write(bytes.Repeat([]byte{0}, 11))
	f.WriteString("OpusTags")
	f.Write(vc.Bytes())

	p := filepath.Join(t.TempDir(), "d.opus")
	if err := os.WriteFile(p, f.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	tg := readFileWithCover(p)
	if tg.Title != "暗涌" || tg.Artist != "王菲" {
		t.Fatalf("Opus 文字标签解错：%+v", tg)
	}
	if !tg.HasCover || !bytes.Equal(tg.Cover, img) {
		t.Fatalf("Opus 封面解错：has=%v len=%d", tg.HasCover, len(tg.Cover))
	}
}

func TestMP4Cover(t *testing.T) {
	img := fakeJPEG()
	box := func(name string, body []byte) []byte {
		var b bytes.Buffer
		var sz [4]byte
		binary.BigEndian.PutUint32(sz[:], uint32(8+len(body)))
		b.Write(sz[:])
		b.WriteString(name)
		b.Write(body)
		return b.Bytes()
	}
	// data 盒子：4 字节 version/flags（13 = JPEG）+ 4 字节 locale + 图
	payload := []byte{0, 0, 0, 13, 0, 0, 0, 0}
	payload = append(payload, img...)
	var ilst bytes.Buffer
	ilst.Write(box("covr", box("data", payload)))
	var meta bytes.Buffer
	meta.Write([]byte{0, 0, 0, 0})
	meta.Write(box("ilst", ilst.Bytes()))
	var udta bytes.Buffer
	udta.Write(box("meta", meta.Bytes()))
	var moov bytes.Buffer
	moov.Write(box("udta", udta.Bytes()))
	file := box("moov", moov.Bytes())

	p := filepath.Join(t.TempDir(), "e.m4a")
	if err := os.WriteFile(p, file, 0o644); err != nil {
		t.Fatal(err)
	}
	tg := readFileWithCover(p)
	if !tg.HasCover || !bytes.Equal(tg.Cover, img) {
		t.Fatalf("M4A 封面解错：has=%v len=%d", tg.HasCover, len(tg.Cover))
	}
	if tg.CoverMIME != "image/jpeg" {
		t.Fatalf("M4A 封面 MIME = %q", tg.CoverMIME)
	}
}

// 端到端：授权目录里的 mp3 → /cover/loc?id=... 返回图片，并落进 covers 缓存
func TestLocalCoverHandler(t *testing.T) {
	dir := t.TempDir()
	audio := filepath.Join(dir, "封面测试.mp3")
	if err := os.WriteFile(audio, id3FileBodyWithCover(t), 0o644); err != nil {
		t.Fatal(err)
	}
	// 数据目录换成临时目录，别写到用户真实的 .hulu-music 里
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	setLocalRoots([]string{dir})

	tr := localTrack(audio)
	if tr.Cover == "" {
		t.Fatal("有封面的曲目应当带上 /cover/loc 地址")
	}
	id := strings.TrimPrefix(tr.Cover, "/cover/loc?id=")

	req := httptest.NewRequest("GET", tr.Cover, nil)
	w := httptest.NewRecorder()
	handleLocalCover(w, req)
	if w.Code != 200 {
		t.Fatalf("封面请求应 200，得到 %d", w.Code)
	}
	if ct := w.Header().Get("Content-Type"); !strings.HasPrefix(ct, "image/") {
		t.Fatalf("Content-Type = %q", ct)
	}
	if w.Body.Len() == 0 {
		t.Fatal("返回了空图")
	}
	if _, ok := findCachedCover(localCoverKey(id)); !ok {
		t.Fatal("封面应当已落盘缓存")
	}

	// 越权路径不能取图
	bad := httptest.NewRequest("GET", "/cover/loc?id=loc:"+base64.RawURLEncoding.EncodeToString([]byte("/etc/passwd")), nil)
	w2 := httptest.NewRecorder()
	handleLocalCover(w2, bad)
	if w2.Code != 404 {
		t.Fatalf("越权路径应 404，得到 %d", w2.Code)
	}
}

func id3FileBodyWithCover(t *testing.T) []byte {
	t.Helper()
	body := append(id3Frame23("TIT2", "封面测试"), id3APIC("image/jpeg", fakeJPEG())...)
	var hdr bytes.Buffer
	hdr.WriteString("ID3")
	hdr.Write([]byte{3, 0, 0})
	n := len(body)
	hdr.Write([]byte{byte(n >> 21 & 0x7f), byte(n >> 14 & 0x7f), byte(n >> 7 & 0x7f), byte(n & 0x7f)})
	return append(hdr.Bytes(), body...)
}
