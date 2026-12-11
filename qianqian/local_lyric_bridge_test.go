package qianqian

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

func bridgeTrack(t *testing.T, dir, name string) Track {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, []byte("fake audio payload"), 0o644); err != nil {
		t.Fatal(err)
	}
	return Track{
		ID:       "loc:" + base64.RawURLEncoding.EncodeToString([]byte(p)),
		Name:     name,
		Artist:   "某艺人",
		Album:    "某专辑",
		Duration: 213,
	}
}

// 包级缓存跨用例共享，每个用例开头清一次。
func resetLyricBridgeCache(t *testing.T) {
	t.Helper()
	lyricBridgePrevBytes, lyricBridgePrevMap = nil, nil
}

func readBridge(t *testing.T) lyricBridgeIndex {
	t.Helper()
	b, err := os.ReadFile(lyricBridgePath())
	if err != nil {
		t.Fatalf("索引没写出来: %v", err)
	}
	var idx lyricBridgeIndex
	if err := json.Unmarshal(b, &idx); err != nil {
		t.Fatalf("索引不是合法 JSON: %v", err)
	}
	return idx
}

// 写入后按给定曲目顺序落盘，first 那首排最前。
func TestLyricBridgeHeadFirst(t *testing.T) {
	resetLyricBridgeCache(t)
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	music := t.TempDir()
	a := bridgeTrack(t, music, "a.mp3")
	b := bridgeTrack(t, music, "b.mp3")
	c := bridgeTrack(t, music, "c.mp3")

	n, errMsg := writeLyricBridgeIndex([]Track{a, b, c}, c.ID)
	if errMsg != "" {
		t.Fatalf("写入失败: %s", errMsg)
	}
	if n != 3 {
		t.Fatalf("写入条数 = %d，想要 3", n)
	}
	idx := readBridge(t)
	if len(idx.Tracks) != 3 {
		t.Fatalf("索引条数 = %d，想要 3", len(idx.Tracks))
	}
	if filepath.Base(idx.Tracks[0].Path) != "c.mp3" {
		t.Fatalf("首条 = %s，想要 c.mp3", idx.Tracks[0].Path)
	}
	if idx.Tracks[1].Path != mustPath(t, a) || idx.Tracks[2].Path != mustPath(t, b) {
		t.Fatalf("其余顺序不对: %+v", idx.Tracks)
	}
	if idx.Version != 2 {
		t.Fatalf("version = %d，想要 2", idx.Version)
	}
}

