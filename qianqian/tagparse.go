package qianqian

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf16"
)

/* 本地曲库的标签读取。

   以前只按文件名拆「艺人 - 歌名」，碰上「01.flac」「track01.m4a」这种
   就只剩个数字；专辑名也一直是文件夹名。这里补上三种主流容器的标签：
   ID3v2（mp3/ape/wma 常见，2.2/2.3/2.4 都认）、FLAC 的 VorbisComment、
   MP4/M4A 的 ilst。读不到就返回空，调用方沿用文件名那套，不会更差。

   只读标签，不读封面（APIC 动辄几百 KB，1658 首要几十秒，不值）。
   单文件读取上限 id3MaxScan，够覆盖绝大多数标签区。 */

const (
	id3MaxScan  = 512 << 10 // ID3v2 帧区上限（内嵌封面很大的就只认前面的字段）
	mp4HeadScan = 512 << 10 // m4a 的 moov 一般在前段（faststart）
)

// fileTags 是从标签里直接拿到的字段，空值表示没写。
type fileTags struct {
	Title  string
	Artist string
	Album  string
	Track  int
	Year   string
}

// readFileTags 按扩展名挑解析器。任何异常都返回空结构，绝不报错。
func readFileTags(p string) fileTags {
	ext := strings.ToLower(filepath.Ext(p))
	switch ext {
	case ".mp3", ".ape", ".wma", ".aac":
		return readID3(p)
	case ".flac":
		return readFLAC(p)
	case ".m4a", ".mp4", ".m4b":
		return readMP4Tags(p)
	}
	return fileTags{}
}

// head 读文件前 n 字节（不够就有多少给多少）。
func head(p string, n int64) []byte {
	f, err := os.Open(p)
	if err != nil {
		return nil
	}
	defer f.Close()
	if st, err := f.Stat(); err == nil && st.Size() < n {
		n = st.Size()
	}
	buf := make([]byte, n)
	k, _ := f.Read(buf)
	return buf[:k]
}

// ---------- ID3v2 ----------

func syncSafe(b []byte) int {
	if len(b) < 4 {
		return 0
	}
	return int(b[0]&0x7f)<<21 | int(b[1]&0x7f)<<14 | int(b[2]&0x7f)<<7 | int(b[3]&0x7f)
}

func readID3(p string) fileTags {
	var t fileTags
	// 两段读：先看 10 字节头拿到标签区大小，只读需要的那一段。
	// 1658 首歌一次性扫，能少读就少读。
	tiny := head(p, 10)
	if len(tiny) < 10 || string(tiny[:3]) != "ID3" {
		return t
	}
	size := syncSafe(tiny[6:10])
	want := int64(10 + size)
	if want > id3MaxScan {
		want = id3MaxScan
	}
	b := head(p, want)
	if len(b) < 10 {
		return t
	}
	ver := b[3]
	flags := b[5]
	end := 10 + size
	if end > len(b) {
		end = len(b)
	}
	body := b[10:end]
	// 扩展头：v2.3 是 4 字节大小（不含自己），v2.4 是 syncsafe
	if flags&0x40 != 0 {
		switch {
		case ver >= 4 && len(body) >= 4:
			body = body[4+syncSafe(body[:4]):]
		case len(body) >= 4:
			n := int(binary.BigEndian.Uint32(body[:4]))
			if 4+n <= len(body) {
				body = body[4+n:]
			}
		}
	}

	idLen := 4
	if ver <= 2 {
		idLen = 3
	}
	for pos := 0; pos+idLen <= len(body); {
		id := string(body[pos : pos+idLen])
		if strings.Trim(id, "\x00") == "" {
			break // 走到 padding
		}
		var fsz int
		var hdr int
		if idLen == 3 {
			if pos+6 > len(body) {
				break
			}
			fsz = int(body[pos+3])<<16 | int(body[pos+4])<<8 | int(body[pos+5])
			hdr = 6
		} else {
			if pos+10 > len(body) {
				break
			}
			if ver >= 4 {
				fsz = syncSafe(body[pos+4 : pos+8])
			} else {
				fsz = int(binary.BigEndian.Uint32(body[pos+4 : pos+8]))
			}
			hdr = 10
		}
		if fsz <= 0 || pos+hdr+fsz > len(body) {
			break
		}
		payload := body[pos+hdr : pos+hdr+fsz]
		switch id {
		case "TIT2", "TT2":
			t.Title = id3Text(payload)
		case "TPE1", "TP1":
			t.Artist = id3Text(payload)
		case "TALB", "TAL":
			t.Album = id3Text(payload)
		case "TRCK", "TRK":
			t.Track = parseTrackNo(id3Text(payload))
		case "TYER", "TDRC", "TYE":
			t.Year = firstFour(id3Text(payload))
		}
		pos += hdr + fsz
	}
	return t
}

