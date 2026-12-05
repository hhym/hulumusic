package qianqian

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

/* 完整版 ffmpeg 按需下载。

   包里带的是 2.6 MB 的极简构建（只解 AAC/MP3），ALAC / APE / DSD 这类
   格式必须靠完整构建才能转码。不能再往 exe 里塞 100 MB，所以做成
   「用户点了才下」：下到 <dataDir>/bin/ffmpeg.exe，之后 pickFFmpeg()
   会优先用它，内置那份自动退居最后。

   安全边界：
     - 只接受 https；默认先试 gyan.dev 的 essentials 构建（约 100 MB），
       被中间层挡就退到 GitHub 的 BtbN 构建（约 200 MB）。
       想固定走镜像可设 HULU_FFMPEG_URL（同样必须是 https，且不再回退）。
     - 下载完先跑一次 `ffmpeg -version`，跑不起来就当失败，删掉半个文件。
     - 只解 bin/ffmpeg.exe，其余 ~190 MB 的 ffplay/文档不落盘。
     - 落盘位置固定在数据目录 bin/，不接管用户放在 exe 同级的那份。 */

// FFmpegDownload 是给设置页轮询的下载状态。
type FFmpegDownload struct {
	State   string `json:"state"` // idle | downloading | extracting | done | error
	Percent int    `json:"percent"`
	Bytes   int64  `json:"bytes"`
	Total   int64  `json:"total"`
	Message string `json:"message"`
	Path    string `json:"path"`
}

const (
	// 首选 gyan.dev 的 essentials 构建：约 100 MB，只带常用解码器。
	// 它偶尔会被网络中间层挡（403），所以备一个 GitHub 的 BtbN 构建兜底
	// （静态 exe，约 200 MB，能下就用）。
	defaultFFmpegURL  = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip"
	fallbackFFmpegURL = "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip"
)

var (
	ffDLMu     sync.Mutex
	ffDLState  = FFmpegDownload{State: "idle"}
	ffDLActive bool
)

func ffDLSet(st FFmpegDownload) {
	ffDLMu.Lock()
	ffDLState = st
	ffDLMu.Unlock()
}

func ffDLSnapshot() FFmpegDownload {
	ffDLMu.Lock()
	defer ffDLMu.Unlock()
	return ffDLState
}

// FFmpegDownloadState 返回当前下载状态，设置页每秒轮询一次。
func (a *App) FFmpegDownloadState() FFmpegDownload {
	st := ffDLSnapshot()
	// 已经有一份非内置的 ffmpeg 时，把 idle 直接说成 done，省得用户重复下载。
	if st.State == "idle" {
		if p := pickFFmpeg(); p != "" && !isBuiltinFFmpeg(p) {
			st.State = "done"
			st.Path = p
			st.Message = "已有可用的完整 ffmpeg，无需下载"
		}
	}
	return st
}

// DownloadFFmpeg 启动后台下载；重复点击只返回「正在下载」，不会并发两份。
func (a *App) DownloadFFmpeg() string {
	if runtime.GOOS != "windows" {
		return "完整版 ffmpeg 的自动下载目前只做 Windows"
	}
	ffDLMu.Lock()
	if ffDLActive {
		ffDLMu.Unlock()
		return "已经在下载了"
	}
	ffDLActive = true
	ffDLState = FFmpegDownload{State: "downloading", Message: "正在连接下载源…"}
	ffDLMu.Unlock()

	var urls []string
	if u := strings.TrimSpace(os.Getenv("HULU_FFMPEG_URL")); u != "" {
		urls = []string{u}
	} else {
		urls = []string{defaultFFmpegURL, fallbackFFmpegURL}
	}
	for _, u := range urls {
		if !strings.HasPrefix(u, "https://") {
			ffDLMu.Lock()
			ffDLActive = false
			ffDLState = FFmpegDownload{State: "error", Message: "下载地址必须是 https"}
			ffDLMu.Unlock()
			return "下载地址必须是 https"
		}
	}
	go downloadFFmpeg(urls)
	return ""
}

