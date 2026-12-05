import { useEffect, useState } from 'react'
import {type Theme} from './theme'

type Settings = {
  theme: string
  volume: number
  autoPlay: boolean
  showLyric: boolean
  defaultTab: string
  poolCovers?: boolean  // 空封面用内置黑胶兜底，缺省视为开
  sources: string[]
  searchLimit: number
  proxyPort: number
  dataDir: string
  version: string
  allowPluginProcess: boolean
}

type Props = {
  theme: Theme
  onTheme: (t: Theme) => void
}

const bridge = () => (window as any).go?.main?.App

async function callM<T>(fn: string, ...args: any[]): Promise<T> {
  const app = bridge()
  if (!app || typeof app[fn] !== 'function') throw new Error('后端未就绪')
  return await app[fn](...args)
}

const empty: Settings = {
  theme: 'dark',
  volume: 0.8,
  autoPlay: true,
  showLyric: true,
  defaultTab: 'search',
  // 缺省就是开：整包保存时若这里是 undefined，JSON 里就没有这个键，
  // 后端只能按 false 解出来 —— 用户看到的就是「开关自己做回关了」
  poolCovers: true,
  sources: ['ne', 'qq'],
  searchLimit: 20,
  proxyPort: 0,
  dataDir: '',
  version: '',
  allowPluginProcess: false,
}

