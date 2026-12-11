package qianqian

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRecordPlayDedupes(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	histOK = false // 换数据目录后别读到上一个用例的缓存
	app := NewApp()

	a := Track{ID: "loc:a", Name: "A", Source: "local"}
	b := Track{ID: "loc:b", Name: "B", Source: "local"}

	app.RecordPlay(a)
	list := app.RecordPlay(b)
	if len(list) != 2 || list[0].ID != "loc:b" {
		t.Fatalf("最近播放应该新的在前：%+v", list)
	}
	// 再播 a：a 移到最前，次数变 2，不新增行
	list = app.RecordPlay(a)
	if len(list) != 2 {
		t.Fatalf("重复播放不该新增行，得到 %d 行", len(list))
	}
	if list[0].ID != "loc:a" || list[0].Count != 2 {
		t.Fatalf("a 应在最前且次数为 2：%+v", list[0])
	}

	// 重新读盘要能读到（进程重启场景）
	histOK = false
	if got := NewApp().HistoryList(); len(got) != 2 {
		t.Fatalf("落盘后应能读回 2 条，得到 %d", len(got))
	}
	// 清空只清历史
	if got := app.ClearHistory(); len(got) != 0 {
		t.Fatalf("清空后应为空，得到 %d", len(got))
	}
	if _, err := os.Stat(filepath.Join(dataDir(), "history.json")); err != nil {
		t.Fatalf("清空也要落盘：%v", err)
	}
}

func TestHistoryCap(t *testing.T) {
	t.Setenv("HULU_DATA_DIR", t.TempDir())
	histOK = false
	app := NewApp()
	for i := 0; i < historyMax+20; i++ {
		app.RecordPlay(Track{ID: "x" + itoa(i), Name: "n", Source: "plugin"})
	}
	list := app.HistoryList()
	if len(list) != historyMax {
		t.Fatalf("历史应封顶 %d 条，得到 %d", historyMax, len(list))
	}
	// 最旧的那批应被挤掉
	if list[len(list)-1].ID != "x20" {
		t.Fatalf("尾部应剩最早的 x20，得到 %s", list[len(list)-1].ID)
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	return string(b)
}
