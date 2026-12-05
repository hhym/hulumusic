import { useEffect, useRef, useState } from 'react'
import {
  clearPluginCache,
  encodePluginTrack,
  pluginSearch,
  type PluginSearchItem,
} from './pluginRuntime'
import {getPluginSettingCache, mygoAccount, mygoCapabilities, mygoSignIn, mygoSignOut, setPluginSettingCache, plugT} from './mygoRuntime'
import { Fi } from './feather'

type Plugin = {
  id: string
  name: string
  version: string
  author: string
  homepage: string
  description: string
  enabled: boolean
  compatible: boolean
  size: number
  installedAt: string
  file: string
  kind?: string
  actions?: string[]
  // 插件条件：plugin.json 里自己声明的网络域名 / 要跑的程序 / 最低版本
  minVersion?: string
  permNet?: string[]
  permProc?: string[]
  // 插件自带的语言包（locales/zh-CN.json），manifest 里的英文标题照它翻
  locale?: Record<string, string>
}

type Track = { id: string; name: string; artist: string; album: string; cover: string; duration: number; source: string }

const bridge = () => (window as any).go?.main?.App

/* 插件卡片下面那行「插件条件」：把 manifest 里声明的网络域名、要跑的程序、
   登录要求和最低版本拼成一句。上游 MyGo 也是这么显示，用户装之前就能看出
   这个插件会不会要 ffmpeg、要不要扫码。 */
