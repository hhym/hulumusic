package qianqian

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"testing"
)

// 第二次启动能通过 instance.json 摸到已有实例的端口。
func TestRaiseExistingHitsRunningInstance(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())

	var hit int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/raise" {
			http.NotFound(w, r)
			return
		}
		if r.URL.Query().Get("t") != "tok123" {
			http.Error(w, "no", http.StatusForbidden)
			return
		}
		hit++
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	u, _ := url.Parse(srv.URL)
	port, _ := strconv.Atoi(u.Port())
	b, _ := json.Marshal(instInfo{PID: os.Getpid(), Port: port, Token: "tok123", Version: "x"})
	if err := os.WriteFile(instancePath(), b, 0o644); err != nil {
		t.Fatal(err)
	}

	if !RaiseExisting() {
		t.Fatal("应当唤起成功")
	}
	if hit != 1 {
		t.Fatalf("/raise 被调用 %d 次，期望 1", hit)
	}
}

// 没文件 / 端口死了 / 口令不对，都要老老实实返回 false，让上层回退到弹框。
func TestRaiseExistingNegative(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HULU_DATA_DIR", dir)

	if RaiseExisting() {
		t.Fatal("没有 instance.json 时不该成功")
	}

	// 找一个确定没人监听的端口：先占住再关掉
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Skip(err)
	}
	dead := l.Addr().(*net.TCPAddr).Port
	l.Close()
	b, _ := json.Marshal(instInfo{Port: dead, Token: "tok123"})
	os.WriteFile(instancePath(), b, 0o644)
	if RaiseExisting() {
		t.Fatal("端口没监听时不该成功")
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "no", http.StatusForbidden)
	}))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	p, _ := strconv.Atoi(u.Port())
	b, _ = json.Marshal(instInfo{Port: p, Token: "wrong"})
	os.WriteFile(instancePath(), b, 0o644)
	if RaiseExisting() {
		t.Fatal("口令不对（403）时不该成功")
	}
}

// /raise 自己也要挡没口令的请求，否则任何本机网页都能换走焦点。
func TestHandleRaiseGuardsToken(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	a := &App{}

	rec := httptest.NewRecorder()
	a.handleRaise(rec, httptest.NewRequest(http.MethodGet, "/raise?t=bad", nil))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("错误口令应 403，实际 %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	a.handleRaise(rec, httptest.NewRequest(http.MethodGet, "/raise?t="+proxyToken, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("正确口令应 200，实际 %d", rec.Code)
	}
}

// 正常退出要删掉 instance.json。
func TestRemoveInstance(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	os.WriteFile(instancePath(), []byte("{}"), 0o644)
	removeInstance()
	if _, err := os.Stat(instancePath()); !os.IsNotExist(err) {
		t.Fatal("instance.json 应已删除")
	}
}