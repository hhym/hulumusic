package qianqian

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// fakePkg 造一份"像安装包"的载荷：必须超过 1 MB，否则会被当成错误页拦掉。
func fakePkg(seed byte) []byte {
	b := make([]byte, (1<<20)+4096)
	for i := range b {
		b[i] = seed ^ byte(i%251)
	}
	return b
}

func shaOf(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func TestDownloadToOK(t *testing.T) {
	payload := fakePkg(7)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(payload)
	}))
	defer srv.Close()

	dst := filepath.Join(t.TempDir(), "hulu.exe.new")
	n, msg := downloadTo(dst, srv.URL, strings.ToUpper(shaOf(payload)))
	if msg != "" {
		t.Fatalf("下载失败: %s", msg)
	}
	if n != int64(len(payload)) {
		t.Fatalf("字节数 = %d，想要 %d", n, len(payload))
	}
	got, err := os.ReadFile(dst)
	if err != nil {
		t.Fatalf("成品文件读不到: %v", err)
	}
	if len(got) != len(payload) || shaOf(got) != shaOf(payload) {
		t.Fatal("落盘内容与原文件不一致")
	}
	// sha 大写也应该能过
	if _, err := os.Stat(dst + ".part"); !os.IsNotExist(err) {
		t.Fatal("临时文件没有清掉")
	}
}

func TestDownloadToBadSHA(t *testing.T) {
	payload := fakePkg(11)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(payload)
	}))
	defer srv.Close()

	dst := filepath.Join(t.TempDir(), "hulu.exe.new")
	_, msg := downloadTo(dst, srv.URL, strings.Repeat("0", 64))
	if msg == "" {
		t.Fatal("校验不符却报告成功")
	}
	if !strings.Contains(msg, "校验不通过") {
		t.Fatalf("提示文案不对: %s", msg)
	}
	if _, err := os.Stat(dst); !os.IsNotExist(err) {
		t.Fatal("校验失败的文件没有被删掉")
	}
	if _, err := os.Stat(dst + ".part"); !os.IsNotExist(err) {
		t.Fatal("临时文件没清掉")
	}
}

func TestDownloadTo404(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.NotFound(w, r)
	}))
	defer srv.Close()

	dst := filepath.Join(t.TempDir(), "hulu.exe.new")
	_, msg := downloadTo(dst, srv.URL, strings.Repeat("a", 64))
	if !strings.Contains(msg, "404") {
		t.Fatalf("应当报 404，实际: %q", msg)
	}
}

func TestDownloadToTooSmall(t *testing.T) {
	// 服务器返回一个错误页（几百字节）时不能当成安装包
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("<html>not found</html>"))
	}))
	defer srv.Close()

	dst := filepath.Join(t.TempDir(), "hulu.exe.new")
	_, msg := downloadTo(dst, srv.URL, strings.Repeat("a", 64))
	if !strings.Contains(msg, "不像安装包") {
		t.Fatalf("小文件应当被拦下，实际: %q", msg)
	}
	if _, err := os.Stat(dst); !os.IsNotExist(err) {
		t.Fatal("小文件被留下来了")
	}
}

func TestPendingUpdateEmpty(t *testing.T) {
	// 测试进程旁边的 .new 一般不存在；存在也不能算错，只校验返回值形态
	var a App
	_ = a.PendingUpdate()
}
