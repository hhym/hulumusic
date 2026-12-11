package qianqian

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"
)

/* 播放历史。

   记「听了什么、什么时候、几次」，落 <dataDir>/history.json。和收藏
   （library.json）分开：收藏是用户主动标的心，历史是自动流水，清起来不能
   把心一起清掉。

   两个用途：一是界面上的「最近播放」，二是排查问题时能看出某段时间在听
   什么源（插件出问题常常只影响某几个源）。

   去重口径：同一个 track id 只留一行，重播就把时间推到最前、次数 +1，
   不另起一行，所以列表永远不会被同一首歌刷满。上限 500 行。 */

const historyMax = 500

// HistEntry 是「最近播放」的一行。
type HistEntry struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Artist string `json:"artist"`
	Album  string `json:"album"`
	Cover  string `json:"cover"`
	Source string `json:"source"`
	At     int64  `json:"at"`    // 最近一次播放（毫秒）
	Count  int    `json:"count"` // 累计次数
}

var (
	histMu    sync.Mutex
	histCache []HistEntry
	histOK    bool
)

func historyPath() string { return filepath.Join(dataDir(), "history.json") }

func loadHistory() []HistEntry {
	if histOK {
		return histCache
	}
	histOK = true
	b, err := os.ReadFile(historyPath())
	if err != nil {
		histCache = nil
		return nil
	}
	var list []HistEntry
	if err := json.Unmarshal(b, &list); err != nil {
		histCache = nil
		return nil
	}
	histCache = list
	return histCache
}

func saveHistory(list []HistEntry) {
	histCache = list
	b, err := json.MarshalIndent(list, "", " ")
	if err != nil {
		return
	}
	tmp := historyPath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err == nil {
		os.Rename(tmp, historyPath())
	}
}

// RecordPlay 记一次播放。前端起播成功后调，失败不影响播放本身。
func (a *App) RecordPlay(t Track) []HistEntry {
	if t.ID == "" {
		return loadHistory()
	}
	histMu.Lock()
	defer histMu.Unlock()
	list := loadHistory()
	out := make([]HistEntry, 0, len(list)+1)
	out = append(out, HistEntry{
		ID: t.ID, Name: t.Name, Artist: t.Artist, Album: t.Album,
		Cover: t.Cover, Source: t.Source,
		At: time.Now().UnixMilli(), Count: 1,
	})
	for _, e := range list {
		if e.ID == t.ID {
			// 次数累加在旧行上，其它字段用最新的（封面、歌名可能被修过）
			out[0].Count = e.Count + 1
			continue
		}
		out = append(out, e)
	}
	if len(out) > historyMax {
		out = out[:historyMax]
	}
	saveHistory(out)
	return out
}

// HistoryList 读最近播放（新→旧）。
func (a *App) HistoryList() []HistEntry {
	histMu.Lock()
	defer histMu.Unlock()
	return loadHistory()
}

// ClearHistory 清空历史，不动收藏。
func (a *App) ClearHistory() []HistEntry {
	histMu.Lock()
	defer histMu.Unlock()
	saveHistory(nil)
	return nil
}

// HistToTracks 把历史转成曲目列表，供前端直接复用列表播放逻辑。
func HistToTracks(list []HistEntry) []Track {
	out := make([]Track, 0, len(list))
	for _, e := range list {
		out = append(out, Track{
			ID: e.ID, Name: e.Name, Artist: e.Artist, Album: e.Album,
			Cover: e.Cover, Source: e.Source,
		})
	}
	return out
}
