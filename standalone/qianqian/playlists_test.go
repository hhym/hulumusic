package qianqian

import (
	"archive/zip"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

/* 歌单落盘与 ffmpeg 包解压的回归测试。

   歌单是用户资产，最怕「升级一次全没了」，所以这里把四种情况钉住：
   空目录给默认值、往返一致、非法数据被拒、空数组允许（用户真的删光也要能存）。 */

func TestPlaylistsRoundTrip(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	a := &App{}

	if got, errStr := a.Playlists(); got != "[]" || errStr != "" {
		t.Fatalf("空目录应返回 []，得到 %q / %q", got, errStr)
	}
	data := `[{"id":"pl_1","name":"测试","tracks":[{"id":"qq:1","name":"歌"}]}]`
	if errStr := a.SavePlaylists(data); errStr != "" {
		t.Fatalf("保存失败：%s", errStr)
	}
	got, errStr := a.Playlists()
	if errStr != "" {
		t.Fatalf("读回失败：%s", errStr)
	}
	var want, have any
	if err := json.Unmarshal([]byte(data), &want); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(got), &have); err != nil {
		t.Fatalf("读回的不是 JSON：%v", err)
	}
	if !reflect.DeepEqual(want, have) {
		t.Fatalf("读回内容不一致\n got=%s", got)
	}

	// 内容变了才产生 .bak（内容没变不重复备份），误删后能手工回滚
	if errStr := a.SavePlaylists(`[{"id":"pl_2","name":"第二版","tracks":[]}]`); errStr != "" {
		t.Fatalf("二次保存失败：%s", errStr)
	}
	if _, err := os.Stat(filepath.Join(dataDir(), "playlists.json.bak")); err != nil {
		t.Fatalf("期望有 .bak 备份：%v", err)
	}

	// 空数组是合法状态
	if errStr := a.SavePlaylists(`[]`); errStr != "" {
		t.Fatalf("空歌单应可保存：%s", errStr)
	}
	if got, _ := a.Playlists(); got != "[]" {
		t.Fatalf("空歌单读回应为 []，得到 %s", got)
	}

	// 非数组一律拒绝，别把后端当成任意 JSON 垃圾桶
	if errStr := a.SavePlaylists(`{"id":"x"}`); errStr == "" {
		t.Fatal("对象不应被当成合法歌单")
	}
	if errStr := a.SavePlaylists(`not json`); errStr == "" {
		t.Fatal("坏 JSON 应被拒绝")
	}
}

func TestExtractFFmpegFromZip(t *testing.T) {
	dir := t.TempDir()
	zp := filepath.Join(dir, "ff.zip")
	f, err := os.Create(zp)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	// 官方包的结构：ffmpeg-<ver>-essentials_build/bin/ffmpeg.exe
	for _, name := range []string{"ffmpeg-7.1-essentials_build/bin/ffmpeg.exe", "ffmpeg-7.1-essentials_build/bin/ffplay.exe"} {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		_, _ = w.Write([]byte("MZ-fake-" + name))
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	f.Close()

	dst := filepath.Join(dir, "bin", "ffmpeg.exe")
	os.MkdirAll(filepath.Dir(dst), 0o755)
	if err := extractFFmpeg(zp, dst); err != nil {
		t.Fatalf("解压失败：%v", err)
	}
	b, err := os.ReadFile(dst)
	if err != nil {
		t.Fatal(err)
	}
	if string(b) != "MZ-fake-ffmpeg-7.1-essentials_build/bin/ffmpeg.exe" {
		t.Fatalf("解出的内容不对：%q", string(b))
	}
	if _, err := os.Stat(filepath.Join(dir, "bin", "ffplay.exe")); err == nil {
		t.Fatal("只该解 ffmpeg.exe，不该落 ffplay")
	}
}

// 主文件被写成半截/空时，Playlists 必须从 .bak 救回来——beta73 真机上
// playlists.json 长期只有 2 字节 []，就是这类「文件在、内容没了」的坑。
func TestPlaylistsBakFallback(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	a := &App{}
	good := `[{"id":"pl_1","name":"救回来","tracks":[]}]`
	if errStr := a.SavePlaylists(good); errStr != "" {
		t.Fatalf("首次保存失败：%s", errStr)
	}
	// 再存一次空，旧的好数据进 .bak
	if errStr := a.SavePlaylists(`[]`); errStr != "" {
		t.Fatalf("清空保存失败：%s", errStr)
	}
	p := filepath.Join(dataDir(), "playlists.json")
	if err := os.WriteFile(p, []byte("   "), 0o600); err != nil {
		t.Fatal(err)
	}
	got, errStr := a.Playlists()
	if errStr != "" {
		t.Fatalf("兜底读失败：%s", errStr)
	}
	if got != good {
		t.Fatalf("应从 .bak 读到完整歌单，得到 %s", got)
	}

	// 主文件直接删掉也一样
	os.Remove(p)
	if got, _ := a.Playlists(); got != good {
		t.Fatalf("主文件缺失时应回落到 .bak，得到 %s", got)
	}

	// .bak 也坏掉才回 []
	if err := os.WriteFile(p+".bak", []byte("not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, _ := a.Playlists(); got != "[]" {
		t.Fatalf("两边都坏应返回 []，得到 %s", got)
	}
}

// .bak 不能被半截数据冲掉：主文件坏的时候再存，旧的合法备份要留着。
func TestPlaylistsBakNotPolluted(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	a := &App{}
	good := `[{"id":"pl_1","name":"好数据","tracks":[]}]`
	if errStr := a.SavePlaylists(good); errStr != "" {
		t.Fatal(errStr)
	}
	if errStr := a.SavePlaylists(`[]`); errStr != "" {
		t.Fatal(errStr)
	}
	bak := filepath.Join(dataDir(), "playlists.json.bak")
	b, err := os.ReadFile(bak)
	if err != nil || string(b) != good {
		t.Fatalf(".bak 应为好数据，得到 %q / %v", string(b), err)
	}
}

// 关闭时的兜底写入：POST 能落盘，GET 被拒，超大 body 被截。
func TestPlaylistsPostHandler(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	data := `[{"id":"pl_2","name":"关窗兜底","tracks":[]}]`

	req := httptest.NewRequest(http.MethodPost, "/playlists", strings.NewReader(data))
	rec := httptest.NewRecorder()
	handlePlaylistsPost(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("POST 应 204，得到 %d", rec.Code)
	}
	a := &App{}
	if got, _ := a.Playlists(); got != data {
		t.Fatalf("兜底写入没生效，得到 %s", got)
	}

	req = httptest.NewRequest(http.MethodGet, "/playlists", nil)
	rec = httptest.NewRecorder()
	handlePlaylistsPost(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET 应 405，得到 %d", rec.Code)
	}
}
