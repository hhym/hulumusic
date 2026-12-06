import { useEffect, useRef, useState } from 'react'
import {
  clearPluginCache,
  encodePluginTrack,
  pluginSearch,
  type PluginSearchItem,
} from './pluginRuntime'
import {getPluginSettingCache, mygoAccount, mygoCapabilities, mygoSignIn, mygoSignOut, setPluginSettingCache} from './mygoRuntime'
import {Fi} from './feather'

type Plugin = {
  id: string
  name: string
  version: string
  author: string
  homepage: string
  description: string
  enabled: boolean
  compatible: boolean
  minVersion?: string
  needUpdate?: boolean
  size: number
  installedAt: string
  file: string
  kind?: string
  actions?: string[]
}

type Track = { id: string; name: string; artist: string; album: string; cover: string; duration: number; source: string }

const bridge = () => (window as any).go?.main?.App

async function callM<T>(fn: string, ...args: any[]): Promise<T> {
  const app = bridge()
  if (!app || typeof app[fn] !== 'function') throw new Error('后端未就绪')
  return await app[fn](...args)
}

// Wails 会把 (数据, 错误) 两个返回值打包成 [数据, 错误] 传过来；
// 不拆包就会出现「提示装好了、列表其实是空的」这种假成功。
async function callList(fn: string, ...args: any[]): Promise<{ list: Plugin[]; err: string }> {
  const raw: any = await callM<any>(fn, ...args)
  if (Array.isArray(raw)) {
    // 后端 (值, error) 绑定：失败时第二项是错误串，成功时可能是 null，两种都要认，
    // 否则会把 [列表, null] 整包当列表，渲染出空条目。
    if (raw.length === 2 && Array.isArray(raw[0])) {
      const e = raw[1]
      return { list: raw[0] as Plugin[], err: typeof e === 'string' ? e : e ? String(e) : '' }
    }
    return { list: raw as Plugin[], err: '' }
  }
  if (raw && typeof raw === 'object' && Array.isArray((raw as any).plugins)) {
    const r = raw as any
    return { list: r.plugins as Plugin[], err: String(r.err || ''), }
  }
  if (typeof raw === 'string' && raw.trim()) return { list: [], err: raw }
  return { list: [], err: '' }
}

