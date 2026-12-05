package qianqian

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// 内置封面：11 张都在，文件名是 vinyl-NN.jpg。
func TestCoverNames(t *testing.T) {
	names := CoverNames()
	if len(names) != 11 {
		t.Fatalf("内置封面应为 11 张，实际 %d", len(names))
	}
	if names[0] != "vinyl-01.jpg" || names[10] != "vinyl-11.jpg" {
		t.Fatalf("文件名不对：%v", names)
	}
}

// 请求一张就应该拿到 JPEG，并带长缓存头。
func TestHandleCoverOK(t *testing.T) {
	req := httptest.NewRequest("GET", "/cover/vinyl-03.jpg", nil)
	rec := httptest.NewRecorder()
	handleCover(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("状态码 %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "image/jpeg" {
		t.Fatalf("Content-Type %q", ct)
	}
	if rec.Body.Len() < 10000 {
		t.Fatalf("图片只有 %d 字节，可疑", rec.Body.Len())
	}
}

// 路径穿越、非 jpg、空名字都必须是 404，不能让 /cover/../../etc/passwd 溜出去。
func TestHandleCoverRejects(t *testing.T) {
	cases := []string{
		"/cover/../settings.go",
		"/cover/vinyl-01.png",
		"/cover/",
		"/cover/vinyl-01.jpg/../x",
		"/cover/nope.jpg",
	}
	for _, c := range cases {
		req := httptest.NewRequest("GET", c, nil)
		rec := httptest.NewRecorder()
		handleCover(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("%s 应为 404，实际 %d", c, rec.Code)
		}
	}
}
