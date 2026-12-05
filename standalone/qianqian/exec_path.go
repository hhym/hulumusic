package qianqian

/* 插件给的程序路径不能盲信。

   有些插件（99 听书 ting99 那类）会自己拼 host.dir + "/ffmpeg"，可随包里
   压根没带这个文件，也没写 .exe。以前原样丢给 exec.Command，得到的就是
   「executable file not found in %PATH%」，用户看到的是红字报错。
   这里统一做一次落盘校验：存在就用；少了 .exe 补上；再不行、名字又确实是
   ffmpeg，就换成播放器自带的那份（数据目录里解出来的 ffmpeg.exe）。 */

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// normalizeProcName 判权限时统一口径：既忽略目录，也忽略 .exe。
// 插件有的写 "ffmpeg"、有的写 "ffmpeg.exe"，不归一就会一边放行一边拒绝。
func normalizeProcName(s string) string {
	return strings.TrimSuffix(strings.ToLower(filepath.Base(s)), ".exe")
}

func resolveExecPath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return p
	}
	if _, err := os.Stat(p); err == nil {
		return p
	}
	if runtime.GOOS == "windows" && !strings.HasSuffix(strings.ToLower(p), ".exe") {
		if _, err := os.Stat(p + ".exe"); err == nil {
			return p + ".exe"
		}
	}
	base := strings.ToLower(filepath.Base(p))
	if base == "ffmpeg" || base == "ffmpeg.exe" {
		if b := ensureBuiltinFFmpeg(); b != "" {
			appLog("proctrace.log", "exec-path 插件给的 ffmpeg 不存在，改用内置："+p)
			return b
		}
	}
	return p
}
