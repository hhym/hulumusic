package qianqian

import (
	"fmt"
	"net/http"
)

/* 前端计时入口。

   双击 exe 没有控制台，首屏慢只能靠日志猜。前端在几个关键时刻把
   performance.now() 打过来，这里落到 qqjt-boot.log：

     前端计时 mount t=120
     前端计时 settings t=430
     前端计时 library t=980
     前端计时 local t=1420 cached=true n=639

   看的就是「哪一段在吃时间」——是表情/插件还是本地曲库。日志只写不读，
   失败也不该影响任何业务流程。 */

// handleTiming 收 ?s=xxx 打一行启动日志，永远 204，不让前端关心结果。
func handleTiming(w http.ResponseWriter, r *http.Request) {
	if s := r.URL.Query().Get("s"); s != "" && len(s) <= 300 {
		BootLine("前端计时 " + s)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) LogTiming(s string) {
	if len(s) > 300 {
		s = s[:300]
	}
	BootLine("前端计时 " + s)
}

// handleDlZoom 桌面歌词窗滚轮调字号：?fs=32 → 夹到 18..48 并写进
// desklrc-win.json，下次开窗按这个字号开。只写一个数，不碰别的东西。
func handleDlZoom(w http.ResponseWriter, r *http.Request) {
	fs := 0
	if v := r.URL.Query().Get("fs"); v != "" {
		for _, c := range v {
			if c < '0' || c > '9' {
				break
			}
			fs = fs*10 + int(c-'0')
		}
	}
	if fs <= 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	fs = setDeskLrcFont(fs)
	// 字号放大后两行歌词要更高，跟着把窗口拉高
	if deskFit != nil {
		deskFit()
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = w.Write([]byte(fmt.Sprintf("%d", fs)))
}

// handleDlOff 关掉桌面歌词窗（页面里双击）。
func handleDlOff(w http.ResponseWriter, r *http.Request) {
	if deskClose != nil {
		deskClose()
	}
	w.WriteHeader(http.StatusNoContent)
}