export default function SettingsPage({ theme, onTheme }: Props) {
  const [s, setS] = useState<Settings>(empty)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [activePlugins, setActivePlugins] = useState<any[]>([])
  const [ff, setFF] = useState<any>(null)
  const [ffBusy, setFFBusy] = useState(false)
  const [ffDl, setFFDl] = useState<any>({ state: 'idle', percent: 0, message: '' })
  const [dlBusy, setDlBusy] = useState(false)


  async function reload() {
    setLoading(true)
    try {
      const r = await callM<Settings>('GetSettings')
      if (r) setS({ ...empty, ...r })
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    reload()
    callM<any>('Plugins')
      .then((raw: any) => {
        const list = Array.isArray(raw) ? raw : []
        setActivePlugins(list.filter((p: any) => p.enabled))
      })
      .catch(() => {})
    probeFF()
  }, [])

  async function probeFF() {
    setFFBusy(true)
    try {
      const r = await callM<any>('FFmpegInfo')
      setFF(r || { found: false, message: '后端未返回结果' })
    } catch (e: any) {
      setFF({ found: false, message: String(e?.message || e) })
    } finally {
      setFFBusy(false)
    }
    // 顺带问一下下载状态，决定按钮该不该出现
    try { setFFDl(await callM<any>('FFmpegDownloadState')) } catch { /* 老版本没有这个方法 */ }
  }

  async function downloadFF() {
    setDlBusy(true)
    try {
      const r = await callM<string>('DownloadFFmpeg')
      if (typeof r === 'string' && r.trim()) setErr(r)
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally {
      setDlBusy(false)
    }
  }

  // 下载中每秒轮询一次；完成/失败就停，完成后重新探测一次能力
  useEffect(() => {
    const st = ffDl?.state
    if (st !== 'downloading' && st !== 'extracting') return
    const t = window.setInterval(async () => {
      try {
        const v = await callM<any>('FFmpegDownloadState')
        setFFDl(v)
        if (v?.state === 'done') { setMsg('完整版 ffmpeg 已就绪'); setTimeout(() => setMsg(''), 3000); probeFF() }
        if (v?.state === 'error') setErr(v?.message || '下载失败')
      } catch { /* 忽略 */ }
    }, 1000)
    return () => window.clearInterval(t)
  }, [ffDl?.state])

  function patch(p: Partial<Settings>) {
    setS((old) => ({ ...old, ...p }))
  }

  async function save() {
    setErr('')
    setMsg('')
    try {
      // poolCovers 显式归一成布尔再发，别让它变成缺键
      const payload: Settings = { ...s, theme, poolCovers: s.poolCovers !== false }
      const raw: any = await callM<any>('SaveSettings', payload)
      // 双返回值被 Wails 合并成单值：成功给 Settings，失败给错误字符串
      if (typeof raw === 'string') {
        setErr(raw)
        return
      }
      if (raw) setS({ ...empty, ...raw })
      setMsg('已保存')
      setTimeout(() => setMsg(''), 2000)
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  async function reset() {
    try {
      const raw: any = await callM<any>('ResetSettings')
      if (typeof raw === 'string') {
        setErr(raw)
        return
      }
      if (raw) setS({ ...empty, ...raw })
      setMsg('已恢复默认')
      setTimeout(() => setMsg(''), 2000)
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  async function openDir() {
    try {
      const raw: any = await callM<any>('OpenDataDir')
      if (typeof raw === 'string' && raw.trim() && !/^\//.test(raw) && !/^[C-Z]:\\/.test(raw) && raw.length > 3) {
        // 返回的是错误信息
        setErr(raw)
      }
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  async function clearLib() {
    if (!window.confirm('确定清空「我的收藏」吗？这个操作不可撤销。')) return
    try {
      await callM('ClearLibrary')
      setMsg('收藏已清空')
      setTimeout(() => setMsg(''), 2000)
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  return (
    <div className="set-page">
      <section className="set-card">
        <h3>外观</h3>
        <div className="set-row">
          <label>主题</label>
          <div className="seg">
            <button className={theme === 'dark' ? 'on' : ''} onClick={() => onTheme('dark')}>☾深色</button>
            <button className={theme === 'light' ? 'on' : ''} onClick={() => onTheme('light')}>☀浅色</button>
            <button className={theme === 'amber' ? 'on' : ''} onClick={() => onTheme('amber')}>◐橘黄</button>
            <button className={theme === 'teal' ? 'on' : ''} onClick={() => onTheme('teal')}>❋深青</button>
            <button className={theme === 'green' ? 'on' : ''} onClick={() => onTheme('green')}>✿护眼绿</button>
            <button className={theme === 'neon' ? 'on' : ''} onClick={() => onTheme('neon')}>✦霓虹紫</button>
          </div>
        </div>
        <div className="set-row">
          <label>启动页</label>
          <select
            value={['search', 'radio', 'podcast', 'library', 'local'].includes(s.defaultTab) ? s.defaultTab : 'local'}
            onChange={(e) => patch({ defaultTab: e.target.value })}
          >
            <option value="local">本地音乐</option>
            <option value="search">搜索结果</option>
            <option value="radio">电台</option>
            <option value="podcast">听书</option>
            <option value="library">我的收藏</option>
          </select>
        </div>
      </section>

      <section className="set-card">
        <h3>播放</h3>
        <div className="set-row">
          <label>默认音量</label>
          <div className="range-row">
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(s.volume * 100)}
              onChange={(e) => patch({ volume: Number(e.target.value) / 100 })}
            />
            <span className="val">{Math.round(s.volume * 100)}%</span>
          </div>
        </div>
        <div className="set-row">
          <label>选中即播放</label>
          <button className={'switch' + (s.autoPlay ? ' on' : '')} onClick={() => patch({ autoPlay: !s.autoPlay })}>
            <i />
          </button>
        </div>
        <div className="set-row">
          <label>播放条显示歌词</label>
          <button className={'switch' + (s.showLyric ? ' on' : '')} onClick={() => patch({ showLyric: !s.showLyric })}>
            <i />
          </button>
        </div>
        <div className="set-row">
          <label>空封面用内置黑胶</label>
          {/* 开关落在 localStorage（和主题一样，读的时候不用等后端），同时也
              写进 settings.json，换 exe 名导致 WebView 目录变了也不会丢。
              右侧跟一句当前状态：开关本身没有「正在生效」的视觉反馈，
              用户切完不知道到底生没生效。 */}
          <div className="set-inline">
            <button
              className={'switch' + (s.poolCovers !== false ? ' on' : '')}
              onClick={() => {
                const v = s.poolCovers === false
                try { localStorage.setItem('hulu-pool', v ? '1' : '0') } catch { /* 忽略 */ }
                patch({ poolCovers: v })
                // 主界面在另一个组件里，靠一个自定义事件让 App 立刻按新开关重拉列表
                try { window.dispatchEvent(new CustomEvent('hulu-pool-changed', { detail: v })) } catch { /* 忽略 */ }
              }}
            >
              <i />
            </button>
            <span className="set-hint-inline">{s.poolCovers !== false ? '当前：开启，灰空封面会贴内置黑胶' : '当前：关闭，灰空封面保持空框'}</span>
          </div>
        </div>
      </section>

      <section className="set-card">
        <h3>搜索</h3>
        <div className="set-row">
          <label>音源</label>
          <div className="chips">
            {activePlugins.length === 0 && <span className="mono">没有启用的插件</span>}
            {activePlugins.map((p) => (
              <span className="chip on" key={p.id}>{p.name}</span>
            ))}
          </div>
        </div>
        <div className="set-row">
          <label>说明</label>
          <span className="mono">音源全部由插件提供，去「插件」页安装 / 启用</span>
        </div>
        <div className="set-row">
          <label>每源条数</label>
          <input
            className="num"
            type="number"
            min={5}
            max={100}
            value={s.searchLimit}
            onChange={(e) => patch({ searchLimit: Number(e.target.value) })}
          />
        </div>
      </section>

      <section className="set-card">
        <h3>运行时</h3>
        <div className="set-row">
          <label>版本</label>
          <span className="mono">{s.version || '—'}</span>
        </div>
        <div className="set-row">
          <label>本地代理</label>
          <span className="mono">{s.proxyPort ? '127.0.0.1:' + s.proxyPort : '未启动'}</span>
        </div>
        <div className="set-row">
          <label>数据目录</label>
          <div className="dir-row">
            <span className="mono ellipsis" title={s.dataDir}>{s.dataDir}</span>
            <button className="mini-btn" onClick={openDir}>打开</button>
          </div>
        </div>
      </section>

      <section className="set-card">
        <h3>转码（FFmpeg）</h3>
        <p className="set-hint">插件靠 ffmpeg 把应用播不了的 HE-AAC 转成 AAC-LC。带 libfdk-aac 的版本音质更好、HE-AAC v1/v2 支持完整。</p>
        <div className="set-row">
          <label>状态</label>
          <span className="mono">
            {ffBusy ? '检测中…' : !ff ? '—' : ff.found ? '已找到' : '未找到'}
          </span>
        </div>
        <div className="set-row">
          <label>libfdk-aac</label>
          <span className="mono">
            {!ff || !ff.found ? '—' : ff.libfdkAac ? '已启用（可编 HE-AAC）' : '未启用（退回 -c:a aac）'}
          </span>
        </div>
        <div className="set-row">
          <label>版本</label>
          <span className="mono">{ff?.version || '—'}</span>
        </div>
        <div className="set-row">
          <label>许可证</label>
          <span className="mono">{ff?.license || '—'}</span>
        </div>
        <div className="set-row">
          <label>路径</label>
          <span className="mono ellipsis ff-path" title={ff?.path || ''}>{ff?.path || '—'}</span>
        </div>
        <div className="set-row">
          <label>　</label>
          <button className="ghost-btn" onClick={probeFF} disabled={ffBusy}>重新检测</button>
        </div>
        <div className="set-row">
          <label>完整版</label>
          <span className="mono">
            {ffDl?.state === 'downloading' || ffDl?.state === 'extracting' ? '下载中…'
              : ffDl?.state === 'done' ? '已就绪'
              : '未下载（内置版只支持 AAC/MP3）'}
          </span>
        </div>
        {(ffDl?.state === 'downloading' || ffDl?.state === 'extracting') && (
          <div className="set-row">
            <label>进度</label>
            <span className="mono">
              {ffDl?.state === 'extracting' ? '正在解压…' : `${ffDl?.percent || 0}% · ${ffDl?.message || ''}`}
            </span>
          </div>
        )}
        <div className="set-row">
          <label>　</label>
          <button
            className="ghost-btn"
            onClick={downloadFF}
            disabled={dlBusy || ffDl?.state === 'downloading' || ffDl?.state === 'extracting'}
          >
            {dlBusy || ffDl?.state === 'downloading' || ffDl?.state === 'extracting'
              ? '下载中…' : '下载完整版（约 100 MB）'}
          </button>
        </div>
        {(ffDl?.state === 'error' || (ffDl?.state === 'done' && !!ffDl?.message)) && (
          <div className="set-row">
            <label>说明</label>
            <span className="mono">{ffDl?.message}</span>
          </div>
        )}
        {ff?.message && (
          <div className="set-row">
            <label>说明</label>
            <span className="mono">{ff.message}</span>
          </div>
        )}
      </section>

      <section className="set-card">
        <h3>插件权限</h3>
        <div className="set-row">
          <label>本机程序</label>
          <label className="mono" style={{display: 'flex', alignItems: 'center', gap: 8}}>
            <input type="checkbox" checked={!!s.allowPluginProcess}
                   onChange={(e) => patch({ allowPluginProcess: e.target.checked })} />
            允许插件运行 node 等本机程序
          </label>
        </div>
        <div className="set-row">
          <label>说明</label>
          <span className="mono">少数插件（如汽水音乐）要靠 Node + Electron 跑官方 SDK 才能扫码登录。打开后插件可以执行本机命令，只给可信插件开。</span>
        </div>
      </section>

      <section className="set-card">
        <h3>数据</h3>
        <div className="set-row">
          <label>清空收藏</label>
          <button className="danger-btn" onClick={clearLib}>清空</button>
        </div>
      </section>

      <div className="set-actions">
        <button className="primary-btn" onClick={save} disabled={loading}>{loading ? '读取中…' : '保存设置'}</button>
        <button className="ghost-btn" onClick={reset}>恢复默认</button>
        {msg && <span className="ok-msg">{msg}</span>}
        {err && <span className="err-msg">{err}</span>}
      </div>
    </div>
  )
}
