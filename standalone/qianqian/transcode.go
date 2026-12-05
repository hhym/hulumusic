package qianqian

import (
	"bytes"
	"encoding/base64"
	"io"
	"net/http"
	"net/url"
	"os/exec"
	"strings"
	"sync"
)

/* 播放不了就转码：ALAC 的 m4a、APE、WMA 这些 WebView2 的 <audio> 不认，
   上游是自己解码，我们这边用内置的 ffmpeg 现转成 ADTS AAC 再喂给播放器。

   流程：前端直连播一下，<audio> 报错再回来调 TranscodeURL，拿到
   http://127.0.0.1:<port>/t?u=… 这个本地地址，Go 起 ffmpeg 从源拉流、
   边转边通过 HTTP chunked 吐出去。只有失败时才多花这一次转码，
   正常的 mp3 / aac / flac / ogg 都还是直连。 */

func b64urlEnc(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }

func b64urlDec(s string) string {
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return ""
	}
	return string(b)
}

/* 转码失败原因是「按请求」存的，不是全局一条。

   以前是包级单例，连续切歌时 A 歌的失败会被 B 歌的成功清空，前端读到的
   红字可能张冠李戴。键直接复用 /t 的 u 参数（源地址的 base64），一源一条，
   前端把拿到的 /t 地址原样传回来即可定位。 */

const maxTranscodeErrs = 32

var (
	transcodeErrMu sync.Mutex
	transcodeErrs  = map[string]string{}
	transcodeKeys  []string // 插入顺序，用来按容量上限淘汰最旧的一条
)

func setTranscodeErr(key, msg string) {
	if key == "" {
		return
	}
	transcodeErrMu.Lock()
	defer transcodeErrMu.Unlock()
	if msg == "" {
		delete(transcodeErrs, key)
		for i, k := range transcodeKeys {
			if k == key {
				transcodeKeys = append(transcodeKeys[:i], transcodeKeys[i+1:]...)
				break
			}
		}
		return
	}
	if _, ok := transcodeErrs[key]; !ok {
		transcodeKeys = append(transcodeKeys, key)
		for len(transcodeKeys) > maxTranscodeErrs {
			old := transcodeKeys[0]
			transcodeKeys = transcodeKeys[1:]
			delete(transcodeErrs, old)
		}
	}
	transcodeErrs[key] = msg
}

// transcodeKeyOf 接受「整条 /t 地址」或「裸的 u 参数」，都归一到同一个键。
func transcodeKeyOf(where string) string {
	where = strings.TrimSpace(where)
	if where == "" {
		return ""
	}
	if u, err := url.Parse(where); err == nil {
		if k := u.Query().Get("u"); k != "" {
			return k
		}
	}
	return where
}

// TranscodeError 返回某次转码失败的原因。<audio> 加载 500 时拿不到响应体，
// 由后端缓存一份，前端红字直接显示。参数传 TranscodeURL 返回的地址；
// 不传则回退成最近一条，兼容老调用。
func (a *App) TranscodeError(where string) string {
	key := transcodeKeyOf(where)
	transcodeErrMu.Lock()
	defer transcodeErrMu.Unlock()
	if key == "" {
		if len(transcodeKeys) == 0 {
			return ""
		}
		key = transcodeKeys[len(transcodeKeys)-1]
	}
	return transcodeErrs[key]
}

// TranscodeURL 把播不了的源包一层本地转码地址（ffmpeg 不可用时返回错误串）。
// referer / cookie / ua 是插件取流时给的鉴权头，一并编码带进转码进程。
func (a *App) TranscodeURL(rawURL, referer, cookie, ua string) (string, string) {
	u := strings.TrimSpace(rawURL)
	if !strings.HasPrefix(u, "http://") && !strings.HasPrefix(u, "https://") {
		return "", "只有网络音频能现转，本地文件直接放"
	}
	a.ensureProxy()
	if proxyRoot == "" {
		return "", "本地服务没起来"
	}
	q := url.Values{}
	q.Set("u", b64urlEnc(u))
	if referer = strings.TrimSpace(referer); referer != "" {
		q.Set("h", b64urlEnc(referer))
	}
	if cookie = strings.TrimSpace(cookie); cookie != "" {
		q.Set("c", b64urlEnc(cookie))
	}
	if ua = strings.TrimSpace(ua); ua != "" {
		q.Set("a", b64urlEnc(ua))
	}
	return proxyURL("/t", q), ""
}

// lastErrLine 取 ffmpeg stderr 末尾一段，剥掉换行，截断到可回传的长度。
func lastErrLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.LastIndex(s, "\n"); i >= 0 {
		s = strings.TrimSpace(s[i+1:])
	}
	if len(s) > 300 {
		s = s[len(s)-300:]
	}
	return s
}

