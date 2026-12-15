// 一次性验证用的小程序：被"更新脚本"重新拉起来后写一个标记文件，证明
// 换名 + 重启这条链路真的跑通了。不参与正式构建。
package main

import (
	"os"
	"time"
)

var tag = "?"

func main() {
	if p := os.Getenv("HULU_MARK"); p != "" {
		_ = os.WriteFile(p, []byte("started by "+tag+" at "+time.Now().Format("15:04:05")), 0o644)
	}
	time.Sleep(4 * time.Second)
}
