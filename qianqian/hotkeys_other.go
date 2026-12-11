//go:build !windows

package qianqian

// 非 Windows 平台没有 VK_MEDIA_* 这一套，留个空实现让调用点不分平台。
func (a *App) startHotkeys() {}
