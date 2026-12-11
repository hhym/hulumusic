package qianqian

import (
	"bytes"
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
)

// 造一个 ID3v2.3 帧（文本帧，编码 3 = UTF-8）
func id3Frame23(id string, text string) []byte {
	payload := append([]byte{3}, []byte(text)...)
	var b bytes.Buffer
	b.WriteString(id)
	var sz [4]byte
	binary.BigEndian.PutUint32(sz[:], uint32(len(payload)))
	b.Write(sz[:])
	b.Write([]byte{0, 0}) // flags
	b.Write(payload)
	return b.Bytes()
}

func id3File(t *testing.T, frames ...[]byte) string {
	t.Helper()
	var body bytes.Buffer
	for _, f := range frames {
		body.Write(f)
	}
	var hdr bytes.Buffer
	hdr.WriteString("ID3")
	hdr.Write([]byte{3, 0, 0}) // v2.3, 无 flags
	n := body.Len()
	hdr.Write([]byte{byte(n >> 21 & 0x7f), byte(n >> 14 & 0x7f), byte(n >> 7 & 0x7f), byte(n & 0x7f)})
	p := filepath.Join(t.TempDir(), "01.mp3")
	if err := os.WriteFile(p, append(hdr.Bytes(), body.Bytes()...), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestReadID3v23(t *testing.T) {
	p := id3File(t,
		id3Frame23("TIT2", "夜空中最亮的星"),
		id3Frame23("TPE1", "逃跑计划"),
		id3Frame23("TALB", "世界"),
		id3Frame23("TRCK", "3/12"),
		id3Frame23("TYER", "2011"),
	)
	tg := readFileTags(p)
	if tg.Title != "夜空中最亮的星" {
		t.Errorf("Title = %q", tg.Title)
	}
	if tg.Artist != "逃跑计划" {
		t.Errorf("Artist = %q", tg.Artist)
	}
	if tg.Album != "世界" {
		t.Errorf("Album = %q", tg.Album)
	}
	if tg.Track != 3 {
		t.Errorf("Track = %d", tg.Track)
	}
	if tg.Year != "2011" {
		t.Errorf("Year = %q", tg.Year)
	}
}

func TestReadID3UTF16(t *testing.T) {
	// 编码 1：UTF-16 带 BOM（小端）
	payload := []byte{1, 0xFF, 0xFE}
	for _, r := range "晴天" {
		payload = append(payload, byte(r), byte(r>>8))
	}
	frame := func() []byte {
		var b bytes.Buffer
		b.WriteString("TIT2")
		var sz [4]byte
		binary.BigEndian.PutUint32(sz[:], uint32(len(payload)))
		b.Write(sz[:])
		b.Write([]byte{0, 0})
		b.Write(payload)
		return b.Bytes()
	}()
	p := id3File(t, frame)
	if tg := readFileTags(p); tg.Title != "晴天" {
		t.Fatalf("UTF-16 标题解错：%q", tg.Title)
	}
}

func TestReadFLACVorbis(t *testing.T) {
	var vc bytes.Buffer
	vendor := "reference libFLAC"
	var n [4]byte
	binary.LittleEndian.PutUint32(n[:], uint32(len(vendor)))
	vc.Write(n[:])
	vc.WriteString(vendor)
	entries := []string{"TITLE=海阔天空", "ARTIST=Beyond", "ALBUM=乐与怒", "TRACKNUMBER=2", "DATE=1993-05-01"}
	binary.LittleEndian.PutUint32(n[:], uint32(len(entries)))
	vc.Write(n[:])
	for _, e := range entries {
		binary.LittleEndian.PutUint32(n[:], uint32(len(e)))
		vc.Write(n[:])
		vc.WriteString(e)
	}

	var f bytes.Buffer
	f.WriteString("fLaC")
	// STREAMINFO 占位（type 0，非最后一块）
	f.Write([]byte{0, 0, 0, 4})
	f.Write([]byte{0, 0, 0, 0})
	// VORBIS_COMMENT（type 4，最后一块）
	sz := vc.Len()
	f.Write([]byte{0x80 | 4, byte(sz >> 16), byte(sz >> 8), byte(sz)})
	f.Write(vc.Bytes())

	p := filepath.Join(t.TempDir(), "x.flac")
	if err := os.WriteFile(p, f.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	tg := readFileTags(p)
	if tg.Title != "海阔天空" || tg.Artist != "Beyond" || tg.Album != "乐与怒" {
		t.Fatalf("FLAC 标签解错：%+v", tg)
	}
	if tg.Track != 2 || tg.Year != "1993" {
		t.Fatalf("FLAC 序号/年份解错：%+v", tg)
	}
}

func TestReadMP4Tags(t *testing.T) {
	data := func(text string) []byte {
		var b bytes.Buffer
		payload := append([]byte{0, 0, 0, 1, 0, 0, 0, 0}, []byte(text)...)
		var sz [4]byte
		binary.BigEndian.PutUint32(sz[:], uint32(8+len(payload)))
		b.Write(sz[:])
		b.WriteString("data")
		b.Write(payload)
		return b.Bytes()
	}
	atom := func(name string, body []byte) []byte {
		var b bytes.Buffer
		var sz [4]byte
		binary.BigEndian.PutUint32(sz[:], uint32(8+len(body)))
		b.Write(sz[:])
		b.WriteString(name)
		b.Write(body)
		return b.Bytes()
	}
	var ilst bytes.Buffer
	ilst.Write(atom("\xa9nam", data("稻香")))
	ilst.Write(atom("\xa9ART", data("周杰伦")))
	ilst.Write(atom("\xa9alb", data("魔杰座")))
	var meta bytes.Buffer
	meta.Write([]byte{0, 0, 0, 0}) // version/flags
	meta.Write(atom("ilst", ilst.Bytes()))
	var udta bytes.Buffer
	udta.Write(atom("meta", meta.Bytes()))
	var moov bytes.Buffer
	moov.Write(atom("udta", udta.Bytes()))
	// 文件前面塞一个假的 ftyp
	var file bytes.Buffer
	file.Write(atom("ftyp", []byte("M4A \x00\x00\x00\x00")))
	file.Write(atom("moov", moov.Bytes()))

	p := filepath.Join(t.TempDir(), "y.m4a")
	if err := os.WriteFile(p, file.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	tg := readFileTags(p)
	if tg.Title != "稻香" || tg.Artist != "周杰伦" || tg.Album != "魔杰座" {
		t.Fatalf("M4A 标签解错：%+v", tg)
	}
}

func TestLocalTrackPrefersTags(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "01.mp3")
	body := id3FileBody(t)
	if err := os.WriteFile(p, body, 0o644); err != nil {
		t.Fatal(err)
	}
	tr := localTrack(p)
	if tr.Name != "夜空中最亮的星" {
		t.Fatalf("应该用标签里的歌名，得到 %q", tr.Name)
	}
	if tr.Artist != "逃跑计划" {
		t.Fatalf("应该用标签里的艺人，得到 %q", tr.Artist)
	}
	// 没有标签时仍然按文件名兜底
	plain := filepath.Join(dir, "张三 - 你好.mp3")
	os.WriteFile(plain, []byte("not really mp3"), 0o644)
	tr2 := localTrack(plain)
	if tr2.Name != "你好" || tr2.Artist != "张三" {
		t.Fatalf("文件名兜底失效：%+v", tr2)
	}
}

func id3FileBody(t *testing.T) []byte {
	t.Helper()
	var body, hdr bytes.Buffer
	for _, f := range [][]byte{
		id3Frame23("TIT2", "夜空中最亮的星"),
		id3Frame23("TPE1", "逃跑计划"),
	} {
		body.Write(f)
	}
	hdr.WriteString("ID3")
	hdr.Write([]byte{3, 0, 0})
	n := body.Len()
	hdr.Write([]byte{byte(n >> 21 & 0x7f), byte(n >> 14 & 0x7f), byte(n >> 7 & 0x7f), byte(n & 0x7f)})
	return append(hdr.Bytes(), body.Bytes()...)
}
