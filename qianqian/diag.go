package qianqian

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"
)

/* 诊断快照。

   用户报问题的时候，「哪一版、什么系统、插件装了几个、ffmpeg 是哪个、
   日志最后几百行」这几项基本能定位一半。与其每次让用户去翻文件夹，
   不如一键打成一个 txt，路径和正文都回给前端：正文可以直接复制粘贴，
   文件留在 diagnostics/ 下备查。

   只读不写业务数据，除了自己的 diagnostics 目录之外不碰任何文件。 */

// 进程启动时刻，用来在诊断里报「已经跑了多久」。
var startAt = time.Now()

const diagLogName = "qqjt-boot.log"
const diagLogTailLines = 260

// DiagReport 是诊断结果：Path 落盘位置，Text 正文（前端可一键复制）。
type DiagReport struct {
	Path string `json:"path"`
	Text string `json:"text"`
	Err  string `json:"err"`
}

// Diagnose 收集一份诊断快照，写到 <dataDir>/diagnostics/ 下并返回内容。
func (a *App) Diagnose() DiagReport {
	var b strings.Builder
	now := time.Now()

	fmt.Fprintf(&b, "葫芦音乐 诊断快照\n")
	fmt.Fprintf(&b, "生成时间：%s\n\n", now.Format("2006-01-02 15:04:05"))

	// ── 程序 ──
	fmt.Fprintf(&b, "【程序】\n")
	fmt.Fprintf(&b, "版本：%s\n", appVersion)
	if exe, err := os.Executable(); err == nil {
		fmt.Fprintf(&b, "程序：%s\n", exe)
		if st, err := os.Stat(exe); err == nil {
			fmt.Fprintf(&b, "大小：%d 字节（%s）\n", st.Size(), humanSize(st.Size()))
			fmt.Fprintf(&b, "修改时间：%s\n", st.ModTime().Format("2006-01-02 15:04:05"))
		}
	} else {
		fmt.Fprintf(&b, "程序：取不到（%v）\n", err)
	}
	fmt.Fprintf(&b, "数据目录：%s\n", dataDir())
	fmt.Fprintf(&b, "页面地址：%s\n", firstNonEmpty(a.PageURL(), "（未启动）"))
	fmt.Fprintf(&b, "音频代理：%s\n", firstNonEmpty(a.proxyBase(), "（未启动）"))
	a.mu.Lock()
	libN := len(a.lib)
	a.mu.Unlock()
	fmt.Fprintf(&b, "收藏：%d 首\n\n", libN)

	// ── 系统 ──
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	fmt.Fprintf(&b, "【系统】\n")
	fmt.Fprintf(&b, "%s / %s，Go %s，CPU %d 核\n", runtime.GOOS, runtime.GOARCH, runtime.Version(), runtime.NumCPU())
	fmt.Fprintf(&b, "进程：PID %d，goroutine %d 个\n", os.Getpid(), runtime.NumGoroutine())
	fmt.Fprintf(&b, "内存：占用 %.1f MB，累计分配 %.1f MB，向系统要了 %.1f MB，GC %d 次\n",
		float64(ms.Alloc)/1048576, float64(ms.TotalAlloc)/1048576, float64(ms.Sys)/1048576, ms.NumGC)
	fmt.Fprintf(&b, "本次已运行：%s\n\n", humanDur(now.Sub(startAt)))

	// ── 本地曲库 ──
	fmt.Fprintf(&b, "【本地曲库】\n")
	dirs := a.loadSettings().LocalDirs
	if len(dirs) == 0 {
		fmt.Fprintf(&b, "授权目录：无\n")
	} else {
		fmt.Fprintf(&b, "授权目录：%d 个\n", len(dirs))
		for _, d := range dirs {
			mark := "存在"
			if _, err := os.Stat(d); err != nil {
				mark = "读不到"
			}
			fmt.Fprintf(&b, "  - %s（%s）\n", d, mark)
		}
	}
	if st, err := os.Stat(filepath.Join(dataDir(), "library-index.json")); err == nil {
		fmt.Fprintf(&b, "索引缓存：%s，%s，更新于 %s\n", "library-index.json", humanSize(st.Size()),
			st.ModTime().Format("2006-01-02 15:04:05"))
	} else {
		fmt.Fprintf(&b, "索引缓存：还没有（没扫描过或已清掉）\n")
	}
	fmt.Fprintf(&b, "\n")

	// ── 插件 ──
	fmt.Fprintf(&b, "【插件】\n")
	names := listPluginIDs()
	fmt.Fprintf(&b, "已落盘插件数据：%d 个\n", len(names))
	shown := names
	if len(shown) > 40 {
		shown = shown[:40]
	}
	for _, n := range shown {
		fmt.Fprintf(&b, "  - %s\n", n)
	}
	if len(names) > len(shown) {
		fmt.Fprintf(&b, "  …（还有 %d 个）\n", len(names)-len(shown))
	}
	fmt.Fprintf(&b, "\n")

	// ── 转码器 ──
	fmt.Fprintf(&b, "【转码器】\n")
	cap := a.FFmpegInfo()
	if cap.Found {
		fmt.Fprintf(&b, "路径：%s\n", cap.Path)
		fmt.Fprintf(&b, "版本：%s（%s）\n", firstNonEmpty(cap.Version, "未知"), firstNonEmpty(cap.License, "协议未知"))
		fmt.Fprintf(&b, "HE-AAC：%v，libfdk_aac：%v\n", cap.HEAAC, cap.LibfdkAAC)
		if len(cap.Encoders) > 0 {
			fmt.Fprintf(&b, "编码器：%s\n", strings.Join(cap.Encoders, ", "))
		}
	} else {
		fmt.Fprintf(&b, "没找到可用的 ffmpeg：%s\n", firstNonEmpty(cap.Message, "（无说明）"))
	}
	fmt.Fprintf(&b, "\n")

	// ── 日志尾部 ──
	fmt.Fprintf(&b, "【日志 %s，最后 %d 行】\n", diagLogName, diagLogTailLines)
	tail, total := tailFile(filepath.Join(dataDir(), diagLogName), diagLogTailLines)
	if tail == "" {
		fmt.Fprintf(&b, "（日志为空或还没生成）\n")
	} else {
		if total > diagLogTailLines {
			fmt.Fprintf(&b, "（共 %d 行，只贴最后 %d 行）\n", total, diagLogTailLines)
		}
		b.WriteString(tail)
		if !strings.HasSuffix(tail, "\n") {
			b.WriteString("\n")
		}
	}

	text := b.String()
	dir := filepath.Join(dataDir(), "diagnostics")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return DiagReport{Text: text, Err: "建不了诊断目录：" + err.Error()}
	}
	p := filepath.Join(dir, "诊断-"+now.Format("20060102-150405")+".txt")
	if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
		return DiagReport{Text: text, Err: "写不进诊断文件：" + err.Error()}
	}
	BootLine("诊断快照已写入 " + p)
	return DiagReport{Path: p, Text: text}
}