// srcExtHint 从源 URL 里抠扩展名，附在错误后面方便判断是什么格式解不出来。
func srcExtHint(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	base := u.Path
	if i := strings.LastIndex(base, "."); i >= 0 {
		ext := strings.ToLower(base[i+1:])
		if ext != "" && len(ext) <= 5 {
			return "（源格式 ." + ext + "）"
		}
	}
	return ""
}

func handleTranscode(w http.ResponseWriter, r *http.Request) {
	if !proxyGuard(w, r) {
		return
	}
	// 先取源地址：失败原因要按这次请求的 u 归位，别覆盖别的歌
	enc := r.URL.Query().Get("u")
	src := b64urlDec(enc)
	if src == "" {
		http.Error(w, "源地址是空的", http.StatusBadRequest)
		return
	}
	// 优先用系统装的完整 ffmpeg（解码器全），没有再回退内置极简版（只解 AAC/MP3）。
	ff := pickFFmpeg()
	if ff == "" {
		setTranscodeErr(enc, "没有可用的 ffmpeg（内置极简版仅支持 AAC/MP3）")
		http.Error(w, "没有可用的 ffmpeg", http.StatusInternalServerError)
		return
	}
	ref := b64urlDec(r.URL.Query().Get("h"))
	ck := b64urlDec(r.URL.Query().Get("c"))
	ua := b64urlDec(r.URL.Query().Get("a"))

	args := []string{"-nostdin", "-hide_banner", "-loglevel", "error"}
	var hdrs []string
	if ref != "" {
		hdrs = append(hdrs, "Referer: "+ref)
	}
	if ck != "" {
		hdrs = append(hdrs, "Cookie: "+ck)
	}
	if ua != "" {
		hdrs = append(hdrs, "User-Agent: "+ua)
	}
	if len(hdrs) > 0 {
		args = append(args, "-headers", strings.Join(hdrs, "\r\n")+"\r\n")
	}
	args = append(args,
		"-i", src,
		"-map", "0:a:0",
		"-ac", "2", "-ar", "44100",
		"-c:a", "aac", "-b:a", "192k",
		"-f", "adts", "pipe:1",
	)

	cmd := exec.Command(ff, args...)
	hideWindow(cmd)
	out, err := cmd.StdoutPipe()
	if err != nil {
		setTranscodeErr(enc, "起不来转码进程："+err.Error())
		http.Error(w, "起不来转码进程", http.StatusInternalServerError)
		return
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		setTranscodeErr(enc, "ffmpeg 起不来："+err.Error())
		http.Error(w, "ffmpeg 起不来："+err.Error(), http.StatusInternalServerError)
		return
	}
	// 浏览器停止拉流（切歌/关窗）就把 ffmpeg 一起杀掉，不留僵尸进程
	go func() {
		<-r.Context().Done()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
	}()

	// 先读第一块：拉不到流 / 解码器不支持时这里拿不到数据，
	// 这时把 ffmpeg 的 stderr 摘要回传前端，别让播放器一直空等。
	first := make([]byte, 32*1024)
	n, _ := out.Read(first)
	if n <= 0 {
		_ = cmd.Wait()
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = "ffmpeg 没解出音频（该格式可能不在内置转码支持范围内）"
		}
		detail := lastErrLine(msg) + srcExtHint(src)
		// 用的是内置极简版时，把「为什么不行」说清楚：它只有 AAC/MP3 解码器，
		// 别让用户以为是歌本身坏了。
		if isBuiltinFFmpeg(ff) {
			detail += "（内置转码器只支持 AAC/MP3；把完整 ffmpeg 放到数据目录的 bin/ 下再试）"
		}
		setTranscodeErr(enc, detail)
		http.Error(w, "转码失败："+detail, http.StatusInternalServerError)
		return
	}
	setTranscodeErr(enc, "")

	w.Header().Set("Content-Type", "audio/aac")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Accept-Ranges", "none")
	w.WriteHeader(http.StatusOK)
	flusher, _ := w.(http.Flusher)
	_, _ = w.Write(first[:n])
	if flusher != nil {
		flusher.Flush()
	}

	buf := make([]byte, 32*1024)
	for {
		n, err := out.Read(buf)
		if n > 0 {
			if _, werr := w.Write(buf[:n]); werr != nil {
				break
			}
			if flusher != nil {
				flusher.Flush()
			}
		}
		if err != nil && err != io.EOF {
			break
		}
		if err == io.EOF {
			break
		}
	}
	_ = cmd.Wait()
}

// ── 绑定层 ──────────────────────────────────────────────────────────────

func (x API) TranscodeURL(rawURL any, referer any, cookie any, ua any) (string, error) {
	v, e := x.App.TranscodeURL(asStr(rawURL), asStr(referer), asStr(cookie), asStr(ua))
	return v, errOf(e)
}
