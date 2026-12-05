package qianqian

import (
	"os"
	"path/filepath"
	"testing"
)

func touch(t *testing.T, p string) {
	t.Helper()
	// 写够 minAudioSize 以上：扫描会跳过 4KB 以下的坏文件，测试文件得算「正常」
	if err := os.WriteFile(p, make([]byte, minAudioSize), 0o600); err != nil {
		t.Fatal(err)
	}
}

// 索引落盘后能读回来，且同一目录只留一条。
func TestLibIndexRoundTrip(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	music := t.TempDir()
	touch(t, filepath.Join(music, "a.mp3"))

	rememberScan(music, []Track{{ID: "loc:a", Name: "a", Source: "local"}})
	rememberScan(music, []Track{{ID: "loc:b", Name: "b", Source: "local"}})

	ix := loadLibIndex()
	if len(ix.Roots) != 1 {
		t.Fatalf("同一目录应只留一条，实际 %d 条", len(ix.Roots))
	}
	if ix.Roots[0].Tracks[0].Name != "b" {
		t.Fatalf("后一次扫描应覆盖前一次，实际 %q", ix.Roots[0].Tracks[0].Name)
	}
	if ix.Roots[0].BuiltAt == 0 {
		t.Fatal("BuiltAt 没写")
	}
}

// 根目录多一个条目，签名就要变；否则缓存会一直命中旧结果。
func TestDirSigChangesWithEntries(t *testing.T) {
	music := t.TempDir()
	s1 := dirSig(music)
	if s1 == "" {
		t.Fatal("空目录也该有签名")
	}
	touch(t, filepath.Join(music, "x.mp3"))
	// 目录 mtime 精度在部分文件系统上只有 1 秒，条目数这一维保证能变
	s2 := dirSig(music)
	if s1 == s2 {
		t.Fatalf("新增文件后签名没变：%s", s1)
	}
	if dirSig(filepath.Join(music, "不存在")) != "" {
		t.Fatal("读不到的目录签名应为空串")
	}
}

// 缓存命中时不再遍历目录：MaxDir 不存在也能返回上次的结果。
func TestCachedScanHits(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	music := t.TempDir()
	touch(t, filepath.Join(music, "a.mp3"))

	if _, _, ok := cachedScan(music); ok {
		t.Fatal("还没扫过就命中缓存了")
	}
	rememberScan(music, []Track{{ID: "loc:a", Source: "local"}})
	tr, at, ok := cachedScan(music)
	if !ok || len(tr) != 1 || at == 0 {
		t.Fatalf("应命中缓存，实际 ok=%v len=%d at=%d", ok, len(tr), at)
	}
}

// 端到端：第一次真扫（cached=false），第二次读缓存（cached=true），
// force=true 时跳过缓存重新遍历。
func TestLocalLibraryUsesCache(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	music := t.TempDir()
	touch(t, filepath.Join(music, "周杰伦 - 晴天.mp3"))
	touch(t, filepath.Join(music, "cover.jpg"))

	old := localRootsSnapshot()
	defer setLocalRoots(old)
	setLocalRoots([]string{music})

	first := (&App{}).LocalLibrary(false)
	if first.Cached {
		t.Fatal("第一次应真扫")
	}
	if len(first.Tracks) != 1 || first.Tracks[0].Name != "晴天" || first.Tracks[0].Artist != "周杰伦" {
		t.Fatalf("扫描结果不对：%+v", first.Tracks)
	}

	second := (&App{}).LocalLibrary(false)
	if !second.Cached {
		t.Fatal("第二次应命中缓存")
	}
	if len(second.Tracks) != 1 {
		t.Fatalf("缓存曲目数不对：%d", len(second.Tracks))
	}

	third := (&App{}).LocalLibrary(true)
	if third.Cached || len(third.Tracks) != 1 {
		t.Fatalf("force=true 应重新扫描，实际 cached=%v tracks=%d", third.Cached, len(third.Tracks))
	}
}

// 一个目录都没授权时给一句人话，不要空列表。
func TestLocalLibraryNoRoots(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	old := localRootsSnapshot()
	defer setLocalRoots(old)
	setLocalRoots(nil)

	res := (&App{}).LocalLibrary(false)
	if res.Err == "" {
		t.Fatal("没有授权目录时应有提示")
	}
}

