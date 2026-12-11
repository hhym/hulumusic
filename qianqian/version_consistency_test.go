package qianqian

import (
	"os"
	"regexp"
	"testing"
)

/* 版本串不变量。

   这个项目有两个版本号：后端 qianqian/settings.go 的 appVersion，和界面
   web/src/App.tsx 的 BUILD_TAG。两处靠手工同步，历史上已经漂过一次
   （后端 3.3.73、界面 0.0.10，合并分支时被覆盖，谁都没发现）。

   这条测试的作用就是：任何一次 go test 都会把两处比一遍，不一致直接失败。
   发布前跑 go test ./qianqian/ 即可拦住。 */

var buildTagRe = regexp.MustCompile(`BUILD_TAG\s*=\s*'([^']+)'`)

func TestVersionStringsMatch(t *testing.T) {
	raw, err := os.ReadFile("../web/src/App.tsx")
	if err != nil {
		t.Fatalf("读不到 web/src/App.tsx：%v", err)
	}
	m := buildTagRe.FindSubmatch(raw)
	if m == nil {
		t.Fatal("web/src/App.tsx 里找不到 const BUILD_TAG = '...'")
	}
	front := string(m[1])
	if front != appVersion {
		t.Fatalf("版本串不一致：settings.go appVersion=%q，App.tsx BUILD_TAG=%q", appVersion, front)
	}
	if !regexp.MustCompile(`^\d+\.\d+\.\d+$`).MatchString(appVersion) {
		t.Fatalf("版本号格式应为 x.y.z，实际 %q", appVersion)
	}
}
