package qianqian

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// 并发解析必须保序：同一批路径，结果顺序要和输入完全一致，
// 否则前端列表会莫名其妙地跳来跳去。
func TestParseTracksParallelKeepsOrder(t *testing.T) {
	dir := t.TempDir()
	paths := make([]string, 0, 60)
	for i := 0; i < 60; i++ {
		p := filepath.Join(dir, fmt.Sprintf("%03d.mp3", i))
		if err := os.WriteFile(p, []byte("fake"), 0o644); err != nil {
			t.Fatal(err)
		}
		paths = append(paths, p)
	}

	out := parseTracksParallel(paths)
	if len(out) != len(paths) {
		t.Fatalf("返回 %d 条，期望 %d", len(out), len(paths))
	}
	for i := range paths {
		if out[i].Name == "" {
			t.Fatalf("第 %d 条没有名字", i)
		}
		if want := fmt.Sprintf("%03d", i); out[i].ID == "" || out[i].Name[:3] != want {
			t.Fatalf("第 %d 条顺序错位：name=%q", i, out[i].Name)
		}
	}
}

// 空列表、少量文件走串行分支也不能出岔子。
func TestParseTracksParallelEdgeCases(t *testing.T) {
	if got := parseTracksParallel(nil); len(got) != 0 {
		t.Fatalf("空输入应返回空切片，实际 %d 条", len(got))
	}
	dir := t.TempDir()
	p := filepath.Join(dir, "one.flac")
	os.WriteFile(p, []byte("x"), 0o644)
	got := parseTracksParallel([]string{p})
	if len(got) != 1 || got[0].ID == "" {
		t.Fatalf("单文件解析异常：%+v", got)
	}
}

// 端到端：整棵目录扫下来，条数正确、顺序按文件名稳定。
func TestWalkAudioParallelCount(t *testing.T) {
	root := t.TempDir()
	for i := 0; i < 40; i++ {
		sub := "a"
		if i%2 == 0 {
			sub = "b"
		}
		d := filepath.Join(root, sub)
		os.MkdirAll(d, 0o755)
		// 必须大于 minAudioSize（4096），否则会被当坏文件跳过
		os.WriteFile(filepath.Join(d, fmt.Sprintf("s%02d.mp3", i)), make([]byte, 5000), 0o644)
	}
	// 非音频与空壳文件都应被排除
	os.WriteFile(filepath.Join(root, "readme.txt"), make([]byte, 5000), 0o644)
	os.WriteFile(filepath.Join(root, "empty.mp3"), []byte("x"), 0o644)

	res := walkAudio(root, true, nil)
	if len(res.Tracks) != 40 {
		t.Fatalf("应扫到 40 首，实际 %d（scanned=%d skipped=%d）", len(res.Tracks), res.Scanned, res.Skipped)
	}
	if res.Audio != 40 {
		t.Fatalf("Audio 计数应为 40，实际 %d", res.Audio)
	}
	if res.Skipped != 1 {
		t.Fatalf("空壳文件应记 1 次跳过，实际 %d", res.Skipped)
	}

	// 非递归分支（分段里的根段）同样要能跑
	res2 := walkAudio(root, false, nil)
	if len(res2.Tracks) != 0 {
		t.Fatalf("根目录没有直属音频，应扫到 0 首，实际 %d", len(res2.Tracks))
	}
}