// id3Text 按帧首字节的编码解文本（0 latin1、1 utf16+BOM、2 utf16BE、3 utf8）。
func id3Text(b []byte) string {
	if len(b) == 0 {
		return ""
	}
	enc := b[0]
	data := b[1:]
	var s string
	switch enc {
	case 1:
		s = decodeUTF16(data, true)
	case 2:
		s = decodeUTF16(data, false)
	case 3:
		s = string(data)
	default:
		// latin1：逐字节转 rune，中文标签不会用这个编码，够用
		rs := make([]rune, 0, len(data))
		for _, c := range data {
			rs = append(rs, rune(c))
		}
		s = string(rs)
	}
	// 去掉帧尾填充和 2.4 那种多值分隔里的空串
	if i := strings.IndexByte(s, 0); i >= 0 {
		s = s[:i]
	}
	return cleanTag(s)
}

func decodeUTF16(b []byte, bom bool) string {
	if len(b) < 2 {
		return ""
	}
	bigEndian := false
	if bom {
		switch {
		case b[0] == 0xFE && b[1] == 0xFF:
			bigEndian = true
			b = b[2:]
		case b[0] == 0xFF && b[1] == 0xFE:
			b = b[2:]
		}
	}
	n := len(b) / 2
	u := make([]uint16, 0, n)
	for i := 0; i < n; i++ {
		if bigEndian {
			u = append(u, uint16(b[2*i])<<8|uint16(b[2*i+1]))
		} else {
			u = append(u, uint16(b[2*i+1])<<8|uint16(b[2*i]))
		}
	}
	return string(utf16.Decode(u))
}

func parseTrackNo(s string) int {
	s = strings.TrimSpace(s)
	if i := strings.IndexAny(s, "/-"); i > 0 {
		s = s[:i]
	}
	n, err := strconv.Atoi(strings.TrimSpace(s))
	if err != nil || n < 0 || n > 9999 {
		return 0
	}
	return n
}

func firstFour(s string) string {
	s = strings.TrimSpace(s)
	if len(s) >= 4 {
		return s[:4]
	}
	return s
}

// ---------- FLAC ----------

func readFLAC(p string) fileTags {
	var t fileTags
	b := head(p, id3MaxScan)
	if len(b) < 8 || string(b[:4]) != "fLaC" {
		return t
	}
	pos := 4
	for pos+4 <= len(b) {
		h := b[pos]
		last := h&0x80 != 0
		typ := h & 0x7f
		sz := int(b[pos+1])<<16 | int(b[pos+2])<<8 | int(b[pos+3])
		pos += 4
		if sz < 0 || pos+sz > len(b) {
			break
		}
		if typ == 4 {
			parseVorbisComment(b[pos:pos+sz], &t)
		}
		pos += sz
		if last {
			break
		}
	}
	return t
}

