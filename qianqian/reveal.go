package qianqian

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

// RevealTrack 在系统文件管理器里定位这首本地歌（成功回空串，失败回原因）。
func (a *App) RevealTrack(id string) string {
	p, e := localTrackPath(id)
	if e != nil {
		return e.Error()
	}
	if !pathAllowed(p) {
		return "这个文件不在已授权的音乐目录里，重选一次文件夹再试"
	}
	if _, err := os.Stat(p); err != nil {
		return "文件不在了：" + filepath.Base(p)
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		// 见 reveal_windows.go：/select 的命令行必须手写，否则带空格的路径会失效
		cmd = explorerSelect(p)
	case "darwin":
		cmd = exec.Command("open", "-R", p)
	default:
		cmd = exec.Command("xdg-open", filepath.Dir(p))
	}
	if err := cmd.Start(); err != nil {
		return "打不开文件管理器：" + err.Error()
	}
	return ""
}

// DropLocalTrack 把磁盘上已经找不到的曲目从曲库索引里摘掉，返回剩余条数。
func (a *App) DropLocalTrack(id string) int {
	return dropLibTrack(id)
}
