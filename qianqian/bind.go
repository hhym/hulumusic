package qianqian

import (
	"encoding/json"
	"errors"
)

// API 是给前端用的绑定层。
//
// 两件事必须在这里做：
//  1. 千千静听的方法返回 (值, 错误串)，MyGo 只认 (值, error)，错误串要包成 error；
//  2. 前端经 Proxy 转发，参数偶尔会多裹一层数组，这里统一用 any 收再宽松还原，
//     避免 invalid argument: cannot unmarshal ... 之类的小事故。
type API struct{ App *App }

func NewAPI(a *App) API { return API{App: a} }

// unwrap 剥掉多余的包裹：单元素数组取第一个，单键 map 取值。
func unwrap(v any) any {
	switch t := v.(type) {
	case []any:
		if len(t) == 1 {
			return unwrap(t[0])
		}
	case map[string]any:
		if len(t) == 1 {
			for _, x := range t {
				return unwrap(x)
			}
		}
	}
	return v
}

// as 用 JSON 中转把任意值还原成目标类型，失败给零值。
func as[T any](v any) T {
	var out T
	b, err := json.Marshal(unwrap(v))
	if err != nil {
		return out
	}
	_ = json.Unmarshal(b, &out)
	return out
}

func asStr(v any) string { return as[string](v) }

func errOf(s string) error {
	if s == "" {
		return nil
	}
	return errors.New(s)
}

// 下面几个方法原先靠 API 匿名嵌入 *App 自动暴露。匿名嵌入会把 App 里所有导出方法
// 都注册进前端桥接，而其中一批返回 (值, 字符串) 的方法不满足 mygo 的要求
// （第二个返回值必须是 error），BindAs 直接在启动时 panic —— 表现就是双击无反应。
// 改成具名字段后必须显式转发，这里补回前端真正用到的那几个。

func (x API) ResizeEdge(w any, dir any) (string, error) {
	v := x.App.ResizeEdge(as[int](w), asStr(dir))
	return v, errOf(v)
}

// FitWindowWidth 关歌词秀时把窗口收成一列 320，重开时恢复原宽。
func (x API) FitWindowWidth(w any) (string, error) {
	v := x.App.FitWindowWidth(as[int](w))
	return v, errOf(v)
}

func (x API) RemovePluginDataDir(id any, name any) (string, error) {
	v := x.App.RemovePluginDataDir(asStr(id), asStr(name))
	return v, errOf(v)
}

func (x API) StartPluginProcess(bin any, args any) (string, error) {
	v, e := x.App.StartPluginProcess(asStr(bin), as[[]string](args))
	return v, errOf(e)
}

func (x API) PluginProcWrite(id any, data any) (string, error) {
	v := x.App.PluginProcWrite(asStr(id), asStr(data))
	return v, errOf(v)
}

func (x API) PluginProcReadLine(id any, timeoutMs any) (string, error) {
	v, e := x.App.PluginProcReadLine(asStr(id), as[int](timeoutMs))
	return v, errOf(e)
}

func (x API) PluginProcCloseStdin(id any) (string, error) {
	v := x.App.PluginProcCloseStdin(asStr(id))
	return v, errOf(v)
}

func (x API) PluginProcStderr(id any) (string, error) {
	v, e := x.App.PluginProcStderr(asStr(id))
	return v, errOf(e)
}

func (x API) PluginProcKill(id any) (string, error) {
	v := x.App.PluginProcKill(asStr(id))
	return v, errOf(v)
}

func (x API) PluginProcWait(id any, timeoutSec any) (int, error) {
	v, e := x.App.PluginProcWait(asStr(id), as[int](timeoutSec))
	return v, errOf(e)
}

func (x API) ProcTrace(note any) string {
	return x.App.ProcTrace(asStr(note))
}

func (x API) OpenExternal(url any) string {
	return x.App.OpenExternal(asStr(url))
}

// CheckUpdate 查一次有没有新版本（读 version.json），结果原样回给设置页。
func (x API) CheckUpdate() UpdateInfo {
	return x.App.CheckUpdate()
}