// OpenDiagnostics 打开诊断目录，方便把 txt 直接发给别人。
func (a *App) OpenDiagnostics() (string, string) {
	dir := filepath.Join(dataDir(), "diagnostics")
	os.MkdirAll(dir, 0o755)
	if err := openInExplorer(dir); err != nil {
		return dir, err.Error()
	}
	return dir, ""
}

// listPluginIDs 列出 plugin-data 下的插件存档（去掉扩展名，排序稳定）。
func listPluginIDs() []string {
	ents, err := os.ReadDir(pluginDataDir())
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range ents {
		name := e.Name()
		if e.IsDir() {
			out = append(out, name+"/")
			continue
		}
		if strings.HasSuffix(name, ".json") {
			out = append(out, strings.TrimSuffix(name, ".json"))
		}
	}
	sort.Strings(out)
	return out
}

// tailFile 取文件最后 n 行，同时返回总行数（总行数是估算，够判断有没有截断）。
func tailFile(p string, n int) (string, int) {
	b, err := os.ReadFile(p)
	if err != nil || len(b) == 0 {
		return "", 0
	}
	s := string(b)
	total := strings.Count(s, "\n") + 1
	lines := strings.Split(strings.TrimRight(s, "\n"), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n"), total
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func humanSize(n int64) string {
	const k = 1024
	switch {
	case n >= k*k*k:
		return fmt.Sprintf("%.2f GB", float64(n)/(k*k*k))
	case n >= k*k:
		return fmt.Sprintf("%.1f MB", float64(n)/(k*k))
	case n >= k:
		return fmt.Sprintf("%.0f KB", float64(n)/k)
	default:
		return fmt.Sprintf("%d B", n)
	}
}

func humanDur(d time.Duration) string {
	if d < time.Minute {
		return fmt.Sprintf("%.0f 秒", d.Seconds())
	}
	h := int(d.Hours())
	m := int(d.Minutes()) % 60
	if h > 0 {
		return fmt.Sprintf("%d 小时 %d 分", h, m)
	}
	return fmt.Sprintf("%d 分 %d 秒", m, int(d.Seconds())%60)
}
