package qianqian

/* 一键更新（3.3.92）。

   3.3.82 的检查更新只能"告诉你去哪儿下"，下载、替换、重启全靠用户手工。
   程序是免安装绿色 exe，没有安装器，所以这三步得自己走完：

     1. 下载新版 exe 到当前 exe 同目录、同名加 .new；
     2. 用 version.json 里的 sha256 校验（没有就不给自动装，宁可退回手工）；
     3. 写一个最简 .cmd：等本进程退出 → move 覆盖 → 起新版 → 删自己。

   为什么非要用外部脚本换自己：Windows 上正在运行的 exe 虽然可以被改名，
   但用哪个进程改名都比自己靠谱——自己退出的瞬间进程可能还没完全卸载映像，
   move 会撞"文件被占用"。让 cmd 多等两秒，成功率最高，而且脚本失败时
   原 exe 原地不动，最坏结果只是"没更新成"，不会把程序弄坏。 */

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// updatePkgMax 是下载上限，防止更新地址填错去拉一个巨大的文件。
const updatePkgMax = 200 << 20

// UpdateResult 是下载/安装的结果，前端只看 OK 和 Msg。
type UpdateResult struct {
	OK      bool   `json:"ok"`
	Msg     string `json:"msg"`
	Path    string `json:"path"`
	Bytes   int64  `json:"bytes"`
	Version string `json:"version"`
}

// SelfExe 返回当前可执行文件的绝对路径。
func SelfExe() (string, error) {
	p, err := os.Executable()
	if err != nil {
		return "", err
	}
	if rp, err := filepath.EvalSymlinks(p); err == nil {
		p = rp
	}
	return filepath.Abs(p)
}

// UpdateNewPath 是新版 exe 的落盘位置：与当前 exe 同目录、同名加 .new。
// 必须在同一个目录（同一卷）才有机会用 move 原子替换。
func UpdateNewPath() (string, error) {
	exe, err := SelfExe()
	if err != nil {
		return "", err
	}
	return exe + ".new", nil
}

// PendingUpdate 报告"上次已经下载好、但还没装上"的那份文件。
// 空串表示没有。界面上据此把按钮从"下载"换成"重启安装"。
func (a *App) PendingUpdate() string {
	p, err := UpdateNewPath()
	if err != nil {
		return ""
	}
	st, err := os.Stat(p)
	if err != nil || st.IsDir() || st.Size() == 0 {
		return ""
	}
	return p
}

// DownloadUpdate 从上次检查拿到的 pkg 地址下载新版 exe，并校验 sha256。
func (a *App) DownloadUpdate() UpdateResult {
	var info UpdateInfo
	if v := a.lastUpd.Load(); v != nil {
		info = v.(UpdateInfo)
	}
	if !info.HasNew {
		return UpdateResult{Msg: "还没检查到新版本，请先点「检查」"}
	}
	if info.Pkg == "" {
		return UpdateResult{Msg: "这个版本没有提供安装包地址，请用「去下载」"}
	}
	if info.SHA256 == "" {
		// 没有校验值就不自动装：下错文件覆盖掉自己的风险比省一步操作大得多。
		return UpdateResult{Msg: "更新信息里缺少 sha256，不能自动安装，请用「去下载」"}
	}

	dst, err := UpdateNewPath()
	if err != nil {
		return UpdateResult{Msg: "找不到程序所在目录：" + trimErr(err)}
	}

	t0 := time.Now()
	n, msg := downloadTo(dst, info.Pkg, info.SHA256)
	if msg != "" {
		return UpdateResult{Msg: msg}
	}
	BootLine(fmt.Sprintf("一键更新 已下载 %s（%d 字节，%dms，sha256 校验通过）",
		info.Latest, n, time.Since(t0).Milliseconds()))
	return UpdateResult{OK: true, Msg: fmt.Sprintf("已下载 %s，可以重启安装", info.Latest), Path: dst, Bytes: n, Version: info.Latest}
}

