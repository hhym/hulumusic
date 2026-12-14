import { useEffect, useState } from 'react'
import {type Theme} from './theme'
import {ICON_SRC, ICON_LABEL, ICON_TOP, ICON_THEME_KEYS} from './icons'
import {isPoolEnabled, setPoolEnabled} from './player/coverPool'

type Settings = {
  theme: string
  volume: number
  autoPlay: boolean
  showLyric: boolean
  defaultTab: string
  sources: string[]
  searchLimit: number
  proxyPort: number
  dataDir: string
  version: string
  allowPluginProcess: boolean
  icon?: string
  updateUrl?: string
}

type AccountItem = {id: string; name: string; who: string}

type Props = {
  theme: Theme
  onTheme: (t: Theme) => void
  icon: string
  onIcon: (k: string) => void
  accounts: AccountItem[]
  onSignOut: (id: string) => void
  onRefreshAccounts: () => void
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
  sources: ['ne', 'qq'],
  searchLimit: 20,
  proxyPort: 0,
  dataDir: '',
  version: '',
  allowPluginProcess: false,
}

export default function SettingsPage({ theme, onTheme, icon, onIcon, accounts, onSignOut, onRefreshAccounts }: Props) {
  const [s, setS] = useState<Settings>(empty)
  const [msg, setMsg] = useState('')
  // 诊断快照：一键收集版本/系统/曲库/插件/转码器/日志尾，方便报问题
  // 全局媒体键（键盘上的 ⏯ / ⏮ / ⏭，窗口没有焦点也生效）
  const [hotkey, setHotkey] = useState<boolean>(() => {
    try { return localStorage.getItem('qqjt-hotkey') !== '0' } catch { return true }
  })
  const [diag, setDiag] = useState<{path?: string; text?: string; err?: string} | null>(null)
  const [diagBusy, setDiagBusy] = useState(false)
  // 更新检查：绿色版没有安装器，只能靠一个 version.json 自己比对
  const [upd, setUpd] = useState<{
    current?: string
    latest?: string
    url?: string
    notes?: string
    hasNew?: boolean
    canAuto?: boolean
    pkg?: string
    sha256?: string
    checkedAt?: string
    err?: string
  } | null>(null)
  const [updBusy, setUpdBusy] = useState(false)
  // 一键更新：pkg 阶段（下载/安装）与下载好待安装的文件路径
  const [pkgBusy, setPkgBusy] = useState(false)
  const [pkgMsg, setPkgMsg] = useState('')
  const [pendingPath, setPendingPath] = useState('')
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [activePlugins, setActivePlugins] = useState<any[]>([])
  // 内置图床（空封面兜底）：跟主题一样存 localStorage，改完立刻通知界面重取封面
  const [poolOn, setPoolOn] = useState(() => isPoolEnabled())
  // 顶栏 ◎ 或别处改了这个开关，这里跟着亮/灭
  useEffect(() => {
    const h = () => setPoolOn(isPoolEnabled())
    window.addEventListener('hulu-pool-changed', h)
    return () => window.removeEventListener('hulu-pool-changed', h)
  }, [])
  // 转码（FFmpeg）：内置版只能解 AAC/MP3，ALAC/APE/HE-AAC 要靠完整版
  const [ff, setFF] = useState<any>(null)
  const [ffBusy, setFFBusy] = useState(false)
  const [ffDl, setFFDl] = useState<any>(null)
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

  // 下载中每秒轮询一次；完成/失败就停，完成后重新探测能力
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

  useEffect(() => {
    reload()
    probeFF()
    callM<any>('Plugins')
      .then((raw: any) => {
        const list = Array.isArray(raw) ? raw : []
        setActivePlugins(list.filter((p: any) => p.enabled))
      })
      .catch(() => {})
  }, [])

  function patch(p: Partial<Settings>) {
    setS((old) => ({ ...old, ...p }))
  }

  async function save() {
    setErr('')
    setMsg('')
    try {
      const payload: Settings = { ...s, theme, icon }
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

  async function checkUpdate() {
    if (updBusy) return
    setUpdBusy(true)
    try {
      const raw: any = await callM<any>('CheckUpdate')
      if (raw && typeof raw === 'object') setUpd(raw)
      else setErr('检查更新没有返回内容')
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally {
      setUpdBusy(false)
    }
  }

  async function openUpdate() {
    try {
      const r: any = await callM<any>('OpenUpdate')
      if (typeof r === 'string' && r.trim()) setErr(r)
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  // 打开设置页时问一次：上次是不是已经下载好但没装
  useEffect(() => {
    callM<any>('PendingUpdate')
      .then((p) => { if (typeof p === 'string' && p.trim()) setPendingPath(p) })
      .catch(() => {})
  }, [])

  async function downloadPkg() {
    if (pkgBusy) return
    setPkgBusy(true)
    setPkgMsg('正在下载…（约 20 MB）')
    try {
      const r: any = await callM<any>('DownloadUpdate')
      if (r && typeof r === 'object') {
        setPkgMsg(r.msg || '')
        if (r.ok) setPendingPath(r.path || '')
      } else {
        setPkgMsg('下载没有返回内容')
      }
    } catch (e: any) {
      setPkgMsg(String(e?.message || e))
    } finally {
      setPkgBusy(false)
    }
  }

  async function applyPkg() {
    if (pkgBusy) return
    setPkgBusy(true)
    setPkgMsg('正在重启安装…')
    try {
      const r: any = await callM<any>('ApplyUpdate')
      if (r && typeof r === 'object') setPkgMsg(r.msg || '')
    } catch (e: any) {
      setPkgMsg(String(e?.message || e))
    } finally {
      setPkgBusy(false)
    }
  }

  async function runDiag() {
    if (diagBusy) return
    setDiagBusy(true)
    try {
      const raw: any = await callM<any>('Diagnose')
      if (raw && typeof raw === 'object') setDiag(raw)
      else setErr('诊断没有返回内容')
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally {
      setDiagBusy(false)
    }
  }

  async function copyDiag() {
    const t = diag?.text || ''
    if (!t) return
    try {
      await navigator.clipboard.writeText(t)
      setMsg('诊断内容已复制')
    } catch {
      setErr('复制失败，可以直接打开诊断目录拿 txt')
    }
    setTimeout(() => setMsg(''), 2000)
  }

  async function openDiagDir() {
    try {
      const raw: any = await callM<any>('OpenDiagnostics')
      // 成功返回目录路径（一定带分隔符），失败返回纯错误文案
      if (typeof raw === 'string' && raw.trim() && !/[\\/]/.test(raw)) {
        setErr(raw)
        return
      }
      setMsg('已打开诊断目录')
      setTimeout(() => setMsg(''), 2000)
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
        <h3>账号</h3>
        <p className="set-hint">插件扫码登录后的账号在这里管理。搜索时插件报未登录，会在搜索结果页弹出对应的扫码入口。</p>
        {accounts.length === 0 ? (
          <div className="acct-empty">还没有登录的账号。</div>
        ) : (
          <div className="acct-list">
            {accounts.map((a) => (
              <div key={a.id} className="acct-row">
                <div className="acct-main">
                  <b>{a.name}</b>
                  <em>{a.who}</em>
                </div>
                <button className="ghost-btn danger" onClick={() => onSignOut(a.id)}>登出</button>
              </div>
            ))}
          </div>
        )}
        <div className="set-row">
          <label>　</label>
          <button className="ghost-btn" onClick={onRefreshAccounts}>重新读取账号</button>
        </div>
      </section>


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
          <label>图标</label>
          <div className="icon-pick">
            <div className="seg">
              {ICON_TOP.map((k) => (
                <button key={k} className={icon === k ? 'on' : ''} onClick={() => onIcon(k)}>
                  <img src={ICON_SRC[k]} alt="" />{ICON_LABEL[k]}
                </button>
              ))}
            </div>
            <img className="icon-prev" src={ICON_SRC[icon] || ICON_SRC.classic} alt="当前图标" />
            <span className="dim icon-tip">窗口和任务栏图标会一起换</span>
          </div>
        </div>
        <div className="set-row">
          <label>同色图标</label>
            <div className="seg-grid icon-grid">
              {ICON_THEME_KEYS.map((k) => (
                <button key={k} className={icon === k ? 'on' : ''} onClick={() => onIcon(k)} title={ICON_LABEL[k]}>
                  <img src={ICON_SRC[k]} alt="" />{ICON_LABEL[k]}
                </button>
              ))}
            </div>
          </div>
        <div className="set-row">
          <label>配色</label>
          <div className="seg-grid">
            <button className={theme === 'retro-brown' ? 'on' : ''} onClick={() => onTheme('retro-brown')}>❖暖褐复古</button>
            <button className={theme === 'retro-brass' ? 'on' : ''} onClick={() => onTheme('retro-brass')}>❀墨绿黄铜</button>
            <button className={theme === 'retro-wine' ? 'on' : ''} onClick={() => onTheme('retro-wine')}>✧酒红米白</button>
            <button className={theme === 'mist-blue' ? 'on' : ''} onClick={() => onTheme('mist-blue')}>◇雾蓝岩灰</button>
            <button className={theme === 'sage-green' ? 'on' : ''} onClick={() => onTheme('sage-green')}>❁鼠尾草绿</button>
            <button className={theme === 'oat-beige' ? 'on' : ''} onClick={() => onTheme('oat-beige')}>○燕麦米杏</button>
            <button className={theme === 'klein-blue' ? 'on' : ''} onClick={() => onTheme('klein-blue')}>●克莱因蓝</button>
            <button className={theme === 'tomato-indigo' ? 'on' : ''} onClick={() => onTheme('tomato-indigo')}>✸番茄靛蓝</button>
            <button className={theme === 'cyber-violet' ? 'on' : ''} onClick={() => onTheme('cyber-violet')}>◈深紫霓虹</button>
            <button className={theme === 'cyber-dusk' ? 'on' : ''} onClick={() => onTheme('cyber-dusk')}>◎午夜青橙</button>
            <button className={theme === 'cyber-rose' ? 'on' : ''} onClick={() => onTheme('cyber-rose')}>✷电光玫红</button>
          </div>
        </div>
        <div className="set-row">
          <label>启动页</label>
          <select
            value={['search', 'radio', 'podcast', 'library', 'local'].includes(s.defaultTab) ? s.defaultTab : 'search'}
            onChange={(e) => patch({ defaultTab: e.target.value })}
          >
            <option value="search">搜索结果</option>
            <option value="radio">电台</option>
            <option value="podcast">听书</option>
            <option value="library">我的收藏</option>
            <option value="local">乐库</option>
          </select>
        </div>
      </section>

      <section className="set-card">
        <h3>关于与更新</h3>
        <div className="set-row">
          <label>当前版本</label>
          <span className="mono">葫芦音乐 {s.version || '—'}（独立版）</span>
        </div>
        <div className="set-row">
          <label>检查更新</label>
          <div className="dir-row">
            <span className="mono ellipsis" title={upd?.latest || ''}>
              {updBusy
                ? '正在检查…'
                : upd?.err
                  ? upd.err
                  : upd?.hasNew
                    ? `有新版本 ${upd.latest}`
                    : upd?.latest
                      ? `已是最新（${upd.latest}）`
                      : '未检查'}
            </span>
            <button className="mini-btn" onClick={checkUpdate} disabled={updBusy}>检查</button>
            {pendingPath ? (
              <button className="mini-btn" onClick={applyPkg} disabled={pkgBusy}>重启安装</button>
            ) : upd?.canAuto ? (
              <button className="mini-btn" onClick={downloadPkg} disabled={pkgBusy}>一键更新</button>
            ) : null}
            {upd?.hasNew ? <button className="mini-btn" onClick={openUpdate}>去下载</button> : null}
          </div>
        </div>
        {pkgMsg ? (
          <div className="set-row">
            <label>更新包</label>
            <span className="ellipsis" title={pkgMsg}>{pkgMsg}</span>
          </div>
        ) : null}
        {upd?.notes ? (
          <div className="set-row">
            <label>更新内容</label>
            <span className="ellipsis" title={upd.notes}>{upd.notes}</span>
          </div>
        ) : null}
        {upd?.checkedAt ? (
          <div className="set-row">
            <label>检查时间</label>
            <span className="mono">{upd.checkedAt}</span>
          </div>
        ) : null}
        <div className="set-row">
          <label>更新地址</label>
          <div className="dir-row">
            <input
              className="url-input"
              value={s.updateUrl || ''}
              placeholder="留空用内置的 GitHub raw 地址"
              onChange={(e) => patch({ updateUrl: e.target.value })}
            />
          </div>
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
          <label>全局媒体键</label>
          <button
            className={'switch' + (hotkey ? ' on' : '')}
            title="键盘上的 播放/暂停、上一首、下一首：窗口在后台也生效"
            onClick={() => {
              const n = !hotkey
              setHotkey(n)
              try { localStorage.setItem('qqjt-hotkey', n ? '1' : '0') } catch { /* 忽略 */ }
            }}
          >
            <i />
          </button>
        </div>
        <div className="set-row">
          <label>空封面用内置黑胶</label>
          <button className={'switch' + (poolOn ? ' on' : '')}
                  title="插件 / 电台 / 本地文件没给封面时，按曲目 id 配一张内置黑胶图，开关只影响没有封面的条目"
                  onClick={() => {
                    const v = !poolOn
                    setPoolOn(v)
                    setPoolEnabled(v)
                    try { localStorage.setItem('hulu-pool', v ? '1' : '0') } catch { /* 忽略 */ }
                    window.dispatchEvent(new CustomEvent('hulu-pool-changed', {detail: v}))
                  }}>
            <i />
          </button>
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
        <div className="set-row">
          <label>诊断</label>
          <div className="dir-row">
            <span className="mono ellipsis" title={diag?.path || ''}>
              {diagBusy ? '正在收集…' : diag?.err ? diag.err : diag?.path ? '已生成，可直接复制发给开发者' : '未生成'}
            </span>
            <button className="mini-btn" onClick={runDiag} disabled={diagBusy}>生成</button>
            {diag?.text ? <button className="mini-btn" onClick={copyDiag}>复制</button> : null}
            <button className="mini-btn" onClick={openDiagDir}>目录</button>
          </div>
        </div>
      </section>

      <section className="set-card">
        <h3>转码（FFmpeg）</h3>
        <p className="set-hint">浏览器放不了的封装（ALAC / APE / HE-AAC 等）会用 ffmpeg 现转成 mp3 再播。内置版只留了 AAC/MP3 解码，完整版支持更全、音质更好。</p>
        <div className="set-row">
          <label>状态</label>
          <span className="mono">{ffBusy ? '检测中…' : !ff ? '—' : ff.found ? '已找到' : '未找到'}</span>
        </div>
        <div className="set-row">
          <label>libfdk-aac</label>
          <span className="mono">{!ff || !ff.found ? '—' : ff.libfdkAac ? '已启用（可编 HE-AAC）' : '未启用（退回 -c:a aac）'}</span>
        </div>
        <div className="set-row">
          <label>版本</label>
          <span className="mono">{ff?.version || '—'}</span>
        </div>
        <div className="set-row">
          <label>路径</label>
          <span className="mono ellipsis" title={ff?.path || ''}>{ff?.path || '—'}</span>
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
          <button className="ghost-btn" onClick={downloadFF}
                  disabled={dlBusy || ffDl?.state === 'downloading' || ffDl?.state === 'extracting'}>
            {dlBusy || ffDl?.state === 'downloading' || ffDl?.state === 'extracting' ? '下载中…' : '下载完整版（约 100 MB）'}
          </button>
        </div>
        {(ffDl?.state === 'error' || (ffDl?.state === 'done' && !!ffDl?.message)) && (
          <div className="set-row"><label>说明</label><span className="mono">{ffDl?.message}</span></div>
        )}
        {ff?.message && <div className="set-row"><label>说明</label><span className="mono">{ff.message}</span></div>}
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
