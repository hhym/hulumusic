package qianqian

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTailFile(t *testing.T) {
	p := filepath.Join(t.TempDir(), "log.txt")
	var b strings.Builder
	for i := 0; i < 20; i++ {
		b.WriteString("line\n")
	}
	if err := os.WriteFile(p, []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	tail, total := tailFile(p, 5)
	if total != 21 { // 20 行 + 末尾换行算出来的一行，只用来判断有无截断
		t.Fatalf("total = %d, want 21", total)
	}
	if n := strings.Count(tail, "\n") + 1; n != 5 {
		t.Fatalf("tail 行数 = %d, want 5", n)
	}
	if strings.Contains(tail, "\x00") || tail == "" {
		t.Fatalf("tail 内容异常：%q", tail)
	}

	// 文件不存在：空串、0，不 panic
	if s, n := tailFile(filepath.Join(t.TempDir(), "nope.txt"), 10); s != "" || n != 0 {
		t.Fatalf("缺文件应返回空，得到 %q / %d", s, n)
	}
}

func TestHumanSize(t *testing.T) {
	cases := map[int64]string{
		512:     "512 B",
		2048:    "2 KB",
		5 << 20: "5.0 MB",
		3 << 30: "3.00 GB",
	}
	for in, want := range cases {
		if got := humanSize(in); got != want {
			t.Errorf("humanSize(%d) = %q, want %q", in, got, want)
		}
	}
}

func TestDiagnoseWritesFile(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HULU_DATA_DIR", dir)
	// 先落一点日志，确认尾部会被带上
	if err := os.WriteFile(filepath.Join(dir, diagLogName), []byte("boot 3.3.77\nlocal head cached=1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	r := NewApp().Diagnose()
	if r.Err != "" {
		t.Fatalf("Diagnose 出错：%s", r.Err)
	}
	if !strings.Contains(r.Text, appVersion) {
		t.Fatalf("诊断正文里没有版本号")
	}
	for _, want := range []string{"【系统】", "【本地曲库】", "【插件】", "【转码器】", "local head cached=1"} {
		if !strings.Contains(r.Text, want) {
			t.Errorf("诊断正文缺少 %q", want)
		}
	}
	if r.Path == "" {
		t.Fatal("没有落盘路径")
	}
	onDisk, err := os.ReadFile(r.Path)
	if err != nil {
		t.Fatalf("落盘文件读不出来：%v", err)
	}
	if string(onDisk) != r.Text {
		t.Fatal("落盘内容与返回正文不一致")
	}
	if !strings.Contains(r.Path, "diagnostics") {
		t.Fatalf("文件应在 diagnostics 目录下：%s", r.Path)
	}
}