// downloadTo 把 pkg 下到 dst，中途走 .part 临时文件，成功后校验 wantSHA。
// 返回 (字节数, 错误提示)；错误提示为空表示成功。抽成独立函数是为了能在
// 不限 Windows 的测试里跑完整的下载+校验链路。
func downloadTo(dst, pkg, wantSHA string) (int64, string) {
	tmp := dst + ".part"
	_ = os.Remove(tmp)

	client := &http.Client{Timeout: 10 * time.Minute}
	resp, err := client.Get(pkg)
	if err != nil {
		return 0, "下载失败：" + trimErr(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Sprintf("下载地址返回 %d", resp.StatusCode)
	}

	f, err := os.Create(tmp)
	if err != nil {
		return 0, "写不了临时文件：" + trimErr(err)
	}
	// 边写边算摘要，省一次把 20 MB 再读一遍
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(resp.Body, updatePkgMax+1))
	closeErr := f.Close()
	if err != nil {
		_ = os.Remove(tmp)
		return 0, "下载中断：" + trimErr(err)
	}
	if closeErr != nil {
		_ = os.Remove(tmp)
		return 0, "写盘失败：" + trimErr(closeErr)
	}
	if n > updatePkgMax {
		_ = os.Remove(tmp)
		return 0, fmt.Sprintf("安装包超过 %d MB，已中止", updatePkgMax>>20)
	}
	if n < 1<<20 {
		// 20 MB 级的 exe 不可能这么小，多半是拿到了一个错误页
		_ = os.Remove(tmp)
		return 0, fmt.Sprintf("下载到的文件只有 %d 字节，不像安装包", n)
	}

	got := hex.EncodeToString(h.Sum(nil))
	if !strings.EqualFold(got, wantSHA) {
		_ = os.Remove(tmp)
		return 0, fmt.Sprintf("校验不通过（期望 %s…，实际 %s…），已丢弃", short8(wantSHA), short8(got))
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return 0, "保存新版失败：" + trimErr(err)
	}
	return n, ""
}

// ApplyUpdate 用外部脚本换掉自己，然后退出。
func (a *App) ApplyUpdate() UpdateResult {
	exe, err := SelfExe()
	if err != nil {
		return UpdateResult{Msg: "找不到程序路径：" + trimErr(err)}
	}
	newPath, err := UpdateNewPath()
	if err != nil {
		return UpdateResult{Msg: "找不到程序目录：" + trimErr(err)}
	}
	st, err := os.Stat(newPath)
	if err != nil || st.Size() == 0 {
		return UpdateResult{Msg: "还没下载新版，请先点「下载」"}
	}
	// 装上之前再核一次摘要：文件可能在磁盘上被改过或被截断
	var want string
	if v := a.lastUpd.Load(); v != nil {
		want = v.(UpdateInfo).SHA256
	}
	if want != "" {
		sum, err := fileSHA256(newPath)
		if err != nil {
			return UpdateResult{Msg: "读新版失败：" + trimErr(err)}
		}
		if !strings.EqualFold(sum, want) {
			_ = os.Remove(newPath)
			return UpdateResult{Msg: "新版文件已损坏（校验不符），已删除，请重新下载"}
		}
	}
	if err := swapAndRestart(exe, newPath); err != nil {
		return UpdateResult{Msg: "启动安装脚本失败：" + trimErr(err)}
	}
	BootLine("一键更新 已拉起安装脚本，本进程即将退出（过程记录见 " + exe + ".update.log）")
	// 给前端一点时间把这句话显示出来，再退出
	go func() {
		time.Sleep(500 * time.Millisecond)
		a.Quit()
	}()
	return UpdateResult{OK: true, Msg: "正在重启，几秒后就是新版"}
}

// short8 把摘要截成前 8 位用于提示。
func short8(s string) string {
	if len(s) > 8 {
		return s[:8]
	}
	return s
}
