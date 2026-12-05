package qianqian

/* FFmpeg 能力探测。

   libfdk-aac 是 Fraunhofer IIS 的参考实现，音质比 FFmpeg 自带的 aac 编码器好，
   也是 HE-AAC v1/v2 唯一能完整编的编码器；但它是 non-free 许可，绝大多数发行版
   的 ffmpeg 没把它编进去，所以在用之前必须先探一下，而不是把 -c:a libfdk_aac 写死。

   插件侧同样按这个思路：先问一句，拿到 libfdkAac=false 就退回 -c:a aac。
   探测结果只读、不落盘，换过 ffmpeg 再问一次即可。

   注意：带 libfdk-aac 的 ffmpeg 属于 nonfree 构建，不能随安装包分发，
   只能本机自己编译（scripts/build-ffmpeg-libfdk.sh），这一点写在 README 里。 */

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// FFmpegCapability 是给前端/插件看的探测结果
type FFmpegCapability struct {
	Found     bool     `json:"found"`
	Path      string   `json:"path"`
	Version   string   `json:"version"`
	License   string   `json:"license"`
	LibfdkAAC bool     `json:"libfdkAac"`
	HEAAC     bool     `json:"heAac"`
	Encoders  []string `json:"encoders"`
	Message   string   `json:"message"`
}

// ffmpegBinaryName 按平台给出可执行文件名
func ffmpegBinaryName() string {
	if runtime.GOOS == "windows" {
		return "ffmpeg.exe"
	}
	return "ffmpeg"
}

// ffmpegCandidates 按优先级列出候选路径：
//
//  1. 应用同级 bin/<os>-<arch>/  —— 自己编的 libfdk 版放这儿（不随包分发）
//  2. 应用同级 bin/、应用同级    —— 便携版把 ffmpeg 丢在 exe 旁边
//  3. 数据目录 bin/              —— 用户手动指定过就落在这里
//  4. PATH 里的 ffmpeg           —— 系统装的那份
func ffmpegCandidates() []string {
	name := ffmpegBinaryName()
	osArch := runtime.GOOS + "-" + runtime.GOARCH
	var out []string

	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		out = append(out, filepath.Join(dir, "bin", osArch, name))
		// 插件那边习惯用 bin/win32-<arch>，照这个目录放也能认
		if runtime.GOOS == "windows" {
			out = append(out, filepath.Join(dir, "bin", "win32-"+runtime.GOARCH, name))
		}
		out = append(out, filepath.Join(dir, "bin", name))
		out = append(out, filepath.Join(dir, name))
	}
	out = append(out, filepath.Join(dataDir(), "bin", name))
	if p, err := exec.LookPath(name); err == nil {
		out = append(out, p)
	}
	// 5. 播放器自带的那份（exe 里 embed 的极简 ffmpeg，首次用才解压到数据目录）
	//    放在最后：用户自己装了完整 ffmpeg 就别用内置这份了。
	if p := ensureBuiltinFFmpeg(); p != "" {
		out = append(out, p)
	}
	return out
}

// pickFFmpeg 按 ffmpegCandidates 的顺序返回第一个存在的可执行文件路径；
// 一个都没有时返回空。转码/子进程都走这里，保证能认出 exe 同级 bin/、
// 数据目录 bin/、PATH 里用户自己放的完整 ffmpeg，最后才是内置极简版。
func pickFFmpeg() string {
	for _, p := range ffmpegCandidates() {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	return ""
}

// parseFFmpegEncoders 从 `ffmpeg -encoders` 的输出里挑出编码器名。
// 单行格式：能力位（6 个字符，如 " A....D"）+ 名称 + 说明。
func parseFFmpegEncoders(text string) []string {
	var out []string
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimRight(line, "\r")
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		flags := fields[0]
		if len(flags) != 6 {
			continue
		}
		// 能力位只会有 A-Z 和点，出现别的字符说明不是编码器行
		if strings.Trim(flags, ".ABCDEFGHIJKLMNOPQRSTUVWXYZ") != "" {
			continue
		}
		name := fields[1]
		if strings.Contains(name, "=") {
			continue
		}
		out = append(out, name)
	}
	return out
}

// parseFFmpegLicense 推断许可。banner 里通常没有 License 行（configure 才打），
// 但一定有 "configuration:" 行，编过 --enable-nonfree 就是 nonfree 构建。
func parseFFmpegLicense(text string) string {
	for _, line := range strings.Split(text, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "License:") {
			parts := strings.SplitN(trimmed, ":", 2)
			if len(parts) == 2 {
				return strings.TrimSpace(parts[1])
			}
		}
		lower := strings.ToLower(trimmed)
		if !strings.HasPrefix(lower, "configuration:") {
			continue
		}
		switch {
		case strings.Contains(lower, "--enable-nonfree"):
			return "nonfree and unredistributable"
		case strings.Contains(lower, "--enable-gpl"):
			return "GPL"
		default:
			return "LGPL"
		}
	}
	return ""
}

// parseFFmpegVersion 取 "ffmpeg version 8.0 ..." 里的版本号
func parseFFmpegVersion(text string) string {
	for _, line := range strings.Split(text, "\n") {
		if !strings.HasPrefix(line, "ffmpeg version") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) >= 3 {
			return fields[2]
		}
	}
	return ""
}

// runFFmpeg 用固定超时跑一次 ffmpeg，返回 stdout+stderr
func runFFmpeg(path string, args ...string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, args...)

	hideWindow(cmd)
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	out, _ := cmd.CombinedOutput()
	return string(out)
}

// probeFFmpeg 对单个路径做一次完整探测
func probeFFmpeg(path string) (FFmpegCapability, bool) {
	if _, err := os.Stat(path); err != nil {
		return FFmpegCapability{}, false
	}
	cap := FFmpegCapability{Found: true, Path: path}
	banner := runFFmpeg(path, "-hide_banner", "-version")
	cap.Version = parseFFmpegVersion(banner)
	encodersText := runFFmpeg(path, "-hide_banner", "-encoders")
	cap.Encoders = parseFFmpegEncoders(encodersText)
	cap.License = parseFFmpegLicense(banner)
	for _, name := range cap.Encoders {
		if name == "libfdk_aac" {
			cap.LibfdkAAC = true
			cap.HEAAC = true
			break
		}
	}
	if cap.Version == "" && len(cap.Encoders) == 0 {
		return FFmpegCapability{}, false
	}
	return cap, true
}

// FFmpegInfo 依次试候选路径，第一个能跑起来的就返回
func (a *App) FFmpegInfo() FFmpegCapability {
	for _, path := range ffmpegCandidates() {
		cap, ok := probeFFmpeg(path)
		if !ok {
			continue
		}
		if cap.LibfdkAAC {
			cap.Message = "已启用 libfdk-aac（可编 HE-AAC v1/v2）"
		} else {
			cap.Message = "ffmpeg 可用，但这个构建没有 libfdk-aac，转码请退回 -c:a aac"
		}
		if strings.Contains(strings.ToLower(cap.License), "nonfree") {
			cap.Message += "；nonfree 构建，不能随安装包分发"
		}
		return cap
	}
	return FFmpegCapability{
		Found:   false,
		Message: "没有找到 ffmpeg：装一个系统版，或用 scripts/build-ffmpeg-libfdk.sh 自己编一个放到 bin/" + runtime.GOOS + "-" + runtime.GOARCH + "/",
	}
}
