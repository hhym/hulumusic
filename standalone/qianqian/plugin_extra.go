package qianqian

import (
	"os"
	"path/filepath"
	"time"
)

// PluginWorkDir 给插件一个真实存在的可写目录（转码缓存、临时文件都写这里）。
//
// 插件（比如 85 听书）会把转码产物直接写到这个目录，目录不在 ffmpeg 会报
// "Error opening output …: No such file or directory"，所以由宿主建好再给。
func (a *App) PluginWorkDir(id string) (string, string) {
	if !safePluginID(id) {
		return "", "插件 id 不合法"
	}
	dir := filepath.Join(pluginDataDir(), sanitizeID(id))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err.Error()
	}
	return dir, ""
}

// BuiltinFFmpegPath 播放器自带 ffmpeg 的落盘路径（非 Windows 或解压失败返回空串）。
func (a *App) BuiltinFFmpegPath() (string, string) {
	p := ensureBuiltinFFmpeg()
	if p == "" {
		return "", "内置 ffmpeg 只支持 Windows"
	}
	return p, ""
}

// ProcTrace 插件侧打的进度/调试痕，统一落到 proctrace.log。
func (a *App) ProcTrace(note string) string {
	appLog("proctrace.log", "["+time.Now().Format("15:04:05")+"] ui "+note)
	return ""
}

// ── 绑定层 ──────────────────────────────────────────────────────────────

// PluginWorkDir 插件可写目录。
func (x API) PluginWorkDir(id any) (string, error) {
	v, e := x.App.PluginWorkDir(asStr(id))
	return v, errOf(e)
}

// BuiltinFFmpegPath 自带 ffmpeg 的路径（非 Windows 或失败返回空串）。
func (x API) BuiltinFFmpegPath() (string, error) {
	v, e := x.App.BuiltinFFmpegPath()
	return v, errOf(e)
}

// ProcTrace 前端/插件打一行进 proctrace.log。
func (x API) ProcTrace(note any) string { return x.App.ProcTrace(asStr(note)) }
