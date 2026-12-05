package qianqian

// PluginProcCloseStdin 关掉常驻 helper 的 stdin，让插件进程自己收尾退出。
func (x API) PluginProcCloseStdin(id any) (string, error) {
	v := x.App.PluginProcCloseStdin(asStr(id))
	return v, errOf(v)
}
