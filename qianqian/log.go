package qianqian

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

/* 启动日志。

   双击 exe 没有控制台，出问题只能靠 <dataDir>/qqjt-boot.log。main 包那边
   有自己的 bootLog（同一个文件），包内这几个模块（扫描、歌词、下载）也得能
   打日志，所以在这里再给一个只有一行的入口，写的是同一个文件。 */

func BootLine(s string) {
	f, err := os.OpenFile(filepath.Join(dataDir(), "qqjt-boot.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintf(f, "%s %s\n", time.Now().Format("2006-01-02 15:04:05"), s)
}

// hideWindow 是新迁进来的转码/探测模块用的名字；本仓已有按平台分开的
// hideConsole，这里做个转发，免得两份平台判断各写一套。
func hideWindow(cmd *exec.Cmd) { hideConsole(cmd) }