const fmtSize = (n: number) => (n > 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB')

// 市场条目：后端 PluginMarket 返回的字段
type MarketItem = {
  id: string
  name: string
  version: string
  author: string
  description: string
  tags?: string[]
  size: number
  installed: boolean
  // 市场目录里的本地条目：kind 决定装成目录型还是单文件，path 只用于展示
  kind?: string
  path?: string
  source?: string
}

// 在线市场条目：后端 PluginMarketOnline 从 GitHub 搜回来的一条仓库
type OnlineItem = {
  repo: string
  id: string
  name: string
  owner: string
  avatar: string
  description: string
  url: string
  stars: number
  installed: boolean
}

// 市场清单同样是 (数组, 错误串) 两个返回值，包一层拆出来
async function callMarket(): Promise<{ list: MarketItem[]; err: string }> {
  const app = bridge()
  if (!app || typeof app.PluginMarket !== 'function') return { list: [], err: '后端未就绪' }
  const raw: any = await app.PluginMarket()
  if (Array.isArray(raw)) {
    if (raw.length === 2 && Array.isArray(raw[0])) {
      const e = raw[1]
      return { list: raw[0] as MarketItem[], err: typeof e === 'string' ? e : e ? String(e) : '' }
    }
    return { list: raw as MarketItem[], err: '' }
  }
  if (typeof raw === 'string' && raw.trim()) return { list: [], err: raw }
  return { list: [], err: '' }
}

export default function PluginsPage({ onPlay, onChanged }: { onPlay: (t: Track) => void; onChanged?: () => void }) {
  const [list, setList] = useState<Plugin[]>([])
  const [err, setErr] = useState('')
  const [msg, setMsg] = useState('')
  const [url, setUrl] = useState('')      // MyGo 插件直链（.zip）
  const [mfUrl, setMfUrl] = useState('')  // MusicFree 插件直链（.js）
  const [busy, setBusy] = useState(false)

  // 插件市场（清单内嵌在 exe 里，点「安装」直接落盘）
  const [market, setMarket] = useState<MarketItem[]>([])
  const [marketErr, setMarketErr] = useState('')
  const [marketKw, setMarketKw] = useState('')
  const [installing, setInstalling] = useState('')
  const [marketLoading, setMarketLoading] = useState(false)
  const [marketDir, setMarketDir] = useState('')

  // 在线市场（GitHub 上带 mygo-music-plugin 话题的仓库）
  const [online, setOnline] = useState<OnlineItem[]>([])
  const [onlineErr, setOnlineErr] = useState('')
  const [onlineKw, setOnlineKw] = useState('')
  const [onlineLoading, setOnlineLoading] = useState(false)
  const [onlinePage, setOnlinePage] = useState(1)
  const [onlineMore, setOnlineMore] = useState(false)
  const [onlineInstalling, setOnlineInstalling] = useState('')


  // 每个插件的登录态：列表里直接给「扫码登录」，不用点进详情
  const [accMap, setAccMap] = useState<Record<string, any>>({})
  const [loginBusy, setLoginBusy] = useState('')

  // 当前音源：跟主界面共用 localStorage 的 qqqt-home-plugin，改完发事件让左侧下拉同步
  const [srcId, setSrcId] = useState<string>(() => {
    try { return localStorage.getItem('qqqt-home-plugin') || '' } catch { return '' }
  })
  function pickSource(p: Plugin) {
    if (!p.enabled) { flash('先启用这个插件，再设为当前源'); return }
    try { localStorage.setItem('qqqt-home-plugin', p.id) } catch { /* 忽略 */ }
    setSrcId(p.id)
    window.dispatchEvent(new CustomEvent('hulu-source-changed', { detail: p.id }))
    flash('已设为当前音源：' + p.name)
  }

  // 插件试搜
  const [sel, setSel] = useState('')
  const [kw, setKw] = useState('')
  const [hits, setHits] = useState<PluginSearchItem[]>([])
  const [searching, setSearching] = useState(false)
  const [testErr, setTestErr] = useState('')
  // 插件详情：plugin.json 里的 settings 声明 + 登录态
  const [manifest, setManifest] = useState<any>(null)
  const [setVals, setSetVals] = useState<Record<string, string>>({})
  const [account, setAccount] = useState<any>(null)
  const [caps, setCaps] = useState<{signIn: boolean; account: boolean}>({signIn: false, account: false})
  const [accBusy, setAccBusy] = useState(false)
  // 登录自己的报错：只显示在账号卡片里，不跟试搜的错误混在一起
  const [accErr, setAccErr] = useState('')

  async function reload() {
    try {
      const r = await callList('Plugins')
      setList(r.list)
      // 支持登录的插件顺手查一下账号，列表里显示「已登录 / 扫码登录」
      const m: Record<string, any> = {}
      await Promise.all(r.list.filter(needQr).map(async (p) => {
        try { m[p.id] = await mygoAccount(p.id) } catch { m[p.id] = null }
      }))
      setAccMap(m)
      onChanged?.()   // 进页面就同步一次，左侧音源下拉不必等用户点开关
      if (r.err) setErr(r.err)
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  useEffect(() => {
    reload()
    loadMarket()
    refreshMarketDir()
    // 把 .zip / 插件文件夹直接拖进窗口，后端会当场装好，装完发这个事件
    // 让列表重新拉一遍（不依赖系统文件对话框）。
    const h = () => { reload(); loadMarket() }
    window.addEventListener('hulu-plugin-installed', h)
    return () => window.removeEventListener('hulu-plugin-installed', h)
  }, [])

  // 市场目录是用户自己往里丢插件的地方，路径要在界面上露出来
  async function refreshMarketDir() {
    try {
      const raw: any = await callM<any>('MarketDir')
      const v = Array.isArray(raw) ? raw[0] : raw
      if (typeof v === 'string') setMarketDir(v)
    } catch {
      /* 拿不到就不显示这一行 */
    }
  }

  async function openMarketDir() {
    try {
      const raw: any = await callM<any>('OpenMarketDir')
      // 双返回值形态是 [路径, 错误串]；只给单值时不猜，按成功处理
      const err = Array.isArray(raw) ? raw[1] || '' : ''
      if (err) setMarketErr(String(err))
      else flash('已打开插件市场目录')
      await refreshMarketDir()
    } catch (e: any) {
      setMarketErr(String(e?.message || e))
    }
  }

  async function addMarketDir() {
    setMarketLoading(true)
    try {
      const raw: any = await callM<any>('AddMarketDir')
      // PickResult 是结构体；万一桥接把它包成 [结构体, 错误] 也要认
      const r: any = Array.isArray(raw) ? raw[0] || {} : raw || {}
      const err = String(r.err || '')
      const canceled = !!r.canceled
      if (err) setMarketErr(err)
      await loadMarket()
      await refreshMarketDir()
      if (!err && !canceled) flash('已添加市场目录')
    } catch (e: any) {
      setMarketErr(String(e?.message || e))
    } finally {
      setMarketLoading(false)
    }
  }

  async function loadMarket() {
    setMarketLoading(true)
    try {
      const r = await callMarket()
      setMarket(r.list)
      setMarketErr(r.err)
    } catch (e: any) {
      setMarketErr(String(e?.message || e))
    } finally {
      setMarketLoading(false)
    }
  }

  // 市场里点「安装」：后端从内嵌的插件包里解出来装好，再把列表刷新
  async function installMarket(it: MarketItem) {
    if (installing) return
    setInstalling(it.id); setMarketErr('')
    try {
      const raw: any = await callM<any>('InstallMarketPlugin', it.id)
      const r = Array.isArray(raw) ? {plugins: raw[0], err: raw[1]} : raw || {}
      if (Array.isArray(r.plugins)) { setList(r.plugins); onChanged?.() }
      if (r.err) {
        setMarketErr(String(r.err))
        flash('')
      } else {
        flash('已安装「' + it.name + '」')
        await loadMarket()
      }
    } catch (e: any) {
      setMarketErr(String(e?.message || e))
    } finally {
      setInstalling('')
    }
  }

  // 在线市场：page=1 重新搜，>1 追加下一页
  async function loadOnline(page = 1, append = false) {
    const app: any = bridge()
    if (!app?.PluginMarketOnline) { setOnlineErr('这版后端没有在线市场'); return }
    setOnlineLoading(true); setOnlineErr('')
    try {
      const r: any = await app.PluginMarketOnline(onlineKw.trim(), page)
      const obj = Array.isArray(r) ? r[0] || {} : r || {}
      const list: OnlineItem[] = Array.isArray(obj.list) ? obj.list : []
      setOnline(append ? (prev) => [...prev, ...list] : list)
      setOnlinePage(page)
      setOnlineMore(!!obj.more)
      if (obj.err) setOnlineErr(String(obj.err))
    } catch (e: any) {
      setOnlineErr(String(e?.message || e))
    } finally {
      setOnlineLoading(false)
    }
  }

  // 在线条目点「安装」：直接从仓库拉 main / master 分支装上
  async function installRepo(it: OnlineItem) {
    if (onlineInstalling) return
    const app: any = bridge()
    if (!app?.InstallPluginRepo) { setOnlineErr('这版后端不能从仓库装'); return }
    setOnlineInstalling(it.repo); setOnlineErr('')
    try {
      const raw: any = await app.InstallPluginRepo(it.repo)
      const r = Array.isArray(raw) ? {plugins: raw[0], err: raw[1]} : raw || {}
      if (Array.isArray(r.plugins)) { setList(r.plugins); onChanged?.() }
      if (r.err) setOnlineErr(String(r.err))
      else flash('已装好「' + it.name + '」')
      await loadOnline(1, false)
    } catch (e: any) {
      setOnlineErr(String(e?.message || e))
    } finally {
      setOnlineInstalling('')
    }
  }

  function flash(t: string) {
    setMsg(t)
    setTimeout(() => setMsg(''), 2500)
  }

  async function installURL(target?: string) {
    const link = String(target == null ? url : target).trim()
    if (!link || busy) return
    setBusy(true); setErr('')
    try {
      const raw: any = await callM<any>('InstallPluginURL', link)
      const r = Array.isArray(raw) ? {plugins: raw[0], err: raw[1]} : raw || {}
      if (Array.isArray(r.plugins)) { setList(r.plugins); onChanged?.() }
      if (r.err) setErr(String(r.err))
      else { flash('插件已安装'); if (target == null || target === url) setUrl(''); else setMfUrl('') }
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally {
      setBusy(false)
    }
  }

  async function installText() {
  }

  // 本地安装：直接弹系统的文件/文件夹对话框，不用手输路径
  async function pickLocal(kind: 'zip' | 'dir' | 'js') {
    if (busy) return
    setBusy(true); setErr('')
    try {
      const method = kind === 'zip' ? 'PickPluginZip' : kind === 'dir' ? 'PickPluginDir' : 'PickMusicFreePlugin'
      const r: any = await callM<any>(method)
      if (r?.canceled) return
      if (Array.isArray(r?.plugins)) { setList(r.plugins); onChanged?.() }
      if (r?.err) { setErr(String(r.err)); return }
      if (r?.installedId) setSel(r.installedId)
      flash('插件已安装')
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally {
      setBusy(false)
    }
  }

  async function toggle(p: Plugin) {
    try {
      const r = await callList('SetPluginEnabled', p.id, !p.enabled)
      setList(r.list)
      onChanged?.()
      if (r.err) setErr(r.err)
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  async function remove(p: Plugin) {
    if (!window.confirm('删除插件「' + p.name + '」？')) return
    try {
      const r = await callList('RemovePlugin', p.id)
      setList(r.list)
      onChanged?.()
      clearPluginCache(p.id)
      if (r.err) setErr(r.err)
      else flash('已删除')
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  // 读插件自己的 plugin.json：设置项声明、是否支持登录
  async function loadDetail(id: string) {
    setManifest(null); setAccount(null)
    const app: any = (window as any).go?.main?.App
    if (!app?.PluginFile) return
    try {
      const raw = await app.PluginFile(id, 'plugin.json')
      const text = typeof raw === 'string' ? raw : Array.isArray(raw) ? String(raw[0] || '') : ''
      const m = text ? JSON.parse(text) : null
      setManifest(m)
    } catch {
      setManifest(null)
    }
    try {
      setSetVals(getPluginSettingCache(id))
      if (app.PluginSettings) {
        const r = await app.PluginSettings(id)
        const v = Array.isArray(r) ? r[0] : r
        if (v && typeof v === 'object') {
          setSetVals({...v})
          setPluginSettingCache(id, v)
        }
      }
    } catch { /* 设置读不到就留空 */ }
    try {
      setCaps(await mygoCapabilities(id))
    } catch {
      setCaps({signIn: false, account: false})
    }
    try {
      setAccount(await mygoAccount(id))
    } catch {
      setAccount(null)
    }
  }

  async function saveSetting(key: string) {
    const app: any = (window as any).go?.main?.App
    if (!app?.SavePluginSetting || !sel) return
    try {
      const r = await app.SavePluginSetting(sel, key, setVals[key] ?? '')
      const v = Array.isArray(r) ? r[0] : r
      if (v && typeof v === 'object') {
        setSetVals({...v})
        setPluginSettingCache(sel, v)
      }
      // 插件下次调用会重新读设置，清掉已加载的实例
      clearPluginCache(sel)
      flash('设置已保存')
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  // 有 signIn 导出的插件才给二维码入口（web-scraper 类插件不需要登录）
  function needQr(p: Plugin) {
    return (p.actions || []).includes('signIn')
  }

  async function loginPlugin(p: Plugin) {
    if (loginBusy) return
    setLoginBusy(p.id)
    setErr('')
    try {
      const who = await mygoSignIn(p.id)
      setAccMap((prev) => ({...prev, [p.id]: who || {name: '已登录'}}))
      flash('登录成功：' + (who?.name || who?.nickname || p.name))
      reload()   // 登录成功插件常会多发一次「账号变更」，顺手刷新列表上的登录态
    } catch (e: any) {
      setErr('登录 ' + p.name + ' 失败：' + String(e?.message || e || ''))
    } finally {
      setLoginBusy('')
    }
  }

  async function doSignIn() {
    ;(window as any).go?.main?.App?.ProcTrace?.('click signin sel=' + sel)
    if (!sel || accBusy) return
    setAccBusy(true); setAccErr('')
    try {
      const who = await mygoSignIn(sel)
      setAccount(who || null)
      flash('已登录')
    } catch (e: any) {
      const msg = String(e?.message || e || '登录失败')
      setAccErr(msg)
      setTestErr(msg)
    } finally {
      setAccBusy(false)
    }
  }

  async function doSignOut() {
    if (!sel || accBusy) return
    setAccBusy(true); setTestErr('')
    try {
      const who = await mygoSignOut(sel)
      setAccount(null)
      flash(who.name ? '已登出 ' + who.name : '已登出')
    } catch (e: any) {
      setTestErr(String(e?.message || e))
    } finally {
      setAccBusy(false)
    }
  }

  async function test(p: Plugin) {
    setSel(p.id); setHits([]); setTestErr('')
    void loadDetail(p.id)
    if (!p.enabled) setTestErr('这个插件当前是关闭状态，先启用再试')
    else if (p.compatible === false) {
      setTestErr('这个插件读不出可执行的导出：MyGo 插件要有 plugin.json 和 index.js（ESM 导出）。检查一下目录是否完整。')
    }
  }

  async function doSearch() {
    if (!sel || !kw.trim() || searching) return
    setSearching(true); setTestErr(''); setHits([])
    try {
      const res = await pluginSearch(sel, kw.trim(), 1)
      setHits(res)
      if (res.length === 0) setTestErr('插件没有返回结果')
    } catch (e: any) {
      setTestErr(String(e?.message || e))
    } finally {
      setSearching(false)
    }
  }

  async function playHit(it: PluginSearchItem) {
    const name = it.title || '未命名'
    const artist = it.artist || ''
    const cover = it.artwork || ''
    // 真正的取流在播放时做（走 MyGo 运行时），这里不再预加载
    onPlay({
      id: encodePluginTrack(sel, it as any),
      name,
      artist,
      album: it.album || ('插件 · ' + (list.find((p) => p.id === sel)?.name || sel)),
      cover,
      duration: Number(it.duration) || 0,
      source: 'plugin',
    })
  }

  const current = list.find((p) => p.id === sel)
  // 只有插件真的导出了 signIn 才给登录入口：先看后端探测的 actions，
  // 再以模块实际导出为准（两者任一为真就给，点了没实现会报明确错误）
  const canSignIn = !!current && (!!current.actions?.includes('signIn') || caps.signIn)

  const marketShown = marketKw.trim()
    ? market.filter((it) => {
        const k = marketKw.trim().toLowerCase()
        return (
          it.name.toLowerCase().includes(k) ||
          it.id.toLowerCase().includes(k) ||
          (it.description || '').toLowerCase().includes(k) ||
          (it.tags || []).some((t) => t.toLowerCase().includes(k))
        )
      })
    : market

  return (
    <div className="plug-page">
      <section className="set-card">
        <div className="mk-head">
          <h3>插件市场 <span className="cnt">{market.length}</span></h3>
          <div className="mk-tools">
            <input
              value={marketKw}
              placeholder="搜插件名 / 标签，如 电台、QQ"
              onChange={(e) => setMarketKw(e.target.value)}
            />
            <button className="ghost-btn" title="在资源管理器里打开插件市场目录" onClick={() => openMarketDir()}>
              打开目录
            </button>
            <button className="ghost-btn" title="挑一个文件夹当作插件市场目录" onClick={() => addMarketDir()} disabled={marketLoading}>
              添加目录
            </button>
            <button className="ghost-btn" onClick={loadMarket} disabled={marketLoading}>
              {marketLoading ? '…' : '刷新'}
            </button>
          </div>
        </div>
        <p className="hint">
          <b>点「安装」就装好</b>，不用填地址、不用选文件。清单有两个来源：打包进安装包的内置插件，
          以及<b>插件市场目录</b>——把 MyGo 插件文件夹或 MusicFree 的 <code>.js</code> 丢进那个目录里，
          点「刷新」就会列出来。点「打开目录」直接打开它，「添加目录」可以把别的文件夹也挂进来。
        </p>
        {marketDir && <div className="hint mk-dir">市场目录：<code>{marketDir}</code></div>}
        {marketErr && <div className="err-msg">{marketErr}</div>}
        {market.length === 0 && !marketLoading && (
          <div className="empty small">
            清单是空的。点「打开目录」把 MyGo 插件文件夹或 MusicFree 的 <code>.js</code> 放进去，再点「刷新」就会出现在这里。
          </div>
        )}
        <div className="mk-grid">
          {marketShown.map((it) => (
            <div className={'mk-card' + (it.installed ? ' on' : '')} key={it.id}>
              <div className="mk-top">
                <b>{it.name}</b>
                {it.version ? <span className="mk-ver">v{it.version}</span> : null}
              </div>
              <div className="mk-desc">{it.description || '—'}</div>
              <div className="mk-tags">
                <span className="tag">{it.source === 'local' ? (it.kind === 'musicfree' ? '目录·MusicFree' : '目录·MyGo') : '内置'}</span>
                {(it.tags || []).filter((t) => t !== '本地').map((t) => (
                  <span className="tag" key={t}>{t}</span>
                ))}
                <span className="mk-size">{fmtSize(it.size)}</span>
              </div>
              <button
                className={'mk-btn' + (it.installed ? ' done' : '')}
                disabled={!!installing || it.installed}
                onClick={() => installMarket(it)}
              >
                {installing === it.id ? '安装中…' : it.installed ? '已安装' : '安装'}
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="set-card">
        <div className="mk-head">
          <h3>在线插件（GitHub） <span className="cnt">{online.length}</span></h3>
          <div className="mk-tools">
            <input
              value={onlineKw}
              placeholder="搜插件名，留空就按 star 排"
              onChange={(e) => setOnlineKw(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && loadOnline(1, false)}
            />
            <button className="ghost-btn" onClick={() => loadOnline(1, false)} disabled={onlineLoading}>
              {onlineLoading ? '…' : '搜索'}
            </button>
          </div>
        </div>
        <p className="hint">
          GitHub 上打了 <code>mygo-music-plugin</code> 话题的仓库，按 star 排序，点「安装」直接从仓库的
          main 分支拉下来装好。匿名搜索每小时 60 次，刷太勤会被限速。
        </p>
        {onlineErr && <div className="err-msg">{onlineErr}</div>}
        {online.length === 0 && !onlineLoading && (
          <div className="empty small">点「搜索」看看 GitHub 上有哪些插件。</div>
        )}
        <div className="mk-grid">
          {online.map((it) => (
            <div className={'mk-card' + (it.installed ? ' on' : '')} key={it.repo}>
              <div className="mk-top">
                {it.avatar ? <img className="mk-avatar" src={it.avatar} alt="" loading="lazy" /> : null}
                <b title={it.repo}>{it.name}</b>
                <span className="mk-ver">★ {it.stars}</span>
              </div>
              <div className="mk-desc">{it.description || '—'}</div>
              <div className="mk-tags">
                <span className="tag">{it.owner}</span>
                <a className="mk-size" href={it.url} target="_blank" rel="noreferrer">仓库</a>
              </div>
              <button
                className={'mk-btn' + (it.installed ? ' done' : '')}
                disabled={!!onlineInstalling || it.installed}
                onClick={() => installRepo(it)}
              >
                {onlineInstalling === it.repo ? '安装中…' : it.installed ? '已安装' : '安装'}
              </button>
            </div>
          ))}
        </div>
        {onlineMore && (
          <button className="ghost-btn" onClick={() => loadOnline(onlinePage + 1, true)} disabled={onlineLoading}>
            更多
          </button>
        )}
      </section>

      <section className="set-card">
        <h3>安装 MyGo 插件 <span className="plug-kind">MyGo</span></h3>
        <p className="hint">
          MyGo 是「目录 + <code>plugin.json</code> + <code>index.js</code>」的规范，
          <code>index.js</code> 用 ESM 导出 <code>search</code> / <code>stream</code> / <code>lyrics</code>。
          挑插件文件夹直接装，或者装打包好的 <code>.zip</code>。
        </p>
        <div className="plug-install">
          <input
            value={url}
            placeholder="MyGo 插件直链（.zip）"
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && installURL()}
          />
          <button className="primary-btn" onClick={() => installURL()} disabled={busy}>{busy ? '…' : '安装'}</button>
          <button className="ghost-btn" onClick={() => pickLocal('zip')}>选 .zip</button>
          <button className="ghost-btn" onClick={() => pickLocal('dir')}>选文件夹</button>
        </div>
      </section>

      <section className="set-card">
        <h3>安装 MusicFree 插件 <span className="plug-kind">MusicFree</span></h3>
        <p className="hint">
          MusicFree 是单文件 <code>.js</code>：<code>module.exports = {'{'} platform, search, getMediaSource, getLyric {'}'}</code>。
          插件里的 <code>require('axios')</code> 会走桌面版的反代（不撞 CORS），
          <code>cheerio</code> / <code>crypto-js</code> / <code>he</code> / <code>qs</code> / <code>lodash</code> 等纯 JS 依赖自动从 CDN 取。
          挑一个 <code>.js</code> 就装好，文件名会变成插件 id（中文保留，空格括号自动去掉）。
        </p>
        <div className="plug-install">
          <input
            value={mfUrl}
            placeholder="MusicFree 插件直链（.js）"
            onChange={(e) => setMfUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && installURL(mfUrl)}
          />
          <button className="primary-btn" onClick={() => installURL(mfUrl)} disabled={busy}>{busy ? '…' : '安装'}</button>
          <button className="ghost-btn" onClick={() => pickLocal('js')}>选 .js 文件</button>
        </div>
        {msg && <div className="ok-msg">{msg}</div>}
        {err && <div className="err-msg">{err}</div>}
      </section>

      <section className="set-card">
        <h3>已安装 <span className="cnt">{list.length}</span></h3>
        {list.length === 0 && <div className="empty small">还没有插件。装一个之后这里会出现开关和试搜入口。</div>}
        <div className="plug-list">
          {list.map((p) => (
            <div className={'plug-item' + (sel === p.id ? ' sel' : '')} key={p.id}>
              <div className="plug-main">
                <div className="plug-name">
                  {p.name}
                  {p.version ? <span className="plug-ver">v{p.version}</span> : null}
                  <span className="plug-kind">{p.kind === 'musicfree' ? 'MusicFree' : 'MyGo'}</span>
                  {!p.compatible && <span className="plug-off" title="读不出可执行导出">不兼容</span>}
                  {p.needUpdate && <span className="plug-off" title={'这个插件要求 ' + (p.minVersion || '更新的版本') + '，先更新程序'}>需更新</span>}
                  {!p.enabled && <span className="plug-off">已关闭</span>}
                </div>
                <div className="plug-sub">
                  {p.author ? '作者 ' + p.author + ' · ' : ''}
                  {fmtSize(p.size)} · {p.installedAt}
                  {p.description ? ' · ' + p.description : ''}
                </div>
              </div>
              <div className="plug-ops">
                <button className={'mini-btn src-btn' + (srcId === p.id ? ' on' : '')}
                        onClick={() => pickSource(p)}
                        title={srcId === p.id ? '当前音源就是它' : '设为当前音源（左侧下拉、搜索都用它）'}>
                  <Fi n="power" size={14} />
                </button>
                <button className="mini-btn"
                        onClick={() => test(p)}
                        title="用这个音源试搜一下">
                  <Fi n="search" size={14} />
                </button>
                {needQr(p) && (
                  <button className={'mini-btn qr-login' + (accMap[p.id] ? ' on' : '')}
                          onClick={() => loginPlugin(p)}
                          disabled={!!loginBusy}
                          title={accMap[p.id]
                            ? '已登录 ' + (accMap[p.id]?.name || accMap[p.id]?.nickname || '') + '，点一下重新扫码'
                            : '扫码登录这个插件的账号（二维码会出现）'}>
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
                         strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="3.5" y="3.5" width="7" height="7" rx="1.4" />
                      <rect x="13.5" y="3.5" width="7" height="7" rx="1.4" />
                      <rect x="3.5" y="13.5" width="7" height="7" rx="1.4" />
                      <path d="M14 14h2.4v2.4H14zM19 19h1.5M19 14h1.5v1.5M14 20.5h2.4" />
                    </svg>
                    <span>{loginBusy === p.id ? '等待扫码…' : accMap[p.id] ? '已登录' : '登录'}</span>
                  </button>
                )}
                <button className={'switch' + (p.enabled ? ' on' : '')} onClick={() => toggle(p)} title="启用 / 关闭">
                  <i />
                </button>
                <button className="danger-mini" onClick={() => remove(p)}>删除</button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {current && (
        <section className="set-card">
          <h3>试搜 · {current.name}</h3>
          <div className="plug-test">
            <input
              value={kw}
              placeholder="输入关键词，比如 千千阙歌"
              onChange={(e) => setKw(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && doSearch()}
            />
            <button className="primary-btn" onClick={doSearch} disabled={searching}>{searching ? '搜索中…' : '搜索'}</button>
          </div>
          {testErr && <div className="err-msg">{testErr}</div>}
          <div className="list">
            {hits.map((it, i) => (
              <div className="row" key={i}>
                <button className="idx" onClick={() => playHit(it)} title="播放"><Fi n="play-solid" size={14} fill sw={0} /></button>
                <div
                  className="cover"
                  style={it.artwork ? { backgroundImage: 'url(' + it.artwork + ')' } : undefined}
                />
                <div className="info">
                  <div className="name">{it.title || '未命名'}</div>
                  <div className="sub">{it.artist || '—'}{it.album ? ' · ' + it.album : ''}</div>
                </div>
                <span className="tag">插件</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {current && (manifest?.settings?.length || manifest?.settings) ? (
        <section className="set-card">
          <h3>设置 · {current.name}</h3>
          <p className="hint">这些是插件自己在 plugin.json 里声明的设置项，存在本地，插件下次调用时生效。</p>
          <div className="plug-settings">
            {(Array.isArray(manifest.settings) ? manifest.settings : []).map((it: any) => (
              <label className="set-row" key={it.key}>
                <span className="set-label">{it.label || it.key}</span>
                <input
                  value={setVals[it.key] ?? ''}
                  placeholder={it.key}
                  onChange={(e) => setSetVals({...setVals, [it.key]: e.target.value})}
                  onBlur={() => saveSetting(it.key)}
                />
                {it.help ? <em className="set-help">{it.help}</em> : null}
              </label>
            ))}
          </div>
        </section>
      ) : null}

      {current && canSignIn && account !== null ? (
        <section className="set-card">
          <h3>账号 · {current.name}</h3>
          <div className="acct">
            {account?.avatarUrl ? <img src={account.avatarUrl} alt="" /> : <i className="acct-ico" />}
            <div>
              <b>{account?.name || account?.nickname || '已登录'}</b>
              <em>{account?.id ? 'ID ' + account.id : ''}{account?.vip ? ' · ' + account.vip : ''}</em>
            </div>
            <div className="acct-ops">
              <button className="ghost-btn" onClick={doSignIn} disabled={accBusy}>{accBusy ? '…' : '重新登录'}</button>
              <button className="ghost-btn danger" onClick={doSignOut} disabled={accBusy}>{accBusy ? '…' : '登出'}</button>
            </div>
          </div>
        </section>
      ) : current && canSignIn ? (
        <section className="set-card">
          <h3>账号 · {current.name}</h3>
          <div className="acct">
            <div>
              <b>未登录</b>
              <em>这个插件要登录才能取流</em>
            </div>
            <button className="primary-btn" onClick={doSignIn} disabled={accBusy}>{accBusy ? '等待扫码…' : '扫码登录'}</button>
          </div>
          {accBusy ? <p className="acct-hint">正在向插件要二维码，二维码窗口稍后弹出…</p> : null}
          {accErr ? <p className="acct-err">{accErr}</p> : null}
        </section>
      ) : null}
    </div>
  )
}