function condText(p: Plugin): string {
  const bits: string[] = []
  const net = (p.permNet || []).filter(Boolean)
  if (net.length) {
    bits.push('网络 ' + (net.length > 3 ? net.slice(0, 3).join('、') + ` 等 ${net.length} 个` : net.join('、')))
  }
  const proc = (p.permProc || []).filter(Boolean)
  if (proc.length) {
    bits.push(proc.includes('*') ? '可执行（不限）' : '可执行 ' + proc.join('、'))
  }
  if (p.actions?.includes('signIn')) bits.push('需要扫码登录')
  if (p.minVersion) bits.push('最低版本 ' + p.minVersion)
  return bits.join(' · ')
}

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
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)

  // 插件市场（清单内嵌在 exe 里，点「安装」直接落盘）
  const [market, setMarket] = useState<MarketItem[]>([])
  const [marketErr, setMarketErr] = useState('')
  const [marketKw, setMarketKw] = useState('')
  const [installing, setInstalling] = useState('')
  const [marketLoading, setMarketLoading] = useState(false)

  // 在线市场（GitHub 上带 mygo-music-plugin 话题的仓库）
  const [online, setOnline] = useState<OnlineItem[]>([])
  const [onlineErr, setOnlineErr] = useState('')
  const [onlineKw, setOnlineKw] = useState('')
  const [onlineLoading, setOnlineLoading] = useState(false)
  const [onlinePage, setOnlinePage] = useState(1)
  const [onlineMore, setOnlineMore] = useState(false)
  const [onlineInstalling, setOnlineInstalling] = useState('')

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
  // 卡片上的「扫码」按钮各自独立忙：登快手声源时别把别的按钮一起锁住
  const [signBusy, setSignBusy] = useState('')
  // 选 zip 不再走系统对话框（WebView2 里那条路不靠谱）：用页面里的 <input type=file>
  const zipInput = useRef<HTMLInputElement | null>(null)
  // 登录自己的报错：只显示在账号卡片里，不跟试搜的错误混在一起
  const [accErr, setAccErr] = useState('')

  async function reload() {
    try {
      const r = await callList('Plugins')
      setList(r.list)
      onChanged?.()   // 进页面就同步一次，左侧音源下拉不必等用户点开关
      if (r.err) setErr(r.err)
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  useEffect(() => {
    reload()
    loadMarket()
    // 把 .zip / 插件文件夹直接拖进窗口，后端会当场装好，装完发这个事件
    // 让列表重新拉一遍（不依赖系统文件对话框）。
    const h = () => { reload(); loadMarket() }
    window.addEventListener('hulu-plugin-installed', h)
    return () => window.removeEventListener('hulu-plugin-installed', h)
  }, [])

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
      const r = Array.isArray(raw) ? { plugins: raw[0], err: raw[1] } : raw || {}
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

  function flash(t: string) {
    setMsg(t)
    setTimeout(() => setMsg(''), 2500)
  }

  async function installURL() {
    if (!url.trim() || busy) return
    setBusy(true); setErr('')
    try {
      const raw: any = await callM<any>('InstallPluginURL', url.trim())
      const r = Array.isArray(raw) ? {plugins: raw[0], err: raw[1]} : raw || {}
      if (Array.isArray(r.plugins)) { setList(r.plugins); onChanged?.() }
      if (r.err) setErr(String(r.err))
      else { flash('插件已安装'); setUrl('') }
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally {
      setBusy(false)
    }
  }

  async function installText() {
  }

  // 本地安装：直接弹系统的文件/文件夹对话框，不用手输路径
  async function pickLocal(kind: 'zip' | 'dir') {
    if (busy) return
    setBusy(true); setErr('')
    try {
      const r: any = await callM<any>(kind === 'zip' ? 'PickPluginZip' : 'PickPluginDir')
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

  // 页面内选 zip：读成 dataURL 交给后端 InstallPluginZipData 解包。
  // 这条路不依赖系统文件对话框，WebView2 里一定可用，也能把错误原文显示出来。
  async function onZipPick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''   // 同一个文件再选一次也要能触发
    if (!f) return
    if (!/\.zip$/i.test(f.name)) { setErr('只认 .zip 插件包（MyGo 插件要打成含 plugin.json 的压缩包）'); return }
    setBusy(true); setErr('')
    try {
      const dataUrl = await new Promise<string>((res, rej) => {
        const rd = new FileReader()
        rd.onload = () => res(String(rd.result || ''))
        rd.onerror = () => rej(rd.error)
        rd.readAsDataURL(f)
      })
      const r: any = await callM<any>('InstallPluginZipData', dataUrl)
      if (Array.isArray(r?.plugins)) { setList(r.plugins); onChanged?.() }
      if (r?.err) { setErr(String(r.err)); return }
      if (r?.installedId) setSel(r.installedId)
      flash('插件已安装')
    } catch (err: any) {
      setErr(String(err?.message || err))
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

  // value 给了就直接存（开关 / 下拉要立刻生效）；没给就用输入框里的当前值
  async function saveSetting(key: string, value?: string) {
    const app: any = (window as any).go?.main?.App
    if (!app?.SavePluginSetting || !sel) return
    try {
      const r = await app.SavePluginSetting(sel, key, value !== undefined ? value : (setVals[key] ?? ''))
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

  async function doSignIn() {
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

  // 卡片上直接扫码：不用先选中这个插件，mygoSignIn 会自己走 host.signInPrompt，
  // 二维码由 App 的 SignInModal 弹在窗口中间。成功后顺手刷新详情卡里的账号。
  async function signInOf(id: string) {
    if (signBusy) return
    setSignBusy(id); setErr('')
    try {
      const who = await mygoSignIn(id)
      const name = String(who?.name || who?.nickname || '')
      flash(name ? '已登录 ' + name : '已登录')
      if (id === sel) setAccount(who || null)
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally {
      setSignBusy('')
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
    void loadDetail(p.id)
    setSel(p.id); setHits([]); setTestErr('')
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
            <button className="ghost-btn" onClick={async () => {
              const app: any = (window as any).go?.main?.App
              try { await app?.OpenMarketDir?.() } catch { /* 忽略 */ }
            }}>打开市场目录</button>
            <button className="ghost-btn" onClick={loadMarket} disabled={marketLoading}>
              {marketLoading ? '…' : '刷新'}
            </button>
          </div>
        </div>
        <p className="hint">
          插件市场改成<b>从数据目录读</b>（不再打包进安装包）：把 <code>catalog.json</code> 和插件 zip 放进
          <code>market/</code> 目录，这里就会列出来，<b>点「安装」就装好</b>。
          没有市场内容也没关系，下方「选 zip / 选文件夹」照样能装插件。
        </p>
        {marketErr && <div className="err-msg">{marketErr}</div>}
        {market.length === 0 && !marketLoading && (
          <div className="empty small">市场目录里还没有清单（catalog.json）。可以「打开市场目录」把自己整理的插件放进去，或用下方「选 zip / 选文件夹」直接导入。</div>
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
                {(it.tags || []).map((t) => (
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
          <div className="empty small">点「搜索」看看 GitHub 上有哪些插件；也可以直接在上面填仓库地址装。</div>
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
        <h3>安装插件</h3>
        <p className="hint">
          支持两种插件：<b>MyGo</b>（插件目录，含 <code>plugin.json</code> + <code>index.js</code>，ESM 导出 search / stream / lyrics）
          和 <b>MusicFree</b>（单文件 <code>.js</code>，<code>module.exports = {'{'} platform, search, getMediaSource, getLyric {'}'}</code>）。
          MusicFree 插件里的 <code>require('axios')</code> 会走桌面版的反代（不撞 CORS），
          <code>cheerio</code> / <code>crypto-js</code> / <code>he</code> / <code>qs</code> / <code>lodash</code> 这类纯 JS 依赖自动从 CDN 取。
          「选 zip」挑包装好的插件包，「选文件夹」挑 MyGo 插件目录；也可以填直链安装，
          <b>或者把 .zip / 插件文件夹直接拖进窗口</b>，拖进来就装好。
          zip 走的是页面内的文件选择，不依赖系统对话框，出错会直接把原因写在上面。
        </p>
        <div className="plug-install">
          <input
            value={url}
            placeholder="插件直链：MyGo 的 .zip 或 MusicFree 的 .js"
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && installURL()}
          />
          <button className="primary-btn" onClick={installURL} disabled={busy}>{busy ? '…' : '安装'}</button>
          <button className="ghost-btn" onClick={() => zipInput.current?.click()}>选 zip</button>
          <input ref={zipInput} type="file" accept=".zip,application/zip" style={{display: 'none'}} onChange={onZipPick} />
          <button className="ghost-btn" onClick={() => pickLocal('dir')}>选文件夹</button>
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
                  {plugT(p, p.name) || p.name}
                  {p.version ? <span className="plug-ver">v{p.version}</span> : null}
                  <span className="plug-kind">{p.kind === 'musicfree' ? 'MusicFree' : 'MyGo'}</span>
                  {!p.compatible && <span className="plug-off" title="读不出可执行导出">不兼容</span>}
                  {!p.enabled && <span className="plug-off">已关闭</span>}
                </div>
                <div className="plug-sub">
                  {p.author ? '作者 ' + p.author + ' · ' : ''}
                  {fmtSize(p.size)} · {p.installedAt}
                  {p.description ? ' · ' + plugT(p, p.description) : ''}
                </div>
                {condText(p) ? (
                  <div className="plug-cond"><span>插件条件</span>{condText(p)}</div>
                ) : null}
              </div>
              <div className="plug-ops">
                <button className={'mini-btn src-btn' + (srcId === p.id ? ' on' : '')}
                        onClick={() => pickSource(p)}
                        title={srcId === p.id ? '当前音源就是它' : '设为当前音源（左侧下拉、搜索都用它）'}>
                  <Fi n="power" size={14} />
                </button>
                {p.actions?.includes('signIn') ? (
                  <button className="mini-btn" onClick={() => void signInOf(p.id)} disabled={!!signBusy}
                          title="扫码登录这个音源（二维码弹在窗口中间）">
                    <Fi n={signBusy === p.id ? 'rotate-ccw' : 'qr-code'} size={14} />
                  </button>
                ) : null}
                <button className="mini-btn" onClick={() => test(p)} title="用这个音源试搜一下">
                  <Fi n="search" size={14} />
                </button>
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
              placeholder="输入关键词，比如 晴天"
              onChange={(e) => setKw(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && doSearch()}
            />
            <button className="primary-btn" onClick={doSearch} disabled={searching}>{searching ? '搜索中…' : '搜索'}</button>
          </div>
          {testErr && <div className="err-msg">{testErr}</div>}
          <div className="list">
            {hits.map((it, i) => (
              <div className="row" key={i}>
                <button className="idx" onClick={() => playHit(it)}>▶</button>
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
          <h3>设置 · {plugT(current, current.name) || current.name}</h3>
          <p className="hint">这些是插件自己在 plugin.json 里声明的设置项，存在本地，插件下次调用时生效。</p>
          <div className="plug-settings">
            {(Array.isArray(manifest.settings) ? manifest.settings : []).map((it: any) => {
              // 按插件声明的 type 画控件：text（默认）/ password / boolean（开关，立刻存）/ select（立刻存）
              // 开关值统一存 "true" / "false" 字符串，和 Go 侧「设置全是字符串」对得上
              const type = String(it.type || 'text')
              const val = setVals[it.key] ?? ''
              const label = plugT(current, it.label) || it.key
              const help = it.help ? <em className="set-help">{plugT(current, it.help)}</em> : null
              if (type === 'boolean') {
                const on = val === 'true' || val === '1'
                return (
                  <div className="set-row" key={it.key}>
                    <span className="set-label">{label}</span>
                    <button className={'switch' + (on ? ' on' : '')} title={on ? '已开启' : '已关闭'}
                            onClick={() => { const next = on ? 'false' : 'true'; setSetVals({...setVals, [it.key]: next}); void saveSetting(it.key, next) }}>
                      <i />
                    </button>
                    {help}
                  </div>
                )
              }
              if (type === 'select') {
                const opts: any[] = Array.isArray(it.options) ? it.options : []
                return (
                  <label className="set-row" key={it.key}>
                    <span className="set-label">{label}</span>
                    <select value={val}
                            onChange={(e) => { const next = e.target.value; setSetVals({...setVals, [it.key]: next}); void saveSetting(it.key, next) }}>
                      {opts.length ? null : <option value={val}>{val || '（默认）'}</option>}
                      {opts.map((o: any, i: number) => (
                        <option key={i} value={String(o?.value ?? '')}>{String(o?.label || o?.value || '（默认）')}</option>
                      ))}
                    </select>
                    {help}
                  </label>
                )
              }
              const pw = type === 'password'
              return (
                <label className="set-row" key={it.key}>
                  <span className="set-label">{label}</span>
                  <input
                    type={pw ? 'password' : 'text'}
                    autoComplete={pw ? 'off' : undefined}
                    value={val}
                    placeholder={it.key}
                    onChange={(e) => setSetVals({...setVals, [it.key]: e.target.value})}
                    onBlur={() => saveSetting(it.key)}
                  />
                  {help}
                </label>
              )
            })}
          </div>
        </section>
      ) : null}

      {current && canSignIn && account !== null ? (
        <section className="set-card">
          <h3>账号 · {plugT(current, current.name) || current.name}</h3>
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
          <h3>账号 · {plugT(current, current.name) || current.name}</h3>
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
