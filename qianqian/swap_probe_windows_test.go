//go:build windows

package qianqian

/* 真机探针：只在手工验证一键更新时跑，默认 Skip。
   它真的会改磁盘上的文件、真的会起一个进程，所以必须显式设 HULU_SWAP_PROBE=1。

   用法（Windows 上）：
     set HULU_SWAP_PROBE=1
     set HULU_SWAP_DIR=D:\hulu-probe
     swap-probe.exe -test.run TestSwapAndRestartReal -test.v
*/

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSwapAndRestartReal(t *testing.T) {
	if os.Getenv("HULU_SWAP_PROBE") != "1" {
		t.Skip("未设 HULU_SWAP_PROBE=1，跳过真机换壳测试")
	}
	dir := os.Getenv("HULU_SWAP_DIR")
	if dir == "" {
		t.Fatal("没设 HULU_SWAP_DIR")
	}
	name := os.Getenv("HULU_SWAP_NAME")
	if name == "" {
		name = "target.exe"
	}
	exe := filepath.Join(dir, name)
	newPath := exe + ".new"
	if st, err := os.Stat(newPath); err != nil || st.Size() == 0 {
		t.Fatalf("缺少待安装文件 %s：%v", newPath, err)
	}
	if err := swapAndRestart(exe, newPath); err != nil {
		t.Fatalf("swapAndRestart 失败：%v", err)
	}
	t.Logf("已拉起安装脚本，等待它换名并重启 target.exe")
}

// 真机验下载链路：从真实地址拉一份 20 MB 的 exe，校验 sha256 后改名落盘。
// 需要 HULU_PKG / HULU_SHA / HULU_DL（落盘路径）。
func TestDownloadReal(t *testing.T) {
	if os.Getenv("HULU_SWAP_PROBE") != "1" {
		t.Skip("未设 HULU_SWAP_PROBE=1")
	}
	pkg := os.Getenv("HULU_PKG")
	want := os.Getenv("HULU_SHA")
	dst := os.Getenv("HULU_DL")
	if pkg == "" || want == "" || dst == "" {
		t.Fatal("需要 HULU_PKG / HULU_SHA / HULU_DL")
	}
	_ = os.Remove(dst)
	n, msg := downloadTo(dst, pkg, want)
	if msg != "" {
		t.Fatalf("下载失败：%s", msg)
	}
	got, err := fileSHA256(dst)
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("落盘文件校验不符：%s", got)
	}
	if _, err := os.Stat(dst + ".part"); err == nil {
		t.Fatal("临时文件没清掉")
	}
	t.Logf("下载 %d 字节，sha256 一致，临时文件已清理", n)
}
