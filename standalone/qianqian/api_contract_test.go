package qianqian

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

/* 绑定层的护栏。

   mygo 的 BindAs 是反射绑定，方法签名不对会在启动阶段 panic，
   图形程序没有控制台，用户看到的就是「双击没反应」。以前就因为把
   (值, string) 签名的方法绑上去踩过一次。这里把契约钉住，
   配合 scripts/check-bindings.mjs（检查前端调用的方法是否都存在）。 */

func TestAPIMethodSignatures(t *testing.T) {
	errType := reflect.TypeOf((*error)(nil)).Elem()
	typ := reflect.TypeOf(API{})
	if typ.NumMethod() == 0 {
		t.Fatal("API 上没有任何方法，绑定层是不是丢了？")
	}
	for i := 0; i < typ.NumMethod(); i++ {
		m := typ.Method(i)
		ft := m.Func.Type()
		switch out := ft.NumOut(); {
		case out <= 1:
			// 无返回值或单返回值都合法
		case out == 2:
			if !ft.Out(1).Implements(errType) {
				t.Errorf("%s 的第二个返回值是 %s，不是 error —— 绑定会在启动时 panic", m.Name, ft.Out(1))
			}
		default:
			t.Errorf("%s 有 %d 个返回值，绑定层只支持 0/1/2 个", m.Name, out)
		}
	}
}

// 只做信息输出：App 有、API 没绑的方法多半是有意不暴露给前端
// （Search / Charts / ChartTracks 这类），列出来便于每次确认。
func TestReportUnexposedAppMethods(t *testing.T) {
	app := reflect.TypeOf(&App{})
	api := reflect.TypeOf(API{})
	for i := 0; i < app.NumMethod(); i++ {
		name := app.Method(i).Name
		if _, ok := api.MethodByName(name); !ok {
			t.Logf("App.%s 未绑定到 API", name)
		}
	}
}

func TestProxyURLCarriesToken(t *testing.T) {
	oldRoot, oldTok := proxyRoot, proxyToken
	defer func() { proxyRoot, proxyToken = oldRoot, oldTok }()
	proxyRoot, proxyToken = "http://127.0.0.1:9", "tk"

	q := url.Values{}
	q.Set("u", "abc")
	got := proxyURL("/a", q)
	if !strings.Contains(got, "t=tk") {
		t.Fatalf("代理地址没带 token：%s", got)
	}
	if !strings.Contains(got, "u=abc") {
		t.Fatalf("代理地址丢了 u：%s", got)
	}
}

func TestTranscodeErrorPerRequest(t *testing.T) {
	setTranscodeErr("k1", "第一首失败")
	setTranscodeErr("k2", "第二首失败")

	// 前端传回的是整条 /t 地址，后端要能按 u 归位
	if got := (&App{}).TranscodeError("http://127.0.0.1:1/t?u=k1&t=x"); got != "第一首失败" {
		t.Fatalf("按地址取错误得到 %q", got)
	}
	if got := (&App{}).TranscodeError("k2"); got != "第二首失败" {
		t.Fatalf("按裸键取错误得到 %q", got)
	}
	// 某首转码成功后只清自己那条，别把别人的错误一起抹掉
	setTranscodeErr("k1", "")
	if got := (&App{}).TranscodeError("k1"); got != "" {
		t.Fatalf("成功后的错误没清掉：%q", got)
	}
	if got := (&App{}).TranscodeError("k2"); got != "第二首失败" {
		t.Fatalf("清 k1 时把 k2 的错误也删了：%q", got)
	}
	// 不传参数回退最近一条，兼容老调用
	setTranscodeErr("k3", "第三条")
	if got := (&App{}).TranscodeError(""); got != "第三条" {
		t.Fatalf("空参数没回退到最近一条：%q", got)
	}
}

func TestProxyRejectsMissingToken(t *testing.T) {
	old := proxyToken
	proxyToken = "tk"
	defer func() { proxyToken = old }()

	// 不带 t= 一律 403：同机其它进程拿不到可用的取流/转码口子
	for name, h := range map[string]http.HandlerFunc{"audio": handleAudioProxy, "transcode": handleTranscode} {
		rec := httptest.NewRecorder()
		h(rec, httptest.NewRequest("GET", "/x?u=abc", nil))
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s 没带 token 却返回 %d，期望 403", name, rec.Code)
		}
	}

	// 带 token 但 u 是坏的，应该过门禁后在参数校验处 400（不是 403）
	rec := httptest.NewRecorder()
	handleTranscode(rec, httptest.NewRequest("GET", "/t?u=abc!&t=tk", nil))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("带 token 的坏参数返回 %d，期望 400", rec.Code)
	}
}

func TestRotateLog(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "x.log")
	if err := os.WriteFile(p, bytes.Repeat([]byte("a"), 100), 0o644); err != nil {
		t.Fatal(err)
	}
	RotateLog(p, 50)
	if _, err := os.Stat(p + ".1"); err != nil {
		t.Fatalf("超过上限却没轮转：%v", err)
	}
	if _, err := os.Stat(p); !os.IsNotExist(err) {
		t.Fatalf("轮转后原文件还在")
	}

	// 第二次轮转要覆盖掉旧的 .1（Windows 上 Rename 不能覆盖，必须先删）
	if err := os.WriteFile(p, bytes.Repeat([]byte("b"), 100), 0o644); err != nil {
		t.Fatal(err)
	}
	RotateLog(p, 50)
	got, _ := os.ReadFile(p + ".1")
	if len(got) != 100 || got[0] != 'b' {
		t.Fatalf(".1 里还是旧内容：len=%d first=%q", len(got), string(got[:1]))
	}
}

// 容量上限：超过 32 条后最旧的被淘汰，避免长期运行时 map 无限增长。
func TestTranscodeErrorCap(t *testing.T) {
	for i := 0; i < maxTranscodeErrs+8; i++ {
		setTranscodeErr("cap"+string(rune('a'+i%26))+string(rune('a'+i/26)), "e")
	}
	transcodeErrMu.Lock()
	n := len(transcodeErrs)
	transcodeErrMu.Unlock()
	if n > maxTranscodeErrs {
		t.Fatalf("错误表没按上限淘汰：%d 条", n)
	}
}
