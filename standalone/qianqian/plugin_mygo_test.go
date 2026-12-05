package qianqian

import (
	"encoding/json"
	"reflect"
	"testing"
)

/* 插件层的纯函数测试：版本比较、id 校验、入口探测、权限展开。
   这几处都是「改一行就能让插件装不上」的地方，钉住行为比什么都省事。 */

func TestVersionLess(t *testing.T) {
	cases := []struct {
		a, b string
		want bool
	}{
		{"3.0.50-beta62", "3.0.50-beta63", true},
		{"3.0.50-beta63", "3.0.50-beta62", false},
		{"3.0.49", "3.0.50", true},
		{"3.0.50", "3.0.50", false},
		{"v3.0.1", "3.0.1", false},
		{"3.0.1-beta4", "3.0.1", true},
		{"3.0.1", "3.0.1-beta4", false},
		{"3.0.50-beta9", "3.0.50-beta10", true},
		{"3.0.50-beta10", "3.0.50-beta9", false},
		{"3.1", "3.0.9", false},
		{"1.2.3", "1.2.3.1", true},
	}
	for _, c := range cases {
		if got := versionLess(c.a, c.b); got != c.want {
			t.Errorf("versionLess(%q,%q)=%v want %v", c.a, c.b, got, c.want)
		}
	}
}

func TestSplitVersion(t *testing.T) {
	nums, suffix := splitVersion("v3.0.50-beta63")
	if !reflect.DeepEqual(nums, []int{3, 0, 50}) {
		t.Fatalf("nums=%v", nums)
	}
	if suffix != "beta63" {
		t.Fatalf("suffix=%q", suffix)
	}
	nums, suffix = splitVersion("2.1")
	if !reflect.DeepEqual(nums, []int{2, 1}) || suffix != "" {
		t.Fatalf("nums=%v suffix=%q", nums, suffix)
	}
}

func TestSafePluginID(t *testing.T) {
	bad := []string{"", ".", "..", "a/b", `a\b`, "../x", "a..b", "/etc/passwd"}
	for _, id := range bad {
		if safePluginID(id) {
			t.Errorf("safePluginID(%q) 应为 false", id)
		}
	}
	for _, id := range []string{"pan115", "mygo-music", "中文插件", "plugin_1"} {
		if !safePluginID(id) {
			t.Errorf("safePluginID(%q) 应为 true", id)
		}
	}
}

func TestDetectActions(t *testing.T) {
	body := `
export async function search(q) {}
export const signIn = async () => {}
const api = { stream: (id) => id, "browse": 1 }
export function lyrics() {}
`
	got := detectActions(body)
	for _, want := range []string{"search", "signIn", "stream", "browse", "lyrics"} {
		if !actionHas(got, want) {
			t.Errorf("缺少入口 %s（得到 %v）", want, got)
		}
	}
	if actionHas(got, "account") || actionHas(got, "stations") {
		t.Errorf("多报了不存在的入口：%v", got)
	}
}

func TestPermSpecList(t *testing.T) {
	var ps PermSpec
	if err := json.Unmarshal([]byte(`{"process":true,"network":["api.example.com"],"file":[]}`), &ps); err != nil {
		t.Fatal(err)
	}
	if got := ps.List("process"); !reflect.DeepEqual(got, []string{"*"}) {
		t.Fatalf("process=%v", got)
	}
	if got := ps.List("network"); !reflect.DeepEqual(got, []string{"api.example.com"}) {
		t.Fatalf("network=%v", got)
	}
	if got := ps.List("file"); len(got) != 0 {
		t.Fatalf("file=%v", got)
	}
	if got := ps.List("missing"); len(got) != 0 {
		t.Fatalf("missing=%v", got)
	}
}