// OpenUpdate 打开下载页（优先用最近一次检查拿到的地址）。
func (x API) OpenUpdate() string {
	return x.App.OpenUpdate()
}

// DownloadUpdate 下载新版 exe 到本程序旁边并校验 sha256。
func (x API) DownloadUpdate() UpdateResult {
	return x.App.DownloadUpdate()
}

// ApplyUpdate 用外部脚本换掉自己并重启；调用后本进程会退出。
func (x API) ApplyUpdate() UpdateResult {
	return x.App.ApplyUpdate()
}

// PendingUpdate 返回已下载待安装的文件路径（空串表示没有）。
func (x API) PendingUpdate() string {
	return x.App.PendingUpdate()
}

func (x API) SetMiniMode(on any) string {
	return x.App.SetMiniMode(as[bool](on))
}

func (x API) Search(query any, sources any) SearchResult {
	return x.App.Search(asStr(query), as[[]string](sources))
}

func (x API) Charts() []Chart {
	return x.App.Charts()
}

func (x API) ChartTracks(id any) ([]Track, error) {
	v, e := x.App.ChartTracks(asStr(id))
	return v, errOf(e)
}

func (x API) StreamURL(id any) (string, error) {
	v, e := x.App.StreamURL(asStr(id))
	return v, errOf(e)
}

func (x API) Lyric(id any) ([]LyricLine, error) {
	v, e := x.App.Lyric(asStr(id))
	return v, errOf(e)
}

func (x API) Library() []Track {
	return x.App.Library()
}

func (x API) ToggleLibrary(t any) []Track {
	return x.App.ToggleLibrary(as[Track](t))
}

func (x API) InLibrary(id any) bool {
	return x.App.InLibrary(asStr(id))
}

func (x API) HttpRequest(rawURL any, method any, headers any, body any, manualRedirect any) HttpResult {
	return x.App.HttpRequest(asStr(rawURL), asStr(method), as[map[string]string](headers), asStr(body), as[bool](manualRedirect))
}

func (x API) PluginPlayURL(rawURL any, referer any) (string, error) {
	v, e := x.App.PluginPlayURL(asStr(rawURL), asStr(referer))
	return v, errOf(e)
}

func (x API) PickLocalDir() (string, error) {
	v, e := x.App.PickLocalDir()
	return v, errOf(e)
}

func (x API) LocalDirs() []string {
	return x.App.LocalDirs()
}

func (x API) ForgetLocalDir(dir any) []string {
	return x.App.ForgetLocalDir(asStr(dir))
}

func (x API) ScanLocalMusic(dir any) LocalScan {
	return x.App.ScanLocalMusic(asStr(dir))
}

// LocalLibrary 启动时读本地曲库：force=false 走缓存，true 强制重扫。
func (x API) LocalLibrary(force any) LocalScan {
	return x.App.LocalLibrary(as[bool](force))
}

// LocalLibraryHead / LocalPage：本地曲库分页（首屏一页，后台按页补）。
func (x API) LocalLibraryHead(limit any) LocalScan {
	return x.App.LocalLibraryHead(as[int](limit))
}

func (x API) LocalPage(offset any, limit any) LocalScan {
	return x.App.LocalPage(as[int](offset), as[int](limit))
}

// RevealTrack 在资源管理器里定位本地歌曲文件（成功回空串，失败回原因）。
func (x API) RevealTrack(id any) string {
	return x.App.RevealTrack(asStr(id))
}

// DropLocalTrack 把文件已经不在的本地曲目从曲库索引里摘掉，返回剩余条数。
func (x API) DropLocalTrack(id any) int {
	return x.App.DropLocalTrack(asStr(id))
}

// FetchLocalLyric 手动补词：直连 LRCLib 给这首本地曲找同步歌词，命中就写同名 .lrc。
func (x API) FetchLocalLyric(id any) string {
	return x.App.FetchLocalLyric(asStr(id))
}

// WriteLyricIndex 把本地曲库写成歌词插件能读的索引（first=正在播的曲目，排最前）。
func (x API) WriteLyricIndex(first any) int {
	return x.App.WriteLyricIndex(asStr(first))
}