// beta68：子目录里加歌必须让签名变化，否则「放好新专辑再开机」永远看不到。
func TestDirSigDetectsSubdirChange(t *testing.T) {
	music := t.TempDir()
	album := filepath.Join(music, "周杰伦", "叶惠美")
	if err := os.MkdirAll(album, 0o755); err != nil {
		t.Fatal(err)
	}
	touch(t, filepath.Join(album, "01.mp3"))
	s1 := dirSig(music)
	if s1 == "" || s1[:3] != "d2:" {
		t.Fatalf("应是深签名 d2:，实际 %q", s1)
	}
	touch(t, filepath.Join(album, "02.mp3"))
	if s2 := dirSig(music); s2 == s1 {
		t.Fatalf("子目录新增文件后签名没变：%s", s1)
	}
}

// 第 4 层往下的目录不纳入签名：深遍历有上限，靠 force 重扫兜底。
func TestDirSigStopsAtDepth(t *testing.T) {
	music := t.TempDir()
	deep := filepath.Join(music, "a", "b", "c", "d")
	if err := os.MkdirAll(deep, 0o755); err != nil {
		t.Fatal(err)
	}
	s1 := dirSig(music)
	touch(t, filepath.Join(deep, "x.mp3"))
	if s2 := dirSig(music); s2 != s1 {
		t.Fatalf("超出深度的目录不该影响签名：%s -> %s", s1, s2)
	}
}

// 子目录变了，缓存就该判失效 —— 这是「开机自动看到新歌」的前提。
func TestCachedScanMissAfterSubdirChange(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	music := t.TempDir()
	album := filepath.Join(music, "专辑A")
	if err := os.MkdirAll(album, 0o755); err != nil {
		t.Fatal(err)
	}
	touch(t, filepath.Join(album, "01.mp3"))

	rememberScan(music, []Track{{ID: "loc:a", Source: "local"}})
	if _, _, ok := cachedScan(music); !ok {
		t.Fatal("没动过目录时应该命中缓存")
	}
	touch(t, filepath.Join(album, "02.mp3"))
	if _, _, ok := cachedScan(music); ok {
		t.Fatal("子目录新增文件后不该再命中旧缓存")
	}
}

// beta145：分段缓存。一个子目录里加歌，只重扫那一段，别的段直接吃缓存；
// 但合并出来的曲库必须还是完整的（不能因为命中缓存把老段丢了）。
func TestPartsScanOnlyRescansChangedDir(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	music := t.TempDir()
	for _, sub := range []string{"专辑A", "专辑B"} {
		if err := os.MkdirAll(filepath.Join(music, sub), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	touch(t, filepath.Join(music, "专辑A", "a1.mp3"))
	touch(t, filepath.Join(music, "专辑B", "b1.mp3"))

	old := localRootsSnapshot()
	defer setLocalRoots(old)
	setLocalRoots([]string{music})

	first := (&App{}).LocalLibrary(false)
	if first.Cached || len(first.Tracks) != 2 {
		t.Fatalf("首扫应真扫且 2 首，实际 cached=%v n=%d", first.Cached, len(first.Tracks))
	}
	ix := loadLibIndex()
	if len(ix.Roots) != 1 || len(ix.Roots[0].Parts) != 3 {
		t.Fatalf("分段应存 3 段（根+两个子目录），实际 %+v", ix.Roots)
	}

	second := (&App{}).LocalLibrary(false)
	if !second.Cached || len(second.Tracks) != 2 {
		t.Fatalf("没动目录应全命中缓存，实际 cached=%v n=%d", second.Cached, len(second.Tracks))
	}

	touch(t, filepath.Join(music, "专辑B", "b2.mp3"))
	third := (&App{}).LocalLibrary(false)
	if third.Cached {
		t.Fatal("子目录加歌后不该全命中")
	}
	if len(third.Tracks) != 3 {
		t.Fatalf("合并后应 3 首（缓存段不能丢），实际 %d", len(third.Tracks))
	}

	// 摘词/移除：从索引里删掉一首后，总条数应少一，且分段里也没有了
	if left := dropLibTrack(third.Tracks[0].ID); left != 2 {
		t.Fatalf("移除后应剩 2 首，实际 %d", left)
	}
}