func parseVorbisComment(b []byte, t *fileTags) {
	pos := 0
	readU32 := func() (int, bool) {
		if pos+4 > len(b) {
			return 0, false
		}
		n := int(binary.LittleEndian.Uint32(b[pos : pos+4]))
		pos += 4
		return n, true
	}
	vlen, ok := readU32()
	if !ok || pos+vlen > len(b) {
		return
	}
	pos += vlen // 跳过 vendor
	count, ok := readU32()
	if !ok {
		return
	}
	for i := 0; i < count; i++ {
		n, ok := readU32()
		if !ok || pos+n > len(b) {
			return
		}
		kv := string(b[pos : pos+n])
		pos += n
		eq := strings.IndexByte(kv, '=')
		if eq <= 0 {
			continue
		}
		k := strings.ToUpper(strings.TrimSpace(kv[:eq]))
		v := cleanTag(kv[eq+1:])
		if v == "" {
			continue
		}
		switch k {
		case "TITLE":
			if t.Title == "" {
				t.Title = v
			}
		case "ARTIST":
			if t.Artist == "" {
				t.Artist = v
			}
		case "ALBUM":
			if t.Album == "" {
				t.Album = v
			}
		case "TRACKNUMBER":
			if t.Track == 0 {
				t.Track = parseTrackNo(v)
			}
		case "DATE":
			if t.Year == "" {
				t.Year = firstFour(v)
			}
		}
	}
}

// ---------- MP4 / M4A ----------

func readMP4Tags(p string) fileTags {
	var t fileTags
	b := head(p, mp4HeadScan)
	if len(b) < 8 {
		return t
	}
	// 只在 moov 里找，避免把 mdat 里的随机字节当成标签
	moov := findBox(b, "moov")
	if moov == nil {
		return t
	}
	if v := mp4Atom(moov, "\xa9nam"); v != "" {
		t.Title = v
	}
	if v := mp4Atom(moov, "\xa9ART"); v != "" {
		t.Artist = v
	}
	if v := mp4Atom(moov, "\xa9alb"); v != "" {
		t.Album = v
	}
	if v := mp4Atom(moov, "\xa9day"); v != "" {
		t.Year = firstFour(v)
	}
	if v := mp4Atom(moov, "trkn"); v != "" {
		t.Track = parseTrackNo(v)
	}
	return t
}

// findBox 在 b 里按 box 结构顺序走，返回指定 type 的负载，找不到返回 nil。
func findBox(b []byte, typ string) []byte {
	pos := 0
	for pos+8 <= len(b) {
		sz := int(binary.BigEndian.Uint32(b[pos : pos+4]))
		boxType := string(b[pos+4 : pos+8])
		hdr := 8
		if sz == 1 && pos+16 <= len(b) {
			// 64 位大小
			sz = int(binary.BigEndian.Uint64(b[pos+8 : pos+16]))
			hdr = 16
		}
		if sz == 0 {
			sz = len(b) - pos // 一直到文件尾
		}
		if sz < hdr || pos+sz > len(b) {
			break
		}
		if boxType == typ {
			return b[pos+hdr : pos+sz]
		}
		pos += sz
	}
	return nil
}

// mp4Atom 在 moov 里找 ilst 的某个原子，取 data 里的文本。
// 不走完整盒子树（ilst 里还有 meta 的四字节版本位），直接按标记找，
// 找到后紧跟着的应该是 data 盒子。
func mp4Atom(moov []byte, atom string) string {
	s := string(moov)
	idx := strings.Index(s, atom)
	if idx < 0 {
		return ""
	}
	rest := moov[idx+len(atom):]
	data := findBox(rest, "data")
	if data == nil || len(data) < 8 {
		return ""
	}
	// data: 4 字节 version/flags + 4 字节 locale，后面才是值
	payload := data[8:]
	// trkn 是二进制（0,0,曲序,总曲数,0,0），文本原子才是 UTF-8
	if atom == "trkn" {
		if len(data) >= 12 {
			return strconv.Itoa(int(data[10]))
		}
		return ""
	}
	return cleanTag(string(payload))
}

// cleanTag 去掉控制字符、首尾空白，并把连续的空白压成一个空格。
func cleanTag(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s)
	s = strings.Join(strings.Fields(s), " ")
	return strings.TrimSpace(s)
}
