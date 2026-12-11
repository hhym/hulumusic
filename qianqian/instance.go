package qianqian

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

/* 单实例「叫醒」。

   以前第二次双击 exe：进程拿不到单实例锁，弹一句「程序已经在运行了」就退，
   用户还得自己去任务栏里翻那个窗口（迷你模式时甚至看不到）。

   现在启动时把「本实例的代理端口 + 口令」写进 <dataDir>/instance.json；
   第二次启动读到它，直接请求 /raise 让已有实例把窗口恢复、显示、拉到前台，
   然后自己安静退出。请求不通（上一次是崩溃退出的残留文件）才回退到弹框。

   为什么要口令：/raise 只该被本机的第二个葫芦音乐调用，随便哪个网页都能
   请求 127.0.0.1 上任意端口，带上进程内随机口令就不会被外部页面唤窗。 */

// instInfo 是 instance.json 的结构。
type instInfo struct {
	PID     int    `json:"pid"`
	Port    int    `json:"port"`
	Token   string `json:"token"`
	Version string `json:"version"`
}

func instancePath() string { return filepath.Join(dataDir(), "instance.json") }

// writeInstance 在代理起好之后落一份，供第二次启动的进程找过来。
func (a *App) writeInstance() {
	base := a.proxyBase()
	if base == "" {
		return
	}
	u, err := url.Parse(base)
	if err != nil {
		return
	}
	port, _ := strconv.Atoi(u.Port())
	if port == 0 {
		return
	}
	info := instInfo{PID: os.Getpid(), Port: port, Token: proxyToken, Version: appVersion}
	b, err := json.Marshal(info)
	if err != nil {
		return
	}
	tmp := instancePath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err == nil {
		os.Rename(tmp, instancePath())
	}
}

// removeInstance 正常退出时把自己那份删掉，免得留下死端口。
func removeInstance() {
	os.Remove(instancePath())
}

// RaiseExisting 给「第二次启动」用：让已经开着的窗口回到前台。
// 返回 true 表示确实叫到了，调用方可以直接退出。
func RaiseExisting() bool {
	b, err := os.ReadFile(instancePath())
	if err != nil {
		return false
	}
	var info instInfo
	if err := json.Unmarshal(b, &info); err != nil || info.Port == 0 {
		return false
	}
	// 端口没人监听时会立刻失败，所以 1.2 秒足够，不会卡住用户的第二次双击
	client := &http.Client{Timeout: 1200 * time.Millisecond}
	target := fmt.Sprintf("http://127.0.0.1:%d/raise?t=%s", info.Port, url.QueryEscape(info.Token))
	resp, err := client.Get(target)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	return resp.StatusCode == http.StatusOK
}

// handleRaise 把窗口恢复并拉到前台。
func (a *App) handleRaise(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("t") != proxyToken {
		http.Error(w, "口令不对", http.StatusForbidden)
		return
	}
	a.raiseWindow()
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = w.Write([]byte("ok"))
}

// raiseWindow 把主窗口从最小化恢复、显示并抢焦点。
// 这些方法最终都回到 UI 线程执行，这里开协程是为了不堵住 HTTP 处理。
func (a *App) raiseWindow() {
	a.mu.Lock()
	w := a.win
	a.mu.Unlock()
	if w == nil {
		return
	}
	go func() {
		defer func() {
			// 窗口正好在销毁中时调用会抛，别让一个唤窗把进程带走
			_ = recover()
		}()
		if w.IsDestroyed() {
			return
		}
		if w.IsMinimized() {
			w.Restore()
		}
		w.Show()
		w.Focus()
		BootLine("被第二次启动唤起，窗口已拉回前台")
	}()
}
