import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {iconSrc, isIconId} from './icons'
import './style.css'
import SettingsPage from './Settings'
import PluginsPage from './Plugins'
import NowPlaying from './NowPlaying'
import MiniPlayer from './MiniPlayer'
import {NEXT_THEME, THEME_ICON, THEME_LABEL, isTheme, type Theme} from './theme'
import {Fi, FN} from './feather'
import localSrcIcon from './assets/images/icon-local-64.png'
import SignInModal, {type SignInRequest} from './SignInModal'
import {
  decodePluginTrackId,
  encodePluginTrack,
  pluginLyric,
  pluginMediaSource,
  pluginPlayed,
  pluginSearch,
} from './pluginRuntime'
import {mygoAccount, mygoSignIn, mygoSignOut, mygoStations, mygoStationTracks, mygoUserPlaylists, mygoPlaylistTracks, type MyGoItem} from './mygoRuntime'
import PluginHome from './PluginHome'
import {Equalizer, EQ_FREQS, EQ_PRESETS} from './eq'
// ── 播放层（3.1.3 自 beta152 合并）：音量渐变 / 系统媒体键 / 会话恢复 / 并发限流 / 封面池
import {fadeTo, stopFade} from './player/fade'
import {cachedLufs, storeLufs, gainDbFor, measureUrl} from './loudness'
import {useMediaSession} from './player/mediaSession'
import {loadSession, saveSession} from './player/session'
import {withTimeout as withTimeoutSignal, isCancelled} from './player/limit'
import {withPoolCover, fallbackCover, coverFor, isPoolEnabled, setPoolEnabled} from './player/coverPool'
import {playWithFallback} from './player/playChain'
import Visualizer from './Visualizer'
import CassetteDeck from './CassetteSkin'

type Track = {id: string; name: string; artist: string; album: string; cover: string; duration: number; source: string; plug?: string}
type Chart = {id: string; name: string; cover: string; source: string}
type Station = {id: string; name: string; desc: string; logo: string; url: string; region: string}
type Show = {id: string; name: string; author: string; cover: string; feedUrl: string; count: number; desc: string}
type SearchResult = {tracks: Track[]; source: string; error: string; ms: number}
type LyricLine = {time: number; text: string}
// at：每首歌加入这个歌单的时间戳（毫秒），「按时间排序」要用；老数据没有就退回库里的顺序
type Playlist = {id: string; name: string; tracks: Track[]; at?: Record<string, number>}

// mygo-music 那个换皮宿主把窗口做成了无边框：系统标题栏没有了，页面得自己画
// 一条能拖动的顶部条 + 最小化/关闭两个按钮。Wails 版没有 window.mygo，不受影响。
const MYGO_HOST = typeof (window as any).mygo !== 'undefined'

// mygo-music 里葫芦界面是"加装"的：原生桌面界面原样不动，皮肤和迷你卡各开
// 一个它自己的窗口。这些窗口靠 URL 参数区分自己是谁——windowed=1 表示"我是
// 附带的窗口，× 只关我自己"，mini=1 表示"一打开就是迷你卡"。
const START_PARAMS = (() => {
  try { return new URLSearchParams(window.location.search) } catch { return new URLSearchParams() }
})()
const OWNED_WIN = START_PARAMS.get('windowed') === '1'
const START_MINI = START_PARAMS.get('mini') === '1'

// 附带窗口里迷你卡的拖动交给 mygo 的 --app-region，不再自己算鼠标位移：
// 那样才不会把拖动消息打到别的窗口上去。
// 电台台标：很多台表的 logo 是第三方 CDN，直连常被拦 / 404，界面上就只剩一个灰圆。
// 做法是用 <img loading="lazy"> 真加载一次（不进视口不发请求），加载失败就换成
// 内置图床那张（按台 id 稳定哈希）；图床关掉、或图床本身也取不到时，才退回收音机图标。
function StationBubble({src, seed, className, icon}: {src?: string; seed: string; className: string; icon: JSX.Element}) {
  const [badSrc, setBadSrc] = useState(false)   // 原图挂了
  const [badPool, setBadPool] = useState(false) // 图床那张也挂了
  const real = src && !badSrc ? src : ''
  const pool = real ? '' : coverFor('station:' + seed)
  const show = real || (badPool ? '' : pool)
  return (
    <div className={className} style={show ? {backgroundImage: `url("${show}")`} : undefined}>
      {real ? <img src={real} alt="" loading="lazy" style={{display: 'none'}} onError={() => setBadSrc(true)} /> : null}
      {!real && pool && !badPool
        ? <img src={pool} alt="" loading="lazy" style={{display: 'none'}} onError={() => setBadPool(true)} /> : null}
      {show ? null : icon}
    </div>
  )
}

function markOwnedWin() {
  if (!OWNED_WIN) return
  const go = () => document.body.classList.add('qq-owned')
  if (document.body) go()
  else document.addEventListener('DOMContentLoaded', go, {once: true})
}

function markMygoHost() {
  if (!MYGO_HOST) return
  const go = () => document.body.classList.add('mygo-frameless')
  if (document.body) go()
  else document.addEventListener('DOMContentLoaded', go, {once: true})
}
// 无边框窗口那两个自绘按钮：先走我们自己的 Go 方法（最可靠），再补一发
// mygo 内置的窗口命令；预置 350ms 兜底，任一成功窗口就没了。
function closeApp() {
  const w: any = window
  // 附带窗口（葫芦皮肤 / 迷你卡）关掉自己就够，绝不能退出整个 mygo-music。
  if (OWNED_WIN) {
    try { w.mygo?.runtime?.window?.close?.() } catch { /* 忽略 */ }
    return
  }
  try { w.go?.main?.App?.Quit?.() } catch { /* 忽略 */ }
  try { w.mygo?.runtime?.window?.close?.() } catch { /* 忽略 */ }
  window.setTimeout(() => { try { w.mygo?.runtime?.window?.close?.() } catch { /* 忽略 */ } }, 350)
}

function minimizeApp() {
  const w: any = window
  if (OWNED_WIN) {
    try { w.mygo?.runtime?.window?.minimize?.() } catch { /* 忽略 */ }
    return
  }
  try { w.go?.main?.App?.WinMinimize?.() } catch { /* 忽略 */ }
  try { w.mygo?.runtime?.window?.minimize?.() } catch { /* 忽略 */ }
}
markMygoHost()
markOwnedWin()

// 3.0 的默认外观：皮肤界面「天蓝玻璃」，桌面界面「浅色」。
// 老用户的 localStorage 里存的是旧默认（紫夜 / 橘黄），只改 fallback 对他们完全不生效，
// 所以做一次性的默认外观迁移：标记不存在才覆盖一次，之后用户自己选的就不再动。
function applyDefaultLookOnce() {
  try {
    if (localStorage.getItem('qqjt-look-300')) return
    localStorage.setItem('hulu-theme', 'light')
    localStorage.setItem('qqjt-skin', 'glass')
    localStorage.setItem('qqjt-look-273', '1')
    localStorage.setItem('qqjt-look-276', '1')
    localStorage.setItem('qqjt-look-300', '1')
  } catch { /* 忽略 */ }
}
applyDefaultLookOnce()

// 拼音排序：WebView2 自带的 ICU 有中文 pinyin collation，不用再塞一张拼音表。
// 环境不支持时 resolvedOptions 不会报 pinyin，退化成普通 zh 比较，绝不抛错。
const PINYIN_COLLATOR = (() => {
  try {
    // TS 的标准库 CollatorOptions 没写 collation，但它确实是 ICU 支持的（ECMA-402 扩展），只能断言
    const c = new Intl.Collator('zh-Hans', {collation: 'pinyin', numeric: true, sensitivity: 'base'} as any)
    if (c.resolvedOptions().collation === 'pinyin') return c
  } catch { /* 忽略 */ }
  try { return new Intl.Collator('zh-Hans', {numeric: true, sensitivity: 'base'}) } catch { return null }
})()
const cmpPinyin = (a: string, b: string) =>
  PINYIN_COLLATOR ? PINYIN_COLLATOR.compare(a, b) : (a < b ? -1 : a > b ? 1 : 0)
// 「按名称」按字面（UTF-16 码位）排，和「按拼音」区分开：英文/数字两者一样，中文只有拼音那个才符合直觉
const cmpRaw = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

// 自建歌单存在 localStorage，跟着曲子一起存（换台机器/换插件都还能用）
const PL_KEY = 'qqjt-playlists'
function loadPlaylists(): Playlist[] {
  try {
    const raw = localStorage.getItem(PL_KEY)
    const arr = raw ? JSON.parse(raw) : []
    if (!Array.isArray(arr)) return []
    return arr
      .filter((p: any) => p && typeof p.id === 'string' && Array.isArray(p.tracks))
      .map((p: any) => ({
        id: p.id,
        name: String(p.name || '歌单'),
        tracks: p.tracks as Track[],
        at: (p.at && typeof p.at === 'object') ? p.at as Record<string, number> : undefined,
      }))
  } catch { return [] }
}

const G = () => (window as any).go?.main?.App


// deskLrcOpen 问 Go 侧「桌面歌词窗现在到底开着没有」。返回 null 表示问不到
//（老版本没这个方法），调用方自己退回本地状态。
async function deskLrcOpen(app: any): Promise<boolean | null> {
  try {
    const v: any = await app?.DeskLrcState?.()
    if (typeof v === 'boolean') return v
    if (Array.isArray(v) && typeof v[0] === 'boolean') return v[0]
    return null
  } catch { return null }
}

// mark 打一个启动计时点到 qqjt-boot.log（后端 /timing）。首屏慢的时候靠这几行
// 就知道是插件、收藏库还是本地曲库在吃时间；打点失败绝不影响任何流程。
const mark = (label: string) => {
  try {
    const t = Math.round(performance.now())
    fetch(`/timing?s=${encodeURIComponent(label + ' t=' + t + 'ms')}`, {cache: 'no-store'}).catch(() => {})
  } catch { /* 忽略 */ }
}

// Wails 把 Go 的 (数据, 错误) 双返回值合并成"单值 union"：
// 成功时直接返回数据，失败时返回错误字符串。绝不能按 [data, err] 解构，
// 否则解构出来的"err"其实是数据里的元素（曾导致把 Track 对象渲染进 JSX 而崩）。
async function callResult<T>(fn: string, ...args: any[]): Promise<{data: T | null; err: string}> {
  const r: any = await call<any>(fn, ...args)
  // Go 的 (数据, 错误) 有时被 Wails 打包成 [数据, 错误]，有时直接给数据。
  // 只有「两元素且第二个是字符串」才按双返回值拆，避免把双元素列表误拆。
  if (Array.isArray(r) && r.length === 2 && typeof r[1] === 'string') {
    return {data: (r[0] ?? null) as T | null, err: r[1]}
  }
  if (Array.isArray(r)) return {data: r as T, err: ''}
  if (typeof r === 'string' && r.trim()) return {data: null, err: r}
  return {data: null, err: ''}
}

const toArr = <T,>(x: any): T[] => (Array.isArray(x) ? (x as T[]) : [])

async function call<T>(fn: string, ...args: any[]): Promise<T> {
  const app = G()
  if (!app || typeof app[fn] !== 'function') throw new Error('后端未就绪')
  return await app[fn](...args)
}