func downloadFFmpeg(urls []string) {
	defer func() {
		ffDLMu.Lock()
		ffDLActive = false
		ffDLMu.Unlock()
	}()

	binDir := filepath.Join(dataDir(), "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		ffDLSet(FFmpegDownload{State: "error", Message: "建目录失败：" + err.Error()})
		return
	}
	zipPath := filepath.Join(binDir, "ffmpeg-download.zip")

	var lastErr string
	var gotBytes, gotTotal int64
	for i, u := range urls {
		if i > 0 {
			ffDLSet(FFmpegDownload{State: "downloading", Percent: 0, Message: "首选源不可用，换备用源重试…"})
		}
		n, total, err := fetchFFmpegZip(u, zipPath)
		if err == nil {
			lastErr, gotBytes, gotTotal = "", n, total
			break
		}
		lastErr = err.Error()
		appLog("ffmpeg-download.log", fmt.Sprintf("fail %s: %v", u, err))
	}
	if lastErr != "" {
		os.Remove(zipPath)
		ffDLSet(FFmpegDownload{State: "error", Bytes: gotBytes, Total: gotTotal,
			Message: "下载失败：" + lastErr + "（也可以手动把 ffmpeg.exe 放到数据目录的 bin/ 下）"})
		return
	}

	ffDLSet(FFmpegDownload{State: "extracting", Bytes: gotBytes, Total: gotTotal, Message: "正在解出 ffmpeg.exe…"})
	dst := filepath.Join(binDir, ffmpegBinaryName())
	if err := extractFFmpeg(zipPath, dst); err != nil {
		os.Remove(zipPath)
		ffDLSet(FFmpegDownload{State: "error", Message: "解压失败：" + err.Error()})
		return
	}
	os.Remove(zipPath)

	// 跑一次 -version：能打印 banner 才算可用，避免留下被截断的 exe。
	ver := parseFFmpegVersion(runFFmpeg(dst, "-hide_banner", "-version"))
	if ver == "" {
		os.Remove(dst)
		ffDLSet(FFmpegDownload{State: "error", Message: "下载到的 ffmpeg 跑不起来，已删除"})
		return
	}
	if sum, err := fileSHA256(dst); err == nil {
		appLog("ffmpeg-download.log", fmt.Sprintf("ok %s zip_bytes=%d sha256=%s", ver, gotBytes, sum))
	}
	ffDLSet(FFmpegDownload{State: "done", Percent: 100, Bytes: gotBytes, Total: gotTotal, Path: dst,
		Message: "完整版 ffmpeg 已就绪（" + ver + "），下次转码自动使用"})
}

// fetchFFmpegZip 把一个候选源下到 zipPath，返回已下字节与总长度。
func fetchFFmpegZip(u, zipPath string) (int64, int64, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return 0, 0, err
	}
	req.Header.Set("User-Agent", "qianqianmusic/"+appVersion)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0, 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, 0, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	f, err := os.OpenFile(zipPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return 0, 0, err
	}
	cw := &countWriter{w: f, total: resp.ContentLength}
	_, copyErr := io.Copy(cw, resp.Body)
	f.Close()
	if copyErr != nil {
		os.Remove(zipPath)
		return cw.n, resp.ContentLength, fmt.Errorf("下载中断：%w", copyErr)
	}
	return cw.n, resp.ContentLength, nil
}

type countWriter struct {
	w     io.Writer
	n     int64
	total int64
	last  time.Time
}

func (c *countWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	// 每 300ms 刷新一次状态，避免每 4KB 抢一次锁。
	if time.Since(c.last) > 300*time.Millisecond {
		c.last = time.Now()
		pct := 0
		if c.total > 0 {
			pct = int(c.n * 100 / c.total)
			if pct > 99 {
				pct = 99
			}
		}
		ffDLSet(FFmpegDownload{State: "downloading", Percent: pct, Bytes: c.n, Total: c.total,
			Message: fmt.Sprintf("正在下载 %.1f / %.1f MB", float64(c.n)/1e6, float64(c.total)/1e6)})
	}
	return n, err
}

// extractFFmpeg 从官方 zip 里只取 bin/ffmpeg.exe（其余文档、ffplay 不落盘）。
func extractFFmpeg(zipPath, dst string) error {
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return err
	}
	defer zr.Close()
	var entry *zip.File
	for _, f := range zr.File {
		name := strings.ReplaceAll(f.Name, "\\", "/")
		if strings.HasSuffix(strings.ToLower(name), "/bin/ffmpeg.exe") || strings.EqualFold(name, "bin/ffmpeg.exe") {
			entry = f
			break
		}
	}
	if entry == nil {
		return fmt.Errorf("压缩包里没有 bin/ffmpeg.exe")
	}
	rc, err := entry.Open()
	if err != nil {
		return err
	}
	defer rc.Close()
	tmp := dst + ".tmp"
	os.Remove(tmp)
	of, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	_, err = io.Copy(of, rc)
	of.Close()
	if err != nil {
		os.Remove(tmp)
		return err
	}
	// Windows 上 Rename 不能覆盖已存在文件，先删后改名。
	os.Remove(dst)
	if err := os.Rename(tmp, dst); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

func fileSHA256(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
