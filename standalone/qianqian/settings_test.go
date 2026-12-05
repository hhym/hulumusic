package qianqian

import (
	"encoding/json"
	"os"
	"testing"
)

// 老用户的 settings.json 里存着旧默认 "search"：升级后启动页要迁到本地音乐，
// 而且写回一次，后面不再反复迁移。
func TestStartTabMigratesToLocal(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	old := `{"theme":"dark","defaultTab":"search","lookMigrated":true,"volume":0.8}`
	if err := os.WriteFile(settingsPath(), []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	s := (&App{}).loadSettings()
	if s.DefaultTab != "local" {
		t.Fatalf("启动页应迁到 local，实际 %q", s.DefaultTab)
	}
	if !s.StartTabMigrated {
		t.Fatal("迁移标记没写")
	}
	// 写回后立刻再读，仍然是 local，且不会因为读两次而抖动
	if s2 := (&App{}).loadSettings(); s2.DefaultTab != "local" {
		t.Fatalf("二次读取应保持 local，实际 %q", s2.DefaultTab)
	}
}

// 空值（老版本没这个字段）也算没设过，一律落到本地音乐。
func TestStartTabEmptyBecomesLocal(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	if err := os.WriteFile(settingsPath(), []byte(`{"theme":"amber"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if s := (&App{}).loadSettings(); s.DefaultTab != "local" {
		t.Fatalf("空值应落到 local，实际 %q", s.DefaultTab)
	}
}

// 用户在设置页明确选了别的启动页并保存过，迁移不能再覆盖他。
func TestStartTabSavedByUserSticks(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	s := defaultSettings()
	s.DefaultTab = "radio"
	if err := (&App{}).saveSettings(s); err != nil {
		t.Fatal(err)
	}
	saved := (&App{}).loadSettings()
	if saved.DefaultTab != "radio" {
		t.Fatalf("用户选过电台就该留在电台，实际 %q", saved.DefaultTab)
	}
	if !saved.StartTabMigrated {
		t.Fatal("保存时应置上迁移标记")
	}
}

// 默认值本身必须是 local：新装用户第一眼就是本地音乐。
func TestDefaultSettingsTabIsLocal(t *testing.T) {
	if d := defaultSettings(); d.DefaultTab != "local" {
		t.Fatalf("默认启动页应为 local，实际 %q", d.DefaultTab)
	}
}

// settings.json 里的 version 不能留成老值：保存/迁移写回时都归一到 appVersion。
func TestSettingsVersionNormalized(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	if err := os.WriteFile(settingsPath(), []byte(`{"version":"3.0.50-beta56","defaultTab":"search"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	(&App{}).loadSettings() // 触发迁移写回
	b, err := os.ReadFile(settingsPath())
	if err != nil {
		t.Fatal(err)
	}
	var got Settings
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if got.Version != appVersion {
		t.Fatalf("迁移写回后 version 应为 %q，实际 %q", appVersion, got.Version)
	}

	// 走保存路径也一样
	s := defaultSettings()
	s.Version = "3.0.50-beta1"
	if err := (&App{}).saveSettings(s); err != nil {
		t.Fatal(err)
	}
	if s2 := (&App{}).loadSettings(); s2.Version != appVersion {
		t.Fatalf("保存后 version 应为 %q，实际 %q", appVersion, s2.Version)
	}
}

// 新装默认开着封面兜底；settings.json 显式关掉能被读回来。
func TestPoolCoversDefaultAndPersist(t *testing.T) {
	if d := defaultSettings(); !d.PoolCovers {
		t.Fatal("默认应该开封面兜底")
	}
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	if err := os.WriteFile(settingsPath(), []byte(`{"poolCovers":false,"startTabMigrated":true}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if s := (&App{}).loadSettings(); s.PoolCovers {
		t.Fatal("settings.json 里关掉了就该读到 false")
	}
}

// beta74 真机上踩到的点：迁移标记早就是 true，于是 version 永远停在 beta56；
// 版本归一不能依赖迁移标记。
func TestSettingsVersionNormalizedWithoutMigration(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	old := `{"lookMigrated":true,"startTabMigrated":true,"defaultTab":"local","version":"3.0.50-beta56","volume":0.8}`
	if err := os.WriteFile(settingsPath(), []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	s := (&App{}).loadSettings()
	if s.Version != appVersion {
		t.Fatalf("内存里应为 %q，实际 %q", appVersion, s.Version)
	}
	b, _ := os.ReadFile(settingsPath())
	var got map[string]any
	_ = json.Unmarshal(b, &got)
	if v, _ := got["version"].(string); v != appVersion {
		t.Fatalf("文件里的 version 也应归一，实际 %v", got["version"])
	}
}

// 老文件里根本没有 poolCovers 键：缺省值要落盘一次，看起来才像「存住了」。
func TestPoolCoversKeyWrittenOnce(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	old := `{"lookMigrated":true,"startTabMigrated":true,"defaultTab":"local","volume":0.8}`
	if err := os.WriteFile(settingsPath(), []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	if s := (&App{}).loadSettings(); !s.PoolCovers {
		t.Fatal("缺省应为 true")
	}
	var got map[string]any
	b, _ := os.ReadFile(settingsPath())
	_ = json.Unmarshal(b, &got)
	if v, ok := got["poolCovers"]; !ok || v != true {
		t.Fatalf("poolCovers 应写进文件且为 true，实际 %v（存在=%v）", v, ok)
	}

	// 显式 false 不能被当成缺省又翻回 true
	if err := os.WriteFile(settingsPath(), []byte(`{"poolCovers":false}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if s := (&App{}).loadSettings(); s.PoolCovers {
		t.Fatal("显式 false 应保持 false")
	}
}

// 整包保存时漏了 poolCovers 键：不能因此把兜底写成一关到底。
func TestPoolCoversSurvivesPayloadWithoutKey(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	a := &App{}
	var in Settings
	if err := json.Unmarshal([]byte(`{"theme":"light","volume":0.6,"startTabMigrated":true}`), &in); err != nil {
		t.Fatal(err)
	}
	if err := a.saveSettings(in); err != nil {
		t.Fatal(err)
	}
	if s := a.loadSettings(); !s.PoolCovers {
		t.Fatal("没带 poolCovers 的整包保存应保持默认开")
	}
	var got map[string]any
	b, _ := os.ReadFile(settingsPath())
	_ = json.Unmarshal(b, &got)
	if v, _ := got["poolCovers"].(bool); !v {
		t.Fatalf("文件里应为 true，实际 %v", got["poolCovers"])
	}

	// 显式传 false 的用户意图必须留住
	var off Settings
	if err := json.Unmarshal([]byte(`{"poolCovers":false,"startTabMigrated":true}`), &off); err != nil {
		t.Fatal(err)
	}
	if err := a.saveSettings(off); err != nil {
		t.Fatal(err)
	}
	if s := a.loadSettings(); s.PoolCovers {
		t.Fatal("显式关掉应保持关闭")
	}
}

// proxyPort / dataDir 是运行时算出来的，不该写进用户设置文件；老文件里残留的
// 也要在下次保存时被清掉，别让用户在自己的配置文件里看到一堆看不懂的键。
func TestRuntimeFieldsNotPersisted(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	old := `{"theme":"light","proxyPort":51343,"dataDir":"C:\\Users\\x\\.hulu-music"}`
	if err := os.WriteFile(settingsPath(), []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	s := (&App{}).loadSettings()
	s.Volume = 0.6
	if err := (&App{}).saveSettings(s); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(settingsPath())
	if err != nil {
		t.Fatal(err)
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		t.Fatalf("保存出来的不是合法 JSON：%v", err)
	}
	for _, k := range []string{"proxyPort", "dataDir"} {
		if _, ok := raw[k]; ok {
			t.Fatalf("%q 不该出现在 settings.json 里", k)
		}
	}
	if _, ok := raw["volume"]; !ok {
		t.Fatal("用户设置 volume 应该还在")
	}
}
