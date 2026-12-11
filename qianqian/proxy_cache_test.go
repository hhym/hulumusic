package qianqian

import (
	"bytes"
	"crypto/rand"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
)

/* 分块缓存的回归测试：上游支持 Range 时必须走缓存、字节必须完全对得上，
   Range 解析要覆盖 bytes=a-b / a- / -N 三种写法。 */

// rangeServer 是个只认单段 Range 的小服务器，用来模拟插件音源。
func rangeServer(t *testing.T, data []byte, hits *int32) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(hits, 1)
		w.Header().Set("Content-Type", "audio/mpeg")
		rng := r.Header.Get("Range")
		if rng == "" {
			w.Header().Set("Content-Length", strconv.Itoa(len(data)))
			_, _ = w.Write(data)
			return
		}
		s, e, ok := parseByteRange(rng, int64(len(data)))
		if !ok {
			w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
			return
		}
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", s, e, len(data)))
		w.Header().Set("Content-Length", strconv.FormatInt(e-s+1, 10))
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write(data[s : e+1])
	}))
}

func TestParseByteRange(t *testing.T) {
	cases := []struct {
		in       string
		size     int64
		s, e     int64
		okExpect bool
	}{
		{"bytes=0-99", 1000, 0, 99, true},
		{"bytes=100-", 1000, 100, 999, true},
		{"bytes=-10", 1000, 990, 999, true},
		{"bytes=900-2000", 1000, 900, 999, true},
		{"bytes=1000-", 1000, 0, 0, false},
		{"items=0-1", 1000, 0, 0, false},
	}
	for _, c := range cases {
		s, e, ok := parseByteRange(c.in, c.size)
		if ok != c.okExpect || (ok && (s != c.s || e != c.e)) {
			t.Fatalf("%s => (%d,%d,%v)，期望 (%d,%d,%v)", c.in, s, e, ok, c.s, c.e, c.okExpect)
		}
	}
}

func TestServeCachedFullAndRange(t *testing.T) {
	data := make([]byte, 700<<10) // 700 KiB，跨 3 块
	if _, err := rand.Read(data); err != nil {
		t.Fatal(err)
	}
	var hits int32
	srv := rangeServer(t, data, &hits)
	defer srv.Close()

	// 整段：应有 Content-Length，字节完全一致
	req := httptest.NewRequest("GET", "http://127.0.0.1/a?u=x", nil)
	rec := httptest.NewRecorder()
	if !serveCached(rec, req, srv.URL+"/song.mp3", http.Header{}) {
		t.Fatal("上游支持 Range，应该走缓存路径")
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("状态码 %d，期望 200", rec.Code)
	}
	if got := rec.Header().Get("Content-Length"); got != strconv.Itoa(len(data)) {
		t.Fatalf("Content-Length=%s，期望 %d", got, len(data))
	}
	if !bytes.Equal(rec.Body.Bytes(), data) {
		t.Fatalf("整段字节不一致：拿到 %d 字节", rec.Body.Len())
	}

	// 分段：从中间切一段，必须和源数据一致
	req2 := httptest.NewRequest("GET", "http://127.0.0.1/a?u=x", nil)
	req2.Header.Set("Range", "bytes=300000-300999")
	rec2 := httptest.NewRecorder()
	if !serveCached(rec2, req2, srv.URL+"/song.mp3", http.Header{}) {
		t.Fatal("第二次也应走缓存路径")
	}
	if rec2.Code != http.StatusPartialContent {
		t.Fatalf("状态码 %d，期望 206", rec2.Code)
	}
	if want := "bytes 300000-300999/" + strconv.Itoa(len(data)); rec2.Header().Get("Content-Range") != want {
		t.Fatalf("Content-Range=%q，期望 %q", rec2.Header().Get("Content-Range"), want)
	}
	if !bytes.Equal(rec2.Body.Bytes(), data[300000:301000]) {
		t.Fatal("分段字节不一致")
	}

	// 第一块应已进缓存，再要它不该再问上游
	if _, ok := audioCache.get(chunkKey{srv.URL + "/song.mp3", 0}); !ok {
		t.Fatal("首块没有被缓存")
	}
}

func TestServeCachedFallsBackWithoutRange(t *testing.T) {
	// 上游忽略 Range、永远回 200：探测失败，必须交回旧的整段转发
	var hits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		w.Header().Set("Content-Type", "audio/mpeg")
		_, _ = w.Write([]byte("plain-body"))
	}))
	defer srv.Close()

	req := httptest.NewRequest("GET", "http://127.0.0.1/a?u=x", nil)
	rec := httptest.NewRecorder()
	if serveCached(rec, req, srv.URL+"/plain.mp3", http.Header{}) {
		t.Fatal("不支持 Range 的上游不该走缓存路径")
	}
	if rec.Body.Len() != 0 {
		t.Fatal("走 fallback 时不应该写响应体")
	}
}

func TestServeCachedDisabledByEnv(t *testing.T) {
	t.Setenv("HULU_PROXY_CACHE", "0")
	if audioCacheEnabled() {
		t.Fatal("HULU_PROXY_CACHE=0 应该关掉缓存")
	}
	req := httptest.NewRequest("GET", "http://127.0.0.1/a?u=x", nil)
	rec := httptest.NewRecorder()
	if serveCached(rec, req, "http://example.invalid/x.mp3", http.Header{}) {
		t.Fatal("关掉缓存后不该接管请求")
	}
	if !strings.Contains(rec.Body.String(), "") || rec.Body.Len() != 0 {
		t.Fatal("关掉缓存后不该写响应体")
	}
}