const fmt = (ms: number) => {
  if (!ms || !isFinite(ms) || ms < 0) return ''
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
const BUILD_TAG = '3.3.88'
const srcName = (s: string) =>
  s === 'qq' ? 'QQ' : s === 'ne' ? '网易云' : s === 'radio' ? '电台' : s === 'pod' ? '听书'
  : s === 'plugin' ? '插件' : s === 'local' ? '本地' : s

 // 听书页的常用词与平台入口，都收在这一处
const POD_KEYWORDS = ['有声书', '郭德纲', '三国演义', '睡前故事', '相声', '英语播客', '儿童故事', '历史']
const POD_PLATFORMS = [
  {name: '喜马拉雅', url: 'https://www.ximalaya.com'},
  {name: 'QQ 音乐听书', url: 'https://y.qq.com/wk_v17/#/musicroom/voice'},
  {name: '有声节目页', url: 'https://c.y.qq.com/node/pc/wk_v15/audio.html'},
]

/** 用系统浏览器打开外部页面；没有桥接（浏览器里预览）就退回新标签页 */
async function openExternal(url: string) {
  try {
    await call<string>('OpenExternal', url)
  } catch {
    window.open(url, '_blank', 'noopener')
  }
}

// 常见 MyGo 页面标题的中文兜底：插件自己带 locales/zh-CN.json 就优先用它，
// 没带（或漏词）的插件靠这张表，至少不至于整列英文
const COMMON_NAV: Record<string, string> = {
  home: '首页', recommended: '推荐', 'recommended for you': '为你推荐', charts: '排行榜',
  'new songs': '新歌', 'new music': '新歌', new: '最新', latest: '最新上传',
  audiobooks: '有声书', audiobook: '有声书', books: '书籍', book: '书籍', novels: '小说',
  knowledge: '知识', courses: '课程', podcasts: '播客', podcast: '播客',
  'saved collections': '我的收藏', collections: '合集', collection: '合集', favorites: '收藏',
  favourite: '收藏', saved: '收藏', following: '关注', follows: '关注', subscribe: '订阅',
  'featured playlists': '精选歌单', playlists: '歌单', playlist: '歌单',
  singers: '歌手', artists: '歌手', artist: '歌手', albums: '专辑', album: '专辑',
  categories: '分类', category: '分类', genres: '曲风', genre: '曲风', rank: '榜单',
  'top list': '榜单', toplist: '榜单', search: '搜索', discover: '发现', radio: '电台',
  stations: '电台', 'liked songs': '我喜欢的音乐', liked: '喜欢', history: '最近播放',
  library: '乐库', videos: '视频', video: '视频', mv: 'MV',
}

// 插件 navigation 里的 icon 名五花八门（feather / ionicons），映射到本仓的简集；
// 认不出来就统一给个罗盘位（用 search 图标）而不是空白按钮
const NAV_ICON: Record<string, string> = {
  home: 'home', stations: 'radio', radio: 'radio', library: 'folder', folder: 'folder',
  folderopen: 'folder', playlists: 'list', playlist: 'list', liked: 'heart', heart: 'heart',
  search: 'search', music: 'music', album: 'disc', albums: 'disc', disc: 'disc',
  artist: 'mic', artists: 'mic', user: 'mic', bookmark: 'clipboard', recent: 'list',
  history: 'list', settings: 'settings', document: 'clipboard',
}
function navIcon(page: string, raw: string): string {
  const norm = (x: string) => x.toLowerCase().replace(/^(feather|ionicons?|mdi|fas?)[-:]/, '').replace(/[^a-z]/g, '')
  const k = norm(raw || '') || norm(page)
  const hit = NAV_ICON[k] || NAV_ICON[norm(page)]
  if (hit) return hit
  // 实在不认识：给个能看的通用图标，别让按钮空着
  return 'search'
}

type Tab = 'home' | 'search' | 'library' | 'radio' | 'podcast' | 'local' | 'recent' | 'queue' | 'lyric' | 'plugins' | 'settings'

export default function App() {
  // 主题：记住用户选择；没存过就用浅色（默认），循环是 浅 → 护眼绿 → 橘黄 → 深青 → 深色 → 霓虹紫。
  // localStorage 在某些 WebView2 环境里会抛异常，全部包起来，绝不能因此白屏。
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const saved = localStorage.getItem('hulu-theme')
      if (isTheme(saved)) return saved
    } catch { /* 忽略 */ }
    return 'light'
  })
  // 应用图标：classic（exe 自带）/ neon（霓虹）/ sunset（暖橙）。界面 logo 直接换图，
  // 窗口 + 任务栏图标交给后端 SetAppIcon（Win32 WM_SETICON）。
  const [appIcon, setAppIcon] = useState<string>('classic')
  // 启动就落本地音乐页（与默认音源一致）
  const [tab, setTab] = useState<Tab>('local')
  const [q, setQ] = useState('千千阙歌')
  // 桌面版左侧歌单：按专辑把收藏分组，点一下只看这张
  const [libAlbum, setLibAlbum] = useState('')
  // 自建歌单
  const [pls, setPls] = useState<Playlist[]>(loadPlaylists)
  const [plSel, setPlSel] = useState('')
  const [plNew, setPlNew] = useState(false)
  const [plName, setPlName] = useState('')
  // 歌单排序：manual = 拖动排的顺序；time/name/pinyin 只是视图排序，不改歌单本身
  type SortMode = 'manual' | 'time' | 'name' | 'pinyin'
  const [plSort, setPlSort] = useState<SortMode>(() => {
    try {
      const v = localStorage.getItem('qqjt-plsort')
      if (v === 'manual' || v === 'time' || v === 'name' || v === 'pinyin') return v
    } catch { /* 忽略 */ }
    return 'manual'
  })
  const setSortMode = (m: SortMode) => {
    setPlSort(m)
    try { localStorage.setItem('qqjt-plsort', m) } catch { /* 忽略 */ }
  }
  const [dragFrom, setDragFrom] = useState(-1)
  const [dragOver, setDragOver] = useState(-1)
  const [plDel, setPlDel] = useState('')
  const [plMenu, setPlMenu] = useState<{t: Track; x: number; y: number} | null>(null)
  // 歌单批量：选择模式、已勾选的 id、批量「加入歌单」浮层、移出的二次确认
  const [selMode, setSelMode] = useState(false)
  const [selIds, setSelIds] = useState<string[]>([])
  const [bulkPl, setBulkPl] = useState<{x: number; y: number} | null>(null)
  const [bulkDel, setBulkDel] = useState(false)
  const [plNewBulk, setPlNewBulk] = useState<Track[] | null>(null)
  /* 播单页的批量操作：勾选、加入歌单、存成新歌单 */
  const [qSel, setQSel] = useState<string[]>([])
  const [qPlOpen, setQPlOpen] = useState(false)
  const [qPlNew, setQPlNew] = useState<string | null>(null)
  // 歌单重命名：正在改名的歌单 id + 输入框里的临时名字
  const [plRename, setPlRename] = useState<{id: string, name: string} | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErrState] = useState('')
  // 搜索失败若是因为没登录，这里放插件信息，界面上给一个扫码入口
  const [needLogin, setNeedLogin] = useState<{id: string; name: string}[]>([])
  const setErr = (v: any) => setErrState(v == null ? '' : typeof v === 'string' ? v : String(v))
  const [list, setList] = useState<Track[]>([])
  const [meta, setMeta] = useState('')

  const [settings, setSettings] = useState<any>(null)
  // 插件扫码登录：把 host.signInPrompt 的内容显示成二维码
  const [signInReq, setSignInReq] = useState<SignInRequest | null>(null)
  const [plugins, setPlugins] = useState<any[]>([])
  // 当前音源：主面板首页跟着它走，侧栏品牌位就是它的翻页切换器
  // 启动永远落在「本地音乐」：不再读上次停在哪，插件源要自己在左上角换过去
  const [homePid, setHomePid] = useState<string>('local')
  const [plMenuOpen, setPlMenuOpen] = useState(false)
  useEffect(() => {
    if (!plMenuOpen) return
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setPlMenuOpen(false) }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [plMenuOpen])
  const enabledPl: any[] = plugins.filter((p: any) => p.id)
  // 本地音乐当成一个伪音源（对齐上游 local）：音源下拉里能选它，选中后整个
  // 侧栏换成「本地那套」（电台 / 乐库 / 播单 / 喜欢 / 我的歌单）。
  const srcLocal = homePid === 'local'
  const LOCAL_SRC: any = {id: 'local', name: '本地音乐'}
  const plIdx = Math.max(0, enabledPl.findIndex((p: any) => p.id === homePid))
  const curPlugin = srcLocal ? LOCAL_SRC : enabledPl[plIdx]
  // 首页插件 id 可能是「已删掉的 / 皮肤插件」留下的旧值，这里兜底到第一个音源
  // 伪源没有插件 id：传空，插件相关调用会退化成列表第一个音源
  const homePluginId = srcLocal ? '' : (curPlugin?.id || '')
  // 无边框窗口自绘的最大化：交给 Go 的 ToggleMax 算工作区，它返回切换后的状态
  function toggleMaxApp() {
    const w: any = window
    const fn = w.go?.main?.App?.ToggleMax
    if (typeof fn !== 'function') return
    try {
      Promise.resolve(fn()).then((v: any) => setMaxedApp(!!v)).catch(() => { /* 忽略 */ })
    } catch { /* 忽略 */ }
  }
  // 插件页里点「设为当前源」时同步过来：不必刷新整个页面，左侧下拉和首页立刻跟上
  useEffect(() => {
    const onSrc = (e: Event) => {
      const id = String((e as CustomEvent).detail || '')
      if (id) setHomePid(id)
    }
    window.addEventListener('hulu-source-changed', onSrc)
    return () => window.removeEventListener('hulu-source-changed', onSrc)
  }, [])

  function pickPlugin(id: string) {
    setHomePid(id)
    localStorage.setItem('qqqt-home-plugin', id)
    setPlMenuOpen(false)
    setErr('')
    if (id === 'local') {
      // 切到本地伪源：直接落乐库页，侧栏整组换成本地那套
      setPlSel('')
      setLibAlbum('')
      setLocalFilter(null)
      setLocalSub('songs')
      setTab('local')
      const app = G()
      if (app?.LocalDirs) {
        app.LocalDirs().then((d: any) => setLocalDirs(Array.isArray(d) ? d.map(String) : [])).catch(() => {})
      }
      return
    }
    setTab('home')
  }
  const [lib, setLib] = useState<Track[]>([])

  // 电台
  const [stations, setStations] = useState<Station[]>([])
  // 插件自报的侧栏页（plugin.json 的 navigation）：点哪项，首页就交给插件 browse(page)
  const [plPage, setPlPage] = useState('')
  // 插件自带的电台（stations()）：插件源侧栏的「电台」走这里，不再跟云端台表混用
  const [plStations, setPlStations] = useState<{id: string; name: string; desc: string}[]>([])
  const [plStationBusy, setPlStationBusy] = useState(false)
  const [radioQ, setRadioQ] = useState('')
  const [radioRegion, setRadioRegion] = useState('')
  // 本地音乐·电台：900 多台不点开就直接播，先「选取」一台，头图跟着换，再点「开始收听」
  const [radioSel, setRadioSel] = useState('')
  const [recInfo, setRecInfo] = useState<any>({ recording: false })
  const [stationBusy, setStationBusy] = useState(false)

  // 听书
  const [podQ, setPodQ] = useState('有声书')
  const [shows, setShows] = useState<Show[]>([])
  const [curShow, setCurShow] = useState<Show | null>(null)
  const [podLoading, setPodLoading] = useState(false)
  const [podSearched, setPodSearched] = useState(false)

  // 播放器
  const [cur, setCur] = useState<Track | null>(null)
  const [playing, setPlaying] = useState(false)
  const [pos, setPos] = useState(0)
  const [dur, setDur] = useState(0)
  // 桌面播放条的渐变填充靠 CSS 变量 --pct 控制宽度（时间轴与音量条各用各的）
  useEffect(() => {
    const pct = dur > 0 ? Math.max(0, Math.min(100, (pos / dur) * 100)) : 0
    try { document.documentElement.style.setProperty('--pct', pct.toFixed(2) + '%') } catch { /* 忽略 */ }
  }, [pos, dur])
  const [lyric, setLyric] = useState<LyricLine[]>([])
  const [busy, setBusy] = useState(false)
  const audio = useRef<HTMLAudioElement | null>(null)

  // 二级播放界面
  const [npOpen, setNpOpen] = useState(false)
  const [mini, setMini] = useState(START_MINI)
  // 窗口最大化状态：按钮图标要在「最大化 / 还原」之间换，所以得记着
  const [maxedApp, setMaxedApp] = useState(false)
  // 窗口被系统改尺寸（吸附、拖动到顶端最大化、双击标题栏、还原）时同步按钮图标：
  // 只问 Go 一句 IsMax，代价极小，防抖 120ms 免得拖动时刷屏。
  useEffect(() => {
    if (!MYGO_HOST) return
    let t = 0
    const sync = () => {
      window.clearTimeout(t)
      t = window.setTimeout(() => {
        const fn = (window as any).go?.main?.App?.WinIsMax
        if (typeof fn !== 'function') return
        try { Promise.resolve(fn()).then((v: any) => setMaxedApp(!!v)).catch(() => { /* 忽略 */ }) } catch { /* 忽略 */ }
      }, 120)
    }
    sync()
    window.addEventListener('resize', sync)
    return () => { window.clearTimeout(t); window.removeEventListener('resize', sync) }
  }, [])
  // 迷你模式下窗口缩成 348×124，mygo 那边是透明窗口：页面底色要让出来，
  // 只留那张带圆角的迷你卡，看起来才像贴在桌面上的浮卡。
  // 用 body 上的 class 而不是 CSS :has()，老一点的 WebView2 也认。
  useEffect(() => { document.body.classList.toggle('qq-mini', mini) }, [mini])
  const [volume, setVolumeState] = useState(0.5)
  // 启动一律进桌面界面（主面板），皮肤界面是按钮进去的附属视图，不做启动态
  const [layout, setLayout] = useState<'skin' | 'desk'>('desk')
  function switchLayout(l: 'skin' | 'desk') {
    setLayout(l)
    // 「歌词」是桌面版专属视图，切回皮肤时退回搜索结果，避免落在皮肤列表里
    if (l === 'skin' && tab === 'lyric') setTab('search')
    try { localStorage.setItem('qqjt-layout', l) } catch { /* 忽略 */ }
  }
  const [shuffle, setShuffle] = useState(false)
  const [showEq, setShowEq] = useState(true)
  // 均衡器：10 段增益（dB）、前置增益、开关与预设序号
  const eqRef = useRef<Equalizer | null>(null)
  const [eqOn, setEqOn] = useState(false)
  // 响度均衡：默认开。按曲目响度补/削到 -16 LUFS，存的只是每首一个数字。
  // 最近播放（后端 history.json，切歌时自动记）
  const [recent, setRecent] = useState<Track[]>([])
  const [recentBusy, setRecentBusy] = useState(false)
  const [loudOn, setLoudOn] = useState<boolean>(() => localStorage.getItem('qqjt-loud') !== '0')
  const loudRef = useRef(loudOn)
  loudRef.current = loudOn
  const loudBusy = useRef<Set<string>>(new Set())
  // 全局媒体键：媒体会话刚处理过的话跳过，避免同一次按键被两个通道各处理一遍
  const hkGuard = useRef(0)
  const hkRef = useRef<(k: string) => void>(() => {})
  const [eqGains, setEqGains] = useState<number[]>(() => {
    try {
      const v = JSON.parse(localStorage.getItem('qqjt-eq') || '{}')
      if (Array.isArray(v.gains) && v.gains.length === EQ_FREQS.length) return v.gains.map((n: any) => Number(n) || 0)
    } catch { /* 忽略 */ }
    return EQ_FREQS.map(() => 0)
  })
  const [preamp, setPreamp] = useState<number>(() => {
    try {
      const v = JSON.parse(localStorage.getItem('qqjt-eq') || '{}')
      if (typeof v.preamp === 'number' && v.preamp > 0) return v.preamp
    } catch { /* 忽略 */ }
    return 1
  })
  const [eqPreset, setEqPreset] = useState(-1)
  // 均衡器窗里的「平衡」「环绕」：平衡是 StereoPanner，环绕是 M/S 交叉混
  const [eqBalance, setEqBalance] = useState<number>(() => {
    const v = Number(localStorage.getItem('qqjt-eqbal') || '0')
    return Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0
  })
  const [eqSurround, setEqSurround] = useState<number>(() => {
    const v = Number(localStorage.getItem('qqjt-eqsr') || '0')
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0
  })
  // 桌面歌词（独立小窗口，Go 侧建窗）+ 主窗口置顶
  const [deskLrc, setDeskLrc] = useState(false)
  const [ontop, setOntop] = useState(false)
  const eqReady = () => {
    const el = audio.current
    const eq = eqRef.current || (eqRef.current = new Equalizer())
    return {el, eq}
  }
  // 可视化要的分析节点：EQ 没开也建图（滤镜增益 0，等于旁路），建不起来就返回 null
  const ensureVis = useCallback(async () => {
    const el = audio.current
    if (!el) return null
    const eq = eqRef.current || (eqRef.current = new Equalizer())
    if (!eq.ready) {
      const ok = await eq.attach(el)
      if (!ok) return null
    }
    await eq.resume()
    return eq.analysts
  }, [])

  // 响度均衡：先查缓存，没有就把整段拉下来量一次（BS.1770），量完再套增益。
  // 量不出来（跨源、格式不认、太大）就什么都不做，绝不影响正常播放。
  const applyLoudness = useCallback(async (id: string, url: string) => {
    const eq = eqRef.current || (eqRef.current = new Equalizer())
    eq.setLoudnessDb(0)
    if (!loudRef.current || !/^https?:/.test(url)) return
    let lufs = cachedLufs(id)
    if (lufs == null) {
      if (loudBusy.current.has(id)) return
      loudBusy.current.add(id)
      try {
        lufs = await measureUrl(url)
      } finally {
        loudBusy.current.delete(id)
      }
      if (lufs == null) return
      storeLufs(id, lufs)
    }
    // 量完可能已经切歌了，别把上一首的增益套到这一首上
    if (curWant.current !== id) return
    const el = audio.current
    if (!el) return
    if (!eq.ready) {
      const ok = await eq.attach(el)
      if (!ok) return
    }
    await eq.resume()
    eq.setLoudnessDb(gainDbFor(lufs))
  }, [])
  const toggleLoud = () => {
    setLoudOn((v) => {
      const n = !v
      try { localStorage.setItem('qqjt-loud', n ? '1' : '0') } catch { /* 忽略 */ }
      if (!n) (eqRef.current || (eqRef.current = new Equalizer())).setLoudnessDb(0)
      return n
    })
  }
  const toggleEq = async () => {    const {el, eq} = eqReady()
    if (eqOn) {
      eq.setEnabled(false)
      setEqOn(false)
      return
    }
    if (!el) return
    if (!eq.ready) {
      const ok = await eq.attach(el)
      if (!ok) {
        setErr('均衡器接不上当前音源：这路音频没有开放跨源读取（CORS），浏览器不允许做音效处理。换一首或换电台再试。')
        return
      }
    }
    eq.setGains(eqGains)
    eq.setPreamp(preamp)
    eq.setEnabled(true)
    await eq.resume()
    setEqOn(true)
  }
  const resetEq = () => {
    setEqGains(EQ_FREQS.map(() => 0))
    setPreamp(1)
    setEqPreset(0)
  }
  const nextPreset = () => {
    const i = (eqPreset + 1) % EQ_PRESETS.length
    setEqPreset(i)
    setEqGains(EQ_PRESETS[i].gains.slice())
  }

  // 皮肤界面默认展开歌词秀（参照 TTPLAYER 那套四块面板的样张）；
  // 用户手动收起过（存了 '0'）就尊重用户的选择。
  // 按当前「CSS 可用宽度」决定皮肤界面单列/两列。
  // 用 window.innerWidth 而不是纯 CSS 断点：Windows 125% 缩放下 901px 的窗口只有 720 CSS px，
  // 断点按物理像素判断会一直停在单列（用户看到的就是"没变化"）。
  // 两列时主区（左列）宽度：默认 230px，可拖中间的分隔条调整，记在 localStorage
  const [mainW, setMainW] = useState(() => {
    try { const v = Number(localStorage.getItem('qqjt-main-w')); if (Number.isFinite(v) && v >= 160) return v } catch { /* 忽略 */ }
    // 头一次进来（或没拖过分隔条）按皮肤给默认左列宽度：
    // 磁带机的卡带是三横两竖的板块，230px 里只剩 210px 宽、纸标挤成两行，所以给宽一点。
    try {
      if (localStorage.getItem('qqjt-skin') === 'casse') {
        const w = typeof window === 'undefined' ? 1200 : window.innerWidth
        return Math.min(460, Math.max(300, Math.round(w * 0.34)))
      }
    } catch { /* 忽略 */ }
    return 230
  })
  const mainWRef = useState({ v: 0 })[0]
  useEffect(() => { mainWRef.v = mainW }, [mainW])
  const startSplit = (e: React.PointerEvent) => {
    e.preventDefault()
    const page = (e.currentTarget as HTMLElement).parentElement as HTMLElement | null
    if (!page) return
    const left = page.getBoundingClientRect().left
    document.body.style.userSelect = 'none'
    const move = (ev: PointerEvent) => {
      const max = Math.max(200, page.clientWidth - 220)
      const w = Math.min(Math.max(160, Math.round(ev.clientX - left)), max)
      mainWRef.v = w
      setMainW(w)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.style.userSelect = ''
      try { localStorage.setItem('qqjt-main-w', String(mainWRef.v)) } catch { /* 忽略 */ }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const [skinWide, setSkinWide] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth >= 860))
  useEffect(() => {
    const upd = () => setSkinWide(window.innerWidth >= 860)
    upd()
    window.addEventListener('resize', upd)
    return () => window.removeEventListener('resize', upd)
  }, [])

  /* 皮肤界面里把歌词秀整块收起来（不是收成小面板，而是让播放列表上移占满） */
  const [lyrHidden, setLyrHidden] = useState<boolean>(() => {
    try { return localStorage.getItem('qqjt-lyr-hidden') === '1' } catch { return false }
  })
  const [lyrMax, setLyrMax] = useState(false)
  // 歌词字号倍数：1 = 100%。标题栏 A−/A+、Ctrl+滚轮改它，值存 localStorage，下次进来还是这个号。
  const [lrcK, setLrcK] = useState(() => {
    const v = Number(localStorage.getItem('qqjt-lrc-k'))
    return v >= 0.6 && v <= 2.5 ? v : 1
  })
  function bumpLrcK(by: number) {
    const next = Math.min(2.5, Math.max(0.6, Math.round((lrcK + by) * 10) / 10))
    setLrcK(next)
    try { localStorage.setItem('qqjt-lrc-k', String(next)) } catch { /* 忽略 */ }
  }
  const [showLrc, setShowLrc] = useState(() => {
    try { return localStorage.getItem('qqjt-showlrc') !== '0' } catch { return true }
  })
  // 关歌词秀后把窗口收成一列 320，不留右侧空白；重新打开时恢复原宽度
  const fitLrcWidth = (on: boolean) => {
    try {
      const app: any = (window as any).go?.main?.App
      if (on) {
        let pw = 1190
        try { pw = Number(localStorage.getItem('qqjt-prev-w') || 1190) || 1190 } catch { /* 忽略 */ }
        app?.FitWindowWidth?.(Math.max(460, pw))?.catch?.(() => { /* 老宿主没这个方法，别弹红字 */ })
      } else {
        try { localStorage.setItem('qqjt-prev-w', String(Math.round(window.innerWidth))) } catch { /* 忽略 */ }
        app?.FitWindowWidth?.(320)?.catch?.(() => { /* 老宿主没这个方法，别弹红字 */ })
      }
    } catch { /* 沙箱里没有宿主，忽略 */ }
  }
  const toggleLrc = () => {
    const next = !showLrc
    setShowLrc(next)
    fitLrcWidth(next)
    try { localStorage.setItem('qqjt-showlrc', next ? '1' : '0') } catch { /* 忽略 */ }
    // 关掉歌词时人还停在歌词页，就退回首页，别留个空面板
    if (!next && tab === 'lyric') setTab('home')
  }
  // 歌词秀模式：karaoke = 卡拉OK 两行；scroll = 整段滚动（当前行同样逐字填充）
  const [lyricMode, setLyricMode] = useState<'karaoke' | 'scroll'>(() => {
    return localStorage.getItem('qqjt-lrcmode') === 'scroll' ? 'scroll' : 'karaoke'
  })
  const switchLyricMode = () => {
    const next = lyricMode === 'karaoke' ? 'scroll' : 'karaoke'
    setLyricMode(next)
    localStorage.setItem('qqjt-lrcmode', next)
  }
  type Skin = 'winamp' | 'tt' | 'light' | 'glass' | 'hifi' | 'steel' | 'green' | 'neon' | 'casse'
  const SKIN_ORDER: Skin[] = ['winamp', 'tt', 'light', 'glass', 'hifi', 'steel', 'green', 'neon', 'casse']
  const [skinTheme, setSkinTheme] = useState<Skin>(() => {
    const v = localStorage.getItem('qqjt-skin')
    return SKIN_ORDER.includes(v as Skin) ? (v as Skin) : 'glass'
  })
  // 皮肤只给「皮肤界面」定外观，主题给「桌面 + 迷你」定配色。两套本来是平行维度，
  // 各切各的就会出现「桌面橘黄 + 皮肤深紫」这种不搭的组合，所以做成联动：
  // 切皮肤把主题拉到最搭的那档，切主题把皮肤换成对应款式，三个界面始终是一套。
  const SKIN_THEME: Record<Skin, Theme> = {winamp: 'dark', tt: 'amber', light: 'light', glass: 'light', hifi: 'dark', steel: 'light', green: 'green', neon: 'neon', casse: 'retro-brown'}
  // 11 套配色主题各自拉到最接近的皮肤款式（皮肤界面不吃主题变量，只有一套固定外形，只能就近配）
  const THEME_SKIN: Record<Theme, Skin> = {
    dark: 'winamp', amber: 'tt', light: 'light', teal: 'hifi', green: 'green', neon: 'neon',
    'retro-brown': 'casse', 'retro-brass': 'hifi', 'retro-wine': 'light',
    'cyber-violet': 'neon', 'cyber-dusk': 'winamp', 'cyber-rose': 'neon',
    'mist-blue': 'light', 'sage-green': 'green', 'oat-beige': 'steel',
    'klein-blue': 'light', 'tomato-indigo': 'tt',
  }
  const applySkin = (s: Skin) => {
    setSkinTheme(s)
    // 切到磁带机时，如果左列还是没拖过的默认窄宽度，顺手放宽一点，
    // 不然卡带只有 210px 宽、纸标折行，下面的列表也挤成竖排。
    if (s === 'casse' && mainWRef.v < 280) {
      const w = Math.min(460, Math.max(300, Math.round((typeof window === 'undefined' ? 1200 : window.innerWidth) * 0.34)))
      mainWRef.v = w
      setMainW(w)
      try { localStorage.setItem('qqjt-main-w', String(w)) } catch { /* 忽略 */ }
    }
    try { localStorage.setItem('qqjt-skin', s) } catch { /* 忽略 */ }
  }
  const pickTheme = (t: Theme) => {
    setTheme(t)
    applySkin(THEME_SKIN[t])
    try { localStorage.setItem('hulu-theme', t) } catch { /* 忽略 */ }
    // 落盘，别让「localStorage 一套、settings.json 一套」两条线各说各话
    call<any>('GetSettings').then((st) => {
      if (st && typeof st === 'object') call('SaveSettings', {...st, theme: t}).catch(() => {})
    }).catch(() => {})
  }
  const pickIcon = (k: string) => {
    setAppIcon(k)
    // Go 侧 SetAppIcon 会自己把选择写进 settings.json 并换窗口 / 任务栏图标
    call('SetAppIcon', k).catch(() => { /* 非 Windows 或后端未就绪时只换界面 logo */ })
  }
  const switchSkin = () => {
    const next = SKIN_ORDER[(SKIN_ORDER.indexOf(skinTheme) + 1) % SKIN_ORDER.length]
    applySkin(next)
    setTheme(SKIN_THEME[next])
  }
  const SKIN_NAME: Record<Skin, string> = {
    winamp: '紫夜 Winamp',
    tt: '亮橙',
    light: '冷白浅蓝',
    glass: '天蓝玻璃',
    hifi: 'HiFi 银灰深绿',
    steel: 'Steel 银白绿',
    green: '护眼绿',
    neon: '霓虹紫',
    casse: '磁带机',
  }
  const SKIN_MARK: Record<Skin, string> = {winamp: '◆', tt: '●', light: '○', glass: '◉', hifi: '◈', steel: '▣', green: '✿', neon: '✦', casse: '▤'}
  const skinName = SKIN_NAME[skinTheme]
  const appIconSrc = iconSrc(appIcon)
  const [repeatOne, setRepeatOne] = useState(false)
  // 播放队列（上一首 / 下一首）
  // 播放队列（上一首 / 下一首 / 播放列表页都用它）
  const [queue, setQueue] = useState<{list: Track[]; idx: number}>({list: [], idx: 0})

  // 会话恢复：上次的曲目 / 队列 / 进度摆回界面，但不自动取流——点一下播放接着走。
  // 进度存在 pendingPos 里，等那首歌真的起播时再定位，不然会先播 0 秒再跳。
  const pendingPos = useRef<{id: string; pos: number} | null>(null)
  const sessionRef = useRef<{cur: Track | null; queue: {list: Track[]; idx: number}; pos: number}>({cur: null, queue: {list: [], idx: 0}, pos: 0})
  useEffect(() => {
    const s = loadSession()
    if (!s || !s.track || !s.track.id) return
    const list = (s.queue?.list || []).map((x: any) => withPoolCover(x as Track))
    if (list.length) setQueue({list, idx: Math.max(0, Math.min(list.length - 1, Number(s.queue.idx) || 0))})
    setCur(withPoolCover(s.track as any) as Track)
    setPos(Number(s.pos) || 0)
    pendingPos.current = {id: s.track.id, pos: Number(s.pos) || 0}
  }, [])
  useEffect(() => { sessionRef.current = {cur, queue, pos} })
  useEffect(() => {
    // 5 秒落一次盘；用 ref 取最新值，别让 pos 每帧变化把定时器重建掉
    const id = window.setInterval(() => {
      const v = sessionRef.current
      if (!v.cur) return
      saveSession({track: v.cur as any, queue: {list: v.queue.list as any, idx: v.queue.idx}, pos: v.pos, at: Date.now()})
    }, 5000)
    return () => window.clearInterval(id)
  }, [])

  // 本地乐库
  const curWant = useRef('')
  const [staleTrack, setStaleTrack] = useState<Track | null>(null)
  const [localTracks, setLocalTracks] = useState<Track[]>([])
  // 本地伪源的子视图：歌曲 / 专辑 / 艺人 / 我喜欢的音乐；localFilter 是专辑或艺人下钻
  const [localSub, setLocalSub] = useState<'songs' | 'albums' | 'artists' | 'liked' | 'radio'>('songs')
  const [localFilter, setLocalFilter] = useState<{k: 'album' | 'artist'; v: string} | null>(null)
  const [localDirs, setLocalDirs] = useState<string[]>([])
  const [localBusy, setLocalBusy] = useState(false)
  const [localInfo, setLocalInfo] = useState('')

  // 轻提示（登出成功之类）
  const [toast, setToast] = useState('')
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 1800)
    return () => clearTimeout(t)
  }, [toast])

  // 图床开关（设置页 / 顶栏 ◎）切换后：曲库和本地库重取一次原始封面，已入队的补一遍
  const [poolOn, setPoolOn] = useState(() => isPoolEnabled())
  const applyPool = (v: boolean) => {
    setPoolOn(v)
    setPoolEnabled(v)
    try { localStorage.setItem('hulu-pool', v ? '1' : '0') } catch { /* 忽略 */ }
    window.dispatchEvent(new CustomEvent('hulu-pool-changed', {detail: v}))
  }
  useEffect(() => {
    const h = () => {
      setPoolOn(isPoolEnabled())
      call<Track[]>('Library').then((l) => setLib(toArr<Track>(l))).catch(() => {})
      const app: any = G()
      if (app?.LocalLibraryHead) {
        app.LocalLibraryHead(150).then((r: any) => {
          const scan = Array.isArray(r) ? (r[0] || {}) : (r || {})
          const tracks = toArr<Track>(scan.tracks)
          if (tracks.length) setLocalTracks(tracks)
        }).catch(() => {})
      }
      setQueue((prev) => ({...prev, list: prev.list.map((t) => withPoolCover(t))}))
    }
    window.addEventListener('hulu-pool-changed', h)
    return () => window.removeEventListener('hulu-pool-changed', h)
  }, [])

  // 已登录的插件账号：搜一次列出所有，界面上给个登出入口
  const [accounts, setAccounts] = useState<{id: string; name: string; who: string}[]>([])
  // 左侧边栏常驻的「账号 / 扫码登录」面板
  const [accOpen, setAccOpen] = useState(false)

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem('hulu-theme', theme)
    } catch { /* 忽略 */ }
  }, [theme])

  // 插件扫码登录：host.signInPrompt 抛上来的内容在这里接住，弹二维码窗
  // 搜索时插件报未登录：直接在这个位置发起扫码，成功后重搜一遍
  // 已登录插件探测：没有 account() 的插件会返回 null，直接跳过
  const refreshAccounts = useCallback(async () => {
    const list: {id: string; name: string; who: string}[] = []
    for (const p of plugins) {
      try {
        const acc = await mygoAccount(p.id)
        if (acc) {
          list.push({id: p.id, name: p.name || p.id, who: String(acc.name || acc.nickname || acc.id || '已登录')})
        }
      } catch { /* 没登录就是 null */ }
    }
    setAccounts(list)
  }, [plugins])

  useEffect(() => {
    void refreshAccounts()
  }, [refreshAccounts])

  // 打开设置页时重新探一次账号（登录可能是在插件页发生的）
  useEffect(() => {
    if (tab === 'settings') void refreshAccounts()
  }, [tab, refreshAccounts])

  // 插件页里登录/登出后，账号信息跟着变
  useEffect(() => {
    const h = () => { void refreshAccounts() }
    window.addEventListener('mygo-account-changed', h)
    return () => window.removeEventListener('mygo-account-changed', h)
  }, [refreshAccounts])

  async function signOutOne(id: string) {
    try {
      const who = await mygoSignOut(id)
      setAccounts((prev) => prev.filter((a) => a.id !== id))
      setToast(who.name ? '已登出 ' + who.name : '已登出')
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  async function signInThenSearch(id: string) {
    setErr('')
    try {
      await mygoSignIn(id)
      setNeedLogin([])
      doSearch()
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  useEffect(() => {
    const onPrompt = (e: any) => {
      const d = e?.detail || {}
      setSignInReq({
        qr: String(d.qr || ''),
        // 只有文字没二维码的提示（比如「Signed in」）也要能显示出来
        text: String(d.text || ''),
        pluginId: String(d.pluginId || ''),
        done: typeof d.done === 'function' ? d.done : () => {},
      })
    }
    window.addEventListener('mygo-signin-prompt', onPrompt)
    return () => window.removeEventListener('mygo-signin-prompt', onPrompt)
  }, [])

  useEffect(() => {
    mark('mount')
    refreshPlugins()
    mark('library start')
    call<Track[]>('Library')
      .then((l) => { setLib(toArr<Track>(l)); mark('library') })
      .catch(() => {})
    call<Station[]>('Stations').then((s) => setStations(toArr<Station>(s))).catch(() => {})
    // 设置页保存的偏好：启动页、音量、主题
    call<any>('GetSettings')
      .then((st: any) => {
        mark('settings')
        if (!st || typeof st !== 'object') return
        setSettings(st)
        if (st.defaultTab && ['search', 'library', 'radio', 'podcast', 'local', 'plugins', 'settings'].includes(st.defaultTab)) {
          setTab(st.defaultTab as Tab)
        }
        if (typeof st.volume === 'number') {
          setVolumeState(st.volume)
          if (audio.current) audio.current.volume = st.volume
        }
        // 主题以 settings.json 为准：换主题时 pickTheme 会顺手落盘（见下），两处不会再打架。
        // localStorage 只用来「首屏先按上次的样子渲染」，真正的值以这里为准。
        if (isTheme(st.theme)) setTheme(st.theme as Theme)
        // 界面 logo 用哪张跟着 settings.json 走（窗口图标 Go 启动时已经换好）
        if (isIconId(st.icon)) setAppIcon(st.icon)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (audio.current && settings && typeof settings.volume === 'number') {
      audio.current.volume = Math.min(1, Math.max(0, settings.volume))
    }
  }, [settings])

  useEffect(() => {
    if (audio.current) audio.current.volume = Math.min(1, Math.max(0, volume))
  }, [volume])

  // Esc 关闭二级页
  useEffect(() => {
    if (!npOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNpOpen(false)
      if (e.key === ' ' && (e.target as HTMLElement)?.tagName !== 'INPUT') {
        e.preventDefault()
        toggle()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [npOpen, cur])

  // 后端 Plugins 是 (列表, 错误) 两个返回值，Wails 打包成 [列表, 错误串|null] 传过来；
  // 直接 Array.isArray(raw) 就把外层数组当列表了，过滤 enabled 之后永远只剩空 ——
  // 左侧音源下拉会一直显示「未装音源」。这里统一拆一层。
  function asPluginList(raw: any): any[] {
    if (!Array.isArray(raw)) return []
    if (raw.length === 2 && Array.isArray(raw[0])) return raw[0]
    return raw
  }

  // 左侧音源下拉 / 「共 N 个音源」都读这份列表，必须跟插件页的开关保持一致：
  // 插件页里装、删、开关插件后都会回调它，别再只在启动时读一次。
  const refreshPlugins = useCallback(async () => {
    try {
      const raw: any = await call<any>('Plugins')
      const list = asPluginList(raw)
      setPlugins(list.filter((p: any) => p.enabled))
    } catch { /* 插件系统没起来时保持原样 */ }
  }, [])

  // 音源全部来自插件：并发打所有启用插件，合并结果
  async function activePlugins(): Promise<any[]> {
    try {
      const raw: any = await call<any>('Plugins')
      const on = asPluginList(raw).filter((p: any) => p.enabled)
      setPlugins(on)
      return on
    } catch {
      return plugins.filter((p: any) => p.enabled)
    }
  }

  async function doSearch() {
    if (!q.trim() || loading) return
    // 本地伪源：搜索直接打本地曲库，不走插件
    if (srcLocal) {
      const kw = q.trim().toLowerCase()
      const hits = localTracks.filter((t) =>
        (t.name || '').toLowerCase().includes(kw) ||
        (t.artist || '').toLowerCase().includes(kw) ||
        (t.album || '').toLowerCase().includes(kw))
      setTab('search')
      setErr(''); setNeedLogin([])
      setList(hits)
      setMeta(hits.length + ' 首 · 本地曲库')
      return
    }
    setLoading(true); setErr(''); setMeta(''); setList([]); setNeedLogin([])
    const t0 = Date.now()
    try {
      const act = await activePlugins()
      setTab('search')
      if (!act.length) {
        setErr('还没有音源插件。去左侧「插件」页装一个 MyGo 插件，装好后回来搜索。')
        return
      }
      // 只打当前音源：14 个插件并发搜一轮要等最慢的那个，界面一直「加载中」。
      // 想换源就在左上角下拉里切，插件页也有「设为当前源」。
      const cur: any = act.find((p: any) => p.id === homePluginId) || act[0]
      // 上一轮还在等就取消它：慢源不该让用户换关键词时干等
      searchCtl.current?.abort()
      const ctl = new AbortController()
      searchCtl.current = ctl
      const rs = [await (async () => {
        try {
          const items = await withTimeoutSignal(pluginSearch(cur.id, q.trim(), 1), 15000, '插件搜索', ctl.signal)
          return { id: cur.id, name: cur.name, items, err: '' }
        } catch (e: any) {
          if (isCancelled(e)) return { id: cur.id, name: cur.name, items: [], err: '' }
          return { id: cur.id, name: cur.name, items: [], err: String(e?.message || e) }
        }
      })()]
      const flat: Track[] = []
      const errs: string[] = []
      const logins: {id: string; name: string}[] = []
      const looksLikeLogin = (m: string) => /登录|login|sign ?in|token|未授权|401|403|2001|-1000/i.test(m)
      for (const r of rs) {
        if (r.err) {
          errs.push(r.name + '：' + r.err)
          if (looksLikeLogin(r.err)) logins.push({id: r.id, name: r.name})
        }
        for (const it of r.items) {
          flat.push({
            id: encodePluginTrack(r.id, it as any),
            name: it.title || '未命名',
            artist: it.artist || '',
            album: it.album || '',
            cover: it.artwork || '',
            duration: Number(it.duration) || 0,
            source: 'plugin',
            plug: r.name,
          })
        }
      }
      setList(flat)
      setMeta(flat.length + ' 首 · ' + (rs[0]?.name || '当前音源') + ' · ' + (Date.now() - t0) + ' ms')
      setNeedLogin(logins)
      if (errs.length) setErr(errs.join(' / '))
      if (!flat.length && !errs.length) setMeta('插件没搜到结果')
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally { setLoading(false) }
  }



  async function doPodSearch(term?: string) {
    const q = (term ?? podQ).trim()
    if (!q || podLoading) return
    if (term !== undefined) setPodQ(term)
    setPodLoading(true); setErr(''); setCurShow(null); setList([]); setPodSearched(true)
    try {
      const {data: res, err: e} = await callResult<Show[]>('PodcastSearch', q)
      setShows(toArr<Show>(res))
      setMeta(`${toArr<Show>(res).length} 个节目`)
      if (e) setErr(e)
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally { setPodLoading(false) }
  }

  async function openShow(s: Show) {
    setCurShow(s); setList([]); setMeta(`${s.name} · 加载中`); setErr(''); setLoading(true)
    try {
      const {data: eps, err: e} = await callResult<Track[]>('PodcastEpisodes', s.feedUrl)
      setList(toArr<Track>(eps))
      setMeta(`${s.name} · ${toArr<Track>(eps).length} 集`)
      if (e) setErr(e)
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally { setLoading(false) }
  }

  // 无边框窗口没有系统边框，宽度靠页面左右那 8px 的热区自己拖：
  // 记下按下时的屏幕 x 和当前宽度，移动时按屏幕坐标算目标宽度交给 Go
  // 的 ResizeEdge（拖左边时它会把窗口 x 一起挪，右边保持不动）。
  function startEdgeResize(dir: 'left' | 'right', e: any) {
    if (!MYGO_HOST || mini) return
    e.preventDefault?.()
    const startX = Number(e.screenX || 0)
    const startW = window.innerWidth
    let last = 0
    document.body.classList.add('edge-resizing')
    const move = (ev: any) => {
      const now = performance.now()
      if (now - last < 16) return
      last = now
      const dx = Number(ev.screenX || 0) - startX
      const w = Math.round(dir === 'right' ? startW + dx : startW - dx)
      call('ResizeEdge', w, dir).catch(() => {})
    }
    const up = () => {
      document.body.classList.remove('edge-resizing')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    try { (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId) } catch { /* 忽略 */ }
  }

  // 插件曲目 -> 播放队列里的 Track：id 里塞插件 id + 曲目 JSON，播放时还原
  function pluginTrack(pluginId: string, pluginName: string, it: MyGoItem): Track {
    return {
      id: encodePluginTrack(pluginId, it as any),
      name: it.title || '未命名',
      artist: it.artist || '',
      album: it.album || '',
      cover: it.artwork || '',
      duration: Number(it.duration) || 0,
      source: 'plugin',
      plug: pluginName,
    }
  }

  // 点首页某一张卡：把这一组曲目整个压进待播队列，从点的这首开始放
  function playPluginList(pluginId: string, pluginName: string, items: MyGoItem[], index: number) {
    const tracks = items.map((it) => pluginTrack(pluginId, pluginName, it))
    if (!tracks.length) return
    const i = Math.max(0, Math.min(index, tracks.length - 1))
    setQueue({list: tracks, idx: i})
    play(tracks[i], true)
  }

  async function play(t: Track, inQueue = false) {
    if (busy) {
      // 以前这里静默 return，用户点了没声音也没提示，看不出是「上一首还在取流」
      setErr('上一首还在取流，等一下再点（播放按钮现在不会排队）')
      return
    }
    setBusy(true); setErr('')
    // 看门狗：取流卡住时把 busy 放掉，否则后面点什么都像死了一样
    const watchdog = window.setTimeout(() => {
      setBusy(false)
      setErr('取流超过 60 秒没回，已复位。再点一次；要是这个源一直这样，换首歌或换个音源试试')
    }, 60000)
    // 记录播放队列，供上一首 / 下一首使用
    if (!inQueue) {
      const srcList = tab === 'library' ? lib : tab === 'local' ? localTracks : list
      const qi = srcList.findIndex((x) => x.id === t.id)
      setQueue(qi >= 0 ? {list: srcList, idx: qi} : {list: [t], idx: 0})
    }
    let srcAny: any = null
    try {
      let url = ''
      if (t.source === 'plugin') {
        const ref = decodePluginTrackId(t.id)
        if (!ref) throw new Error('插件曲目信息损坏，重新搜一次')
        // 有的源（85 听书这类 HE-AAC）要先用内置 ffmpeg 把整段转成 AAC-LC，
        // 一集几十分钟的音频要转几十秒，所以这里给足时间并提前告诉用户在干什么。
        setErr('正在准备音频：这类源要用内置 ffmpeg 转码，长音频可能要几十秒')
        const src = await withTimeout(pluginMediaSource(ref.pluginId, ref.item), 45000, '插件取流')
        srcAny = src
        setErr('')
        const proxied: any = await withTimeout(call<any>('PluginPlayURL', src.url, src.referer || ''), 8000, '打开本地代理')
        url = typeof proxied === 'string' && /^(http|blob|data):/.test(proxied) ? proxied : ''
        if (!url) throw new Error(typeof proxied === 'string' && proxied.trim() ? proxied : '插件取流失败')
      } else {
        const raw: any = await call<any>('StreamURL', t.id)
        url = typeof raw === 'string' && /^(http|blob|data):/.test(raw) ? raw : ''
        if (!url) { setErr(typeof raw === 'string' && raw.trim() ? raw : '拿不到播放地址'); return }
      }
      setCur(t); setLyric([]); setPos(0); setDur(0)
      curWant.current = t.id
      const a = audio.current!
      stopFade(a)
      // 起播从 0 音量淡进来，避免切歌时「啪」一下
      a.volume = 0
      // 直连失败两次就交给后端用内置 ffmpeg 现转（ALAC/APE/HE-AAC 这些浏览器不认的）
      const wantId = t.id
      const adapter = {
        get src() { return a.src },
        set src(v: string) { a.src = v },
        load() { a.load() },
        play() { return a.play() },
      }
      try {
        await playWithFallback(url, {
          audio: adapter,
          isStillCurrent: () => curWant.current === wantId,
          transcode: async (u: string) => String((await call<any>('TranscodeURL', u,
            srcAny?.referer || '', srcAny?.cookie || '', srcAny?.ua || '').catch(() => '')) || ''),
          transcodeError: async (u: string) => String((await call<any>('TranscodeError', u).catch(() => '')) || ''),
          onTranscoding: () => setErr('这段音频浏览器放不了，正在用内置 ffmpeg 现转…'),
        })
      } catch (pe: any) {
        throw new Error(await explainPlayFail(a.src || url, pe))
      }
      // 上次中断的位置：同一首歌才接，别的歌照常从头
      const pend = pendingPos.current
      if (pend && pend.id === t.id && pend.pos > 1000) {
        try { a.currentTime = pend.pos / 1000; setPos(pend.pos) } catch { /* 忽略 */ }
      }
      pendingPos.current = null
      fadeTo(a, volume, 200)
      setPlaying(true)
      void applyLoudness(t.id, a.currentSrc || url)
      // 记一笔播放历史。纯本地流水，失败了不影响播放
      call<Track[]>('RecordPlay', t).then((list) => setRecent(toArr<Track>(list))).catch(() => {})
      // 自检：3 秒后已经缓冲好了但时间还在 0，说明这段流浏览器认了却不解码（进度条不动=没声音）
      const selfId = t.id
      window.setTimeout(() => {
        const a2 = audio.current
        if (!a2 || cur?.id !== selfId || a2.paused) return
        if (a2.currentTime === 0 && a2.readyState >= 2) {
          setErr('音频已经读进来但一直不走（3 秒还是 0 秒）：这段流浏览器解不了，换码率或换个音源试试')
        }
      }, 3000)
      if (t.source === 'ne' || t.source === 'qq' || t.source === 'local') {
        callResult<LyricLine[]>('Lyric', t.id)
          .then(({data}) => setLyric(toArr<LyricLine>(data)))
          .catch(() => {})
        if (t.source === 'local') kickLocalLyric(t)
      } else if (t.source === 'plugin') {
        const ref = decodePluginTrackId(t.id)
        if (ref) pluginLyric(ref.pluginId, ref.item).then((l) => setLyric(toArr<LyricLine>(l))).catch(() => {})
      }
    } catch (e: any) {
      setErr(String(e?.message || e)); setPlaying(false)
    } finally { window.clearTimeout(watchdog); setBusy(false) }
  }

/** 给插件取流这类可能永远不回的操作加个上限，别让播放按钮一直卡着没反应。 */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = window.setTimeout(() => reject(new Error(label + '超时（' + Math.round(ms / 1000) + ' 秒）')), ms)
    p.then(
      (v) => { window.clearTimeout(t); resolve(v) },
      (e) => { window.clearTimeout(t); reject(e) },
    )
  })
}

// <audio> 报「no supported sources」时浏览器只给一句干巴巴的英文，
// 这里回读一次代理响应头，把真实原因（HTTP 码 / Content-Type / 站点提示）带出来。
// 当前这次搜索的取消器：换关键词就把上一轮掐掉，慢源不拖住界面
let searchCtl: {current: AbortController | null} = {current: null}

async function explainPlayFail(url: string, e: any): Promise<string> {
  const name = String(e?.name || '')
  const base = String(e?.message || e || '播放失败')
  if (name !== 'NotSupportedError' && !/supported sources/i.test(base)) return base
  try {
    const r = await fetch(url, {headers: {Range: 'bytes=0-1'}})
    if (r.status === 404 || r.status === 403) {
      const t = (await r.text()).trim()
      if (t.length < 200) return t || `取流被拒（HTTP ${r.status}）`
    }
    const ct = r.headers.get('content-type') || '没给 Content-Type'
    return `这段流播不了（HTTP ${r.status} · ${ct}）：可能是分片格式（m4s/flac）或地址失效，换一首或换个音源试试`
  } catch {
    return `播不了这段流：${base}`
  }
}

  function toggle() {
    const a = audio.current
    if (!a || !cur) return
    // 会话恢复回来的曲目只有界面、没有 src：第一次点播放要重新取流
    if (!a.src) { play(cur); return }
    if (a.paused) {
      // play() 是 Promise，被拒时以前完全没人管，表现就是「点了没反应、也没声音」
      a.volume = 0
      a.play().then(() => { setPlaying(true); fadeTo(a, volume, 160) }).catch((e: any) => {
        setPlaying(false)
        setErr('播放没起来：' + String(e?.message || e || '未知原因'))
      })
    } else {
      // 暂停前先淡到 0，硬切会有爆音
      fadeTo(a, 0, 140, () => { try { a.pause() } catch { /* 忽略 */ } })
      setPlaying(false)
    }
  }

  // 迷你播放器：窗口缩成一条并置顶（Go 端改尺寸），关掉时还原
  async function toggleMini(on: boolean) {
    setMini(on)
    setNpOpen(false)
    try {
      const msg = await call('SetMiniMode', on)
      // Go 端没切成（比如找不到主窗口）就把界面退回原样，别留半截迷你布局
      if (msg) {
        setMini(!on)
        setErr(String(msg))
      }
    } catch { /* 浏览器预览没有这个方法，忽略 */ }
  }

  // 队列切歌：shuffle 随机，否则首尾循环
  // 系统媒体键 / 任务栏播放信息（WebView2 认 navigator.mediaSession）
  useEffect(() => {
    if (tab !== 'recent') return
    setRecentBusy(true)
    call<Track[]>('HistoryList')
      .then((list) => setRecent(toArr<Track>(list)))
      .catch(() => {})
      .finally(() => setRecentBusy(false))
  }, [tab])

  useMediaSession({
    audio, cur, playing,
    onToggle: () => { hkGuard.current = Date.now(); toggle() },
    onStep: (d) => { hkGuard.current = Date.now(); step(d) },
    onSeek: (ms) => setPos(ms),
  })

  // 键盘上的 ⏯ / ⏮ / ⏭：Go 侧 GetAsyncKeyState 轮询后推到这里，与窗口焦点无关
  useEffect(() => {
    ;(window as any).__hk = (k: string) => hkRef.current(k)
    return () => {
      if ((window as any).__hk) delete (window as any).__hk
    }
  }, [])

  function step(delta: number) {
    const q = queue
    if (!q.list.length || busy) return
    stopFade(audio.current)
    let i = q.idx + delta
    if (shuffle && q.list.length > 1) {
      i = Math.floor(Math.random() * q.list.length)
    } else {
      if (i < 0) i = q.list.length - 1
      if (i >= q.list.length) i = 0
    }
    setQueue({list: q.list, idx: i})
    play(q.list[i], true)
  }

  hkRef.current = (k: string) => {
    if (localStorage.getItem('qqjt-hotkey') === '0') return
    if (Date.now() - hkGuard.current < 400) return
    if (k === 'playpause') toggle()
    else if (k === 'next') step(1)
    else if (k === 'prev') step(-1)
    else if (k === 'stop') {
      const a = audio.current
      if (a) { try { a.pause() } catch { /* 忽略 */ } }
      setPlaying(false)
    }
  }

  // 播放列表里直接点某一首
  function playAt(i: number) {
    const q = queue
    if (!q.list[i]) return
    setQueue({list: q.list, idx: i})
    play(q.list[i], true)
  }

  // 从等待列表里去掉一首；删的是正在播的那首时，序号落到下一首
  function queueRemove(i: number) {
    setQueue((q) => {
      const list = q.list.filter((_, k) => k !== i)
      let idx = q.idx
      if (i < idx) idx -= 1
      else if (i === idx) idx = Math.min(idx, Math.max(0, list.length - 1))
      return {list, idx}
    })
  }

  function queueClear() {
    setQueue({list: [], idx: 0})
  }

  // 清空待播：保留正在播的那首，后面的全去掉
  function queueClearNext() {
    setQueue((q) => ({list: q.list.slice(0, Math.min(q.idx + 1, q.list.length)), idx: q.idx}))
  }

  // ── 播单批量：全选 / 加入歌单 / 存成新歌单 ──
  function qPicked(): Track[] {
    const ids = new Set(qSel)
    return queue.list.filter((t) => ids.has(t.id))
  }
  function qSelectAll() {
    setQSel((a) => (a.length >= queue.list.length && queue.list.length > 0 ? [] : queue.list.map((t) => t.id)))
    setQPlOpen(false); setQPlNew(null)
  }
  function qAddToPl(pid: string) {
    const picked = qPicked()
    const pl = pls.find((p) => p.id === pid)
    if (!pl || !picked.length) return
    // 已经在歌单里的不重复加，提示按真正新增的数量算
    const add = picked.filter((t) => !pl.tracks.some((x) => x.id === t.id))
    setQSel([]); setQPlOpen(false)
    if (!add.length) { setToast('这些歌已经在「' + pl.name + '」里了'); return }
    setPls((list) => list.map((p) => {
      if (p.id !== pid) return p
      const at = {...(p.at || {})}
      add.forEach((t) => { at[t.id] = Date.now() })
      return {...p, tracks: [...p.tracks, ...add], at}
    }))
    setToast('已加入歌单「' + pl.name + '」· ' + add.length + ' 首')
  }
  function qSaveAsPl() {
    const picked = qPicked()
    if (!picked.length) return
    const nm = (qPlNew || '').trim() || ('播单 ' + new Date().toLocaleDateString('zh-CN'))
    newPlaylist(nm, undefined, picked)
    setToast('已存成歌单「' + nm + '」· ' + picked.length + ' 首')
    setQSel([]); setQPlOpen(false); setQPlNew(null)
  }

  // 待播/播放列表里的一行
  function qRow(t: Track, i: number, isCurrent: boolean) {
    const on = i === queue.idx
    const sel = qSel.includes(t.id)
    return (
      <div key={t.id + i} className={'row' + (on ? ' on' : '') + (sel ? ' sel' : '')}>
        <button className={'selchk' + (sel ? ' on' : '')} title={sel ? '取消选中' : '选中这首'}
                onClick={() => setQSel((a) => (a.includes(t.id) ? a.filter((x) => x !== t.id) : [...a, t.id]))}>
          {sel ? '✓' : ''}
        </button>
        <button className="idx" onClick={() => playAt(i)}>{on && playing ? <Fi n="pause" size={12} /> : <Fi n="play" size={12} />}</button>
        <div className="cover" style={{backgroundImage: `url(${withPoolCover(t).cover})`}} />
        <div className="info">
          <div className="name">{t.name}</div>
          <div className="ca">{t.artist || '未知艺人'}</div>
          <div className="cb">{t.album || ''}</div>
        </div>
        <span className="tag">{t.source === 'plugin' && t.plug ? t.plug : srcName(t.source)}</span>
        <span className="dur">{fmt(t.duration)}</span>
        {!isCurrent && <button className="rm" onClick={() => queueRemove(i)} title="从待播移除"><Fi n="x" size={11} /></button>}
      </div>
    )
  }

  // 加入待播：队空时直接开播，否则排到队尾，不动当前播放
  function enqueue(t: Track) {
    if (queue.list.length === 0) {
      setQueue({list: [t], idx: 0})
      play(t, true)
      setToast('队列是空的，直接放 · ' + t.name)
      return
    }
    setQueue((q) => {
      if (q.list.some((x) => x.id === t.id)) return q
      return {list: [...q.list, t], idx: q.idx}
    })
    if (queue.list.some((x) => x.id === t.id)) setToast('已经在待播里了 · ' + t.name)
    else setToast('已加入待播 · ' + t.name)
  }

  // 播完自动下一首 / 单曲循环
  function onEnded() {
    const a = audio.current
    if (!a) return
    if (repeatOne) { a.currentTime = 0; a.play().catch(() => {}); return }
    if (queue.list.length > 1) step(1)
    else setPlaying(false)
  }

  // 乐库：弹目录框 → 记住目录 → 扫描
  async function pickLocalDir() {
    const app: any = G()
    if (!app?.PickLocalDir) return
    setLocalBusy(true); setErr('')
    try {
      const r: any = await app.PickLocalDir()
      const [dir, e] = Array.isArray(r) ? r : [r, '']
      if (typeof e === 'string' && e.trim()) { setErr(e); return }
      if (!dir) return // 用户取消
      await scanLocalDir(dir)
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally { setLocalBusy(false) }
  }

  // 启动就在本地源：把已记住的音乐目录读出来（目录 chip 要能看到）
  useEffect(() => {
    const app: any = G()
    if (!app?.LocalDirs) return
    app.LocalDirs().then((d: any) => setLocalDirs(Array.isArray(d) ? d.map(String) : [])).catch(() => {})
  }, [])

  // 本地曲库：挂载时先读后端索引缓存（library-index.json），几千首的库不必每次
  // 启动都遍历一遍目录；只有签名对不上（新增/删改了文件）时后端才重扫那一段。
  useEffect(() => {
    const app: any = G()
    if (!app?.LocalLibraryHead) return
    let alive = true
    ;(async () => {
      try {
        // 分页：整库一次过桥在真机上要 6~7 秒，先拿 150 首出首屏，剩下的按页补。
        const r: any = await app.LocalLibraryHead(150)
        const scan = Array.isArray(r) ? (r[0] || {}) : (r || {})
        if (!alive) return
        const tracks = toArr<Track>(scan.tracks)
        if (!tracks.length) return
        const total = Number(scan.total) || tracks.length
        setLocalTracks(tracks)
        mark(`local head cached=${scan.cached ? 1 : 0} n=${tracks.length}/${total}`)
        requestAnimationFrame(() => setTimeout(() => mark(`local paint rows=${Math.min(120, tracks.length)}`), 0))
        const at = Number(scan.builtAt) || 0
        const when = at ? new Date(at * 1000).toLocaleString() : ''
        setLocalInfo(`本地曲库 ${total} 首` + (scan.cached ? `（索引缓存${when ? ' · ' + when : ''}）` : ''))
        let off = tracks.length
        while (alive && off < total) {
          const pr: any = await app.LocalPage(off, 300)
          if (!alive) break
          const ps = Array.isArray(pr) ? (pr[0] || {}) : (pr || {})
          const more = toArr<Track>(ps.tracks)
          if (!more.length) break
          off += more.length
          setLocalTracks((prev) => {
            const seen = new Set(prev.map((x) => x.id))
            const add = more.filter((x) => !seen.has(x.id))
            return add.length ? prev.concat(add) : prev
          })
          mark(`local page off=${off}/${total}`)
          await new Promise((res) => setTimeout(res, 0))
        }
      } catch { /* 后端没有这个方法（老版本）就退回手动扫 */ }
    })()
    return () => { alive = false }
  }, [])

  // 手动重扫：用户刚挑完文件夹 / 加删了文件，force=true 走真遍历。
  async function scanLocalDir(dir: string) {
    const app: any = G()
    if (!app) return
    setLocalBusy(true); setErr('')
    try {
      let scan: any = null
      let tracks: Track[] = []
      if (app.LocalLibrary) {
        const r: any = await app.LocalLibrary(true)
        scan = Array.isArray(r) ? (r[0] || {}) : (r || {})
        tracks = toArr<Track>(scan.tracks)
      } else if (app.ScanLocalMusic) {
        const r: any = await app.ScanLocalMusic(dir)
        scan = Array.isArray(r) ? (r[0] || {}) : (r || {})
        tracks = toArr<Track>(scan.tracks)
      } else {
        return
      }
      setLocalTracks(tracks)
      const stat = scan.total
        ? `曲库 ${scan.total} 首`
        : `识别 ${tracks.length} 首`
      setLocalInfo(stat)
      if (scan.err) setErr(String(scan.err))
      const dirs: any = await app.LocalDirs?.()
      setLocalDirs(Array.isArray(dirs) ? dirs.map(String) : [])
      setTab('local')
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally { setLocalBusy(false) }
  }

  // 补歌词：直连 LRCLib，命中就写同名 .lrc；正在放这首的话顺手重读一遍
  async function grabLyric(t: Track) {
    if (t.source !== 'local') { setToast('只有本地曲目能这样补歌词'); return }
    setToast('正在找歌词…')
    try {
      // 这个绑定只回一句话（成功/失败都是字符串），别走 callResult 的拆包逻辑
      const r: any = await call<string>('FetchLocalLyric', t.id).catch(() => '')
      const msg = typeof r === 'string' ? r : String(r ?? '')
      setToast(msg || '没拿到歌词')
      if (msg.indexOf('已补好') >= 0 && cur?.id === t.id) {
        const {data} = await callResult<LyricLine[]>('Lyric', t.id)
        const lines = toArr<LyricLine>(data)
        if (lines.length) setLyric(lines)
      }
    } catch (e: any) {
      setToast('补歌词失败：' + String(e?.message || e))
    }
  }

  // 定位文件：资源管理器打开目录并选中这首（Go 侧 explorer /select）
  async function revealTrack(t: Track) {
    if (t.source !== 'local') { setToast('只有本地曲目能定位文件'); return }
    try {
      const r: any = await call<string>('RevealTrack', t.id).catch(() => '')
      const msg = typeof r === 'string' ? r : String(r ?? '')
      // 文件没了这条最常遇到：变成可操作的小条，别只闪一下
      if (msg.indexOf('文件不在了') >= 0) { setStaleTrack(t); setToast(''); return }
      setToast(msg || '已在文件管理器里选中')
    } catch (e: any) {
      setToast('定位失败：' + String(e?.message || e))
    }
  }

  // 从曲库移除：本地列表 + 后端索引一起摘掉，重开程序也不会回来
  async function dropStaleTrack() {
    const t = staleTrack
    setStaleTrack(null)
    if (!t) return
    const next = localTracks.filter((x) => x.id !== t.id)
    setLocalTracks(next)
    if (!next.length) setLocalInfo('')
    try { await call('DropLocalTrack', t.id) } catch { /* 后端没摘掉也只是下次重扫时自然消失 */ }
    setToast('已从曲库移除 · ' + t.name)
  }

  // 本地曲目没有在线歌词来源：靠歌词插件在后台把同名 .lrc 写到歌旁边。
  // ①把当前这首排到桥索引最前 ②通知启用插件「又放了一首」③隔几秒重读同名 .lrc
  const lyricSeq = useRef(0)
  function kickLocalLyric(t: Track) {
    const seq = ++lyricSeq.current
    call('WriteLyricIndex', t.id).catch(() => {})
    for (const p of plugins) {
      if (p && p.enabled) pluginPlayed(p.id).catch(() => {})
    }
    for (const ms of [3000, 6000, 10000, 15000, 22000, 30000, 45000]) {
      window.setTimeout(() => {
        if (lyricSeq.current !== seq) return
        callResult<LyricLine[]>('Lyric', t.id)
          .then(({data}) => {
            const lines = toArr<LyricLine>(data)
            if (lyricSeq.current === seq && lines.length) setLyric(lines)
          })
          .catch(() => {})
      }, ms)
    }
  }

  async function forgetLocalDir(dir: string) {
    const app: any = G()
    if (!app?.ForgetLocalDir) return
    try {
      const r: any = await app.ForgetLocalDir(dir)
      setLocalDirs(Array.isArray(r) ? r.map(String) : [])
    } catch { /* 忽略 */ }
  }

  async function fav(t: Track) {
    const next = await call<Track[]>('ToggleLibrary', t)
    setLib(toArr<Track>(next))
  }

  const curLine = useMemo(() => {
    if (!Array.isArray(lyric) || !lyric.length) return ''
    let line = ''
    for (const l of lyric) { if (l.time <= pos + 80) line = l.text; else break }
    return line
  }, [lyric, pos])

  // 当前歌词行索引，二级页用来高亮与滚动
  const curIndex = useMemo(() => {
    if (!Array.isArray(lyric) || !lyric.length) return -1
    let idx = -1
    for (let i = 0; i < lyric.length; i++) {
      if (lyric[i].time <= pos + 80) idx = i
      else break
    }
    return idx
  }, [lyric, pos])
  // 卡拉OK 填充比例：按「本句时间 → 下一句时间」线性推进
  const kProgress = useMemo(() => {
    if (!lyric.length || curIndex < 0) return 0
    const line = lyric[curIndex]
    const next = lyric[curIndex + 1]
    const end = next ? next.time : line.time + 3500
    const span = Math.max(250, end - line.time)
    const p = (pos - line.time) / span
    return p <= 0 ? 0 : p >= 1 ? 1 : p
  }, [lyric, curIndex, pos])

  useEffect(() => {
    const box = document.querySelector('.sk-lyr-body, .dlp-body') as HTMLElement | null
    const el = box ? (box.querySelector('.ln.on') as HTMLElement | null) : null
    if (box && el) {
      const top = el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2
      box.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    }
  }, [curIndex, cur?.id])

  // 均衡器：状态变化同步到音频图，并落本地
  useEffect(() => {
    eqRef.current?.setGains(eqGains)
  }, [eqGains])
  useEffect(() => {
    eqRef.current?.setPreamp(preamp)
    try {
      localStorage.setItem('qqjt-eq', JSON.stringify({gains: eqGains, preamp}))
    } catch { /* 忽略 */ }
  }, [preamp, eqGains])
  useEffect(() => {
    if (playing && eqRef.current) eqRef.current.resume()
  }, [playing])

  useEffect(() => {
    eqRef.current?.setBalance(eqBalance)
    try { localStorage.setItem('qqjt-eqbal', String(eqBalance)) } catch { /* 忽略 */ }
  }, [eqBalance])
  useEffect(() => {
    eqRef.current?.setSurround(eqSurround)
    try { localStorage.setItem('qqjt-eqsr', String(eqSurround)) } catch { /* 忽略 */ }
  }, [eqSurround])

  // 桌面歌词：开关交给 Go 侧建/关窗口，字由这里推过去（解析只在前端做一份）
  async function toggleDeskLrc() {
    const app: any = G()
    if (!app?.DeskLrc) { setErr('这个版本没有桌面歌词'); return }
    try {
      // 以 Go 侧真实窗口状态为准：双击 / × 收窗走的是 HTTP，不经过这里，
      // deskLrc 这个 state 会停在 true，表现为得点两次才重新开窗。
      const truth = await deskLrcOpen(app)
      const open = truth === null ? deskLrc : truth
      const r: any = await app.DeskLrc(!open)
      const v = Array.isArray(r) ? r[0] : r
      setDeskLrc(!!v)
      try { localStorage.setItem('qqjt-desklrc', v ? '1' : '0') } catch { /* 忽略 */ }
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  async function toggleOntop() {
    const app: any = G()
    if (!app?.SetAlwaysOnTop) { setErr('这个版本没有置顶接口'); return }
    try {
      const r: any = await app.SetAlwaysOnTop(!ontop)
      const v = Array.isArray(r) ? r[0] : r
      setOntop(!!v)
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  // 启动时把上次开着的桌面歌词恢复出来（窗口本身是 Go 建的，刷新时要重建）
  useEffect(() => {
    let gone = false
    const app: any = G()
    if (!app?.DeskLrc) return
    // 主窗重新拿到焦点时对一次状态：歌词窗那边双击收掉后这里收不到通知。
    const sync = async () => {
      const st = await deskLrcOpen(app)
      if (!gone && st !== null) setDeskLrc(st)
    }
    try {
      // 桌面歌词默认关闭：启动只「跟着」已有的窗口状态，绝不自己开窗。
      // （以前会照 qqjt-desklrc=1 自动恢复，看着像程序自己弹窗，现在改成用户点了才开。）
      deskLrcOpen(app).then((st) => {
        if (!gone && st !== null) setDeskLrc(st)
      }).catch(() => {})
      window.addEventListener('focus', sync)
      if (app.SetAlwaysOnTop) setOntop(!!app.IsAlwaysOnTop?.())
    } catch { /* 忽略 */ }
    return () => { gone = true; window.removeEventListener('focus', sync) }
  }, [])

  // 每换一句就推给桌面歌词窗口；窗口没开时 Go 侧是空操作
  useEffect(() => {
    if (!deskLrc) return
    const app: any = G()
    if (!app?.DeskLrcText) return
    const who = cur ? cur.name + (cur.artist ? ' - ' + cur.artist : '') : ''
    app.DeskLrcText(curLine || '', who).catch(() => {})
  }, [deskLrc, curLine, cur])

  const isLive = cur?.source === 'radio'
  const curPl = pls.find((p) => p.id === plSel)
  const plTracks = curPl ? curPl.tracks : []
  const libView = plSel ? plTracks : (libAlbum ? lib.filter((t) => (t.album || '未分类') === libAlbum) : lib)
  const shownBase = Array.isArray(tab === 'library' ? libView : list) ? (tab === 'library' ? libView : list) : []
  // 能拖动的前提：正在看自建歌单，且排序模式是 manual（派生排序下拖动会自相矛盾）
  const canReorder = tab === 'library' && !!plSel && plSort === 'manual'
  const shown = (() => {
    if (tab !== 'library' || plSort === 'manual') return shownBase
    const at = curPl?.at || {}
    const posOf = new Map(shownBase.map((t, i) => [t.id, i]))  // 收藏库没记时间，用库里的顺序当加入序
    const arr = [...shownBase]
    if (plSort === 'time') {
      arr.sort((a, b) => (at[b.id] ?? posOf.get(b.id) ?? 0) - (at[a.id] ?? posOf.get(a.id) ?? 0))
    } else if (plSort === 'name') {
      arr.sort((a, b) => cmpRaw(a.name || '', b.name || ''))
    } else {
      arr.sort((a, b) => cmpPinyin(a.name || '', b.name || ''))
    }
    return arr
  })()

  // 本地曲库分组：专辑、艺人，给本地伪源的「专辑 / 艺人」子视图和侧栏用
  const localGroups = useMemo(() => {
    const am = new Map<string, {key: string; name: string; artist: string; cover: string; n: number; tracks: Track[]}>()
    const tm = new Map<string, {key: string; name: string; n: number; tracks: Track[]}>()
    for (const t of localTracks) {
      const ak = t.album || '未分类'
      const ae = am.get(ak)
      if (ae) { ae.n++; ae.tracks.push(t) }
      else am.set(ak, {key: ak, name: ak, artist: t.artist || '', cover: t.cover, n: 1, tracks: [t]})
      const tk = t.artist || '未知艺人'
      const te = tm.get(tk)
      if (te) { te.n++; te.tracks.push(t) }
      else tm.set(tk, {key: tk, name: tk, n: 1, tracks: [t]})
    }
    return {
      albums: [...am.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh')),
      artists: [...tm.values()].sort((a, b) => b.n - a.n),
    }
  }, [localTracks])

  // 本地曲库里点过♥的那些（「喜欢」在本地源下只算本地歌）
  const localFav = useMemo(() => {
    const fav = new Set(lib.map((t) => t.id))
    return localTracks.filter((t) => fav.has(t.id))
  }, [localTracks, lib])

  // 本地页当前要显示的那一批：子视图 + 专辑/艺人下钻
  const localView = useMemo(() => {
    let arr = localTracks
    if (localFilter?.k === 'album') arr = arr.filter((t) => (t.album || '未分类') === localFilter.v)
    else if (localFilter?.k === 'artist') arr = arr.filter((t) => (t.artist || '未知艺人') === localFilter.v)
    if (localSub === 'liked') {
      const fav = new Set(lib.map((t) => t.id))
      arr = arr.filter((t) => fav.has(t.id))
    }
    return arr
  }, [localTracks, localSub, localFilter, lib])

  // 本地歌曲列表虚拟滚动。1657 首全量挂 DOM 实测要 19 秒（每批 setLocalTracks
  // 都会把整张表重排一遍），所以超过 200 首只挂可视区 ± 8 行，用上下两块空白
  // 撑出正确滚动高度。小列表照旧整表渲染，避免引入无谓的测量抖动。
  const LOCAL_ROW_H = 40
  const LOCAL_VIRT_MIN = 200
  const mainRef = useRef<HTMLElement | null>(null)
  const localListRef = useRef<HTMLDivElement | null>(null)
  const [localWin, setLocalWin] = useState<{s: number; e: number}>({s: 0, e: 0})
  useEffect(() => {
    const m = mainRef.current
    if (!m) return
    let raf = 0
    const calc = () => {
      const l = localListRef.current
      const n = localView.length
      if (!l || n <= LOCAL_VIRT_MIN) {
        setLocalWin((w) => (w.s === 0 && w.e === n ? w : {s: 0, e: n}))
        return
      }
      const base = l.getBoundingClientRect().top - m.getBoundingClientRect().top + m.scrollTop
      const past = Math.max(0, m.scrollTop - base)
      const vh = m.clientHeight || 600
      const over = 8
      const s = Math.max(0, Math.floor(past / LOCAL_ROW_H) - over)
      const e = Math.min(n, Math.ceil((past + vh) / LOCAL_ROW_H) + over)
      setLocalWin((w) => (w.s === s && w.e === e ? w : {s, e}))
    }
    const onScroll = () => {
      if (raf) return
      raf = requestAnimationFrame(() => { raf = 0; calc() })
    }
    m.addEventListener('scroll', onScroll, {passive: true})
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(calc) : null
    ro?.observe(m)
    const t = setTimeout(calc, 0)
    return () => {
      m.removeEventListener('scroll', onScroll)
      ro?.disconnect()
      if (raf) cancelAnimationFrame(raf)
      clearTimeout(t)
    }
  }, [localView, tab, localSub, localFilter])
  const localVirt = localView.length > LOCAL_VIRT_MIN
  const localRows = localVirt
    ? localView.slice(localWin.s, Math.max(localWin.e, localWin.s + 40))
    : localView
  const localPadTop = localVirt ? localWin.s * LOCAL_ROW_H : 0
  const localPadBot = localVirt ? Math.max(0, (localView.length - Math.max(localWin.e, localWin.s + 40)) * LOCAL_ROW_H) : 0

  // 桌面版左侧歌单：按专辑把收藏分组
  const albums = useMemo(() => {
    const m = new Map<string, {key: string; name: string; cover: string; n: number}>()
    for (const t of lib) {
      const k = t.album || '未分类'
      const e = m.get(k)
      if (e) e.n++
      else m.set(k, {key: k, name: k, cover: t.cover, n: 1})
    }
    return [...m.values()].sort((a, b) => b.n - a.n).slice(0, 10)
  }, [lib])

  // 歌单写进 localStorage：localStorage 可能抛异常（某些 WebView2 策略），绝不因此崩掉
  useEffect(() => {
    try { localStorage.setItem(PL_KEY, JSON.stringify(pls)) } catch { /* 忽略 */ }
  }, [pls])

  // 新建歌单（可以顺手把当前这首一起塞进去，避免 state 还没刷新时加歌失败）
  function newPlaylist(name: string, first?: Track, bulk?: Track[]) {
    const nm = name.trim() || ('歌单 ' + (pls.length + 1))
    const id = 'pl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
    const tracks = first ? [first] : (bulk ? [...bulk] : [])
    const at: Record<string, number> = {}
    tracks.forEach((t) => { at[t.id] = Date.now() })
    setPls((list) => [...list, {id, name: nm, tracks, at}])
    setPlNew(false)
    setPlName('')
    setPlNewBulk(null)
    return id
  }
  // 歌单重命名：空名字视为取消，重名加后缀避免混淆
  function renamePlaylist(id: string, raw: string) {
    const nm = raw.trim()
    setPlRename(null)
    if (!nm) return
    setPls((list) => list.map((p) => {
      if (p.id !== id) return p
      if (p.name === nm) return p
      const dup = list.some((q) => q.id !== id && q.name === nm)
      return {...p, name: dup ? nm + ' (2)' : nm}
    }))
  }
  function commitRename() {
    if (plRename) renamePlaylist(plRename.id, plRename.name)
  }

  function delPlaylist(id: string) {
    setPls((list) => list.filter((p) => p.id !== id))
    if (plSel === id) setPlSel('')
    setPlDel('')
  }
  function addToPl(id: string, t: Track) {
    setPls((list) => list.map((p) => {
      if (p.id !== id) return p
      if (p.tracks.some((x) => x.id === t.id)) return p
      return {...p, tracks: [...p.tracks, t], at: {...(p.at || {}), [t.id]: Date.now()}}
    }))
  }
  // 拖动排序：只在「自建歌单 + manual」下开放，改的是歌单里真实的顺序
  function movePlTrack(from: number, to: number) {
    if (!plSel || from === to || from < 0 || to < 0) return
    setPls((list) => list.map((p) => {
      if (p.id !== plSel) return p
      if (from >= p.tracks.length || to >= p.tracks.length) return p
      const arr = [...p.tracks]
      const [moved] = arr.splice(from, 1)
      arr.splice(to, 0, moved)
      return {...p, tracks: arr}
    }))
  }

  // ── 歌单批量操作 ──
  function pickedSel(): Track[] {
    return shown.filter((t) => selIds.includes(t.id))
  }
  function toggleSel(id: string) {
    setSelIds((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id]))
    setBulkDel(false)
  }
  function selectAllShown() {
    setSelIds(shown.map((t) => t.id))
    setBulkDel(false)
  }
  function exitSel() {
    setSelMode(false)
    setSelIds([])
    setBulkDel(false)
    setBulkPl(null)
  }
  function removeSelFromPl() {
    if (!plSel || !selIds.length) return
    const ids = new Set(selIds)
    setPls((list) => list.map((p) => (p.id === plSel ? {...p, tracks: p.tracks.filter((t) => !ids.has(t.id))} : p)))
    setSelIds([])
    setBulkDel(false)
  }
  function addSelToPl(pid: string) {
    const picked = pickedSel()
    if (picked.length) {
      setPls((list) => list.map((p) => {
        if (p.id !== pid) return p
        const add = picked.filter((t) => !p.tracks.some((x) => x.id === t.id))
        if (!add.length) return p
        const at = {...(p.at || {})}
        add.forEach((t) => { at[t.id] = Date.now() })
        return {...p, tracks: [...p.tracks, ...add], at}
      }))
    }
    setBulkPl(null)
    setSelIds([])
    setBulkDel(false)
  }
  function bulkToQueue() {
    pickedSel().forEach((t) => enqueue(t))
    setBulkDel(false)
  }

  function openPl(id: string) {
    setSelMode(false); setSelIds([])
    setPlSel(id)
    setLibAlbum('')
    setTab('library')
    call<Track[]>('Library').then((l) => setLib(toArr<Track>(l))).catch(() => {})
  }

  // 从批量选择里新建歌单：建完直接打开它，并把选择模式收掉
  function createFromNew() {
    const bulk = plNewBulk
    const id = newPlaylist(plName, undefined, bulk || undefined)
    if (bulk) {
      setSelMode(false)
      setSelIds([])
      openPl(id)
    }
  }

  function openLib(album = '') {
    setSelMode(false); setSelIds([])
    setPlSel('')
    setLibAlbum(album)
    setTab('library')
    call<Track[]>('Library').then((l) => setLib(toArr<Track>(l))).catch(() => {})
  }
  function openLocal() {
    setPlSel('')
    setLibAlbum('')
    setLocalFilter(null)
    setLocalSub('songs')
    setTab('local')
    const app = G()
    if (app?.LocalDirs) {
      app.LocalDirs().then((d: any) => setLocalDirs(Array.isArray(d) ? d.map(String) : [])).catch(() => {})
    }
  }

  // 录制当前电台：ADTS 帧直接 append 到 .aac，边录边播
  // 打开「录音」目录：录完找不到文件的人多半是不知道放哪
  async function openRecDir() {
    try {
      const r: any = await call<any>('OpenRecordingDir')
      if (typeof r === 'string' && r.trim()) setErr(r)
    } catch (e: any) { setErr(String(e?.message || e)) }
  }

  async function toggleRec() {
    try {
      if (recInfo.recording) {
        const r = await call<any>('StopRecording')
        setRecInfo(r && typeof r === 'object' ? r : { recording: false })
      } else {
        if (!cur || cur.source !== 'radio') {
          setErr('先播一个电台，再开始录制')
          return
        }
        const name = cur.name
        const r = await call<any>('StartRecording', name)
        setRecInfo(r && typeof r === 'object' ? r : { recording: true })
      }
    } catch (e: any) {
      setErr(String(e?.message || e))
    }
  }

  async function refreshStations() {
    setStationBusy(true)
    try {
      const s2 = await call<Station[]>('RefreshStations')
      setStations(toArr<Station>(s2))
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally {
      setStationBusy(false)
    }
  }

  // 录制计时：只在录制时轮询，别一直打后端
  useEffect(() => {
    if (!recInfo.recording) return
    const t = setInterval(() => {
      call<any>('RecordingInfo').then((r) => setRecInfo(r && typeof r === 'object' ? r : { recording: false })).catch(() => {})
    }, 1000)
    return () => clearInterval(t)
  }, [recInfo.recording])

  // 插件自带中文词表：MyGo 插件的 title 多半是英文（Charts / Audiobooks…），
  // locales/zh-CN.json 就是它的翻译表，查不到就原样显示
  const plugTr = useCallback((text: string) => {
    if (!text) return text
    const loc = (curPlugin as any)?.locale
    if (loc && typeof loc === 'object' && typeof loc[text] === 'string') return loc[text]
    const hit = COMMON_NAV[text.trim().toLowerCase()]
    if (hit) return hit
    return text
  }, [curPlugin])

  // 插件的 navigation（MyGo 约定：[{page,title,icon}]）：已经是首页/电台的那两项跳过，
  // 剩下的按插件给的顺序排在侧栏「电台」下面，点一下就让首页去 browse(page)
  const plNav = useMemo(() => {
    if (srcLocal) return [] as {page: string; title: string; icon: string}[]
    const raw = (curPlugin as any)?.navigation
    if (!raw) return [] as {page: string; title: string; icon: string}[]
    let arr: any[] = []
    try { arr = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { arr = [] }
    if (!Array.isArray(arr)) return []
    // 歌单类页面（playlists / featured playlists）由侧栏「精选歌单」组承担，避免重复出现两处
    const skip = new Set(['home', 'stations', 'radio'])
    const isPlaylistPage = (x: string) => /playlist/i.test(x)
    const seen = new Set<string>()
    const out: {page: string; title: string; icon: string}[] = []
    for (const n of arr) {
      const page = String(n?.page ?? '')
      if (!page || skip.has(page) || seen.has(page) || isPlaylistPage(page)) continue
      seen.add(page)
      out.push({page, title: String(n?.title ?? page), icon: String(n?.icon ?? '')})
    }
    return out
  }, [curPlugin, srcLocal])

  // 精选歌单折叠：默认展开，状态记在本机
  const [plgOpen, setPlgOpen] = useState<boolean>(() => localStorage.getItem('qqjt-plg-open') !== '0')
  function togglePlgOpen() {
    setPlgOpen((v) => {
      const n = !v
      try { localStorage.setItem('qqjt-plg-open', n ? '1' : '0') } catch { /* 忽略 */ }
      return n
    })
  }
  // 精选歌单：插件会员自己的歌单 / 收藏歌单（插件导出 playlists() 才有）
  const [plgPls, setPlgPls] = useState<{id: string; name: string; cover: string; count: number}[]>([])
  const [plgPlsBusy, setPlgPlsBusy] = useState(false)
  const [plgPlsErr, setPlgPlsErr] = useState('')
  async function loadPlgPls() {
    if (srcLocal || !homePluginId) { setPlgPls([]); return }
    setPlgPlsBusy(true); setPlgPlsErr('')
    try {
      const list = await mygoUserPlaylists(homePluginId)
      setPlgPls(list)
      if (!list.length) setPlgPlsErr('这个源的插件没有歌单接口（playlists()），或还没登录会员')
    } catch (e: any) {
      setPlgPls([])
      setPlgPlsErr(String(e?.message || e))
    } finally { setPlgPlsBusy(false) }
  }
  useEffect(() => { void loadPlgPls() }, [homePluginId, srcLocal])

  // 打开一张插件歌单：取曲目 → 起播 → 进试听列表
  async function openPlgPlaylist(id: string, name: string) {
    if (!homePluginId) { setErr('还没装音源插件'); return }
    setErr(''); setLoading(true)
    try {
      const r = await mygoPlaylistTracks(homePluginId, id)
      const lt: Track[] = r.tracks.map((it) => ({
        id: encodePluginTrack(homePluginId, it as any),
        name: it.title || '未命名',
        artist: it.artist || '',
        album: it.album || '',
        cover: it.artwork || '',
        duration: Number(it.duration) || 0,
        source: 'plugin',
        plug: r.name || name,
      }))
      if (!lt.length) throw new Error('这张歌单是空的')
      setQueue({list: lt, idx: 0})
      await play(lt[0], true)
      setTab('queue')
    } catch (e: any) { setErr(String(e?.message || e)) } finally { setLoading(false) }
  }

  // 插件页切源就回到首页，别把上一家的 page 带过去
  useEffect(() => { setPlPage('') }, [homePid])

  // 插件电台：跟着当前插件走，切插件就重取；本地源不用它
  async function loadPlStations() {
    if (srcLocal) return
    const pid = homePluginId
    if (!pid) { setPlStations([]); return }
    setPlStationBusy(true)
    try {
      const ss = await mygoStations(pid)
      setPlStations(ss.map((x: any) => ({id: String(x?.id ?? ''), name: String(x?.name ?? '电台'), desc: String(x?.desc ?? '')})).filter((x: any) => x.id))
    } catch (e: any) {
      setPlStations([])
      setErr(String(e?.message || e))
    } finally { setPlStationBusy(false) }
  }
  useEffect(() => { void loadPlStations() }, [homePluginId, srcLocal])

  // 插件电台开台：拿插件给的 tracks 直接起播并排进待播
  async function startPlStation(st: {id: string; name: string}) {
    const pid = homePluginId
    if (!pid) { setErr('还没装音源插件'); return }
    setErr(''); setLoading(true)
    try {
      const r = await mygoStationTracks(pid, st.id)
      const list: Track[] = r.tracks.map((it) => ({
        id: encodePluginTrack(pid, it as any),
        name: it.title || '未命名',
        artist: it.artist || '',
        album: it.album || '',
        cover: it.artwork || '',
        duration: Number(it.duration) || 0,
        source: 'plugin',
        plug: st.name,
      }))
      if (!list.length) throw new Error('这个电台没取到歌，可能要先登录插件')
      setQueue({list, idx: 0})
      await play(list[0], true)
    } catch (e: any) { setErr(String(e?.message || e)) } finally { setLoading(false) }
  }

  const radioRegions = Array.from(new Set(stations.map((s) => s.region || '中国')))
  // 台表分两路：本地音乐用云端台表（近千个台），插件源只用插件自己的 stations()
  const radioList: {id: string; name: string; desc: string; region?: string; logo?: string}[] = srcLocal
    ? (stations as any[]).filter((s: any) => {
        if (radioRegion && (s.region || '中国') !== radioRegion) return false
        const q = radioQ.trim()
        if (!q) return true
        return s.name.includes(q) || s.desc.includes(q)
      })
    : plStations.filter((s) => {
        const q = radioQ.trim()
        if (!q) return true
        return s.name.includes(q) || (s.desc || '').includes(q)
      })
  const recDur = (n: number) => {
    const t = n || 0
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
  }

  // 本地电台当前选中的那一台（搜索筛掉了也还在，头图不会突然空掉）
  const selStation: any = !srcLocal ? null
    : (stations as any[]).find((s: any) => s.id === radioSel) || null

  // 点台即听：本地源直接起播云台地址，插件源走插件的 stations() 取曲
  const startStation = (s: any) => {
    if (srcLocal) play({id: s.id, name: s.name, artist: s.desc || '', album: s.region || '',
      cover: s.logo || coverFor('station:' + s.id), duration: 0, source: 'radio'})
    else void startPlStation(s)
  }

  // 电台页主体：插件源是独立 tab，本地伪源里作为本地音乐的一个子视图
  const radioBody = (
        <div className="radio-wrap">
          <div className="rd-hero">
            {srcLocal && selStation ? (
              <StationBubble src={selStation.logo} seed={selStation.id} className="rd-hero-art has-img"
                icon={
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4"
                       strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="2.2" />
                    <path d="M8.2 15.8a5.4 5.4 0 0 1 0-7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6" />
                    <path d="M5.4 18.6a9.4 9.4 0 0 1 0-13.2M18.6 5.4a9.4 9.4 0 0 1 0 13.2" />
                  </svg>
                } />
            ) : (
              <div className="rd-hero-art" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4"
                     strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="2.2" />
                  <path d="M8.2 15.8a5.4 5.4 0 0 1 0-7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6" />
                  <path d="M5.4 18.6a9.4 9.4 0 0 1 0-13.2M18.6 5.4a9.4 9.4 0 0 1 0 13.2" />
                </svg>
              </div>
            )}
            <div className="rd-hero-info">
              <span className="rd-hero-kicker">
                {srcLocal
                  ? (selStation ? '已选电台' + (selStation.region ? ' · ' + selStation.region : '') : '私人电台')
                  : '私人电台'}
              </span>
              <h2>{srcLocal && selStation ? selStation.name : '听见更多好音乐'}</h2>
              <p>{radioList.length
                ? (srcLocal
                    ? (selStation ? (selStation.desc || '点下面的台可以换一台，再按「开始收听」') : '下面 ' + radioList.length + ' 个台，先选一台，再点「开始收听」')
                    : '来自当前插件的电台，点一下就开始播')
                : '台表还在路上，先刷新一下'}</p>
              <button className="rd-hero-play" disabled={!radioList.length}
                      onClick={() => {
                        if (srcLocal) {
                          const s: any = selStation || radioList[Math.floor(Math.random() * radioList.length)]
                          if (s) startStation(s)
                          return
                        }
                        const list = radioList
                        const s = list[Math.floor(Math.random() * list.length)]
                        if (s) startStation(s)
                      }}>
                <span className="rd-hero-tri" aria-hidden="true">▶</span>开始收听
              </button>
            </div>
          </div>
          <div className="rd-bar">
            <input className="rd-q" value={radioQ} placeholder="搜台名 / 节目"
                   onChange={(e) => setRadioQ(e.target.value)} />
            {srcLocal && (
              <select className="rd-region" value={radioRegion} onChange={(e) => setRadioRegion(e.target.value)}>
                <option value="">全部地区</option>
                {radioRegions.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            )}
            {srcLocal && <button className={'rd-rec' + (recInfo.recording ? ' on' : '')} onClick={toggleRec}
                    title={recInfo.recording ? '停止录制，文件在数据目录/录音' : '把当前电台录成 .aac'}>
              <span className="rd-dot" />{recInfo.recording ? '录制中 ' + recDur(recInfo.seconds) : '录制'}
            </button>}
            <button className="rd-refresh" onClick={() => { if (srcLocal) void refreshStations(); else void loadPlStations() }}
                    disabled={srcLocal ? stationBusy : plStationBusy}>
              {(srcLocal ? stationBusy : plStationBusy) ? '刷新中…' : '刷新台表'}
            </button>
            <button className="rd-refresh" title="在资源管理器里打开录音目录" onClick={openRecDir}>
              录音目录
            </button>
            <span className="rd-count">{radioList.length} / {srcLocal ? stations.length : plStations.length} 台</span>
          </div>
          {recInfo.file && !recInfo.recording && (
            <div className="rd-tip">已存：{String(recInfo.file)}</div>
          )}
          <div className="grid">
          {radioList.map((s) => (
            <button key={s.id} className={'station' + (srcLocal && radioSel === s.id ? ' on' : '')}
                    onClick={() => { if (srcLocal) setRadioSel(s.id); else startStation(s) }}
                    onDoubleClick={() => { if (srcLocal) { setRadioSel(s.id); startStation(s) } }}
                    title={srcLocal ? '选中：' + s.name + '（双击直接收听）' : '收听：' + s.name}>
              <StationBubble src={s.logo} seed={s.id} className="st-logo"
                icon={
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
                       strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="2" />
                    <path d="M8.6 15.4a4.8 4.8 0 0 1 0-6.8M15.4 8.6a4.8 4.8 0 0 1 0 6.8" />
                    <path d="M6 18a8.4 8.4 0 0 1 0-12M18 6a8.4 8.4 0 0 1 0 12" />
                  </svg>
                } />
              <div className="st-info">
                <div className="st-name">{s.name}</div>
                <div className="st-desc">{s.desc}</div>
              </div>
              <span className="st-play" aria-hidden="true">{srcLocal ? (radioSel === s.id ? '✓' : '▶') : '▶'}</span>
              {!!s.region && <span className="st-region">{s.region}</span>}
            </button>
          ))}
          {radioList.length === 0 && (
            <div className="empty">
              {srcLocal
                ? (stations.length === 0 ? '电台列表还没加载出来' : '这个条件下没有台')
                : (homePluginId ? '这个插件没开放电台（stations()），换个插件或用本地音乐的云端台表' : '还没装音源插件')}
            </div>
          )}
          </div>
        </div>
  )

  const contentArea = (
    <main className="main" ref={mainRef}>
      <header className={"head hd-" + tab}>
        <div>
          <h1 className={'page-h1 ph-' + tab}>{tab === 'home' ? '首页' : tab === 'library' ? '我的收藏' : tab === 'radio' ? '电台' : tab === 'podcast' ? '听书' : tab === 'local' ? (srcLocal ? (localSub === 'radio' ? '本地音乐 · 电台' : '本地音乐') : '乐库') : tab === 'queue' ? '播单' : tab === 'recent' ? '最近播放' : tab === 'plugins' ? '插件' : tab === 'settings' ? '设置' : tab === 'lyric' ? '歌词' : '搜索结果'}</h1>
          <p>{meta || (tab === 'home' ? '当前插件的首页，点卡片直接播' : tab === 'radio' ? (srcLocal ? '云端台表，点台即听' : '当前插件的电台，点台即听') : tab === 'podcast' ? '搜有声书、播客节目' : tab === 'local' ? (localInfo || '选一个音乐文件夹，扫出来的歌直接播（同名 .lrc 会当歌词）') : tab === 'queue' ? '正在放的 + 接下来要放的，点一下就能跳过去' : tab === 'recent' ? '按最近听过的顺序排，同一首只留一条、记次数' : tab === 'plugins' ? '导入 MyGo / MusicFree 插件，扩展音源' : tab === 'settings' ? '偏好设置，改完记得点保存' : tab === 'lyric' ? '跟着唱，可切卡拉OK 大行 / 整段滚动' : '输入关键词开始搜索')}</p>
        </div>
        {err && <div className="err">{err}</div>}
        {needLogin.length > 0 && (
          <div className="need-login">
            {needLogin.map((p) => (
              <button key={p.id} className="primary-btn" onClick={() => signInThenSearch(p.id)}>
                {p.name} 扫码登录
              </button>
            ))}
          </div>
        )}
      </header>

      {tab === 'home' ? (
        <PluginHome
          plugins={plugins}
          pluginId={homePid}
          page={plPage}
          onPage={(p) => setPlPage(p)}
          tr={plugTr}
          onPlayItem={(pid, pname, items, i) => playPluginList(pid, pname, items, i)}
          onPlayAll={(pid, pname, items) => playPluginList(pid, pname, items, 0)}
        />
      ) : tab === 'lyric' ? (
        <div className="dlp" style={{ '--lrc-k': lrcK } as any}>
          <div className="dlp-head">
            <div className="dlp-song">
              <b>{cur ? cur.name : '未在播放'}</b>
              <em>{cur ? ([cur.artist, cur.album].filter(Boolean).join(' · ') || '') : '选一首歌开始'}</em>
            </div>
            <div className="dlp-tools">
              {/* 桌面歌词开关：和顶部那个 T 按钮同一个开关，放在卡拉OK 左边好找 */}
              <button className={'dlp-desk' + (deskLrc ? ' on' : '')} onClick={() => void toggleDeskLrc()}
                      title={deskLrc ? '关掉桌面歌词' : '打开桌面歌词（独立小窗，可拖动/调字号）'}>
                ♪ 桌面歌词
              </button>
              <button className={lyricMode === 'karaoke' ? 'on' : ''} onClick={() => { if (lyricMode !== 'karaoke') switchLyricMode() }}>卡拉OK</button>
              <button className={lyricMode === 'scroll' ? 'on' : ''} onClick={() => { if (lyricMode !== 'scroll') switchLyricMode() }}>整段滚动</button>
              <button onClick={() => bumpLrcK(-0.1)} title="歌词字号缩小（也可 Ctrl+滚轮）">A−</button>
              <span className="dlp-ksize" title="歌词字号（双击恢复 100%）"
                    onDoubleClick={() => { setLrcK(1); try { localStorage.setItem('qqjt-lrc-k','1') } catch { /* 忽略 */ } }}>
                {Math.round(lrcK * 100)}%
              </span>
              <button onClick={() => bumpLrcK(0.1)} title="歌词字号放大（也可 Ctrl+滚轮）">A+</button>
            </div>
          </div>
          <div className="dlp-body" style={{ '--lrc-k': lrcK } as any}
               onWheel={(e) => { if (e.ctrlKey) { e.preventDefault(); bumpLrcK(e.deltaY < 0 ? 0.1 : -0.1) } }}>
            {lyric.length > 0 ? (
              lyricMode === 'karaoke' ? (
                <div className="dlp-kara">
                  <div className="dlp-prev">{curIndex > 0 ? lyric[curIndex - 1].text : ' '}</div>
                  <div className="dlp-now">
                    {curIndex >= 0 && lyric[curIndex] ? (
                      <span className="kowrap">
                        <span className="kbase">{lyric[curIndex].text}</span>
                        <span className="kfill" style={{ width: (kProgress * 100) + '%' }}>{lyric[curIndex].text}</span>
                      </span>
                    ) : (
                      <span className="kbase">{isLive ? '电台没有歌词' : '…'}</span>
                    )}
                  </div>
                  <div className="dlp-next">{curIndex >= 0 && lyric[curIndex + 1] ? lyric[curIndex + 1].text : ' '}</div>
                </div>
              ) : (
                lyric.map((l, k) => (
                  k === curIndex ? (
                    <div key={k} className="ln on">
                      <span className="kowrap">
                        <span className="kbase">{l.text}</span>
                        <span className="kfill" style={{ width: (kProgress * 100) + '%' }}>{l.text}</span>
                      </span>
                    </div>
                  ) : (
                    <div key={k} className="ln">{l.text}</div>
                  ))
                )
              )
            ) : (
              <div className="dlp-none">{busy ? '取流中…' : (isLive ? '电台没有歌词' : cur ? '这首歌还没有歌词（同名 .lrc 会自动读取）' : '选一首歌开始')}</div>
            )}
          </div>
        </div>
      ) : tab === 'local' ? (
        <div className="local-page">
          <div className="local-head">
            <button className="primary-btn" onClick={pickLocalDir} disabled={localBusy}>
              {localBusy ? '扫描中…' : '选音乐文件夹'}
            </button>
            <div className="loc-tabs">
              {([['songs', '歌曲', localTracks.length], ['albums', '专辑', localGroups.albums.length], ['artists', '艺人', localGroups.artists.length], ['liked', '我喜欢的音乐', localFav.length], ['radio', '电台', stations.length]] as [any, string, number][]).map(([k, lab, n]) => (
                <button key={k} className={(localSub === k && !localFilter) ? 'on' : ''}
                        onClick={() => { setLocalFilter(null); setLocalSub(k); if (k === 'radio' && !stations.length) refreshStations() }}>
                  {lab}<em>{n}</em>
                </button>
              ))}
            </div>
            {localFilter && (
              <span className="dir-chip on" title={localFilter.v}>
                {localFilter.k === 'album' ? '专辑' : '艺人'}：{localFilter.v}
                <button onClick={() => setLocalFilter(null)} title="取消筛选">×</button>
              </span>
            )}
            {localDirs.map((d) => (
              <span key={d} className="dir-chip" title={d}>
                {d}
                <button onClick={() => forgetLocalDir(d)} title="移出乐库">×</button>
              </span>
            ))}
          </div>
          {localSub === 'radio' ? (
            radioBody
          ) : localTracks.length > 0 && localSub === 'albums' && !localFilter ? (
            <div className="loc-grid">
              {localGroups.albums.map((a) => (
                <button key={a.key} className="loc-card"
                        onClick={() => { setLocalFilter({k: 'album', v: a.key}); setLocalSub('songs') }} title={a.name}>
                  <span className="loc-cover" style={coverFor('album:' + a.key, a.cover) ? {backgroundImage: `url("${coverFor('album:' + a.key, a.cover)}")`} : undefined}>
                    {coverFor('album:' + a.key, a.cover) ? '' : '♪'}
                  </span>
                  <b>{a.name}</b>
                  <em>{a.artist || '未知艺人'} · {a.n} 首</em>
                </button>
              ))}
              {!localGroups.albums.length && <div className="empty">本地歌都没有专辑标签</div>}
            </div>
          ) : localTracks.length > 0 && localSub === 'artists' && !localFilter ? (
            <div className="loc-grid">
              {localGroups.artists.map((a) => (
                <button key={a.key} className="loc-card"
                        onClick={() => { setLocalFilter({k: 'artist', v: a.key}); setLocalSub('songs') }} title={a.name}>
                  <span className="loc-cover rnd"
                        style={coverFor('artist:' + a.key) ? {backgroundImage: `url("${coverFor('artist:' + a.key)}")`} : undefined}>
                    {coverFor('artist:' + a.key) ? '' : (a.name.trim().slice(0, 1) || '?')}
                  </span>
                  <b>{a.name}</b>
                  <em>{a.n} 首</em>
                </button>
              ))}
            </div>
          ) : localTracks.length > 0 ? (
            <div className="list" ref={localListRef}>
              <div className="thead">
                <span />
                <span />
                <div className="tinfo"><span>标题</span><span>艺人</span><span>专辑</span></div>
                <span>来源</span>
                <span>时长</span>
                <span />
                <span />
                {layout === 'desk' && <span />}
              </div>
              {localPadTop > 0 && <div aria-hidden style={{height: localPadTop, flex: '0 0 auto'}} />}
              {localRows.map((t, k) => {
                const i = localVirt ? localWin.s + k : k
                return (
                <div key={t.id + i} className={'row' + (cur?.id === t.id ? ' on' : '')}>
                  <button className="idx" onClick={() => play(t)}>{playing && cur?.id === t.id ? <Fi n="pause-solid" size={13} fill sw={0} /> : <Fi n="play-solid" size={13} fill sw={0} />}</button>
                  <div className="cover"
                       style={withPoolCover(t).cover ? {backgroundImage: `url(${withPoolCover(t).cover})`} : undefined} />
                  <div className="info">
                    <div className="name">{t.name}</div>
                    <div className="ca">{t.artist || '未知艺人'}</div>
                    <div className="cb">{t.album || ''}</div>
                  </div>
                  <span className="tag">本地</span>
                  <span className="dur">{fmt(t.duration)}</span>
                  <button className="add" onClick={() => enqueue(t)} title="加入待播"><Fi n="plus" size={13} /></button>
                  <button className={'heart' + (lib.some((x) => x.id === t.id) ? ' on' : '')} onClick={() => fav(t)}>♥</button>
                  <button className="add" title="补歌词（LRCLib）" onClick={() => grabLyric(t)}><Fi n="align-left" size={13} /></button>
                  <button className="add" title="在文件夹里定位" onClick={() => revealTrack(t)}><Fi n="crosshair" size={13} /></button>
                  {layout === 'desk' && (
                    <button className="addpl" title="加入自建歌单"
                            onClick={(e) => {
                              const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                              setPlMenu({t, x: Math.max(8, Math.min(r.left - 196, window.innerWidth - 204)), y: r.bottom + 6})
                            }}>
                      <Fi n="folder" size={13} />
                    </button>
                  )}
                </div>
                )
              })}
              {localPadBot > 0 && <div aria-hidden style={{height: localPadBot, flex: '0 0 auto'}} />}
            </div>
          ) : (
            <div className="empty">
              {localBusy
                ? '扫描中…'
                : localSub === 'liked'
                  ? '本地曲库里还没点过♥'
                  : localInfo
                  ? localInfo + '。没识别到音频文件？确认歌就在这个文件夹里（支持 mp3 / flac / m4a / aac / wav / ogg / opus / wma / ape）。'
                  : '还没扫到歌。点上面的按钮挑一个放音乐的文件夹。'}
            </div>
          )}
        </div>
      ) : tab === 'recent' ? (
        <div className="local-page">
          <div className="local-head">
            <span className="dir-chip">{recent.length} 条</span>
            <button className="ghost-btn" disabled={!recent.length}
                    onClick={() => { call<Track[]>('ClearHistory').then(() => setRecent([])).catch(() => {}) }}>
              清空历史
            </button>
            <span className="dir-chip" title="历史只记歌名和来源，不含播放进度与本地路径">{recentBusy ? '读取中…' : '本地记录'}</span>
          </div>
          {!recent.length ? (
            <div className="dlp-none">{recentBusy ? '读取中…' : '还没有播放记录，随便放一首就记下来了'}</div>
          ) : (
            <div className="list">
              {recent.map((t, i) => (
                <div key={t.id} className={'row' + (cur?.id === t.id ? ' on' : '')}>
                  <button className="idx" onClick={() => play(t)}>
                    {playing && cur?.id === t.id ? <Fi n="pause-solid" size={13} fill sw={0} /> : <Fi n="play-solid" size={13} fill sw={0} />}
                  </button>
                  <div className="cover" style={withPoolCover(t).cover ? {backgroundImage: `url(${withPoolCover(t).cover})`} : undefined} />
                  <div className="info">
                    <div className="name">{t.name}</div>
                    <div className="ca">{t.artist || '未知艺人'}</div>
                    <div className="cb">{t.album || ''}</div>
                  </div>
                  <span className="tag">{t.source === 'local' ? '本地' : t.source === 'plugin' ? '插件' : t.source || '—'}</span>
                  <span className="dur" title={'第 ' + (i + 1) + ' 条'}>{i + 1}</span>
                  <button className={'heart' + (lib.some((x) => x.id === t.id) ? ' on' : '')} onClick={() => fav(t)}>♥</button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : tab === 'queue' ? (
        <div className="queue-page">
          <div className="queue-head">
            <span>
              {queue.list.length === 0
                ? '还没排歌'
                : `待播 ${Math.max(0, queue.list.length - queue.idx - 1)} 首` +
                  (queue.list[queue.idx] ? ` · 正在放 ${queue.list[queue.idx].name}` : '')}
            </span>
            <span className="q-ops">
              {queue.list.length > 0 && (
                <>
                  <button className={'ghost-btn' + (qSel.length >= queue.list.length && qSel.length > 0 ? ' on' : '')}
                          onClick={qSelectAll} title="选中播单里的全部歌（含正在放的和已播放的）">
                    {qSel.length >= queue.list.length && qSel.length > 0 ? '取消全选' : '全选'}
                  </button>
                  <button className="ghost-btn" disabled={!qSel.length}
                          onClick={() => { setQPlOpen((v) => !v); setQPlNew(null) }}>
                    添加到歌单{qSel.length ? ' · ' + qSel.length : ''}
                  </button>
                  <button className="ghost-btn" disabled={!qSel.length}
                          onClick={() => { setQPlNew((v) => (v === null ? '' : null)); setQPlOpen(false) }}>
                    保存歌单
                  </button>
                </>
              )}
              <button className="ghost-btn" onClick={queueClearNext} disabled={queue.list.length - queue.idx - 1 <= 0}>
                清空待播
              </button>
              <button className="ghost-btn" onClick={queueClear} disabled={!queue.list.length}>全部清空</button>
            </span>
          </div>

          {(qSel.length > 0 || qPlNew !== null) && (
            <div className="q-bulk">
              <span className="q-bulk-n">已选 {qSel.length} 首</span>
              {qPlOpen && (pls.length ? (
                <>
                  {pls.map((pl) => (
                    <button key={pl.id} className="q-pl" onClick={() => qAddToPl(pl.id)}>
                      {pl.name}<em>{pl.tracks.length}</em>
                    </button>
                  ))}
                  <button className="q-pl new" onClick={() => { setQPlNew(''); setQPlOpen(false) }}>＋ 新建歌单</button>
                </>
              ) : (
                <button className="q-pl new" onClick={() => { setQPlNew(''); setQPlOpen(false) }}>还没有歌单，新建一个</button>
              ))}
              {qPlNew !== null && (
                <>
                  <input className="q-pl-name" autoFocus value={qPlNew} placeholder="给歌单起个名字"
                         onChange={(e) => setQPlNew(e.target.value)}
                         onKeyDown={(e) => { if (e.key === 'Enter') qSaveAsPl(); if (e.key === 'Escape') setQPlNew(null) }} />
                  <button className="q-pl" onClick={qSaveAsPl}>保存</button>
                  <button className="q-pl" onClick={() => setQPlNew(null)}>取消</button>
                </>
              )}
              <button className="q-pl" onClick={() => { setQSel([]); setQPlOpen(false); setQPlNew(null) }}>清空选择</button>
            </div>
          )}

          {queue.list.length === 0 ? (
            <div className="empty">
              播单是空的。搜索结果或乐库每行右边的「＋」能把歌排进来，点歌名则会直接播。
            </div>
          ) : (
            <>
              {queue.list[queue.idx] && (
                <>
                  <div className="q-group">正在播放</div>
                  {qRow(queue.list[queue.idx], queue.idx, true)}
                </>
              )}

              <div className="q-group">
                播单
                <em>{Math.max(0, queue.list.length - queue.idx - 1)}</em>
              </div>
              {queue.list.length - queue.idx - 1 > 0 ? (
                <div className="list">
                  {queue.list.slice(queue.idx + 1).map((t, k) => qRow(t, queue.idx + 1 + k, false))}
                </div>
              ) : (
                <div className="empty q-tip">待播排空了。继续搜歌，或者在上面点「＋」把歌加进来。</div>
              )}

              {queue.idx > 0 && (
                <>
                  <div className="q-group dim">已播放<em>{queue.idx}</em></div>
                  <div className="list dim">
                    {queue.list.slice(0, queue.idx).map((t, k) => qRow(t, k, false))}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      ) : tab === 'settings' ? (
        <SettingsPage
          theme={theme}
          onTheme={(t) => pickTheme(t)}
          icon={appIcon}
          onIcon={(k) => pickIcon(k)}
          accounts={accounts}
          onSignOut={signOutOne}
          onRefreshAccounts={refreshAccounts}
        />
      ) : tab === 'plugins' ? (
        <PluginsPage onPlay={play} onChanged={refreshPlugins} />
      ) : tab === 'radio' ? (
        radioBody
      ) : tab === 'podcast' ? (
        <div className="pod-wrap">
          <div className="pod-bar">
            {curShow && <button className="back" onClick={() => { setCurShow(null); setList([]); setMeta('') }}>←</button>}
            <input value={podQ} placeholder="搜有声书 / 播客节目" onChange={(e) => setPodQ(e.target.value)}
                   onKeyDown={(e) => e.key === 'Enter' && doPodSearch()} />
            <button onClick={() => doPodSearch()} disabled={podLoading}>{podLoading ? '…' : '搜节目'}</button>
          </div>

          {/* 听书这边的东西都收在这一个页里：搜节目、几个常用词、平台官网入口。
              以前平台入口散在「设置」里，找起来费劲。 */}
          {!curShow && (
            <div className="pod-chips">
              {POD_KEYWORDS.map((k) => (
                <button key={k} className="pod-chip" onClick={() => doPodSearch(k)} title={'按「' + k + '」搜节目'}>
                  {k}
                </button>
              ))}
              <span className="pod-chips-gap" />
              {POD_PLATFORMS.map((pl) => (
                <button key={pl.url} className="pod-chip link" onClick={() => openExternal(pl.url)} title={pl.url}>
                  {pl.name} ↗
                </button>
              ))}
            </div>
          )}

          {!curShow && (
            <div className="grid">
              {shows.map((s) => (
                <button key={s.id} className="card show" onClick={() => openShow(s)}>
                  <div className="show-cover" style={{backgroundImage: `url(${s.cover || fallbackCover(s.id || s.name || "")})`}} />
                  <div className="show-body">
                    <div className="show-name">{s.name}</div>
                    <div className="show-sub">{s.author}{s.count ? ` · ${s.count} 集` : ''}</div>
                  </div>
                </button>
              ))}
              {shows.length === 0 && (
                <div className="empty">
                  {podLoading ? '正在搜…' : podSearched ? '没搜到节目，换个关键词试试（点上面的词也行）' : '输入关键词，搜有声书或有声节目'}
                </div>
              )}
            </div>
          )}

          {curShow && (
            <div className="list">
              {loading && <div className="empty">正在拉单集列表…</div>}
              {!loading && shown.length === 0 && <div className="empty">这个节目没有可播的单集</div>}
              {!loading && shown.map((t, i) => (
                <div key={t.id + i} className={'row' + (cur?.id === t.id ? ' on' : '')}>
                  <button className="idx" onClick={() => play(t)}>{playing && cur?.id === t.id ? <Fi n="pause-solid" size={13} fill sw={0} /> : <Fi n="play-solid" size={13} fill sw={0} />}</button>
                  <div className="cover" style={{backgroundImage: `url(${withPoolCover(t).cover})`}} />
                  <div className="info">
                    <div className="name">{t.name}</div>
                    <div className="ca">{t.artist}</div>
                    <div className="cb">{t.album || ''}</div>
                  </div>
                  <span className="dur">{fmt(t.duration)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="list">
          <div className="thead">
                <span />
                <span />
                <div className="tinfo"><span>标题</span><span>艺人</span><span>专辑</span></div>
                <span>来源</span>
                <span>时长</span>
                <span />
                <span />
                {layout === 'desk' && <span />}
              </div>
              {loading && <div className="empty">加载中…</div>}
          {!loading && shown.length === 0 && <div className="empty">还没有内容</div>}
          {!loading && shown.map((t, i) => (
            <div key={t.id + i}
                 className={'row' + (cur?.id === t.id ? ' on' : '') + (canReorder ? ' can-drag' : '')
                   + (dragFrom === i ? ' drag-src' : '') + (dragOver === i && dragFrom !== i ? ' drop-on' : '')}
                 draggable={canReorder}
                 onDragStart={canReorder ? (e) => { e.dataTransfer.effectAllowed = 'move'; setDragFrom(i); setDragOver(i) } : undefined}
                 onDragOver={canReorder ? (e) => {
                   e.preventDefault()
                   e.dataTransfer.dropEffect = 'move'
                   if (dragOver !== i) setDragOver(i)
                 } : undefined}
                 onDragLeave={canReorder ? () => { if (dragOver === i) setDragOver(-1) } : undefined}
                 onDrop={canReorder ? (e) => { e.preventDefault(); movePlTrack(dragFrom, i); setDragFrom(-1); setDragOver(-1) } : undefined}
                 onDragEnd={() => { setDragFrom(-1); setDragOver(-1) }}>
              {selMode && tab === 'library' && (
                <span className={'selchk' + (selIds.includes(t.id) ? ' on' : '')}
                      onClick={(e) => { e.stopPropagation(); toggleSel(t.id) }}
                      title="选上它">
                  {selIds.includes(t.id) ? '✓' : ''}
                </span>
              )}
              {canReorder && !selMode && <span className="dgrip" aria-hidden="true">⠿</span>}
              <button className="idx" onClick={() => play(t)}>{playing && cur?.id === t.id ? <Fi n="pause-solid" size={13} fill sw={0} /> : <Fi n="play-solid" size={13} fill sw={0} />}</button>
              <div className="cover" style={{backgroundImage: `url(${withPoolCover(t).cover})`}} />
              <div className="info">
                <div className="name">{t.name}</div>
                <div className="ca">{t.artist || '未知艺人'}</div>
                <div className="cb">{t.album || ''}</div>
              </div>
              <span className="tag">{t.source === 'plugin' && t.plug ? t.plug : srcName(t.source)}</span>
              <span className="dur">{fmt(t.duration)}</span>
              {t.source !== 'radio' && (
                <button className="add" onClick={() => enqueue(t)} title="加入待播"><Fi n="plus" size={13} /></button>
              )}
              {t.source !== 'radio' && t.source !== 'pod' && (
                <button className={'heart' + (lib.some((x) => x.id === t.id) ? ' on' : '')} onClick={() => fav(t)}>♥</button>
              )}
              {layout === 'desk' && t.source !== 'radio' && (
                <button className="addpl" title="加入自建歌单"
                        onClick={(e) => {
                          const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                          const x = Math.max(8, Math.min(r.left - 196, window.innerWidth - 204))
                          setPlMenu({t, x, y: r.bottom + 6})
                        }}>
                  <Fi n="folder" size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      </main>
  )

  return (
    <div className={'app' + (layout === 'desk' ? ' desk-mode' : ' skin') + (mini ? ' mini-mode' : '')} data-skin={skinTheme}>
      {!mini && (
        <>
          <div className="edge-resize left" title="拖这里改宽" onPointerDown={(e) => startEdgeResize('left', e)} />
          <div className="edge-resize right" title="拖这里改宽" onPointerDown={(e) => startEdgeResize('right', e)} />
        </>
      )}
      {MYGO_HOST && !mini && (
        <>
          {/* 拖动条只放标题：--app-region 是继承属性，按钮要是落在 drag 容器里，
              点击会被 mygo 当成拖窗口，click 事件就丢了 —— 所以按钮单独一层。
              3.3.64 起照参考图：左边圆形 logo + 千千静听 + BETA 徽标。 */}
          <div className="mygo-dragbar">
            <div className="mygo-bar-brand">
              <img className="mygo-bar-logo" src={appIconSrc} alt="" draggable={false} />
              <b className="mygo-bar-title">葫芦音乐</b>
              <span className="mygo-bar-beta">MUSIC</span>
            </div>
          </div>
          {/* 3.3.68：标题栏右侧按参考图补一组「主界面 / 迷你界面 / 皮肤界面」切换按钮，
              方框浅底、细边框、线性图标，当前所在的那一个高亮。 */}
          <div className="mygo-mode-btns" style={{'--app-region': 'no-drag'} as any}>
            <button className={'mygo-mode-btn' + (layout === 'desk' && !mini ? ' on' : '')}
                    title="主界面（桌面布局）" onClick={() => switchLayout('desk')}>
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none"
                   stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                <rect x="2.5" y="3.5" width="11" height="9" rx="1.5" />
                <path d="M6.5 3.5v9" />
              </svg>
            </button>
            <button className={'mygo-mode-btn' + (mini ? ' on' : '')}
                    title="迷你界面（贴桌面小条）" onClick={() => void toggleMini(true)}>
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none"
                   stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                <path d="M9.5 3.5h3v3" />
                <path d="M12.5 3.5L9 7" />
                <path d="M6.5 12.5h-3v-3" />
                <path d="M3.5 12.5L7 9" />
              </svg>
            </button>
            <button className={'mygo-mode-btn' + (layout === 'skin' && !mini ? ' on' : '')}
                    title="皮肤界面（千千静听老界面）" onClick={() => switchLayout('skin')}>
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none"
                   stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                <path d="M8 2.6l5.4 2.9-5.4 2.9-5.4-2.9z" />
                <path d="M2.6 8.6L8 11.5l5.4-2.9" />
                <path d="M2.6 11.4L8 14.3l5.4-2.9" />
              </svg>
            </button>
          </div>
          <div className="mygo-winctl">
            <button className="mygo-win-btn" title="最小化" style={{'--app-region': 'no-drag'} as any}
                    onClick={minimizeApp}><Fi n="minus" size={13} /></button>
            <button className="mygo-win-btn max" title={maxedApp ? '还原窗口' : '最大化'}
                    style={{'--app-region': 'no-drag'} as any} onClick={toggleMaxApp}>
              <Fi n={FN(maxedApp ? 'contract' : 'expand')} size={13} />
            </button>
            <button className="mygo-win-btn close" title="关闭" style={{'--app-region': 'no-drag'} as any}
                    onClick={closeApp}><Fi n="x" size={13} /></button>
          </div>
        </>
      )}
      {layout === 'desk' ? (
        <div className="desk">
          <aside className="desk-nav">
            {/* 品牌位换成音源翻页器：左右箭头循环切换插件，中间显示当前音源，点它进首页 */}
            <div className="dn-user dnp">
              <button className="dnp-box" onClick={() => setPlMenuOpen((v) => !v)}
                      title={curPlugin ? '当前音源：' + curPlugin.name : '还没装音源插件'}>
                {curPlugin ? (
                  <>
                    {srcLocal
                      ? <img className="dnp-badge dnp-badge-img" src={localSrcIcon} alt="" />
                      : <span className="dnp-badge">{String(curPlugin.name || '?').trim().slice(0, 1)}</span>}
                    <div className="dnp-id">
                      <b>{curPlugin.name}</b>
                      <span className="dnp-sub">{enabledPl.length > 1 ? '共 ' + enabledPl.length + ' 个音源' : '音源'}</span>
                    </div>
                  </>
                ) : (
                  <>
                    <img className="dn-ava" src={appIconSrc} alt="" />
                    <div className="dnp-id"><b>葫芦音乐</b><span className="dnp-sub">未装音源</span></div>
                  </>
                )}
                <Fi n="chevron-down" size={12} />
              </button>

              {plMenuOpen && (
                <>
                  <div className="dnp-mask" onClick={() => setPlMenuOpen(false)} />
                  <div className="dnp-menu">
                    <button className={srcLocal ? 'on' : ''} onClick={() => pickPlugin('local')}
                            title="本地音乐（本地曲库 / 歌单 / 喜欢）">
                      <img className="dnp-badge sm dnp-badge-img" src={localSrcIcon} alt="" />
                      <span className="dnp-name">本地音乐</span>
                      {srcLocal && <span className="dnp-tick">✓</span>}
                    </button>
                    <div className="dnp-sep" />
                    {enabledPl.map((p: any, i: number) => (
                      <button key={p.id} className={p.id === curPlugin?.id ? 'on' : ''}
                              onClick={() => pickPlugin(p.id)} title={p.name}>
                        <span className="dnp-badge sm">{String(p.name || '?').trim().slice(0, 1)}</span>
                        <span className="dnp-name">{p.name}</span>
                        {p.id === curPlugin?.id && <span className="dnp-tick">✓</span>}
                      </button>
                    ))}
                    {!enabledPl.length && (
                      <button onClick={() => { setPlMenuOpen(false); setTab('plugins') }}>
                        <span className="dnp-name">还没装音源插件，去装一个</span>
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>

            <div className="dn-cards">
              <div className="dn-card on" title={cur ? cur.name : '未在播放'}
                   style={cur ? {backgroundImage: `url("${withPoolCover(cur).cover}")`} : undefined}>
                {!cur?.cover && <span>♪</span>}
              </div>
              <button className="dn-card add" onClick={() => setTab('search')} title="去搜索加歌">
                <Fi n="plus" size={17} />
              </button>
            </div>

            <nav className="dn-quick">
              {/* 导航按电台形态收敛：首页/搜索/喜欢的入口收进电台页（插件首页仍走左上角音源下拉） */}
              <button className={(tab === 'home' && (!plPage || srcLocal)) || (srcLocal && tab === 'local' && localSub === 'songs' && !localFilter) ? 'on' : ''}
                      onClick={() => { if (srcLocal) openLocal(); else { setPlPage(''); setTab('home') } }}>
                <span className="dn-ico"><Fi n="home" size={14} /></span><span className="dn-lab">首页</span>
              </button>
              <button className={tab === 'radio' || (srcLocal && tab === 'local' && localSub === 'radio') ? 'on' : ''}
                      onClick={() => {
                        if (srcLocal) { setLocalFilter(null); setLocalSub('radio'); setTab('local'); if (!stations.length) refreshStations() }
                        else setTab('radio')
                      }}>
                <span className="dn-ico"><Fi n="radio" size={14} /></span><span className="dn-lab">电台</span><em>{srcLocal ? stations.length : plStations.length}</em>
              </button>
              {plNav.map((n) => (
                <button key={'pv-' + n.page}
                        className={tab === 'home' && plPage === n.page ? 'on' : ''}
                        onClick={() => { setPlPage(n.page); setTab('home') }}
                        title={'插件页：' + plugTr(n.title) + (plugTr(n.title) !== n.title ? '（' + n.title + '）' : '')}>
                  <span className="dn-ico"><Fi n={navIcon(n.page, n.icon)} size={14} /></span>
                  <span className="dn-lab">{plugTr(n.title)}</span>
                </button>
              ))}
              {srcLocal && (
                <>
              <button className={tab === 'queue' ? 'on' : ''} onClick={() => setTab('queue')}>
                <span className="dn-ico"><Fi n="list" size={14} /></span><span className="dn-lab">播单</span><em>{queue.list.length}</em>
              </button>
              <button className={tab === 'recent' ? 'on' : ''} onClick={() => setTab('recent')}>
                <span className="dn-ico"><Fi n="time" size={14} /></span><span className="dn-lab">最近</span><em>{recent.length}</em>
              </button>
              <button className={tab === 'local' ? 'on' : ''} onClick={openLocal}>
                <span className="dn-ico"><Fi n="folder" size={14} /></span><span className="dn-lab">乐库</span><em>{localTracks.length}</em>
              </button>
              {srcLocal && (
                <>
                  <button className={tab === 'local' && localSub === 'albums' ? 'on' : ''}
                          onClick={() => { setLocalFilter(null); setLocalSub('albums'); setTab('local') }}>
                    <span className="dn-ico"><Fi n="disc" size={14} /></span><span className="dn-lab">专辑</span><em>{localGroups.albums.length}</em>
                  </button>
                  <button className={tab === 'local' && localSub === 'artists' ? 'on' : ''}
                          onClick={() => { setLocalFilter(null); setLocalSub('artists'); setTab('local') }}>
                    <span className="dn-ico"><Fi n="user" size={14} /></span><span className="dn-lab">艺人</span><em>{localGroups.artists.length}</em>
                  </button>
                </>
              )}
              <button className={(tab === 'library' && !plSel && !libAlbum) || (tab === 'local' && localSub === 'liked') ? 'on' : ''}
                      onClick={() => { if (srcLocal) { setLocalFilter(null); setLocalSub('liked'); setTab('local') } else openLib('') }}>
                <span className="dn-ico"><Fi n="heart" size={14} /></span><span className="dn-lab">喜欢</span><em>{srcLocal ? localFav.length : lib.length}</em>
              </button>
              {/* 听书走内置播客源（后端 PodcastSearch / PodcastEpisodes），跟插件无关 */}
              {srcLocal && (
                <button className={tab === 'podcast' ? 'on' : ''} onClick={() => setTab('podcast')}>
                  <span className="dn-ico"><Fi n="book-open" size={14} /></span><span className="dn-lab">听书</span>
                </button>
              )}
                </>
              )}
            </nav>

            <div className="dn-scroll">
              {/* 插件源的精选歌单：读插件会员自己的歌单 / 收藏歌单 */}
              {!srcLocal && (
                <>
                  <div className="dn-grp dn-grp-click" onClick={togglePlgOpen} title={plgOpen ? '收起精选歌单' : '展开精选歌单'}>
                    <span><i className={'dn-caret-ico' + (plgOpen ? ' open' : '')}>▸</i>精选歌单<em className="dn-grp-n">{plgPls.length || ''}</em></span>
                    <button onClick={(e) => { e.stopPropagation(); void loadPlgPls() }}
                            title="重新读取插件的歌单">{plgPlsBusy ? '…' : '↻'}</button>
                  </div>
                  {plgOpen && plgPls.map((p) => (
                    <button key={'pg-' + p.id} className="dn-pl" title={p.name}
                            onClick={() => void openPlgPlaylist(p.id, p.name)}>
                      <span className="dn-pl-cover" style={coverFor('plg-pl:' + p.id, p.cover) ? {backgroundImage: `url("${coverFor('plg-pl:' + p.id, p.cover)}")`} : undefined}>
                        {coverFor('plg-pl:' + p.id, p.cover) ? '' : '♪'}
                      </span>
                      <span className="dn-pl-name">{p.name}</span>
                      {!!p.count && <em>{p.count}</em>}
                    </button>
                  ))}
                  {plgOpen && !plgPls.length && (
                    <p className="dn-empty">{plgPlsBusy ? '正在读插件的歌单…' : (plgPlsErr || '这个源还没给出歌单')}</p>
                  )}
                </>
              )}
              {/* 自建歌单只在本地音乐源出现：插件源这边交给插件的「精选歌单」 */}
              {srcLocal && (
                <>
              <div className="dn-grp">
                <span>我的歌单</span>
                <button onClick={() => { setPlNew(true); setPlName('') }} title="新建歌单">＋</button>
              </div>
              {plNew && (
                <div className="dn-newpl">
                  <input autoFocus value={plName} placeholder="歌单名字"
                         onChange={(e) => setPlName(e.target.value)}
                         onKeyDown={(e) => {
                           if (e.key === 'Enter') createFromNew()
                           if (e.key === 'Escape') { setPlNew(false); setPlName('') }
                         }} />
                  <button onClick={createFromNew}>建</button>
                </div>
              )}
              {pls.map((p) => plRename?.id === p.id ? (
                <div key={p.id} className="dn-newpl">
                  <input autoFocus value={plRename.name} placeholder="歌单名字"
                         onChange={(e) => setPlRename({id: p.id, name: e.target.value})}
                         onKeyDown={(e) => {
                           if (e.key === 'Enter') commitRename()
                           if (e.key === 'Escape') setPlRename(null)
                         }} />
                  <button onClick={commitRename}>存</button>
                </div>
              ) : (
                <button key={p.id} className={'dn-pl' + (plSel === p.id ? ' on' : '')}
                        onClick={() => openPl(p.id)} title={p.name + '（双击名字可改名）'}>
                  {(() => {
                    const c = coverFor('pl:' + p.id, p.tracks[0]?.cover)
                    return <span className="dn-pl-cover" style={c ? {backgroundImage: `url("${c}")`} : undefined}>{c ? '' : '♪'}</span>
                  })()}
                  <span className="dn-pl-name"
                        onDoubleClick={(e) => { e.stopPropagation(); setPlRename({id: p.id, name: p.name}) }}>{p.name}</span>
                  <em>{p.tracks.length}</em>
                  <span className="dn-pl-ren" title="重命名这个歌单"
                        onClick={(e) => { e.stopPropagation(); setPlRename({id: p.id, name: p.name}) }}><Fi n="edit-2" size={11} /></span>
                  <span className={'dn-pl-del' + (plDel === p.id ? ' confirm' : '')}
                        onClick={(e) => { e.stopPropagation(); if (plDel === p.id) delPlaylist(p.id); else setPlDel(p.id) }}>
                    {plDel === p.id ? '删?' : <Fi n="trash-2" size={11} />}
                  </span>
                </button>
              ))}
              {!pls.length && <p className="dn-empty">点上面的 ＋ 建一个歌单，右侧「＋」把歌放进去</p>}

                </>
              )}
              {/* 本地专辑分组只属于本地音乐源 */}
              {srcLocal && (
                <>
                  <div className="dn-grp"><span>本地专辑</span></div>
                  <div className="dn-plist">
                    {localGroups.albums.map((a) => (
                      <button key={a.key}
                              className={tab === 'local' && localFilter?.k === 'album' && localFilter.v === a.key ? 'on' : ''}
                              onClick={() => { setLocalFilter({k: 'album', v: a.key}); setLocalSub('songs'); setTab('local') }}
                              title={a.name + (a.artist ? ' · ' + a.artist : '')}>
                        <span className="dn-pl-cover" style={coverFor('album:' + (a.key || a.name), a.cover) ? {backgroundImage: `url("${coverFor('album:' + (a.key || a.name), a.cover)}")`} : undefined}>
                          {coverFor('album:' + (a.key || a.name), a.cover) ? '' : '♪'}
                        </span>
                        <span className="dn-pl-name">{a.name}</span>
                        <em>{a.n}</em>
                      </button>
                    ))}
                    {!localGroups.albums.length && <p className="dn-empty">本地曲库还没有专辑信息</p>}
                  </div>
                </>
              )}
            </div>

            <div className="dn-foot">
              <button className="dn-acc" title="账号 / 扫码登录"
                      onClick={() => { setAccOpen(true); void refreshAccounts() }}>
                <Fi n="user" size={14} />
                {accounts.length > 0 && <i className="dn-acc-dot" />}
              </button>
              <button title="电台" onClick={() => setTab('radio')}><Fi n="radio" size={14} /></button>
              <button title="插件" onClick={() => setTab('plugins')}><Fi n="package" size={14} /></button>
              <button title="设置" onClick={() => setTab('settings')}><Fi n="settings" size={14} /></button>
              <button className="dn-theme" onClick={() => pickTheme(NEXT_THEME[theme])} title={'主题：' + THEME_LABEL[theme]}>{THEME_ICON[theme]}</button>
              <button className="dn-skin" onClick={() => switchLayout('skin')} title="切到皮肤界面"><Fi n="layers" size={14} /></button>
            </div>
          </aside>

          <section className="desk-main">
            <div className="desk-top">
              <button className="dt-round" onClick={() => setTab('lyric')} title="歌词">
                <Fi n="music" size={16} />
              </button>
              <button className="dt-round" onClick={() => setTab('plugins')} title="插件">
                <Fi n="package" size={16} />
              </button>
              <button className={'dt-round' + (tab === 'settings' ? ' on' : '')} onClick={() => setTab('settings')} title="设置">
                <Fi n="settings" size={16} />
              </button>
              <div className="desk-search">
                <input value={q} placeholder="搜索音乐、歌手、专辑" onChange={(e) => setQ(e.target.value)}
                       onKeyDown={(e) => e.key === 'Enter' && doSearch()} />
                <button onClick={doSearch} disabled={loading}>{loading ? '…' : '搜索'}</button>
              </div>
              <div className="desk-top-right">
                <button className={'dt-round dt-pool' + (poolOn ? ' on' : '')}
                        onClick={() => applyPool(!poolOn)}
                        title={poolOn ? '内置图床：开 · 没封面的歌/歌单/专辑/艺人自动配黑胶（点一下关掉）'
                                      : '内置图床：关 · 点一下给空封面补黑胶'}>
                  <Fi n="disc" size={16} />
                </button>
                <button className="ghost-btn icon-only" onClick={() => pickTheme(NEXT_THEME[theme])} title={'主题：' + THEME_LABEL[theme]}>
                  <span className="dt-theme">{THEME_ICON[theme]}</span>
                </button>
                <button className="ghost-btn icon-only" onClick={() => toggleMini(true)} title="小窗口模式">
                  <Fi n="minimize-2" size={14} />
                </button>
                <button className="ghost-btn icon-only" onClick={() => switchLayout('skin')} title="切回皮肤界面">
                  <Fi n="layers" size={15} />
                </button>
              </div>
            </div>

            <div className="desk-body">
              {tab === 'library' && (
                <div className="dpl-hero">
                  {(() => {
                    const c = coverFor('dpl:' + (curPl?.id || libAlbum || 'fav'), libView[0]?.cover)
                    return <div className="dpl-cover" style={c ? {backgroundImage: `url("${c}")`} : undefined}>{c ? '' : '♪'}</div>
                  })()}
                  <div className="dpl-info">
                    <h2>{curPl ? curPl.name : (libAlbum || '我的收藏')}</h2>
                    <p>{curPl ? `自建歌单 · 共 ${libView.length} 首` : `葫芦音乐 · 本地收藏 · 共 ${libView.length} 首`}</p>
                    <div className="dpl-btns">
                      <button className="dpl-main" disabled={!libView.length} onClick={() => play(libView[0])}>播放全部</button>
                      {!!curPl && (
                        <button className="dpl-sub" title="重命名这个歌单"
                                onClick={() => setPlRename({id: curPl.id, name: curPl.name})}>重命名</button>
                      )}
                      <button className="dpl-sub" disabled={!libView.length}
                              onClick={() => libView.forEach((t) => enqueue(t))}>批量加入待播</button>
                      <button className={'dpl-sub' + (selMode ? ' on' : '')}
                              onClick={() => { if (selMode) exitSel(); else { setSelMode(true); setSelIds([]) } }}>
                        {selMode ? '退出选择' : '选择'}
                      </button>
                    </div>
                    {selMode && (
                      <div className="dpl-bulk">
                        <span className="dpl-bulk-n">已选 {selIds.length} / {shown.length}</span>
                        <button onClick={selectAllShown}>全选</button>
                        <button onClick={() => { setSelIds([]); setBulkDel(false) }}>清空</button>
                        {!!plSel && (
                          <button className={'dpl-bulk-del' + (bulkDel ? ' on' : '')} disabled={!selIds.length}
                                  onClick={() => { if (bulkDel) removeSelFromPl(); else setBulkDel(true) }}>
                            {bulkDel ? '确认移出这 ' + selIds.length + ' 首' : '从歌单移出'}
                          </button>
                        )}
                        <button disabled={!selIds.length} onClick={bulkToQueue}>加入待播</button>
                        <button disabled={!selIds.length}
                                onClick={(e) => {
                                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                                  setBulkPl({x: Math.max(8, Math.min(r.left - 150, window.innerWidth - 246)), y: r.bottom + 6})
                                }}>加入歌单</button>
                      </div>
                    )}
                    <div className="dpl-sort">
                      {!!curPl && (
                        <button className={plSort === 'manual' ? 'on' : ''} onClick={() => setSortMode('manual')}
                                title="按住行首的握把拖动，就能调整歌单里的顺序">拖动排序</button>
                      )}
                      <button className={plSort === 'time' ? 'on' : ''} onClick={() => setSortMode('time')}
                              title="自建歌单按加入时间，收藏库按收藏顺序">按时间</button>
                      <button className={plSort === 'name' ? 'on' : ''} onClick={() => setSortMode('name')}
                              title="按歌名的字面顺序">按名称</button>
                      <button className={plSort === 'pinyin' ? 'on' : ''} onClick={() => setSortMode('pinyin')}
                              title="中文按拼音 A–Z">按拼音</button>
                      <span className="dpl-sort-tip">
                        {plSort === 'manual'
                          ? (curPl ? '当前顺序就是歌单本身，拖完自动保存' : '收藏顺序由乐库决定')
                          : (plSort === 'name' ? '按字面排' : plSort === 'pinyin' ? '按拼音排' : '新加入的在前') +
                            '（只影响显示）'}
                      </span>
                    </div>
                  </div>
                </div>
              )}
              {contentArea}
            </div>

            <footer className="desk-now">
              <div className="dnp-song">
                <div className={'dnp-cover' + (cur ? ' can-open' : '')}
                     onClick={() => { if (cur) setNpOpen(true) }}
                     title={cur ? '打开正在播放 (点击封面)' : ''}
                     style={cur ? {backgroundImage: `url("${withPoolCover(cur).cover}")`} : undefined}>
                  {cur?.cover ? '' : <Fi n="music" size={18} />}
                </div>
                <div className="dnp-meta">
                  <b>{cur ? cur.name : '未在播放'}</b>
                  <em>{cur ? ([cur.artist, cur.album].filter(Boolean).join(' · ') || '—') : '选一首开始'}</em>
                </div>
                <button className={'dnp-heart' + (cur && lib.some((x) => x.id === cur.id) ? ' on' : '')}
                        onClick={() => { if (cur) fav(cur) }} title="收藏"><Fi n="heart" size={15} fill={!!(cur && lib.some((x) => x.id === cur.id))} /></button>
              </div>

              <div className="dnp-center">
                <div className="dnp-btns">
                  <button className={'dnp-ico' + (repeatOne ? ' on' : '')} onClick={() => setRepeatOne(!repeatOne)} title="单曲循环"><Fi n="repeat" size={15} /></button>
                  <button className="dnp-ico" onClick={() => step(-1)} title="上一首"><Fi n="skip-back" size={15} /></button>
                  <button className="dnp-play" onClick={toggle} title={playing ? '暂停' : '播放'}><Fi n={playing ? 'pause-solid' : 'play-solid'} size={16} fill sw={0} /></button>
                  <button className="dnp-ico" onClick={() => step(1)} title="下一首"><Fi n="skip-forward" size={15} /></button>
                  <div className="dnp-vol">
                    <Fi n={FN(volume > 0 ? 'volume-high' : 'volume-mute')} size={15} />
                    <input type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => setVolumeState(Number(e.target.value))} />
                  </div>
                </div>
                <div className="dnp-prog">
                  <span>{fmt(pos)}</span>
                  <input type="range" min={0} max={Math.max(1, dur || 1)} value={Math.min(pos, dur || 1)}
                         onChange={(e) => {
                           const a = audio.current
                           const v = Number(e.target.value)
                           if (a) a.currentTime = v / 1000
                           setPos(v)
                         }} />
                  <span>{isLive ? 'LIVE' : fmt(dur)}</span>
                </div>
              </div>

              <div className="dnp-right">
                <button className="dpb-lrcbtn" onClick={() => setTab('lyric')} title="歌词界面"><span aria-hidden="true">♫</span></button>
                <button onClick={() => setTab('queue')} title="播单"><Fi n="list" size={15} /></button>
              </div>
            </footer>

                        {plMenu && (
                          <>
                            <div className="plmenu-mask" onClick={() => setPlMenu(null)} />
                            <div className="plmenu" style={{left: plMenu.x, top: plMenu.y}}>
                              <p className="plmenu-t">加入歌单</p>
                              {pls.map((pl) => {
                                const has = pl.tracks.some((x) => x.id === plMenu.t.id)
                                return (
                                  <button key={pl.id} className={has ? 'has' : ''}
                                          onClick={() => { addToPl(pl.id, plMenu.t); setPlMenu(null) }}>
                                    <span>{pl.name}</span>
                                    <em>{has ? '已加入' : pl.tracks.length}</em>
                                  </button>
                                )
                              })}
                              {!pls.length && <div className="plmenu-empty">还没有歌单</div>}
                              <button className="plmenu-new"
                                      onClick={() => { const id = newPlaylist('', plMenu.t); setPlMenu(null); setPlSel(id) }}>
                                ＋ 新建歌单并加入
                              </button>
                            </div>
                          </>
                        )}
                        {bulkPl && (
                          <>
                            <div className="plmenu-mask" onClick={() => setBulkPl(null)} />
                            <div className="plmenu" style={{left: bulkPl.x, top: bulkPl.y}}>
                              <p className="plmenu-t">把选中的 {selIds.length} 首加入</p>
                              {pls.map((pl) => (
                                <button key={pl.id} onClick={() => addSelToPl(pl.id)}>
                                  <span>{pl.name}</span>
                                  <em>{pl.tracks.length}</em>
                                </button>
                              ))}
                              {!pls.length && <div className="plmenu-empty">还没有歌单</div>}
                              <button className="plmenu-new"
                                      onClick={() => { setPlNewBulk(pickedSel()); setPlNew(true); setPlName(''); setBulkPl(null) }}>
                                ＋ 新建歌单并加入
                              </button>
                            </div>
                          </>
                        )}
          </section>
        </div>
      ) : (
      <div className={'skin-page' + (skinWide ? '' : ' one-col') + (showLrc ? '' : ' only-left') + (lyrMax ? ' lyr-max' : '')
                      + (skinWide && showLrc && !lyrMax && mainW < 520 ? ' compact-main' : '')}
           style={{ ['--sk-main-w' as any]: mainW + 'px' }}>
        <div className="sk-col">
        {/* ── 主窗口 ── */}
        <section className="sk-panel sk-win">
          <div className="sk-title">
            <img src={appIconSrc} alt="" />
            <span className="t">葫芦音乐</span>
            <span className="sk-time" style={{ marginLeft: 'auto' }}>{isLive ? 'LIVE' : fmt(pos)}</span>
            <button className="sk-wb" title="切换到桌面界面（左侧竖排导航 + 底部播放条）"
                    onClick={() => switchLayout('desk')}><Fi n="layout" size={11} /></button>
            {lyrHidden && (
              <button className="sk-wb" title="显示歌词秀"
                      onClick={() => { setLyrHidden(false); try { localStorage.setItem('qqjt-lyr-hidden','0') } catch { /* 忽略 */ } }}>
                <Fi n="type" size={11} />
              </button>
            )}
            <button className="sk-wb sk-win-mini" title="小窗口模式（缩成迷你条并置顶，按 Esc 或条上按钮还原）"
                    onClick={() => toggleMini(true)}>
              <Fi n="minimize-2" size={11} />
            </button>

            <button className="sk-wb sk-skin-sw" title={'切换皮肤（当前：' + skinName + '）'}
                    onClick={switchSkin}><Fi n="layers" size={13} /></button>
          </div>

          <div className="sk-body">
            {/* 磁带机皮肤：频谱换成自绘卡带（两卷反比转动，暂停定格） */}
            {skinTheme === 'casse'
              ? <CassetteDeck title={cur ? cur.name : '未在播放'} artist={cur ? (cur.artist || '未知歌手') : '—'}
                              pos={pos} dur={dur} playing={playing} isLive={isLive} />
              : <Visualizer ensure={ensureVis} playing={playing} />}
            <div className="sk-side">
              <div className="sk-line"><span className="k">艺术家</span><span className="v">{cur ? (cur.artist || '未知艺人') : '—'}</span></div>
              <div className="sk-line"><span className="k">曲目</span><span className="v">{cur ? cur.name : '未在播放'}</span></div>
              <div className="sk-status">
                <span className={'sk-led' + (playing ? '' : ' off')} />
                <span>状态: {playing ? '播放' : '暂停'} {isLive ? '直播' : '立体声'}</span>
              </div>
              <div className="sk-mini-btns">
                <button className="on" title="播放列表" onClick={() => setTab('search')}><Fi n="search" size={13} /></button>
                <button className={showEq ? 'on' : ''} title="均衡器" onClick={() => setShowEq(!showEq)}><Fi n="sliders" size={13} /></button>
                <button className={showLrc ? 'on' : ''} title="歌词秀" onClick={toggleLrc}><Fi n="type" size={13} /></button>
              </div>
            </div>
          </div>

          {isLive ? (
            <div className="sk-seek"><span className="tt">直播中</span></div>
          ) : (
            <div className="sk-seek">
              <span className="tt">{fmt(pos)}</span>
              <input type="range" min={0} max={dur || 1} value={Math.min(pos, dur || 1)}
                     onChange={(e) => { const a = audio.current; if (a) a.currentTime = Number(e.target.value) / 1000 }} />
              <span className="tt">{fmt(dur)}</span>
            </div>
          )}

          <div className="sk-controls">
            <button className="sk-ctl" title="停止" disabled={!cur}
                    onClick={() => { const a = audio.current; if (a) { a.pause(); a.currentTime = 0 } setPlaying(false); setPos(0) }}><Fi n="square" size={13} /></button>
            <button className="sk-ctl" title="上一首" disabled={!cur || busy} onClick={() => step(-1)}><Fi n="skip-back" size={13} /></button>
            <button className="sk-ctl big play" title={playing ? '暂停' : '播放'} disabled={!cur} onClick={toggle}><Fi n={FN(playing ? 'pause' : 'play')} size={17} /></button>
            <button className="sk-ctl big" title="下一首" disabled={!cur || busy} onClick={() => step(1)}><Fi n="skip-forward" size={13} /></button>
            <div className="sk-vol">
              <button className="sk-ctl" style={{ width: 22, height: 22, fontSize: 10 }} title={volume > 0 ? '静音' : '恢复音量'}
                      onClick={() => setVolumeState(volume > 0 ? 0 : 0.5)}><Fi n={FN(volume > 0 ? 'volume-high' : 'volume-mute')} size={13} /></button>
              <input type="range" min={0} max={1} step={0.01} value={volume}
                     onChange={(e) => setVolumeState(Number(e.target.value))} />
            </div>
            <button className="sk-pl-btn" title="音乐窗" onClick={() => cur && setNpOpen(true)}><Fi n="disc" size={12} /><span>音乐窗</span></button>
          </div>
        </section>

        {/* ── 均衡器 ── */}
        {showEq && (
          <section className="sk-panel sk-eq">
            <div className="sk-title">
              <span className="sk-ver">v{BUILD_TAG}</span>
            <span className="t">{skinTheme === 'tt' || skinTheme === 'hifi' || skinTheme === 'steel' || skinTheme === 'neon' || skinTheme === 'casse' ? 'EQUALIZER 均衡器' : '均衡器'}</span>
              <div className="sk-eq-on">
                <button className={eqOn ? 'on' : 'off'} title="开关均衡器（真实作用于音频）" onClick={toggleEq}>ON</button>
                <button className={loudOn ? 'on' : 'off'} title="响度均衡：按每首歌的响度补/削到 -16 LUFS，切歌不用再拧音量" onClick={toggleLoud}>LOUD</button>
                <button onClick={resetEq}>RESET</button>
                <button title={eqPreset >= 0 ? '当前预设：' + EQ_PRESETS[eqPreset].name : '预设'} onClick={nextPreset}>PRESETS</button>
              </div>
              <div className="sk-win-btns">
                <button className="sk-wb" title="收起均衡器" onClick={() => setShowEq(false)}><Fi n="x" size={13} /></button>
              </div>
            </div>
            <div className="sk-eq-body">
              <div className="sk-eq-row">
                <div className="lab">前置放大</div>
                <input type="range" min={0.2} max={2} step={0.01} value={preamp}
                       onChange={(e) => setPreamp(Number(e.target.value))} />
                <div className="lab">音量</div>
                <input type="range" min={0} max={1} step={0.01} value={volume}
                       onChange={(e) => setVolumeState(Number(e.target.value))} />
              </div>
              <div className="sk-eq-faders">
                <div className="scale"><span>+12dB</span><span>0dB</span><span>−12dB</span></div>
                {EQ_FREQS.map((f, i) => {
                  const g = eqGains[i] || 0

  return (
                    <div className="sk-fader" key={f}>
                      <input className="sk-fader-in" type="range" min={-12} max={12} step={1} value={g}
                             title={(f >= 1000 ? (f / 1000) + 'k' : f) + 'Hz  ' + (g > 0 ? '+' : '') + g + 'dB'}
                             onChange={(e) => {
                               const v = Number(e.target.value)
                               setEqGains((prev) => prev.map((x, k) => (k === i ? v : x)))
                               setEqPreset(-1)
                             }} />
                      <div className="track">
                        <span className="knob" style={{ bottom: ((g + 12) / 24) * 100 + '%' }} />
                      </div>
                      <div className="hz">{f >= 1000 ? f / 1000 + 'k' : f}</div>
                    </div>
                  )
                })}
              </div>
            </div>
          </section>
        )}

        {/* ── 歌词秀（右侧大面板收起时的单列小面板，点击展开大面板，右上 ✕ 整块收起） ── */}
        {!showLrc && !lyrHidden && (
          <section className="sk-panel sk-lyr sk-lyr-inline">
            <div className="sk-title">
              <span className="t">{skinTheme === 'tt' || skinTheme === 'hifi' || skinTheme === 'steel' || skinTheme === 'neon' || skinTheme === 'casse' ? 'LYRIC 歌词秀' : '歌词秀'}</span>
              <span style={{ fontSize: 10.5, color: '#b7bff0' }}>{isLive ? '电台无歌词' : ''}</span>
              <div className="sk-win-btns">
                <button className="sk-wb" title="展开大歌词秀（占用右侧一整列）"
                        onClick={toggleLrc}><Fi n="maximize-2" size={11} /></button>
                <button className="sk-wb" title="收起歌词秀（整块收起，播放列表自动上移；主窗口标题栏可再打开）"
                        onClick={() => { setLyrHidden(true); try { localStorage.setItem('qqjt-lyr-hidden','1') } catch { /* 忽略 */ } }}>
                  <Fi n="x" size={12} />
                </button>
              </div>
            </div>
            <div className="sk-lyr-body sk-lyr-inline-body"
                 title="点击展开大歌词秀（Ctrl+滚轮调字号）"
                 style={{ '--lrc-k': Math.min(lrcK, 1.3) } as any}
                 onWheel={(e) => { if (e.ctrlKey) { e.preventDefault(); bumpLrcK(e.deltaY < 0 ? 0.1 : -0.1) } }}
                 onClick={toggleLrc}>
              {lyric.length > 0 ? (
                <>
                  <div className="song">{cur ? cur.name : ''}</div>
                  {lyric.map((l, k) => (
                    k === curIndex ? (
                      <div key={k} className="ln on">
                        <span className="kowrap">
                          <span className="kbase">{l.text}</span>
                          <span className="kfill" style={{ width: (kProgress * 100) + '%' }}>{l.text}</span>
                        </span>
                      </div>
                    ) : (
                      <div key={k} className="ln">{l.text}</div>
                    )
                  ))}
                </>
              ) : (
                <div className="none">{isLive ? '电台无歌词' : cur ? '正在取歌词…' : '未在播放'}</div>
              )}
            </div>
          </section>
        )}

        {/* ── 播放列表 ── */}
        <section className="sk-panel sk-pl">
          <div className="sk-title">
            <span className="t">{skinTheme === 'tt' || skinTheme === 'hifi' || skinTheme === 'steel' || skinTheme === 'neon' || skinTheme === 'casse' ? 'PLAYLIST 播放列表' : '播放列表'}</span>
            <span style={{ fontSize: 10.5, color: '#b7bff0' }}>
              {tab === 'local' ? localTracks.length : tab === 'library' ? lib.length : tab === 'queue' ? queue.list.length : shown.length} 首
            </span>
            <div className="sk-win-btns">
              <button className="sk-wb sk-win-mini" title="小窗口模式" onClick={() => toggleMini(true)}>
                <Fi n="minimize-2" size={10} />
              </button>
            </div>
          </div>

          <div className="sk-tools">
            <button className={tab === 'home' ? 'on' : ''} onClick={() => setTab('home')}><Fi n="home" size={12} /><span>首页</span></button>
            <button className={tab === 'local' ? 'on' : ''}
                    onClick={() => { setTab('local'); G()?.LocalDirs?.().then((d: any) => setLocalDirs(Array.isArray(d) ? d.map(String) : [])).catch(() => {}) }}><Fi n="folder" size={12} /><span>乐库</span></button>
            <button className={tab === 'queue' ? 'on' : ''} onClick={() => setTab('queue')}><Fi n="list" size={12} /><span>播单</span></button>
            <button className={tab === 'recent' ? 'on' : ''} onClick={() => setTab('recent')}><Fi n="time" size={12} /><span>最近</span></button>
            <div className="sk-search">
              <Fi n="search" size={12} />
              <input value={q} placeholder="搜歌、歌手" onChange={(e) => setQ(e.target.value)}
                     onKeyDown={(e) => e.key === 'Enter' && doSearch()} />
              <button onClick={doSearch} disabled={loading}>{loading ? '…' : '搜'}</button>
            </div>
          </div>

      {contentArea}

          <div className="sk-pl-foot" title="播放列表快捷操作">
            <button className="sk-pbtn sk-pbtn-M" title="乐库（本地歌曲）"
                    onClick={() => { setTab('local'); G()?.LocalDirs?.().then((d: any) => setLocalDirs(Array.isArray(d) ? d.map(String) : [])).catch(() => {}) }}><Fi n="folder" size={13} /></button>
            <button className="sk-pbtn" title="待播歌单"
                    onClick={() => setTab('queue')}>
              <Fi n="clipboard" size={13} />
            </button>
            <button className="sk-pbtn" title="定位当前歌曲"
                    onClick={() => {
                      setTab('queue')
                      window.setTimeout(() => {
                        const main = document.querySelector('.sk-pl .main') as HTMLElement | null
                        if (!main) return
                        const g = main.querySelector('.q-group') as HTMLElement | null
                        if (g) g.scrollIntoView({ block: 'start', behavior: 'smooth' })
                        else main.scrollTop = 0
                      }, 180)
                    }}>
              <Fi n="crosshair" size={13} />
            </button>
            <button className={'sk-pbtn sk-pbtn-ico' + (tab === 'radio' ? ' on' : '')} title="电台"
                    onClick={() => setTab('radio')}>
              <Fi n="radio" size={13} />
            </button>
            <button className={'sk-pbtn sk-pbtn-ico' + (tab === 'podcast' ? ' on' : '')} title="听书"
                    onClick={() => setTab('podcast')}>
              <Fi n="book-open" size={13} />
            </button>
            <button className={'sk-pbtn sk-pbtn-ico' + (tab === 'plugins' ? ' on' : '')} title="插件（我的音源插件）"
                    onClick={() => setTab('plugins')}>
              <Fi n="package" size={13} />
            </button>
            <button className="sk-pbtn sk-pbtn-ico" title="设置"
                    onClick={() => setTab('settings')}>
              <Fi n="settings" size={13} />
            </button>
          </div>
        </section>

        </div>
        {skinWide && (
          <div className="sk-split" title="拖动调整主区宽度（双击恢复 230px）" onPointerDown={startSplit}
               onDoubleClick={() => { setMainW(230); try { localStorage.setItem('qqjt-main-w', '230') } catch { /* 忽略 */ } }} />
        )}
        <div className="sk-col sk-col-r">
        {/* ── 歌词秀 ── */}
        {showLrc && (
          <section className="sk-panel sk-lyr">
            <div className="sk-title">
              <span className="t">{skinTheme === 'tt' || skinTheme === 'hifi' || skinTheme === 'steel' || skinTheme === 'neon' || skinTheme === 'casse' ? 'LYRIC 歌词秀' : '歌词秀'}</span>
              <span style={{ fontSize: 10.5, color: '#b7bff0' }}>{isLive ? '电台无歌词' : ''}</span>
              <div className="sk-win-btns">
                <button className="sk-wb" title="歌词字号缩小（也可 Ctrl+滚轮）"
                        onClick={() => bumpLrcK(-0.1)}><Fi n="minus" size={11} /></button>
                <span className="sk-wb sk-lrc-k" title="歌词字号（双击恢复 100%）"
                      onDoubleClick={() => { setLrcK(1); try { localStorage.setItem('qqjt-lrc-k','1') } catch { /* 忽略 */ } }}>
                  {Math.round(lrcK * 100)}%
                </span>
                <button className="sk-wb" title="歌词字号放大（也可 Ctrl+滚轮）"
                        onClick={() => bumpLrcK(0.1)}><Fi n="plus" size={11} /></button>
                <button className="sk-wb sk-lrc-mode"
                        title={lyricMode === 'karaoke' ? '当前：卡拉OK 两行（点击切整段滚动）' : '当前：整段滚动（点击切卡拉OK 两行）'}
                        onClick={switchLyricMode}>{lyricMode === 'karaoke' ? 'K' : '≡'}</button>
                <button className="sk-wb" title={lyrMax ? '还原歌词秀' : '最大化歌词秀（左侧主区收起）'}
                        onClick={() => setLyrMax(v => !v)}><Fi n={lyrMax ? 'minimize-2' : 'maximize-2'} size={11} /></button>
                <button className="sk-wb" title="收起歌词（窗口收成一列 320）"
                        onClick={() => { setShowLrc(false); setLyrMax(false); fitLrcWidth(false) }}>×</button>
              </div>
            </div>
            <div className="sk-lyr-body" title="双击放大 / 还原歌词秀（Ctrl+滚轮调字号）"
                 style={{ '--lrc-k': lrcK } as any}
                 onWheel={(e) => { if (e.ctrlKey) { e.preventDefault(); bumpLrcK(e.deltaY < 0 ? 0.1 : -0.1) } }}
                 onDoubleClick={() => setLyrMax(v => !v)}>
              {lyric.length > 0 ? (
                <>
                  <div className="song">{cur ? cur.name : ''}</div>
                  <div className="meta">{cur ? ((cur.artist || '') + (cur.album ? ' · ' + cur.album : '')) : ''}</div>
                  {lyricMode === 'karaoke' ? (
                    <div className="kara">
                      <div className="krow now">
                        {curIndex >= 0 && lyric[curIndex] ? (
                          <span className="kowrap">
                            <span className="kbase">{lyric[curIndex].text}</span>
                            <span className="kfill" style={{ width: (kProgress * 100) + '%' }}>{lyric[curIndex].text}</span>
                          </span>
                        ) : (
                          <span className="kbase"> </span>
                        )}
                      </div>
                      <div className="krow next">
                        {curIndex >= 0 && lyric[curIndex + 1] ? lyric[curIndex + 1].text : ' '}
                      </div>
                    </div>
                  ) : (
                    lyric.map((l, k) => (
                      k === curIndex ? (
                        <div key={k} className="ln on">
                          <span className="kowrap">
                            <span className="kbase">{l.text}</span>
                            <span className="kfill" style={{ width: (kProgress * 100) + '%' }}>{l.text}</span>
                          </span>
                        </div>
                      ) : (
                        <div key={k} className="ln">{l.text}</div>
                      )
                    ))
                  )}
                </>
              ) : (
                <div className="none">{busy ? '取流中…' : (cur ? '这首歌还没有歌词' : '选一首歌开始')}</div>
              )}
            </div>
          </section>
        )}
        </div>
      </div>
      )}

      {mini && (
        <MiniPlayer
          cur={cur}
          lyricText={cur && Array.isArray(lyric) && lyric.length ? curLine : ''}
          playing={playing}
          busy={busy}
          isLive={isLive}
          inLib={!!cur && lib.some((x) => x.id === cur.id)}
          onToggle={toggle}
          onPrev={() => step(-1)}
          onNext={() => step(1)}
          onExpand={() => toggleMini(false)}
          onDesk={() => { toggleMini(false); switchLayout('desk') }}
          onSkin={() => { toggleMini(false); switchLayout('skin') }}
          onClose={() => {
            // 迷你卡的 × 是真退出：Esc 才是还原窗口，两个不要混
            try { (window as any).go?.main?.App?.Quit?.() } catch { /* 忽略 */ }
          }}
          onFav={() => { if (cur) fav(cur) }}
          onQueue={() => { setTab('queue'); toggleMini(false) }}
          theme={theme}
          onTheme={() => pickTheme(NEXT_THEME[theme])}
        />
      )}

      <audio
        ref={audio}
        crossOrigin="anonymous"
        onTimeUpdate={(e) => setPos((e.target as HTMLAudioElement).currentTime * 1000)}
        onDurationChange={(e) => {
          const d = (e.target as HTMLAudioElement).duration
          setDur(isFinite(d) ? d * 1000 : 0)
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={onEnded}
        onError={(e) => {
          const code = Number((e.target as any)?.error?.code) || 0
          const why = code === 1 ? '加载被中断' : code === 2 ? '网络/取流出错' : code === 3 ? '解码失败（格式不支持）' : code === 4 ? '地址不能用（可能是 VIP 曲或已失效）' : '未知错误'
          setErr('这条音频播不了：' + why + '（code ' + code + '）')
          setPlaying(false)
        }}
      />

      {npOpen && (
        <NowPlaying
          cur={cur}
          playing={playing}
          pos={pos}
          dur={dur}
          lyric={lyric}
          curIndex={curIndex}
          busy={busy}
          isLive={isLive}
          volume={volume}
          inLib={!!cur && lib.some((x) => x.id === cur.id)}
          shuffle={shuffle}
          repeat={repeatOne}
          errText={err}
          onClose={() => setNpOpen(false)}
          onToggle={toggle}
          onSeek={(ms) => {
            const a = audio.current
            if (!a) return
            a.currentTime = Math.max(0, ms / 1000)
            setPos(ms)
          }}
          onVolume={setVolumeState}
          onFav={() => { if (cur) fav(cur) }}
          onPrev={() => step(-1)}
          onNext={() => step(1)}
          queue={queue.list}
          queueIdx={queue.idx}
          onPlayAt={playAt}
          onRemove={queueRemove}
          onShuffle={() => setShuffle(!shuffle)}
          onRepeat={() => setRepeatOne(!repeatOne)}
        />
      )}
      {toast && <div className="toast">{toast}</div>}
      {staleTrack && (
        <div className="stale-bar">
          <span className="stale-txt">「{staleTrack.name}」的文件已经不在了，留着它每次点都会报错</span>
          <button className="ghost-btn danger" onClick={dropStaleTrack}>从曲库移除</button>
          <button className="ghost-btn" onClick={() => setStaleTrack(null)}>先留着</button>
        </div>
      )}
      {signInReq && <SignInModal req={signInReq} onClose={() => setSignInReq(null)} />}
      {accOpen && (
        <div className="mask" onClick={() => setAccOpen(false)}>
          <div className="acc-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="acc-h">
              <h4>账号</h4>
              <button className="acc-x" onClick={() => setAccOpen(false)} title="关闭">×</button>
            </div>
            <p className="acc-src">
              {srcLocal ? '当前音源：本地音乐（伪源，不需要登录）' : '当前音源：' + (curPlugin?.name || '未选')}
            </p>

            <div className="acc-list">
              {accounts.length === 0 && <div className="acc-empty">还没有登录任何插件账号</div>}
              {accounts.map((a) => (
                <div className="acc-row" key={a.id}>
                  <span className="acc-ava"><Fi n="user" size={13} /></span>
                  <div className="acc-txt">
                    <b>{a.who}</b>
                    <em>{a.name}</em>
                  </div>
                  <button className="acc-out" onClick={() => signOutOne(a.id)}>退出</button>
                </div>
              ))}
            </div>

            <div className="acc-ops">
              {!srcLocal && !!homePluginId &&
               (!(curPlugin as any)?.actions || (curPlugin as any).actions.includes('signIn')) && (
                <button className="primary-btn" onClick={async () => {
                  try {
                    await mygoSignIn(homePluginId)
                    setToast('登录成功')
                    void refreshAccounts()
                    setAccOpen(false)
                  } catch (e: any) {
                    setErr(String(e?.message || e))
                  }
                }}>扫码登录 {curPlugin?.name || ''}</button>
              )}
              <button className="ghost-btn" onClick={() => { setAccOpen(false); setTab('plugins') }}>去插件页管理</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
