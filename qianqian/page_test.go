package qianqian

import (
	"bytes"
	"compress/gzip"
	"io"
	"strings"
	"testing"
)

func TestPageGzipRoundTrip(t *testing.T) {
	raw := PageBytes()
	if len(raw) < 1000 {
		t.Fatalf("页面太小，可能没内嵌成功：%d 字节", len(raw))
	}
	gz := PageGzip()
	if len(gz) == 0 {
		t.Fatal("gzip 为空")
	}
	if len(gz) >= len(raw) {
		t.Fatalf("压完反而更大：%d → %d", len(raw), len(gz))
	}
	zr, err := gzip.NewReader(bytes.NewReader(gz))
	if err != nil {
		t.Fatalf("解压失败: %v", err)
	}
	defer zr.Close()
	back, err := io.ReadAll(zr)
	if err != nil {
		t.Fatalf("读解压流失败: %v", err)
	}
	if !bytes.Equal(back, raw) {
		t.Fatalf("解压后与原文不一致：%d vs %d", len(back), len(raw))
	}
	// 压缩率留个日志，真机上方便对照
	t.Logf("页面 %d 字节 → gzip %d 字节（%.1f%%）", len(raw), len(gz), float64(len(gz))*100/float64(len(raw)))
}

func TestPageCachedBytesStable(t *testing.T) {
	a := PageBytes()
	b := PageBytes()
	if len(a) != len(b) || &a[0] != &b[0] {
		t.Fatal("PageBytes 没有复用同一份底层数据")
	}
	if !strings.Contains(string(a[:200]), "<!doctype") && !strings.Contains(string(a[:200]), "<!DOCTYPE") {
		t.Fatalf("页面开头不像 HTML：%.60s", a[:60])
	}
}

func BenchmarkPageBytes(b *testing.B) {
	for i := 0; i < b.N; i++ {
		_ = []byte(Page())
	}
}

func BenchmarkPageBytesCached(b *testing.B) {
	for i := 0; i < b.N; i++ {
		_ = PageBytes()
	}
}