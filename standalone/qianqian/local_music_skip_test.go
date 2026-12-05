package qianqian

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 0 字节 / 明显截断的音频不能进曲库（真机上是「黄英华 - 1st Half.mp3」1 字节）。
func TestScanLocalMusicSkipsTinyAudio(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	music := t.TempDir()
	if err := os.WriteFile(filepath.Join(music, "good - 正常.mp3"), make([]byte, 64*1024), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(music, "黄英华 - 1st Half.mp3"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	a := &App{}
	res := a.ScanLocalMusic(music)
	if res.Err != "" {
		t.Fatalf("扫描报错：%s", res.Err)
	}
	if len(res.Tracks) != 1 {
		t.Fatalf("应只剩 1 首正常文件，实际 %d 首", len(res.Tracks))
	}
	if !strings.Contains(res.Tracks[0].Name, "正常") {
		t.Fatalf("留下的是 %q", res.Tracks[0].Name)
	}
}