func mustPath(t *testing.T, tr Track) string {
	t.Helper()
	p, err := localTrackPath(tr.ID)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// 同一份曲库再写一次：内容没变就不该动文件（避免插件读到半截 JSON）。
func TestLyricBridgeSkipUnchanged(t *testing.T) {
	resetLyricBridgeCache(t)
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	music := t.TempDir()
	a := bridgeTrack(t, music, "a.mp3")
	b := bridgeTrack(t, music, "b.mp3")

	if _, e := writeLyricBridgeIndex([]Track{a, b}, ""); e != "" {
		t.Fatalf("首写失败: %s", e)
	}
	st1, err := os.Stat(lyricBridgePath())
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(20 * time.Millisecond)

	if _, e := writeLyricBridgeIndex([]Track{a, b}, ""); e != "" {
		t.Fatalf("二写失败: %s", e)
	}
	st2, err := os.Stat(lyricBridgePath())
	if err != nil {
		t.Fatal(err)
	}
	if !st1.ModTime().Equal(st2.ModTime()) {
		t.Fatalf("内容没变却重写了文件（%v → %v）", st1.ModTime(), st2.ModTime())
	}

	// 顺序变了就必须重写。
	if _, e := writeLyricBridgeIndex([]Track{a, b}, b.ID); e != "" {
		t.Fatalf("三写失败: %s", e)
	}
	st3, err := os.Stat(lyricBridgePath())
	if err != nil {
		t.Fatal(err)
	}
	if st3.ModTime().Equal(st2.ModTime()) {
		t.Fatal("顺序变了却没重写")
	}
	if got := readBridge(t).Tracks[0].Path; got != mustPath(t, b) {
		t.Fatalf("首条 = %s，想要 b.mp3", got)
	}
}

// 曲库为空时保留上一份可用的索引，不能覆盖成空。
func TestLyricBridgeKeepOnEmpty(t *testing.T) {
	resetLyricBridgeCache(t)
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	music := t.TempDir()
	a := bridgeTrack(t, music, "a.mp3")
	if _, e := writeLyricBridgeIndex([]Track{a}, ""); e != "" {
		t.Fatalf("首写失败: %s", e)
	}
	n, e := writeLyricBridgeIndex(nil, "")
	if n != 0 || e == "" {
		t.Fatalf("空曲库应返回 (0, 提示)，实际 (%d, %q)", n, e)
	}
	if got := len(readBridge(t).Tracks); got != 1 {
		t.Fatalf("上一份索引被覆盖了，条数 = %d", got)
	}
}

// 快照有货就不该再走扫库那条链。
func TestLyricBridgeSourcePrefersSnap(t *testing.T) {
	resetLyricBridgeCache(t)
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	music := t.TempDir()
	a := bridgeTrack(t, music, "a.mp3")
	libSnapMu.Lock()
	old := libSnap
	libSnap = []Track{a}
	libSnapMu.Unlock()
	defer func() {
		libSnapMu.Lock()
		libSnap = old
		libSnapMu.Unlock()
	}()

	got := lyricBridgeSource()
	if len(got) != 1 || got[0].Name != "a.mp3" {
		t.Fatalf("没走内存快照: %+v", got)
	}
}

// 稳态成本：1658 首、索引已存在、内容没变时的耗时（b.ReportMetric 直观看三段）。
func BenchmarkLyricBridgeSteady(b *testing.B) {
	b.Setenv("HULU_DATA_DIR", b.TempDir())
	music := b.TempDir()
	tracks := make([]Track, 0, 1658)
	for i := 0; i < 1658; i++ {
		p := filepath.Join(music, "t"+strconv.Itoa(i)+".mp3")
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			b.Fatal(err)
		}
		tracks = append(tracks, Track{
			ID:   "loc:" + base64.RawURLEncoding.EncodeToString([]byte(p)),
			Name: "歌" + strconv.Itoa(i), Artist: "艺人" + strconv.Itoa(i%97),
			Album: "专辑" + strconv.Itoa(i%211), Duration: 200 + i%120,
		})
	}
	if _, e := writeLyricBridgeIndex(tracks, ""); e != "" {
		b.Fatalf("预热写入失败: %s", e)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, e := writeLyricBridgeIndex(tracks, ""); e != "" {
			b.Fatalf("写入失败: %s", e)
		}
	}
}

// 索引读进内存后就不再碰磁盘：把文件搬走照样能继续写。
func TestLyricBridgePrevCacheNoDisk(t *testing.T) {
	resetLyricBridgeCache(t)
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	music := t.TempDir()
	a := bridgeTrack(t, music, "a.mp3")
	b := bridgeTrack(t, music, "b.mp3")

	if _, e := writeLyricBridgeIndex([]Track{a, b}, ""); e != "" {
		t.Fatalf("首写失败: %s", e)
	}
	// 模拟文件被外部删除：缓存还在，不该报错也不该丢 size/mod。
	if err := os.Remove(lyricBridgePath()); err != nil {
		t.Fatal(err)
	}
	if _, e := writeLyricBridgeIndex([]Track{a, b}, b.ID); e != "" {
		t.Fatalf("缓存后写入失败: %s", e)
	}
	idx := readBridge(t)
	if len(idx.Tracks) != 2 || idx.Tracks[0].Path != mustPath(t, b) {
		t.Fatalf("缓存后写入不正确: %+v", idx.Tracks)
	}
	if idx.Tracks[0].Size == 0 {
		t.Fatal("缓存里的 size 丢了")
	}
}
