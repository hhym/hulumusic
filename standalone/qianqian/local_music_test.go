package qianqian

import "testing"

// 本地曲目名清洗：序号前缀、各种连接符、别误伤 A-Lin 这类名字。
func TestLocalTrackParse(t *testing.T) {
	cases := []struct {
		file, name, artist string
	}{
		{"D:/m/0160广场舞.flac", "广场舞", ""},
		{"D:/m/0886二人转刘和刚.mp3", "二人转刘和刚", ""},
		{"D:/m/03 - 陈奕迅 - 富士山下.flac", "富士山下", "陈奕迅"},
		{"D:/m/陈奕迅 - 富士山下.flac", "富士山下", "陈奕迅"},
		{"D:/m/陈奕迅–富士山下.flac", "富士山下", "陈奕迅"},
		{"D:/m/周杰伦-稻香.mp3", "稻香", "周杰伦"},
		{"D:/m/A-Lin - 给我一个理由忘记.mp3", "给我一个理由忘记", "A-Lin"},
		{"D:/m/A-Lin.mp3", "A-Lin", ""},
		{"D:/m/2002年的第一场雪.mp3", "2002年的第一场雪", ""},
		{"D:/m/07.七里香.mp3", "七里香", ""},
		{"D:/m/0886二人转刘和刚 - .mp3", "二人转刘和刚", ""},
	}
	for _, c := range cases {
		tr := localTrack(c.file)
		if tr.Name != c.name || tr.Artist != c.artist {
			t.Errorf("%s => name=%q artist=%q, want name=%q artist=%q",
				c.file, tr.Name, tr.Artist, c.name, c.artist)
		}
	}
}
