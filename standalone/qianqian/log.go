package qianqian

import "os"

// 前端计时回调：main 包把 bootLog 挂在这里，qianqian 包里的方法就能往
// qqjt-boot.log 写「前端到哪一步了」，不用为了日志把包依赖倒过来。
var bootSink func(string)

func SetBootLog(fn func(string)) { bootSink = fn }

// BootLine 写一行启动日志（main 里会补时间戳）。
func BootLine(s string) {
	if bootSink != nil {
		bootSink(s)
	}
}

/* 日志轮转。

   qqjt-boot.log 与 proctrace.log 都是纯 append，插件调试时后者写得很密，
   长期不清能涨到几百 MB。这里做一个最朴素的轮转：单文件超过上限就改名成
   <name>.1，只保留一份历史（不追求多代滚动，够排查就行）。 */

const MaxLogBytes int64 = 2 << 20 // 2 MB

// RotateLog 在文件超过 limit 时把它挪成 <path>.1。
// Windows 的 Rename 不能覆盖已存在的目标，所以先删旧的再改名。
func RotateLog(path string, limit int64) {
	st, err := os.Stat(path)
	if err != nil || st.IsDir() || st.Size() <= limit {
		return
	}
	old := path + ".1"
	_ = os.Remove(old)
	_ = os.Rename(path, old)
}
