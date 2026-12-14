package qianqian

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 版本比较：段数不同、带 v 前缀、两位数进位都要对。
func TestVerLess(t *testing.T) {
	cases := []struct {
		a, b string
		want bool
	}{
		{"3.3.81", "3.3.82", true},
		{"3.3.82", "3.3.82", false},
		{"3.3.9", "3.3.10", true},    // 字符串比较会错的那种
		{"3.3.100", "3.3.99", false}, // 位数不同
		{"3.3", "3.3.0", false},      // 缺段按 0
		{"3.3.81", "3.3.81.1", true},
		{"v3.4.0", "3.3.99", false},      // v 前缀
		{"3.3.82-beta", "3.3.82", false}, // 尾巴不影响主数字
	}
	for _, c := range cases {
		if got := verLess(c.a, c.b); got != c.want {
			t.Errorf("verLess(%q,%q)=%v want %v", c.a, c.b, got, c.want)
		}
	}
}

// 正常路径：远端 version.json 比当前版本高，应报有新版本。
func TestCheckUpdateFindsNewer(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"version":"9.9.9","url":"https://example.com/dl","notes":"修了一堆东西"}`))
	}))
	defer srv.Close()

	if err := os.WriteFile(filepath.Join(dataDir(), "settings.json"),
		[]byte(`{"updateUrl":"`+srv.URL+`"}`), 0o644); err != nil {
		t.Fatal(err)
	}

	a := &App{}
	info := a.CheckUpdate()
	if info.Err != "" {
		t.Fatalf("不该出错：%s", info.Err)
	}
	if !info.HasNew || info.Latest != "9.9.9" {
		t.Fatalf("应报有新版本，实际 %+v", info)
	}
	if info.URL != "https://example.com/dl" {
		t.Fatalf("下载地址应是远端给的那个，实际 %q", info.URL)
	}
	if info.Notes == "" || info.CheckedAt == "" {
		t.Fatalf("说明/时间应回填，实际 %+v", info)
	}
	// 同一版本再查一次不该报新
	srv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"version":"` + appVersion + `"}`))
	}))
	defer srv2.Close()
	os.WriteFile(filepath.Join(dataDir(), "settings.json"), []byte(`{"updateUrl":"`+srv2.URL+`"}`), 0o644)
	if got := a.CheckUpdate(); got.HasNew || got.Err != "" {
		t.Fatalf("同版本不该报新，实际 %+v", got)
	}
}

// 各种坏情况都要 Error 里说人话，不能静默当成"最新版"。
func TestCheckUpdateFailures(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())

	// 404（仓库私有/地址写错）
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.NotFound(w, r)
	}))
	defer srv.Close()
	os.WriteFile(filepath.Join(dataDir(), "settings.json"), []byte(`{"updateUrl":"`+srv.URL+`"}`), 0o644)
	a := &App{}
	if info := a.CheckUpdate(); info.Err == "" || info.HasNew {
		t.Fatalf("404 应报错，实际 %+v", info)
	}

	// 返回的不是版本信息
	srv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`<html>404: Not Found</html>`))
	}))
	defer srv2.Close()
	os.WriteFile(filepath.Join(dataDir(), "settings.json"), []byte(`{"updateUrl":"`+srv2.URL+`"}`), 0o644)
	if info := a.CheckUpdate(); info.Err == "" {
		t.Fatalf("非 JSON 应报错，实际 %+v", info)
	}

	// 连接直接失败
	os.WriteFile(filepath.Join(dataDir(), "settings.json"), []byte(`{"updateUrl":"http://127.0.0.1:1/version.json"}`), 0o644)
	if info := a.CheckUpdate(); info.Err == "" {
		t.Fatalf("连不上应报错，实际 %+v", info)
	}
}

// 带 pkg + sha256 的清单才算"可一键更新"；少一样就只能走手工下载。
func TestCheckUpdateCanAuto(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())

	cases := []struct {
		name string
		body string
		want bool
	}{
		{"都给", `{"version":"9.9.9","pkg":"https://example.com/a.exe","sha256":"` + strings.Repeat("a", 64) + `"}`, true},
		{"缺 sha", `{"version":"9.9.9","pkg":"https://example.com/a.exe"}`, false},
		{"缺 pkg", `{"version":"9.9.9","sha256":"` + strings.Repeat("a", 64) + `"}`, false},
		{"都没有", `{"version":"9.9.9","url":"https://example.com/dl"}`, false},
	}
	for _, c := range cases {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Write([]byte(c.body))
		}))
		os.WriteFile(filepath.Join(dataDir(), "settings.json"), []byte(`{"updateUrl":"`+srv.URL+`"}`), 0o644)
		info := (&App{}).CheckUpdate()
		if info.Err != "" {
			t.Fatalf("%s: 不该出错 %s", c.name, info.Err)
		}
		if info.CanAuto != c.want {
			t.Errorf("%s: CanAuto=%v want %v", c.name, info.CanAuto, c.want)
		}
		srv.Close()
	}
}