func (x API) Plugins() ([]Plugin, error) {
	v, e := x.App.Plugins()
	return v, errOf(e)
}

// PluginMarket 内置市场清单。第二返回值必须是 error（mygo 会校验签名，给 string 会直接报
// the second result must be an error 并弹启动异常），所以按 Plugins 的老写法用 errOf 包一层。
func (x API) PluginMarket() ([]MarketItem, error) {
	v, e := x.App.PluginMarket()
	return v, errOf(e)
}

// InstallMarketPlugin 一键安装内置插件。
func (x API) InstallMarketPlugin(id any) PickResult { return x.App.InstallMarketPlugin(asStr(id)) }

func (x API) InstallPluginText(code any) PickResult {
	return x.App.InstallPluginText(asStr(code))
}

func (x API) InstallPluginFile(path any) PickResult {
	return x.App.InstallPluginFile(asStr(path))
}

func (x API) InstallPluginURL(rawURL any) PickResult {
	return x.App.InstallPluginURL(asStr(rawURL))
}

func (x API) SetPluginEnabled(id any, on any) ([]Plugin, error) {
	v, e := x.App.SetPluginEnabled(asStr(id), as[bool](on))
	return v, errOf(e)
}

func (x API) RemovePlugin(id any) ([]Plugin, error) {
	v, e := x.App.RemovePlugin(asStr(id))
	return v, errOf(e)
}

func (x API) PluginSource(id any) (string, error) {
	v, e := x.App.PluginSource(asStr(id))
	return v, errOf(e)
}

func (x API) PluginExists(id any) bool {
	return x.App.PluginExists(asStr(id))
}

func (x API) PluginDir(id any) string {
	return x.App.PluginDir(asStr(id))
}

func (x API) PluginFile(id any, rel any) (string, error) {
	v, e := x.App.PluginFile(asStr(id), asStr(rel))
	return v, errOf(e)
}

func (x API) PluginStorage(id any) (string, error) {
	v, e := x.App.PluginStorage(asStr(id))
	return v, errOf(e)
}

func (x API) SavePluginStorage(id any, data any) string {
	return x.App.SavePluginStorage(asStr(id), asStr(data))
}

// PluginWorkDir 给插件一个真实存在的可写目录（转码缓存、临时文件都写这里）。
func (x API) PluginWorkDir(id any) (string, error) {
	v, e := x.App.PluginWorkDir(asStr(id))
	return v, errOf(e)
}

// SetAppIcon 切换窗口 / 任务栏图标，返回实际用的 ico 路径（classic 或失败为空串）。
func (x API) SetAppIcon(name any) (string, error) {
	v, e := x.App.SetAppIcon(asStr(name))
	return v, errOf(e)
}

// BuiltinFFmpegPath 播放器自带的 ffmpeg 路径（非 Windows 或解压失败返回空串）。
func (x API) BuiltinFFmpegPath() (string, error) {
	v, e := x.App.BuiltinFFmpegPath()
	return v, errOf(e)
}

func (x API) PickPluginZip() PickResult {
	return x.App.PickPluginZip()
}

func (x API) PluginKind(id string) (string, error) { return x.App.PluginKind(id) }

func (x API) MarketDir() (string, error) { return x.App.MarketDir() }

func (x API) OpenMarketDir() (string, error) { return x.App.OpenMarketDir() }

func (x API) AddMarketDir() (PickResult, error) { return x.App.AddMarketDir() }

func (x API) PickMusicFreePlugin() PickResult {
	return x.App.PickMusicFreePlugin()
}

func (x API) PickPluginDir() PickResult {
	return x.App.PickPluginDir()
}

func (x API) RunProcess(bin any, args any, timeoutSec any) (ProcessResult, error) {
	v, e := x.App.RunProcess(asStr(bin), as[[]string](args), as[int](timeoutSec))
	return v, errOf(e)
}

func (x API) PluginSettings(id any) (map[string]string, error) {
	v, e := x.App.PluginSettings(asStr(id))
	return v, errOf(e)
}

