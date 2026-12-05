package qianqian

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

/* 自建歌单的落盘。

   以前歌单只躺在 WebView 的 localStorage 里，而歌单里存的是曲目快照：
   插件曲目的 id 里编码了整条 item JSON，插件一升级/一卸载，那些条目就成了
   死链，清一次浏览器缓存更是全没。这里挪到数据目录的 playlists.json，
   跟 library.json 同级，卸载程序/换版本都还在。

   前端仍保留 localStorage 作为首屏缓存，后端这份是权威副本。

   beta73 补三件事：
     ① 主文件坏了/被写成空时读 .bak，别再「文件还在但歌单没了」；
     ② 保存结果写进启动日志（几条、多大），真机上不用猜有没有落盘；
     ③ 加一个 POST /playlists 的窄口子，页面关闭前用 sendBeacon 兜底把
        最后一次改动推上去（400ms 防抖窗口里退出会漏写）。 */

func playlistsPath() string { return filepath.Join(dataDir(), "playlists.json") }

// playlistsPayload 是「读出来的歌单原文」的最小校验：必须是 JSON 数组。
func playlistsOK(s string) bool {
	t := strings.TrimSpace(s)
	if t == "" || t[0] != '[' || !json.Valid([]byte(t)) {
		return false
	}
	var arr []json.RawMessage
	return json.Unmarshal([]byte(t), &arr) == nil
}

// Playlists 返回歌单 JSON 原文；没有文件时返回 "[]" 而不是报错。
// 主文件读不出合法数组时退回 .bak（上一次保存前留的那份）。
func (a *App) Playlists() (string, string) {
	p := playlistsPath()
	b, err := os.ReadFile(p)
	if err != nil {
		if os.IsNotExist(err) {
			// 主文件没了但备份还在（被误删/替换），也算能救
			if s := playlistsBak(); s != "" {
				BootLine("歌单主文件缺失，已用 .bak 兜底")
				return s, ""
			}
			return "[]", ""
		}
		return "[]", err.Error()
	}
	s := strings.TrimSpace(string(b))
	if !playlistsOK(s) {
		if bak := playlistsBak(); bak != "" {
			BootLine("歌单主文件不合法，已用 .bak 兜底")
			return bak, ""
		}
		return "[]", ""
	}
	return s, ""
}

// playlistsBak 读 .bak；不合法就当没有。
func playlistsBak() string {
	b, err := os.ReadFile(playlistsPath() + ".bak")
	if err != nil {
		return ""
	}
	s := strings.TrimSpace(string(b))
	if !playlistsOK(s) {
		return ""
	}
	return s
}

// SavePlaylists 覆盖写入歌单。只接受 JSON 数组，写前留一份 .bak。
//
// 传空数组是合法的（用户可能真的删光了），所以这里不能把空当错误。
// 但「本来有歌单、这次传空」要留痕：那是用户主动删，还是前端状态还没同步
// 完就抢先写了空，日志里得能看出来（beta73 真机上就踩过一次）。
func (a *App) SavePlaylists(data string) string {
	var arr []json.RawMessage
	if err := json.Unmarshal([]byte(data), &arr); err != nil {
		BootLine("歌单保存失败：不是合法 JSON 数组")
		return "歌单数据不是合法 JSON 数组"
	}
	out, err := json.Marshal(arr)
	if err != nil {
		BootLine("歌单保存失败：" + err.Error())
		return err.Error()
	}
	p := playlistsPath()
	old, _ := os.ReadFile(p)
	oldS := strings.TrimSpace(string(old))
	// 只有旧内容本身是合法数组、且和这次要写的不同，才覆盖 .bak：
	// 免得把备份也写成一堆半截数据。
	if playlistsOK(oldS) && oldS != string(out) {
		_ = os.WriteFile(p+".bak", old, 0o600)
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, out, 0o600); err != nil {
		os.Remove(tmp)
		BootLine("歌单保存失败：" + err.Error())
		return err.Error()
	}
	os.Remove(p)
	if err := os.Rename(tmp, p); err != nil {
		os.Remove(tmp)
		BootLine("歌单保存失败：" + err.Error())
		return err.Error()
	}
	if len(arr) == 0 && playlistsOK(oldS) {
		BootLine("歌单被清空（旧的有内容，确认是用户删光？）")
	} else {
		BootLine("歌单已保存 " + strconv.Itoa(len(arr)) + " 个 / " + strconv.Itoa(len(out)) + " 字节")
	}
	return ""
}

// handlePlaylistsPost 收前端 pagehide 时 sendBeacon 过来的最终歌单。
// 只认 POST，body 上限 256 KB（639 首本地曲库的歌单也远没这么大）。
func handlePlaylistsPost(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	body := http.MaxBytesReader(w, r.Body, 256<<10)
	b, err := io.ReadAll(body)
	if err != nil {
		BootLine("歌单兜底写入失败：请求体读取错误")
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	a := &App{}
	if errStr := a.SavePlaylists(string(b)); errStr != "" {
		BootLine("歌单兜底写入被拒：" + errStr)
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	BootLine("歌单兜底写入（页面关闭）完成")
	w.WriteHeader(http.StatusNoContent)
}
