package qianqian

// 录制相关的绑定转发（rec.go 里只有 App 方法，前端要走 API 这层）。

// StartRecording 开始录当前电台。
func (x API) StartRecording(name any) (map[string]any, error) {
	return x.App.StartRecording(asStr(name))
}

// StopRecording 停止录制。
func (x API) StopRecording() (map[string]any, error) { return x.App.StopRecording() }

// RecordingInfo 录制状态（是否在录、时长、体积）。
func (x API) RecordingInfo() map[string]any { return x.App.RecordingInfo() }

// RecordingDir 录音目录路径。
// OpenRecordingDir 打开「录音」目录（录制按钮旁边那个入口用）。
func (x API) OpenRecordingDir() string { return x.App.OpenRecordingDir() }