func (x API) SavePluginSetting(id any, key any, value any) (map[string]string, error) {
	v, e := x.App.SavePluginSetting(asStr(id), asStr(key), asStr(value))
	return v, errOf(e)
}

func (x API) PodcastSearch(term any) ([]Show, error) {
	v, e := x.App.PodcastSearch(asStr(term))
	return v, errOf(e)
}

func (x API) PodcastEpisodes(feedURL any) ([]Track, error) {
	v, e := x.App.PodcastEpisodes(asStr(feedURL))
	return v, errOf(e)
}

func (x API) Stations() []Station {
	return x.App.Stations()
}

func (x API) RefreshStations() []Station {
	return x.App.RefreshCloudStations()
}

func (x API) CloudCatalogCount() int {
	return x.App.CloudCatalogCount()
}

func (x API) StartRecording(name any) (map[string]any, error) {
	return x.App.StartRecording(asStr(name))
}

func (x API) StopRecording() (map[string]any, error) {
	return x.App.StopRecording()
}

// RecordingDir 录音目录路径。
func (x API) RecordingDir() string { return x.App.RecordingDir() }

// OpenRecordingDir 打开「录音」目录（录制按钮旁边的入口用）。
func (x API) OpenRecordingDir() string { return x.App.OpenRecordingDir() }

func (x API) RecordingInfo() map[string]any {
	return x.App.RecordingInfo()
}

func (x API) GetSettings() Settings {
	return x.App.GetSettings()
}

func (x API) SaveSettings(s any) (Settings, error) {
	v, e := x.App.SaveSettings(as[Settings](s))
	return v, errOf(e)
}

func (x API) ResetSettings() (Settings, error) {
	v, e := x.App.ResetSettings()
	return v, errOf(e)
}

func (x API) OpenDataDir() (string, error) {
	v, e := x.App.OpenDataDir()
	return v, errOf(e)
}

func (x API) RecordPlay(t any) ([]Track, error) {
	list := x.App.RecordPlay(as[Track](t))
	return HistToTracks(list), nil
}

func (x API) HistoryList() ([]Track, error) {
	return HistToTracks(x.App.HistoryList()), nil
}

func (x API) ClearHistory() ([]Track, error) {
	return HistToTracks(x.App.ClearHistory()), nil
}

func (x API) Diagnose() (DiagReport, error) {
	return x.App.Diagnose(), nil
}

func (x API) OpenDiagnostics() (string, error) {
	v, e := x.App.OpenDiagnostics()
	return v, errOf(e)
}

func (x API) ClearLibrary() ([]Track, error) {
	v, e := x.App.ClearLibrary()
	return v, errOf(e)
}

func (x API) WinMoveBy(dx any, dy any) string {
	return x.App.WinMoveBy(as[int](dx), as[int](dy))
}

// Quit 迷你卡右上角 ×：直接退出进程。
func (x API) WinMinimize() { x.App.WinMinimize() }

func (x API) WinClose() { x.App.WinClose() }

// ToggleMax 标题栏右上角最大化/还原：返回切换后的状态。
func (x API) ToggleMax() bool { return x.App.WinToggleMax() }

// WinIsMax 查询当前是否最大化（窗口被系统改尺寸时同步按钮用）。
func (x API) WinIsMax() bool { return x.App.WinIsMax() }

func (x API) Quit() { x.App.Quit() }

// FFmpegInfo 探测 ffmpeg 能力（是否有 libfdk-aac / HE-AAC），转码卡片用它。
func (x API) FFmpegInfo() FFmpegCapability { return x.App.FFmpegInfo() }

// TranscodeError 某次转码失败的原因，前端红字显示用。
func (x API) TranscodeError(where any) string { return x.App.TranscodeError(asStr(where)) }

// DownloadFFmpeg 后台下载完整版 ffmpeg 到 <dataDir>/bin/ffmpeg.exe。
func (x API) DownloadFFmpeg() (string, error) {
	v := x.App.DownloadFFmpeg()
	return v, nil
}

// FFmpegDownloadState 下载进度，设置页轮询用。
func (x API) FFmpegDownloadState() FFmpegDownload { return x.App.FFmpegDownloadState() }
