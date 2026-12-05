import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import logoHulu from './assets/images/logo-hulu.png'
import './style.css'
import SettingsPage from './Settings'
import PluginsPage from './Plugins'
import NowPlaying from './NowPlaying'
import MiniPlayer from './MiniPlayer'
import PoolIcon from './PoolIcon'
import {NEXT_THEME, THEME_ICON, THEME_LABEL, type Theme} from './theme'
import {Fi, FN} from './feather'
import SignInModal, {type SignInRequest} from './SignInModal'
import {
  decodePluginTrackId,
  encodePluginTrack,
  pluginLyric,
  pluginMediaSource,
  pluginPlayed,
  pluginSearch,
} from './pluginRuntime'
import {plugT, setPluginLocales, mygoAccount, mygoLikedTracks, mygoProbeRadio, mygoStations, mygoStationTracks, mygoSignIn, mygoSignOut, type MyGoItem, mygoPlaylists, mygoPlaylistTracks} from './mygoRuntime'
import PluginHome from './PluginHome'
import {Equalizer, EQ_FREQS, EQ_PRESETS} from './eq'
import Visualizer from './Visualizer'
import {fmt, recDur, srcName} from './player/format'
import {fadeTo} from './player/fade'
import {loadSession, saveSession} from './player/session'
import {startCoverFill, refillCoverFill} from './player/coverFill'
import {useMediaSession} from './player/mediaSession'
import {mapLimit, withTimeout, isCancelled} from './player/limit'
import {playWithFallback} from './player/playChain'
import {fillCoversDeep, isPoolEnabled, setPoolEnabled, withPoolCover} from './player/coverPool'

// 搜索并发与单插件超时。3 路是折中：再多容易被上游 429，再少装几个音源就得排队。
const SEARCH_CONCURRENCY = 3
const SEARCH_TIMEOUT_MS = 12000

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

// mygo-music 里桌面界面是"加装"的：原生桌面界面原样不动，皮肤和迷你卡各开
// 一个它自己的窗口。这些窗口靠 URL 参数区分自己是谁——windowed=1 表示"我是
// 附带的窗口，× 只关我自己"，mini=1 表示"一打开就是迷你卡"。
const START_PARAMS = (() => {
  try { return new URLSearchParams(window.location.search) } catch { return new URLSearchParams() }
})()
const OWNED_WIN = START_PARAMS.get('windowed') === '1'
const START_MINI = START_PARAMS.get('mini') === '1'

// 附带窗口里迷你卡的拖动交给 mygo 的 --app-region，不再自己算鼠标位移：
// 那样才不会把拖动消息打到别的窗口上去。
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

// 会话恢复（曲目/队列/进度、7 天过期）在 player/session.ts 里，见文件头注释。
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
//（老宿主没这个方法，或桥接静默失败），调用方自己退回本地状态。
// 有了它，双击收窗之后的按钮状态才不会分叉。
async function deskLrcOpen(app: any): Promise<boolean | null> {
  try {
    const v: any = await app?.DeskLrcState?.()
    if (typeof v === 'boolean') return v
    if (Array.isArray(v) && typeof v[0] === 'boolean') return v[0]
    return null
  } catch { return null }
}

// mark 打一个启动计时点到 qqjt-boot.log（后端 LogTiming）。首屏慢的时候
// 靠这几行就知道是插件、收藏库还是本地曲库在吃时间；打点失败绝不影响流程。
const mark = (label: string) => {
  try {
    const t = Math.round(performance.now())
    // 走本地服务 /timing：同源 fetch，不依赖 window.mygo 桥接（桥接对新方法
    // 静默失败过一次，计时点就白打了三个版本）。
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
  const r = await app[fn](...args)
  // 封面池统一兜底：后端回来的一整棵对象树里，凡是 cover 为空的曲目/专辑/歌单
  // 就地补一张内置黑胶封面。放这一处，新增界面不用再记着自己 map 一遍。
  return fillCoversDeep(r) as T
}

// 版本号不在前端写死：唯一来源是后端 settings.go 的 appVersion，
// 由 GetSettings 回填后显示，避免改版本时漏掉一处。
// fmt / recDur / srcName 这类纯函数在 player/format.ts，可脱离 React 单测。

type Tab = 'home' | 'search' | 'library' | 'radio' | 'podcast' | 'local' | 'queue' | 'lyric' | 'plugins' | 'settings'

// ── 侧栏导航：按 mygo-music 的接口逻辑定义 ───────────────────────────────
// mygo-music（github.com/hhym/mygo-music，qianqian/ui_main.go）里侧栏不是写死的：
// builtinPages 表给每个内置页声明「需要源具备的能力 needs」、默认文案 label、
// 默认图标 icon，再用 sidebarItems() 按源的 Navigation 生成列表——源能给
// Title/Icon 就覆盖，缺 need 的页直接跳过。默认顺序 fixed：
//   home(home) → liked(liked) → stations(stations) → shows(shows)
// 我们这台自包含播放器五项能力都由 Go 侧自带，所以 needs 恒成立；文案取
// i18n 口径（Liked Songs=我喜欢的音乐、Saved Albums=收藏的专辑、
// Radio=电台、Podcasts=播客），计数用本地数据算。
type NavPage = 'home' | 'liked' | 'stations' | 'shows'
type NavDef = { page: NavPage; label: string; icon: string; need?: NavPage }

const MYGO_NAV: NavDef[] = [
  { page: 'home', label: '首页', icon: 'home' },
  { page: 'liked', label: '我喜欢的音乐', icon: 'heart' },
  { page: 'stations', label: '电台', icon: 'radio', need: 'stations' },
  { page: 'shows', label: '播客', icon: 'book-open', need: 'shows' },
]

// 插件自己的 Navigation（mirror mygo 的 music.NavItem）：
//   {builtin:"", title:"每日推荐", icon:"zap", page:"daily"} → 自定义页，走插件的 browse(page)
type NavItem = { builtin?: string; title?: string; icon?: string; page?: string }

function parseNav(raw: any): NavItem[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as NavItem[]) : []
  } catch { return [] }
}

export default function App() {
  // 主题：记住用户选择；没存过就用浅色（默认），循环是 浅 → 护眼绿 → 橘黄 → 深青 → 深色 → 霓虹紫。
  // localStorage 在某些 WebView2 环境里会抛异常，全部包起来，绝不能因此白屏。
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const saved = localStorage.getItem('hulu-theme')
      if (saved === 'dark' || saved === 'light' || saved === 'amber' || saved === 'teal' || saved === 'green' || saved === 'neon') return saved
    } catch { /* 忽略 */ }
    return 'light'
  })
  // 首屏先按「本地音乐」画出来：默认启动页就是它，这样开机不会先闪一下别的页
  // 再跳过来。反过来的顺序由 GetSettings 里 defaultTab 的赋值兜住。
  const [tab, setTab] = useState<Tab>('local')
  // 首页页码：mygo 的 browse({page})，自定义导航项与卡片「更多」都走它
  const [homePage, setHomePage] = useState<string>(() => {
    try { return localStorage.getItem('qqjt-home-page') || '' } catch { return '' }
  })
  // 插件自己的电台页（browse 里的 stations/radio…），空 = 插件没有电台，
  // 侧栏那一项就整项不显示，也不再塞系统内置台
  // 插件自己的歌单（playlists 导出），只读展示在库页
  const [plgPls, setPlgPls] = useState<{id: string; name: string; count: number; mine: boolean; fixed: boolean; cover: string; description: string}[]>([])
  const [plgOpen, setPlgOpen] = useState<{id: string; name: string} | null>(null)
  // 插件歌单 / 插件「我喜欢的音乐」拉回来的曲目。单独存，不能覆盖 lib ——
  // lib 是本地收藏库，以前一覆盖就再也回不来了。
  const [plgTracks, setPlgTracks] = useState<Track[]>([])
  // 插件歌单自己的简介（上游详情页标题下面那行说明）
  const [plgDesc, setPlgDesc] = useState('')
  // 详情页「⋯」更多操作面板（重命名/批量/选择/排序都收在这里）
  const [dplMore, setDplMore] = useState(false)
  // 插件直接导出的电台（stations()/stationNext()，酷狗 Lite 就是这套）
  const [plgStations, setPlgStations] = useState<{ id: string; name: string; desc: string }[]>([])
  const [rcSid, setRcSid] = useState('')       // 正在收听的那个台
  const [rcName, setRcName] = useState('')
  const [rcCount, setRcCount] = useState(0)    // 已经排进待播的电台曲目数
  // 侧栏「精选歌单」分组：箭头收起/展开，记住上次状态
  const [plGrpOpen, setPlGrpOpen] = useState(() => {
    try { return localStorage.getItem('qqjt-plgrp-open2') === '1' } catch { return false }
  })
  // 库页现在装的是不是「我喜欢的音乐」。lib 是公共容器，谁都能往里灌，
  // 只有这个标记能区分来源，否则侧栏那一项永远分不清该不该亮
  const [libLiked, setLibLiked] = useState(false)
  const [radioPg, setRadioPg] = useState<string>(() => {
    try { return localStorage.getItem('qqjt-radio-page') || '' } catch { return '' }
  })

  // 桌面歌词（独立小窗，Go 侧建窗）+ 主窗口置顶
  const [deskLrc, setDeskLrc] = useState(false)
  // 电台录制（ADTS 帧直接 append 到 .aac，见 Go 侧 rec.go）
  const [recInfo, setRecInfo] = useState<{recording?: boolean; seconds?: number; file?: string; error?: string}>({})
  const [ontop, setOntop] = useState(false)
  const [q, setQ] = useState('千千阙歌')
  // 桌面版左侧歌单：按专辑把收藏分组，点一下只看这张
  const [libAlbum, setLibAlbum] = useState('')
  // 自建歌单
  const [pls, setPls] = useState<Playlist[]>(loadPlaylists)
  // 关闭前 sendBeacon 要读「最新」的歌单，state 在事件回调里是闭包旧值
  const plsRef = useRef<Playlist[]>(pls)
  useEffect(() => { plsRef.current = pls }, [pls])
  const [plSel, setPlSel] = useState('')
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
  const [plMenu, setPlMenu] = useState<{t: Track; x: number; y: number} | null>(null)
  // 行右键菜单：播放 / 加入待播 / 加入歌单 / 找歌词 / 喜欢，一处全给
  const [rowMenu, setRowMenu] = useState<{t: Track; x: number; y: number} | null>(null)
  useEffect(() => {
    if (!rowMenu) return
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setRowMenu(null) }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [rowMenu])
  // 歌单右键菜单（重命名 / 删除）；删除是二次点击确认，不弹系统对话框
  const [plCtx, setPlCtx] = useState<{p: Playlist; x: number; y: number} | null>(null)
  const [plDelAsk, setPlDelAsk] = useState<string | null>(null)
  useEffect(() => {
    if (!plCtx) return
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setPlCtx(null); setPlDelAsk(null) } }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [plCtx])
  // 歌单批量：选择模式、已勾选的 id、批量「加入歌单」浮层、移出的二次确认
  const [selMode, setSelMode] = useState(false)
  const [selIds, setSelIds] = useState<string[]>([])
  const [bulkPl, setBulkPl] = useState<{x: number; y: number} | null>(null)
  const [bulkDel, setBulkDel] = useState(false)
  // 歌单重命名：正在改名的歌单 id + 输入框里的临时名字
  const [plRename, setPlRename] = useState<{id: string, name: string} | null>(null)
  const [loading, setLoading] = useState(false)
  // 当前这次聚合搜索的取消手柄：新搜索开始前 abort 掉旧的（见 doSearch）
  const searchCtl = useRef<AbortController | null>(null)
  // 正在跑的那次搜索的关键词，用来区分「重复搜同一个词」和「换词重搜」
  const searchKw = useRef('')
  // 关页面/切走时把还在等的那次搜索收掉，别让它在后台挂着占并发
  useEffect(() => () => searchCtl.current?.abort(), [])
  const [err, setErrState] = useState('')
  // 搜索失败若是因为没登录，这里放插件信息，界面上给一个扫码入口
  const [needLogin, setNeedLogin] = useState<{id: string; name: string}[]>([])
  const setErr = (v: any) => setErrState(v == null ? '' : typeof v === 'string' ? v : String(v))
  const [list, setList] = useState<Track[]>([])
  const [meta, setMeta] = useState('')

  const [settings, setSettings] = useState<any>(null)
  // 顶栏那个 ◎ 按钮的开关状态：空封面要不要用内置黑胶兜底
  const [poolOn, setPoolOn] = useState<boolean>(() => isPoolEnabled())
  // 插件扫码登录：把 host.signInPrompt 的内容显示成二维码
  const [signInReq, setSignInReq] = useState<SignInRequest | null>(null)
  const [plugins, setPlugins] = useState<any[]>([])
  // 当前音源：主面板首页跟着它走，侧栏品牌位就是它的翻页切换器
  // 音源固定从「本地音乐」起：不再读上次停在哪（见 mount 里那段说明）
  const [homePid, setHomePid] = useState<string>('local')
  const [plMenuOpen, setPlMenuOpen] = useState(false)
  useEffect(() => {
    if (!plMenuOpen) return
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setPlMenuOpen(false) }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [plMenuOpen])
  const enabledPl: any[] = plugins.filter((p: any) => p.id)
  // 本地文件当成一个伪音源（对齐上游 internal/local）：音源下拉里能选它，
  // 选中后整个侧栏换成本地那套导航，选回插件再换回来
  const srcLocal = homePid === 'local'
  const LOCAL_PLUGIN: any = {id: 'local', name: '本地音乐', navigation: '[]'}
  const plIdx = Math.max(0, enabledPl.findIndex((p: any) => p.id === homePid))
  const curPlugin = srcLocal ? LOCAL_PLUGIN : enabledPl[plIdx]
  // 无边框窗口自绘的最大化：交给 Go 的 ToggleMax 算工作区，它返回切换后的状态
  function toggleMaxApp() {
    const w: any = window
    const fn = w.go?.main?.App?.ToggleMax
    if (typeof fn !== 'function') return
    try {
      Promise.resolve(fn()).then((v: any) => setMaxedApp(!!v)).catch(() => { /* 忽略 */ })
    } catch { /* 忽略 */ }
  }

  function pickPlugin(id: string) {
    setHomePid(id)
    try { localStorage.setItem('qqqt-home-plugin', id) } catch { /* 忽略 */ }
    setPlMenuOpen(false)
    setErr('')
    if (id === 'local') {
      // 切到本地伪源：直接落本地页，侧栏随后换成本地导航
      setTab('local')
      setLocalSub('songs')
      setLocalFilter(null)
      return
    }
    setTab('home')
  }
  const [lib, setLib] = useState<Track[]>([])

  // 电台
  const [stations, setStations] = useState<Station[]>([])

  // 听书
  const [podQ, setPodQ] = useState('有声书')
  const [shows, setShows] = useState<Show[]>([])
  const [curShow, setCurShow] = useState<Show | null>(null)
  const [podLoading, setPodLoading] = useState(false)

  // 播放器
  const [cur, setCur] = useState<Track | null>(null)
  const [playing, setPlaying] = useState(false)
  const [pos, setPos] = useState(0)
  const [dur, setDur] = useState(0)
  const [lyric, setLyric] = useState<LyricLine[]>([])
  const [busy, setBusy] = useState(false)
  const audio = useRef<HTMLAudioElement | null>(null)
  // 恢复出来的进度（ms）：界面上先显示，真正 seek 等用户点播放时再做
  const [resumePos, setResumePos] = useState(0)
  const posLive = useRef(0)

  // 二级播放界面
  const [npOpen, setNpOpen] = useState(false)
  const [mini, setMini] = useState(START_MINI)
  // 窗口最大化状态：按钮图标要在「最大化 / 还原」之间换，所以得记着
  const [maxedApp, setMaxedApp] = useState(false)
  // 按钮点下去之后由后端推状态回来（qqjt-max），别在前端猜窗口到底有没有最大化：
  // 无边框窗口的状态只有窗口自己知道。页面晚于窗口加载时补问一次。
  useEffect(() => {
    const apply = (e: any) => {
      const on = !!e?.detail
      setMaxedApp(on)
      document.body.classList.toggle('qq-max', on)
    }
    window.addEventListener('qqjt-max', apply as any)
    if (MYGO_HOST) {
      try {
        const fn = (window as any).go?.main?.App?.WinMaximized
        if (typeof fn === 'function') {
          Promise.resolve(fn()).then((v: any) => apply({detail: !!v})).catch(() => { /* 忽略 */ })
        }
      } catch { /* 忽略 */ }
    }
    return () => window.removeEventListener('qqjt-max', apply as any)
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
  // 默认按窗口宽度的 55% 给左列（上限 620），窗口小的时候不会只剩一条缝；
  // 剩下的宽度留给右列歌词秀，两列都还能看。
  const [mainW, setMainW] = useState(() => {
    const def = Math.round(Math.min(620, Math.max(380, (window.innerWidth || 1200) * 0.55)))
    try {
      const v = Number(localStorage.getItem('qqjt-main-w'))
      return Number.isFinite(v) && v >= 160 ? Math.max(380, v) : def
    } catch { return def }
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
  // 左列不能窄过 380，也不能把右列挤到 420 以下——窗口拉小时自动收回可用区间，
  // 否则就会出现「左列 230 宽、播放列表全挤在一起」那种坏图。
  useEffect(() => {
    const fix = () => {
      if (window.innerWidth < 860) return
      const cap = Math.max(380, window.innerWidth - 427)
      const w = Math.min(cap, Math.max(380, mainWRef.v))
      if (w !== mainWRef.v) { mainWRef.v = w; setMainW(w) }
    }
    fix()
    window.addEventListener('resize', fix)
    return () => window.removeEventListener('resize', fix)
  }, [])

  const [lyrMax, setLyrMax] = useState(false)
  // 歌词字号倍数：1 = 100%。标题栏 A−/A+、Ctrl+滚轮改它，值写进 localStorage，
  // 下次进来还是自己习惯的号。范围 60%~250%，小到 60 还能看清，大到 250 一屏就一两行。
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
  // 整块隐藏歌词秀（连单列小歌词面板一起收掉，主窗口标题栏留一枚按钮可再打开）
  const [lyrHidden, setLyrHidden] = useState(() => {
    try { return localStorage.getItem('qqjt-lyr-hidden') === '1' } catch { return false }
  })
  // 关歌词秀时把窗口收成 320 一列（参考的紧凑皮肤就是这么干的），重开时恢复到之前的宽度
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
  // ── 桌面歌词 / 置顶 ──────────────────────────────────────────────────
  // 开关交给 Go 侧建/关窗口（DeskLrc），字由这里推过去：解析只在前端做一份。
  async function toggleDeskLrc() {
    const app = G()
    if (!app?.DeskLrc) { setErr('这个版本没有桌面歌词'); return }
    try {
      // 以 Go 侧真实窗口状态为准。双击 / 关闭键收窗走的是 HTTP（/desklrc/off），
      // 不经过这里，deskLrc 这个 state 会停在 true —— 表现为得点两次才重新开窗。
      const truth = await deskLrcOpen(app)
      const open = truth === null ? deskLrc : truth
      const r: any = await app.DeskLrc(!open)
      const v = Array.isArray(r) ? r[0] : r
      setDeskLrc(!!v)
      try { localStorage.setItem('qqjt-desklrc', v ? '1' : '0') } catch { /* 忽略 */ }
    } catch (e: any) { setErr(String(e?.message || e)) }
  }
  async function toggleOntop() {
    const app = G()
    if (!app?.SetAlwaysOnTop) { setErr('这个版本没有置顶接口'); return }
    try {
      const r: any = await app.SetAlwaysOnTop(!ontop)
      const v = Array.isArray(r) ? r[0] : r
      setOntop(!!v)
    } catch (e: any) { setErr(String(e?.message || e)) }
  }
  // 录制当前电台：ADTS 帧直接 append 到 .aac，边录边播
  async function toggleRec() {
    try {
      if (recInfo.recording) {
        const r = await call<any>('StopRecording')
        setRecInfo(r && typeof r === 'object' ? r : {recording: false})
      } else {
        if (!cur || cur.source !== 'radio') { setErr('先播一个电台，再开始录制'); return }
        const r = await call<any>('StartRecording', cur.name)
        setRecInfo(r && typeof r === 'object' ? r : {recording: true})
      }
    } catch (e: any) { setErr(String(e?.message || e)) }
  }
  // 打开「录音」目录：录完找不到文件的人多半是不知道放哪
  async function openRecDir() {
    try {
      const r: any = await call<any>('OpenRecordingDir')
      if (r) setErr(String(r))
    } catch (e: any) { setErr(String(e?.message || e)) }
  }
  // 录制计时：只在录制时轮询，别一直打后端
  useEffect(() => {
    if (!recInfo.recording) return
    const t = setInterval(() => {
      call<any>('RecordingInfo').then((r) => setRecInfo(r && typeof r === 'object' ? r : {recording: false})).catch(() => {})
    }, 1000)
    return () => clearInterval(t)
  }, [recInfo.recording])

  // 插件页里改了「当前音源」就立刻同步过来（Plugins 那边会发 hulu-source-changed）
  useEffect(() => {
    const on = (e: any) => {
      const id = String((e && e.detail) || '')
      if (id) setHomePid(id)
    }
    window.addEventListener('hulu-source-changed', on)
    return () => window.removeEventListener('hulu-source-changed', on)
  }, [])

  // 启动时把上次开着的桌面歌词恢复出来（窗口是 Go 建的，刷新时要重建）
  useEffect(() => {
    let gone = false
    const app = G()
    if (!app?.DeskLrc) return
    // 主窗重新拿到焦点时对一次状态：歌词窗那边双击收掉后，这里的按钮
    // 不会收到任何通知，点回主窗正好顺手校准。
    const sync = async () => {
      const st = await deskLrcOpen(app)
      if (!gone && st !== null) setDeskLrc(st)
    }
    try {
      // 后端窗口可能还开着（页面刷新不会销毁它），先问一句，开着就直接认
      deskLrcOpen(app).then((st) => {
        if (gone) return
        if (st === true) { setDeskLrc(true); return }
        if (st === null && localStorage.getItem('qqjt-desklrc') !== '1') return
        app.DeskLrc(true).then((r: any) => {
          if (gone) return
          const v = Array.isArray(r) ? r[0] : r
          setDeskLrc(!!v)
        }).catch(() => {})
      }).catch(() => {})
      window.addEventListener('focus', sync)
      if (app.SetAlwaysOnTop) setOntop(!!app.IsAlwaysOnTop?.())
    } catch { /* 忽略 */ }
    return () => {
      gone = true
      window.removeEventListener('focus', sync)
    }
  }, [])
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
  type Skin = 'winamp' | 'tt' | 'light' | 'glass' | 'hifi' | 'steel' | 'green' | 'neon'
  const SKIN_ORDER: Skin[] = ['winamp', 'tt', 'light', 'glass', 'hifi', 'steel', 'green', 'neon']
  const [skinTheme, setSkinTheme] = useState<Skin>(() => {
    const v = localStorage.getItem('qqjt-skin')
    return SKIN_ORDER.includes(v as Skin) ? (v as Skin) : 'glass'
  })
  // 皮肤只给「皮肤界面」定外观，主题给「桌面 + 迷你」定配色。两套本来是平行维度，
  // 各切各的就会出现「桌面橘黄 + 皮肤深紫」这种不搭的组合，所以做成联动：
  // 切皮肤把主题拉到最搭的那档，切主题把皮肤换成对应款式，三个界面始终是一套。
  const SKIN_THEME: Record<Skin, Theme> = {winamp: 'dark', tt: 'amber', light: 'light', glass: 'light', hifi: 'dark', steel: 'light', green: 'green', neon: 'neon'}
  const THEME_SKIN: Record<Theme, Skin> = {dark: 'winamp', amber: 'tt', light: 'light', teal: 'hifi', green: 'green', neon: 'neon'}
  const applySkin = (s: Skin) => {
    setSkinTheme(s)
    try { localStorage.setItem('qqjt-skin', s) } catch { /* 忽略 */ }
  }
  // togglePool 切换「空封面用内置黑胶」。三处同步：内存开关（下次渲染就生效）、
  // localStorage（下次启动的快读副本）、settings.json（跨 exe 名的真源），
  // 再派发 hulu-pool-changed：App 自己会重拉列表、PluginHome 会重画首页、
  // coverFill 会把已经贴上去的图收回去。和设置页那个开关走同一条路。
  const togglePool = () => {
    const v = !poolOn
    setPoolOn(v)
    setPoolEnabled(v)
    try { localStorage.setItem('hulu-pool', v ? '1' : '0') } catch { /* 忽略 */ }
    if (settings) {
      const next = {...settings, poolCovers: v}
      setSettings(next)
      void call<any>('SaveSettings', next).catch(() => {})
    }
    try { window.dispatchEvent(new CustomEvent('hulu-pool-changed', {detail: v})) } catch { /* 忽略 */ }
  }

  const pickTheme = (t: Theme) => {
    setTheme(t)
    applySkin(THEME_SKIN[t])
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
  }
  const SKIN_MARK: Record<Skin, string> = {winamp: '◆', tt: '●', light: '○', glass: '◉', hifi: '◈', steel: '▣', green: '✿', neon: '✦'}
  const skinName = SKIN_NAME[skinTheme]
  const [repeatOne, setRepeatOne] = useState(false)
  // 播放队列（上一首 / 下一首）
  // 播放队列（上一首 / 下一首 / 播放列表页都用它）
  const [queue, setQueue] = useState<{list: Track[]; idx: number}>({list: [], idx: 0})

  // 本地乐库
  const [localTracks, setLocalTracks] = useState<Track[]>([])
  const [localDirs, setLocalDirs] = useState<string[]>([])
  const [localBusy, setLocalBusy] = useState(false)
  const [localInfo, setLocalInfo] = useState('')
  // 本地音乐跟上游的本地源一样分「歌曲 / 专辑 / 艺人」三档看（mygo-music 的
  // local.Info().Navigation 就是 Songs/Albums/Artists 三个 browse 页）
  const [localSub, setLocalSub] = useState<'songs' | 'albums' | 'artists' | 'liked'>('songs')
  const [localFilter, setLocalFilter] = useState<{k: 'album' | 'artist'; v: string} | null>(null)

  // 轻提示（登出成功之类）
  const [toast, setToast] = useState('')
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 1800)
    return () => clearTimeout(t)
  }, [toast])
  // 定位文件时发现「文件已经不在了」：toast 一闪而过没用，留一条可操作的小条，
  // 让用户当场决定是把它从曲库摘掉还是先留着（beta145）。
  const [staleTrack, setStaleTrack] = useState<Track | null>(null)

  // 已登录的插件账号：搜一次列出所有，界面上给个登出入口
  // 账号弹层里每一行既可以登出，也可以直接扫码登录：点「登录」就走插件自己的
  // signIn，二维码照样弹在宿主中间（mygo-signin-prompt → SignInModal），
  // 不用再跳去插件页找那个插件的账号卡片。
  const [accounts, setAccounts] = useState<{id: string; name: string; who: string; signed: boolean; canSignIn: boolean}[]>([])
  const [acctPop, setAcctPop] = useState(false)
  const [acctBusy, setAcctBusy] = useState('')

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
    const list: {id: string; name: string; who: string; signed: boolean; canSignIn: boolean}[] = []
    for (const p of plugins) {
      // manifest 里没写 signIn 就先不加载模块（40 个插件逐个编译太贵），
      // 只有真的已经登录、或者声明了 signIn 的才进列表
      const declared = Array.isArray(p.actions) && p.actions.includes('signIn')
      let acc: any = null
      try {
        acc = await mygoAccount(p.id)
      } catch { /* 没登录就是 null */ }
      if (!declared && !acc) continue
      list.push({
        id: p.id,
        name: p.name || p.id,
        who: acc ? String(acc.name || acc.nickname || acc.id || '已登录') : '未登录',
        signed: !!acc,
        canSignIn: declared,
      })
    }
    setAccounts(list)
  }, [plugins])

  useEffect(() => {
    void refreshAccounts()
  }, [refreshAccounts])

  // 拖 zip 进窗口就装：WebView2 里拖进来的 File 没有磁盘路径（后端 OnFileDrop
  // 拿不到），所以统一读成 base64 交给后端解包，和「选 zip」按钮同一条路。
  // 只在 types 里有 Files 时才接管，播放列表的内部拖拽不受影响。
  useEffect(() => {
    const hasFiles = (e: DragEvent) => {
      const t = e.dataTransfer?.types
      return !!t && Array.prototype.indexOf.call(t, 'Files') >= 0
    }
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    }
    const drop = async (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      const zips = Array.from(e.dataTransfer?.files || []).filter((f) => /\.zip$/i.test(f.name))
      if (zips.length === 0) { setToast('只认 .zip 插件包（MyGo 插件要打成含 plugin.json 的压缩包）'); return }
      let ok = 0
      let lastErr = ''
      for (const f of zips) {
        try {
          const dataUrl = await new Promise<string>((res, rej) => {
            const rd = new FileReader()
            rd.onload = () => res(String(rd.result || ''))
            rd.onerror = () => rej(rd.error)
            rd.readAsDataURL(f)
          })
          const r: any = await call<any>('InstallPluginZipData', dataUrl)
          if (r?.err) lastErr = String(r.err)
          else ok++
        } catch (err: any) {
          lastErr = String(err?.message || err)
        }
      }
      if (ok > 0) {
        setToast(ok > 1 ? '已装 ' + ok + ' 个插件' : '插件已安装')
        window.dispatchEvent(new Event('hulu-plugin-installed'))
      } else if (lastErr) {
        setErr('装插件失败：' + lastErr)
      }
    }
    window.addEventListener('dragover', over, true)
    window.addEventListener('drop', drop, true)
    return () => {
      window.removeEventListener('dragover', over, true)
      window.removeEventListener('drop', drop, true)
    }
  }, [])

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

  // 在这个弹层里直接扫码登录：先收起弹层，二维码窗由 SignInModal 接管
  async function signInOne(id: string) {
    if (acctBusy) return
    setAcctBusy(id); setAcctPop(false); setErr('')
    try {
      await mygoSignIn(id)
      setToast('已登录')
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally {
      setAcctBusy('')
      void refreshAccounts()
    }
  }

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
    // 首屏先出界面：插件列表、收藏库、电台只影响侧栏计数，不该挡第一帧。
    // 等浏览器空闲再补，顺带把这三次后端往返从启动关键路径上挪走。
    const idle = (fn: () => void) => {
      const w = window as any
      if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(fn, {timeout: 800})
      else setTimeout(fn, 150)
    }
    mark('mount')
    // 每次开机都落回「本地音乐」：音源选择不再跨启动记忆。
    // 以前 qqqt-home-plugin 会把上次用的插件音源带回来，关在 24bit 上再开就还是它，
    // 用户 2026-12-05 要求改成一律回本地。tab 仍按设置页的「启动页」（默认就是 local）。
    try {
      if (localStorage.getItem('qqqt-home-plugin') !== 'local') localStorage.setItem('qqqt-home-plugin', 'local')
    } catch { /* 忽略 */ }
    setHomePid('local')
    // 给 Go 侧一个便宜的「React 已经挂上」信号：以前那边轮询读
    // document.body.innerHTML.length，900KB 的 DOM 序列化一次要几百毫秒到秒级，
    // 这就是「页面已就绪 2.2～5s」里多出来的那段。读完这个布尔值几乎零成本。
    try { (window as any).__qqjtReady = 1 } catch { /* 忽略 */ }
    idle(() => {
      refreshPlugins()
      mark('library start')
      call<Track[]>('Library')
        .then((l) => { setLib(toArr<Track>(l)); mark('library') })
        .catch(() => {})
      call<Station[]>('Stations').then((s) => setStations(toArr<Station>(s))).catch(() => {})
    })
    // 设置页保存的偏好：启动页、音量、主题
    call<any>('GetSettings')
      .then((st: any) => {
        if (!st || typeof st !== 'object') return
        setSettings(st)
        // 封面池开关：localStorage 是快读副本，settings.json 是跨 exe 名的真源
        const pool = st.poolCovers !== false
        setPoolEnabled(pool)
        setPoolOn(pool) // 顶栏 ◎ 也跟着真源走，别和设置页显示两套
        // localStorage 只是快读副本：以前它和 settings.json 会分叉，表现成
        // 「设置页看着开着、界面还是灰框」。每次读到真源就把它写回去。
        try { localStorage.setItem('hulu-pool', st.poolCovers === false ? '0' : '1') } catch { /* 忽略 */ }
        refillCoverFill()
        mark('settings')
        if (st.defaultTab && ['search', 'library', 'radio', 'podcast', 'local', 'plugins', 'settings'].includes(st.defaultTab)) {
          setTab(st.defaultTab as Tab)
        }
        if (typeof st.volume === 'number') {
          setVolumeState(st.volume)
          if (audio.current) audio.current.volume = st.volume
        }
        // 主题以 localStorage 为准：点一下主题按钮只会写这里，settings.json 里存的还是上次保存的旧值。
        // 如果这里无条件把 st.theme 应用回去，用户换过主题后每次启动就会被旧值覆盖，所以只在没存过时兜底。
        let savedTheme = ''
        try { savedTheme = localStorage.getItem('hulu-theme') || '' } catch { /* 忽略 */ }
        if (!savedTheme && (st.theme === 'dark' || st.theme === 'light' || st.theme === 'amber' || st.theme === 'teal' || st.theme === 'green' || st.theme === 'neon')) setTheme(st.theme as Theme)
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
      list.forEach((p: any) => setPluginLocales(p?.id, p?.locale))
      setPlugins(list.filter((p: any) => p.enabled))
    } catch { /* 插件系统没起来时保持原样 */ }
  }, [])

  // 音源全部来自插件：并发打所有启用插件，合并结果
  async function activePlugins(): Promise<any[]> {
    try {
      const raw: any = await call<any>('Plugins')
      const on = asPluginList(raw).filter((p: any) => p.enabled)
      on.forEach((p: any) => setPluginLocales(p?.id, p?.locale))
      setPlugins(on)
      return on
    } catch {
      return plugins.filter((p: any) => p.enabled)
    }
  }

  // 本地音源下的搜索：不碰任何插件，直接在扫描出来的本地曲库里按
  // 标题 / 艺人 / 专辑 模糊匹配（空格分词，全部命中才算）。
  function doLocalSearch() {
    const kw = q.trim()
    setTab('search'); setErr(''); setNeedLogin([]); setLoading(false)
    if (!localTracks.length) {
      setList([]); setMeta('')
      setErr('本地曲库还是空的。先切到「本地音乐」选一个音乐文件夹，扫出来的歌就能在这里搜。')
      return
    }
    const words = kw.toLowerCase().split(/\s+/).filter(Boolean)
    const hit = localTracks.filter((t) => {
      const hay = [t.name, t.artist, t.album].join(' ').toLowerCase()
      return words.every((w) => hay.indexOf(w) >= 0)
    })
    setList(hit)
    setMeta(hit.length
      ? `本地搜索「${kw}」· ${hit.length} 首 / 曲库共 ${localTracks.length} 首`
      : `本地曲库里没有「${kw}」· 曲库共 ${localTracks.length} 首`)
  }

  async function doSearch() {
    const kw = q.trim()
    if (!kw) return
    if (srcLocal) { doLocalSearch(); return }
    // 同一个词、已经有一路在跑：不重复打上游，也不把刚开的那次掐掉。
    if (loading && searchKw.current === kw) return
    // 换了词（或者想重搜）：先把上一次掐掉，正在等的那几路立刻让出并发槽。
    searchCtl.current?.abort()
    const ctl = new AbortController()
    searchCtl.current = ctl
    searchKw.current = kw
    setLoading(true); setErr(''); setMeta(''); setList([]); setNeedLogin([])
    const t0 = Date.now()
    try {
      const act = await activePlugins()
      if (ctl.signal.aborted) return
      setTab('search')
      if (!act.length) {
        setErr('还没有音源插件。去左侧「插件」页装一个 MyGo 插件，装好后回来搜索。')
        return
      }
      // 并发压到 3 路、单插件 12 秒超时：装十个音源时不再十路同时打出去被上游
      // 限流；某个插件卡住也只影响它自己那一行错误，不会拖住整次搜索。
      const rs = await mapLimit(act, SEARCH_CONCURRENCY, async (p: any) => {
        try {
          const items = await withTimeout(pluginSearch(p.id, kw, 1), SEARCH_TIMEOUT_MS, p.name, ctl.signal)
          return { id: p.id, name: p.name, items, err: '' }
        } catch (e: any) {
          if (isCancelled(e) || ctl.signal.aborted) return { id: p.id, name: p.name, items: [], err: '' }
          return { id: p.id, name: p.name, items: [], err: String(e?.message || e) }
        }
      }, ctl.signal)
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
      // 被掐掉的那次不留半截结果：用户已经换词了，把旧结果摆上去比空着更糟
      if (ctl.signal.aborted) return
      setList(flat)
      setMeta(flat.length + ' 首 · ' + (Date.now() - t0) + ' ms')
      setNeedLogin(logins)
      if (errs.length) setErr(errs.join(' / '))
      if (!flat.length && !errs.length) setMeta('插件没搜到结果')
    } catch (e: any) {
      if (isCancelled(e) || ctl.signal.aborted) return
      setErr(String(e?.message || e))
    } finally {
      // 只有最新的那次收尾才放开 loading，否则旧搜索的 finally 会把新搜索
      // 的转圈灯关掉。
      if (searchCtl.current === ctl) setLoading(false)
    }
  }



  async function doPodSearch() {
    if (!podQ.trim() || podLoading) return
    setPodLoading(true); setErr(''); setCurShow(null); setList([])
    try {
      const {data: res, err: e} = await callResult<Show[]>('PodcastSearch', podQ)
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

  // 音量渐变与系统媒体会话都搬进 player/ 了：
  //   fade.ts          —— 单元素渐变，计时器按元素存，不再全局共用
  //   mediaSession.ts  —— 任务栏/SMTC 元数据与播放、上下首、快进快退
  // play() 仍留在这里：它要读 tab/lib/localTracks/list/busy 并写 8 个 UI 状态，
  // 硬搬出去只会变成一个传参 18 个字段的 hook，等播放链路能回归测试再动。
  // 本地曲目没有在线歌词来源：靠歌词插件（LRCLib 等）在后台把同名 .lrc 写到
  // 歌旁边。①先把当前这首排到桥索引最前 ②通知启用插件「又放了一首」
  // ③隔几秒重读一次同名 .lrc，读到就上屏。seq 用来丢弃切歌后的迟到结果。
  const lyricSeq = useRef(0)
  // 手动补词：直连 LRCLib，命中就写同名 .lrc；正在放这首的话顺手重读一遍歌词
  async function grabLyric(t: Track) {
    if (t.source !== 'local') { setToast('只有本地曲目能这样补歌词'); return }
    setToast('正在找歌词…')
    try {
      // 这个绑定只回一句话（成功/失败都是字符串），别走 callResult 的拆包逻辑
      const r = await call<string>('FetchLocalLyric', t.id)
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

  // 定位文件：让资源管理器打开目录并选中这首（Go 侧 explorer /select）
  async function revealTrack(t: Track) {
    if (t.source !== 'local') { setToast('只有本地曲目能定位文件'); return }
    try {
      const r = await call<string>('RevealTrack', t.id)
      const msg = typeof r === 'string' ? r : String(r ?? '')
      if (!msg) { setStaleTrack(null); return }
      // 文件没了这条最常遇到：变成可操作的小条，别只闪 1.8 秒
      if (msg.indexOf('文件不在了') >= 0) { setStaleTrack(t); setToast(''); return }
      setToast(msg)
    } catch (e: any) {
      setToast('定位失败：' + String(e?.message || e))
    }
  }

  // 从曲库移除：本地列表 + 选中集 + 后端索引三处一起摘掉，重开程序也不会回来
  async function dropStaleTrack() {
    const t = staleTrack
    setStaleTrack(null)
    if (!t) return
    const nextTracks = localTracks.filter((x) => x !== null && x.id !== t.id)
    setLocalTracks(nextTracks)
    // 曲库被移空时，顶部的「本地曲库 N 首」是扫描时算好的字符串，会停在旧值，
    // 必须一起清掉，否则空列表会显示「本地曲库 1 首。没识别到音频文件？」这种自相矛盾的话。
    if (!nextTracks.length) setLocalInfo('')
    setSelIds((a) => a.filter((x) => x !== t.id))
    try { await call('DropLocalTrack', t.id) } catch { /* 后端没摘掉也只是下次重扫时会自然消失 */ }
    setToast('已从曲库移除 · ' + t.name)
  }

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

  async function play(t: Track, inQueue = false) {
    if (busy) return
    setBusy(true); setErr('')
    // 记录播放队列，供上一首 / 下一首使用
    if (!inQueue) {
      const srcList = tab === 'library' ? lib : tab === 'local' ? localTracks : list
      const qi = srcList.findIndex((x) => x.id === t.id)
      setQueue(qi >= 0 ? {list: srcList, idx: qi} : {list: [t], idx: 0})
    }
    try {
      let url = ''
      let srcAny: any = null
      if (t.source === 'plugin') {
        const ref = decodePluginTrackId(t.id)
        if (!ref) throw new Error('插件曲目信息损坏，重新搜一次')
        const src = await pluginMediaSource(ref.pluginId, ref.item)
        srcAny = src
        const proxied: any = await call<any>('PluginPlayURL', src.url, src.referer || '', src.cookie || '')
        url = typeof proxied === 'string' && /^(http|blob|data):/.test(proxied) ? proxied : ''
        if (!url) throw new Error(typeof proxied === 'string' && proxied.trim() ? proxied : '插件取流失败')
      } else {
        const raw: any = await call<any>('StreamURL', t.id)
        url = typeof raw === 'string' && /^(http|blob|data):/.test(raw) ? raw : ''
        if (!url) { setErr(typeof raw === 'string' && raw.trim() ? raw : '拿不到播放地址'); return }
      }
      setCur(withPoolCover(t)); setLyric([]); setPos(0); setDur(0)
      const a = audio.current!
      // 起播先静音，播起来再淡到当前音量：切歌时不会突然一声爆出来
      try { a.volume = 0 } catch { /* 忽略 */ }
      // 直连 → 原地重试一次 → 转码兜底，整条失败链路搬进了 player/playChain.ts
      // （那里能用假 audio 跑全部分支）。这里只把「怎么取流、失败怎么说」注入进去。
      await playWithFallback(url, {
        audio: a,
        isStillCurrent: () => audio.current === a,
        transcode: async (u) => String((await call('TranscodeURL', u, srcAny?.referer || '', srcAny?.cookie || '', srcAny?.ua || '')) || ''),
        transcodeError: async (u) => String((await call<string>('TranscodeError', u).catch(() => '')) || ''),
        onTranscoding: () => setToast('这个格式浏览器不认，正在用内置 ffmpeg 现转码…'),
      })
      fadeTo(a, volume, 180)
      setPlaying(true)
      if (t.source === 'ne' || t.source === 'qq' || t.source === 'local') {
        callResult<LyricLine[]>('Lyric', t.id)
          .then(({data}) => setLyric(toArr<LyricLine>(data)))
          .catch(() => {})
        if (t.source === 'local') {
          // 本地曲目先试同名 .lrc；没有就让歌词插件后台补一份，几秒后再读
          kickLocalLyric(t)
        }
      } else if (t.source === 'plugin') {
        const ref = decodePluginTrackId(t.id)
        if (ref) pluginLyric(ref.pluginId, ref.item).then((l) => setLyric(toArr<LyricLine>(l))).catch(() => {})
      }
    } catch (e: any) {
      const el = audio.current
      if (el) { try { el.volume = volume } catch { /* 忽略 */ } }
      const msg = String(e?.message || e)
      // 统一前缀：一眼能看出是播放链路的问题，而不是搜索/登录失败
      setErr(msg.startsWith('播放失败') ? msg : '播放失败：' + msg)
      setToast('这首播不了，换一首试试')
      setPlaying(false)
    } finally { setBusy(false) }
  }

  // 系统集成：任务栏 / 键盘媒体键 / SMTC（元数据、播放暂停、上下首、快进快退）。
  useMediaSession({
    audio,
    cur,
    playing,
    onToggle: toggle,
    onStep: step,
    onSeek: (ms) => { setPos(ms); posLive.current = ms },
  })

  // 启动时把上次的曲目/队列摆回来（只摆界面，不自动出声）
  useEffect(() => {
    const s = loadSession()
    if (!s) return
    const idx = Math.max(0, Math.min(Number(s.queue.idx) || 0, s.queue.list.length - 1))
    setQueue({list: s.queue.list, idx})
    setCur(withPoolCover(s.track))
    setDur(Number(s.track.duration) || 0)
    const p = Number(s.pos) || 0
    setPos(p); posLive.current = p; setResumePos(p)
  }, [])

  // 有曲目就每 5 秒落一次盘（进度跟着走），切歌/换队列也立刻存
  useEffect(() => {
    if (!cur) return
    const dump = () => saveSession({track: cur, queue, pos: posLive.current, at: Date.now()})
    dump()
    const t = window.setInterval(dump, 5000)
    return () => window.clearInterval(t)
  }, [cur, queue])

  function toggle() {
    const a = audio.current
    if (!a || !cur) return
    // 恢复出来的曲目还没取过流（a.src 空）：先播，再跳到上次的位置
    if (!a.src) {
      const p = resumePos
      void play(cur, true).then(() => {
        const el = audio.current
        if (p > 3 && el) { el.currentTime = p / 1000; setPos(p); posLive.current = p }
      })
      return
    }
    if (a.paused) {
      try { a.volume = 0 } catch { /* 忽略 */ }
      a.play().catch(() => { /* play 失败交给 onError */ })
      fadeTo(a, volume, 160)
      setPlaying(true)
    } else {
      // 先淡到 0 再停：直接 pause 会硬切，听感上像被掐断
      fadeTo(a, 0, 120, () => { a.pause(); try { a.volume = volume } catch { /* 忽略 */ } })
      setPlaying(false)
    }
  }

  // 迷你播放器：窗口缩成一条并置顶（Go 端改尺寸），关掉时还原
  // 顺序很关键：以前是先切前端（body 立刻变透明）再让 Go 缩窗口，
  // 中间那一下整个大窗口都是透明的 —— 用户看到的就是「跳黑屏」。
  // 现在改成先让 Go 把窗口缩/放到目标尺寸，成功了再切前端布局。
  async function toggleMini(on: boolean) {
    setNpOpen(false)
    let msg = ''
    try {
      msg = String((await call('SetMiniMode', on)) || '')
    } catch { /* 浏览器预览没有这个方法，忽略 */ }
    if (msg) { setErr(msg); return }   // Go 端没切成，界面保持原样，别留半截布局
    setMini(on)
  }

  // 队列切歌：shuffle 随机，否则首尾循环
  function step(delta: number) {
    const q = queue
    if (!q.list.length || busy) return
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

  // 待播/播放列表里的一行
  function qRow(t: Track, i: number, isCurrent: boolean) {
    const on = i === queue.idx
    return (
      <div key={t.id + i} className={'row' + (on ? ' on' : '')}>
        <button className="idx" onClick={() => playAt(i)}>{on && playing ? <Fi n="pause" size={12} /> : <Fi n="play" size={12} />}</button>
        <div className="cover" style={t.cover ? {backgroundImage: `url(${t.cover})`} : undefined} />
        <div className="info">
          <div className="name">{t.name || t.artist || '未命名'}</div>
          <div className="ca">{t.name ? (t.artist || '未知艺人') : '未知艺人'}</div>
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

  async function scanLocalDir(dir: string) {
    const app: any = G()
    if (!app?.ScanLocalMusic) return
    setLocalBusy(true); setErr('')
    try {
      const r: any = await app.ScanLocalMusic(dir)
      // 新签名返回结构体 {tracks, scanned, audio, dirs, skipped, err}
      const scan = Array.isArray(r) ? (r[0] || {}) : (r || {})
      const tracks = toArr<Track>(scan.tracks)
      setLocalTracks(tracks)
      const stat = `扫过 ${scan.scanned ?? 0} 个文件（${scan.dirs ?? 0} 个目录），识别 ${tracks.length} 首`
      setLocalInfo(stat + (scan.skipped ? `，${scan.skipped} 项读不进去` : ''))
      if (scan.err) setErr(String(scan.err))
      const dirs: any = await app.LocalDirs?.()
      setLocalDirs(Array.isArray(dirs) ? dirs.map(String) : [])
      setTab('local')
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally { setLocalBusy(false) }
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

  // 每换一句就推给桌面歌词窗口；窗口没开时 Go 侧是空操作
  useEffect(() => {
    if (!deskLrc) return
    const app = G()
    if (!app?.DeskLrcText) return
    const who = cur ? cur.name + (cur.artist ? ' - ' + cur.artist : '') : ''
    app.DeskLrcText(curLine || '', who).catch(() => {})
  }, [deskLrc, curLine, cur])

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

  const isLive = cur?.source === 'radio'
  const curPl = pls.find((p) => p.id === plSel)
  const plTracks = curPl ? curPl.tracks : []
  // 「我的收藏」整页删掉了：这里只在选中歌单/收藏专辑时才出内容
  // 歌单页当前该列出哪些曲目：自建歌单 → 收藏专辑 → 插件歌单/插件喜欢 → 空
  const libView = plSel ? plTracks
    : libAlbum ? lib.filter((t) => (t.album || '未分类') === libAlbum)
    : (plgOpen || libLiked) ? plgTracks
    : []
  // 歌单库总览（没选具体歌单）：这一天右侧排的是歌单卡片网格，不是曲目表
  const libHome = tab === 'library' && !plSel && !libAlbum && !plgOpen && !libLiked
  // 列表里没有封面的曲目统一补一张内置黑胶封面（按 id 哈希，稳定不闪）。
  // 已有封面的是原对象，不会多一次无谓的复制。
  const shownBase = (Array.isArray(tab === 'library' ? libView : list) ? (tab === 'library' ? libView : list) : []).map(withPoolCover)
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

  // 本地库按专辑 / 艺人分组，版式跟乐库那批卡片一致
  const localGroups = useMemo(() => {
    const mk = (keyOf: (t: Track) => string, fb: string) => {
      const m = new Map<string, { key: string; name: string; cover: string; n: number }>()
      for (const t of localTracks) {
        const k = (keyOf(t) || fb).trim() || fb
        const e = m.get(k)
        if (e) e.n++
        else m.set(k, { key: k, name: k, cover: t.cover, n: 1 })
      }
      return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    }
    return {
      albums: mk((t) => t.album || '', '未知专辑'),
      artists: mk((t) => t.artist || '', '未知艺人'),
    }
  }, [localTracks])

  const localView = useMemo(() => {
    // 本地伪源的「我喜欢的音乐」：收藏列表里能对上本地曲库的那些
    if (localSub === 'liked' && !localFilter) {
      const ids = new Set(localTracks.map((t) => t.id))
      return lib.filter((t) => ids.has(t.id))
    }
    if (!localFilter) return localTracks
    return localTracks.filter((t) => {
      const v = localFilter.k === 'album' ? (t.album || '未知专辑') : (t.artist || '未知艺人')
      return v === localFilter.v
    })
  }, [localTracks, localFilter, localSub, lib])

  // 本地列表分批渲染：639 首一次性铺开在 WebView2 里会明显卡顿，
  // 先给前 120 首，滚到底再续 120。只是渲染上限，数据仍是完整的 localView。
  // （beta147：300 首单批实测一段要 5~7 秒，120 首能把首屏拉回 1~2 秒）
  const [localShown, setLocalShown] = useState(120)
  const moreRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    setLocalShown(120)
  }, [localFilter, localSub])
  useEffect(() => {
    const el = moreRef.current
    if (!el || localShown >= localView.length) return
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) setLocalShown((n) => n + 120)
    }, { rootMargin: '240px' })
    io.observe(el)
    return () => io.disconnect()
  }, [localShown, localView.length])

  // 本地曲库里被收藏（点过♥）的曲目数，给「喜欢」档计数用
  const localLikedCount = useMemo(() => {
    const ids = new Set(localTracks.map((t) => t.id))
    return lib.reduce((n, t) => (ids.has(t.id) ? n + 1 : n), 0)
  }, [localTracks, lib])

  // 插件歌单跟着当前音源走，延后 600ms 再问，别跟首屏抢
  useEffect(() => {
    const pid = (curPlugin as any)?.id || ''
    if (!pid || srcLocal) { setPlgPls([]); return }
    let alive = true
    const t = setTimeout(() => {
      mygoPlaylists(pid)
        .then((l) => { if (alive) setPlgPls(l) })
        .catch(() => { if (alive) setPlgPls([]) })
    }, 600)
    return () => { alive = false; clearTimeout(t) }
  }, [curPlugin])

  // 喜欢：插件自己的 liked()，取回来照旧用库页表格画
  async function openLiked() {
    setLibLiked(true); setPlgOpen(null)
    const pid = (curPlugin as any)?.id || ''
    if (!pid) { setErr('还没装音源插件'); return }
    setErr('')
    setLoading(true)
    try {
      const r = await mygoLikedTracks(pid)
      setPlgTracks(r.tracks.map((it) => ({
        id: encodePluginTrack(pid, it as any),
        name: it.title || '未命名',
        artist: it.artist || '',
        album: it.album || '',
        cover: it.artwork || '',
        duration: Number(it.duration) || 0,
        source: 'plugin',
        plug: curPlugin?.name,
      })) as Track[])
      setPlSel(''); setLibAlbum('')
      setTab('library')
      if (!r.tracks.length) setErr('插件返回的「喜欢」是空的：可能没在插件里点过♥，或登录态过期了')
    } catch (e: any) { setErr(String(e?.message || e)) } finally { setLoading(false) }
  }

  // 点插件歌单：走插件自己的 playlist({id}) 取回曲目，用库页表格展示（只读）
  async function openPlgPl(p: {id: string; name: string; count: number}) {
    setLibLiked(false)
    const pid = (curPlugin as any)?.id || ''
    if (!pid) { setErr('还没装音源插件'); return }
    setErr('')
    setLoading(true)
    try {
      const r = await mygoPlaylistTracks(pid, p.id)
      setPlgTracks(r.tracks.map((it: any) => ({
        id: encodePluginTrack(pid, it),
        name: it.title || '未命名',
        artist: it.artist || '',
        album: it.album || p.name,
        cover: it.artwork || '',
        duration: Number(it.duration) || 0,
        source: 'plugin',
        plug: curPlugin?.name,
      })) as Track[])
      if (!r.tracks.length) {
        // 插件那边拿回来是空的话，页面就只剩「共 0 首」，看不出为什么。说清楚。
        setErr('这个歌单没取到曲目：插件返回了 0 首，多半是歌单已下架、被版权限制，或者插件登录态过期了，重新登录再点一次试试')
      }
      setPlgOpen({id: p.id, name: r.name || p.name})
      setPlgDesc(r.description || '')
      setPlSel(''); setLibAlbum('')
      setTab('library')
    } catch (e: any) { setErr(String(e?.message || e)) } finally { setLoading(false) }
  }

  // 插件导出的电台列表：切音源时静默拉一次，侧栏计数和电台页都用它
  useEffect(() => {
    const pid = (curPlugin as any)?.id || ''
    if (!pid || srcLocal) { setPlgStations([]); setRcSid(''); return }
    let dead = false
    const t = window.setTimeout(() => {
      mygoStations(pid)
        .then((arr) => {
          if (dead) return
          setPlgStations(arr
            .map((x: any) => ({
              id: String(x?.id ?? ''),
              name: plugT(curPlugin, x?.name) || String(x?.id ?? '电台'),
              desc: plugT(curPlugin, x?.description) || '',
            }))
            .filter((x) => !!x.id))
        })
        .catch(() => { if (!dead) setPlgStations([]) })
    }, 500)
    return () => { dead = true; window.clearTimeout(t) }
  }, [curPlugin, srcLocal])

  // 电台：内置那批已经删了，只走插件自带的电台页；插件没有就不切页
  async function openRadio() {
    const pid = (curPlugin as any)?.id || ''
    setErr('')
    // 先问插件直接导出的电台（stations() + stationNext()），这是酷狗 Lite 这条线的正规入口
    if (pid && !srcLocal) {
      try {
        const ss = await mygoStations(pid)
        if (ss.length) {
          setPlgStations(ss
            .map((x: any) => ({
              id: String(x?.id ?? ''),
              name: plugT(curPlugin, x?.name) || String(x?.id ?? '电台'),
              desc: plugT(curPlugin, x?.description) || '',
            }))
            .filter((x) => !!x.id))
          setRadioPg('')
          try { localStorage.removeItem('qqjt-radio-page') } catch { /* 忽略 */ }
          setTab('radio')
          return
        }
      } catch { /* 插件没导出或报错，往下走 browse 探测 */ }
    }
    let pg: string | null = null
    if (pid) { try { pg = await mygoProbeRadio(pid) } catch { pg = null } }
    setRadioPg(pg || '')
    try {
      if (pg) localStorage.setItem('qqjt-radio-page', pg)
      else localStorage.removeItem('qqjt-radio-page')
    } catch { /* 忽略 */ }
    if (pg) { setHomePage(pg); setTab('home'); return }
    setErr('这个插件没有提供电台')
  }

  // 电台曲目映射：跟插件歌单同一套 encodePluginTrack，播放时才向插件要流地址
  function stationToTracks(pid: string, items: any[]): Track[] {
    return items.map((it: any) => ({
      id: encodePluginTrack(pid, it),
      name: it.title || '未命名',
      artist: it.artist || '',
      album: it.album || '',
      cover: it.artwork || '',
      duration: Number(it.duration) || 0,
      source: 'plugin',
      plug: curPlugin?.name,
    })) as Track[]
  }

  // 开始收听：一次取一批（插件内部就是五首一页，runtime 会连取两页），
  // 整批压进待播，放第一首；播完自动接下一条
  async function startStation(st: { id: string; name: string; desc: string }) {
    const pid = (curPlugin as any)?.id || ''
    if (!pid) { setErr('还没装音源插件'); return }
    if (rcSid === st.id && rcCount > 0) { void moreStation(st); return }
    setErr(''); setLoading(true)
    try {
      const r = await mygoStationTracks(pid, st.id)
      const list = stationToTracks(pid, r.tracks as any[])
      if (!list.length) throw new Error('这个电台没取到歌：插件返回 0 首，可能要先登录，或酷狗限制了这批推荐')
      setRcSid(st.id); setRcName(r.name || st.name); setRcCount(list.length)
      setQueue({ list, idx: 0 })
      await play(list[0], true)
    } catch (e: any) {
      setErr(String(e?.message || e))
      setRcSid('')
    } finally { setLoading(false) }
  }

  // 继续听：再向插件要一批，追加到待播清单末尾
  async function moreStation(st: { id: string; name: string; desc: string }) {
    const pid = (curPlugin as any)?.id || ''
    if (!pid) return
    setErr(''); setLoading(true)
    try {
      const r = await mygoStationTracks(pid, st.id)
      const add = stationToTracks(pid, r.tracks as any[])
      const fresh = add.filter((t) => !queue.list.some((x) => x.id === t.id))
      if (!fresh.length) { setToast('这一批跟待播里的重复了，过会儿再来'); return }
      setQueue((q) => ({ list: [...q.list, ...fresh], idx: q.idx }))
      setRcCount((n) => n + fresh.length)
      setToast('又排了 ' + fresh.length + ' 首 · ' + (r.name || st.name))
    } catch (e: any) { setErr(String(e?.message || e)) } finally { setLoading(false) }
  }

  // mygo-music 的 sidebarItems()：源的 navigation 优先，其次走内置页表；
  // needs 不满足的内置项跳过，Title/Icon 允许插件覆盖。
  const navItems = useMemo(() => {
    type It = { key: string; label: string; icon: string; count?: number; on: boolean; go: () => void; title: string; sub?: boolean; fold?: boolean; folded?: boolean; toggle?: () => void }

    // 本地伪源被选中时，侧栏就是本地自己的导航（对齐上游 local.Info().Navigation
    // 的 Songs / Albums / Artists / liked），插件那套项整组让位
    if (srcLocal) {
      const loc = (k: 'songs' | 'albums' | 'artists' | 'liked', label: string, icon: string, count?: number): It => ({
        key: 'loc-' + k, label, icon, count,
        on: tab === 'local' && localSub === k && !localFilter,
        go: () => { setErr(''); setTab('local'); setLocalSub(k); setLocalFilter(null) },
        title: label,
      })
      const out0: It[] = [
        loc('songs', '歌曲', 'music', localTracks.length || undefined),
        loc('albums', '专辑', 'disc', localGroups.albums.length || undefined),
        loc('artists', '艺人', 'user', localGroups.artists.length || undefined),
        loc('liked', '我喜欢的音乐', 'heart'),
      ]
      return out0
    }

    const caps: Record<NavPage, boolean> = {
      home: true,
      liked: true,          // 插件导航仍可能指定 liked，兜底映射到歌单页
      stations: true,        // 插件 navigation 声明了电台就显示，点击时才去探测它的页
      shows: true,          // Podcasts 走搜索播客源
    }
    const count: Record<NavPage, number | undefined> = {
      home: undefined,
      liked: undefined,
      stations: stations.length || plgStations.length,
      shows: shows.length,
    }
    const pluginNav = parseNav((curPlugin as any)?.navigation)
    const list: NavItem[] = pluginNav.length ? pluginNav : MYGO_NAV.map((d): NavItem => ({ builtin: d.page }))

    type ItRow = { key: string; label: string; icon: string; count?: number; on: boolean; go: () => void; title: string; sub?: boolean; fold?: boolean; folded?: boolean; toggle?: () => void }
    const out: ItRow[] = []
    for (const n of list) {
      if (!n.builtin) {
        // 自定义页：源的 browse(page)，标题图标都听插件的
        if (!n.page) continue
        // 插件 manifest 里的标题多半是英文，它自己带 locales 就照着翻
        const label = plugT(curPlugin, n.title) || n.page
        // playlists 这一页是「歌单目录」：上游是把它展开成一组子项（我的歌单），
        // 而不是当成一个普通页面。这里照做，点组头回歌单库，点子项直接进详情。
        if (n.page === 'playlists' && plgPls.length > 0) {
          out.push({
            key: 'g-playlists', label: label || '我的歌单', icon: 'list',
            count: plgPls.length,
            on: tab === 'library' && libHome,
            go: () => { setPlSel(''); setPlgOpen(null); setLibAlbum(''); setLibLiked(false); setErr(''); setTab('library') },
            title: label + '（点标题回歌单库）',
            fold: true, folded: !plGrpOpen,
            toggle: () => {
              const n = !plGrpOpen
              setPlGrpOpen(n)
              try { localStorage.setItem('qqjt-plgrp-open2', n ? '1' : '0') } catch { /* 忽略 */ }
            },
          })
          for (const p of plGrpOpen ? plgPls : []) {
            out.push({
              key: 'sp-' + p.id, label: p.name, icon: 'music',
              count: p.count,
              sub: true,
              on: tab === 'library' && plgOpen?.id === p.id,
              go: () => void openPlgPl(p),
              title: p.name,
            })
          }
          continue
        }
        out.push({
          key: 'p-' + n.page, label, icon: n.icon || 'compass',
          count: undefined,
          on: tab === 'home' && homePage === n.page,
          go: () => { setHomePage(n.page!); setTab('home'); try { localStorage.setItem('qqjt-home-page', n.page!) } catch { /* 忽略 */ } },
          title: label,
        })
        continue
      }
      const page = n.builtin as NavPage
      const def = MYGO_NAV.find((d) => d.page === page)
      if (!def || (def.need && !caps[def.need])) continue
      const label = plugT(curPlugin, n.title) || def.label
      const icon = n.icon || def.icon
      const go = () => {
        if (page === 'home') { if (homePage) { setHomePage(''); try { localStorage.setItem('qqjt-home-page', '') } catch { /* 忽略 */ } } setTab('home') }
        else if (page === 'liked') void openLiked()
        else if (page === 'stations') void openRadio()
        else setTab('podcast')
      }
      const on =
        page === 'home' ? tab === 'home'
        : page === 'liked' ? tab === 'library' && libLiked
        : page === 'stations' ? (tab === 'home' && !!radioPg && homePage === radioPg)
        : tab === 'podcast'
      out.push({ key: page, label, icon, count: count[page], on, go, title: label })
    }

    // 「本地音乐」不再出现在插件源的侧栏：本地那一套（歌曲/专辑/艺人/喜欢）
    // 只在音源下拉切到「本地音乐」伪源时才显示，插件源侧栏保持纯插件导航。
    // 底部「插件」项也一并撤掉，插件页仍从顶栏的插件图标进。
    return out
  }, [tab, plSel, libAlbum, lib.length, albums.length, stations.length, plgStations.length, shows.length, curPlugin, homePage, radioPg, plgPls, plgOpen, libHome, libLiked, plGrpOpen, localTracks.length,
     srcLocal, localSub, localFilter, localGroups.albums.length, localGroups.artists.length])

  // 本地曲库：挂载时先读后端索引缓存（library-index.json）。几千首的库不必
  // 每次启动都遍历一遍目录；签名对不上时 LocalLibrary 自己会退化成真扫。
  useEffect(() => {
    const app = G()
    if (!app?.LocalLibraryHead) return
    let alive = true
    ;(async () => {
      try {
        // 分页：正库 1657 条一次过桥在真机上要 6~7 秒（beta147 日志证实），
        // 先只拿 150 首出首屏，剩下的按页从 Go 侧内存快照里补回来。
        const r: any = await app.LocalLibraryHead(150)
        const scan = Array.isArray(r) ? (r[0] || {}) : (r || {})
        if (!alive) return
        const tracks = toArr<Track>(scan.tracks)
        if (!tracks.length) return
        const total = Number(scan.total) || tracks.length
        setLocalTracks(tracks)
        mark(`local head cached=${scan.cached ? 1 : 0} n=${tracks.length}/${total}`)
        // 首批行真正画完的时刻：requestAnimationFrame 之后再等一拍，
        // 这样「local data」到「local paint」的差值就是纯渲染成本。
        requestAnimationFrame(() => setTimeout(() => {
          mark(`local paint rows=${Math.min(120, tracks.length)}`)
          ;(window as any).__huluPainted = true
        }, 0))
        const at = Number(scan.builtAt) || 0
        const when = at ? new Date(at * 1000).toLocaleString() : ''
        setLocalInfo(`本地曲库 ${total} 首${scan.cached ? '（索引缓存' + (when ? ' · ' + when : '') + '）' : ''}`)

        // 后台补页：每页 300 首，一页一让，滚动能立刻响应。
        let off = tracks.length
        while (alive && off < total) {
          const pr: any = await app.LocalPage(off, 300)
          if (!alive) break
          const ps = Array.isArray(pr) ? (pr[0] || {}) : (pr || {})
          const more = toArr<Track>(ps.tracks)
          if (!more.length) break
          off += more.length
          setLocalTracks((prev) => {
            const seen = new Set(prev.map((t) => t.id))
            const add = more.filter((t) => !seen.has(t.id))
            return add.length ? prev.concat(add) : prev
          })
          mark(`local page off=${off}/${total}`)
          await new Promise((res) => setTimeout(res, 0))
        }
      } catch { /* 老版本没有这个方法，忽略 */ }
    })()
    return () => { alive = false }
  }, [])

  // 歌单：后端（dataDir/playlists.json）是权威副本，localStorage 只做首屏缓存。
  // 老版本只存 localStorage，所以这里挂载时先读后端；后端为空而本地有数据，
  // 就把本地那份推上去（一次性迁移），之后都以后端为准。
  const [plsReady, setPlsReady] = useState(false)
  // 后端确实读到过歌单（非空）。用来挡住「读失败 → 本地空 → 把后端清空」这条
  // 会吃数据的路径：beta73 真机上就这么把恢复的 825 字节歌单又写成了 []。
  const plsFromBackend = useRef(false)
  useEffect(() => {
    let alive = true
    ;(async () => {
      // 本地页首屏不需要歌单：等第一屏画完再读，避免 376KB 的 playlists.json
      // 解析 + 1022 首补封面挤在首屏关键路径上（beta150 实测吃掉约 1.5s）。
      const t0 = Date.now()
      while (alive && !(window as any).__huluPainted && Date.now() - t0 < 3000) {
        await new Promise((r) => setTimeout(r, 50))
      }
      if (!alive) return
      try {
        const { data, err } = await callResult<string>('Playlists')
        // 桥接把 (数据, 错误) 两返回值传回来时，包装形式不稳定：可能是
        // [数据, 错误]，也可能把数据塞在第二个槽里（beta73 真机实测）。
        // 所以别按位置取，只认「以 [ 开头的 JSON 数组文本」，两个槽都看。
        const cands = [String(data ?? ''), String(err ?? '')].map((x) => x.trim())
        const raw = cands.find((x) => x.startsWith('[')) || ''
        let arr: Playlist[] = []
        try { const v = raw ? JSON.parse(raw) : []; arr = Array.isArray(v) ? v : [] } catch { /* 后端给的不是数组 */ }
        if (!alive) return
        if (arr.length) {
          plsFromBackend.current = true
          setPls(arr)
        } else if (pls.length) {
          // 首次升级：把 localStorage 里的歌单搬进后端
          await call('SavePlaylists', JSON.stringify(pls)).catch(() => {})
        }
        // 后端那份是权威副本，读回来后条数打进日志，真机上能直接看
        void fetch('/timing?s=' + encodeURIComponent('歌单 n=' + arr.length + (raw ? '' : ' 无数据' + cands.join('|').slice(0, 60))), { cache: 'no-store' }).catch(() => {})
      } catch { /* 后端未就绪时继续用本地缓存 */ }
      if (alive) setPlsReady(true)
    })()
    return () => { alive = false }
    // 只在挂载时跑一次，pls 用挂载时的值做迁移判断
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 歌单落盘：等首屏同步完再写（否则空数组可能把后端那份覆盖掉），
  // 400ms 防抖，连点加歌只发一次 IPC。写入结果回报到启动日志：
  // 后端 SavePlaylists 用空串表示成功，非空就是错误原因，别静默吞掉。
  useEffect(() => {
    if (!plsReady) return
    const t = window.setTimeout(() => {
      // 后端有歌单、当前却是空：只可能是读取失败没同步上，绝不能拿空数组盖掉
      if (!pls.length && plsFromBackend.current) {
        void fetch('/timing?s=' + encodeURIComponent('歌单本地为空且后端有数据，跳过覆盖'), { cache: 'no-store' }).catch(() => {})
        return
      }
      callResult<string>('SavePlaylists', JSON.stringify(pls))
        .then(({ err }) => {
          if (!err) return
          // 走 /timing 这条只写日志的窄口子，和启动计时共用
          void fetch('/timing?s=' + encodeURIComponent('歌单保存失败 ' + err.slice(0, 80)), { cache: 'no-store' }).catch(() => {})
        })
        .catch(() => { /* 桥接都不在，localStorage 那份还在 */ })
    }, 400)
    return () => window.clearTimeout(t)
  }, [pls, plsReady])

  // 关闭/刷新前把最后一份推上去：sendBeacon 走 POST /playlists，
  // 免得 400ms 防抖窗口里退出把刚加的歌丢了。
  useEffect(() => {
    if (!plsReady) return
    const flush = () => {
      if (!plsRef.current.length && plsFromBackend.current) return
      try {
        const body = new Blob([JSON.stringify(plsRef.current)], { type: 'application/json' })
        if (!navigator.sendBeacon?.('/playlists', body)) {
          void fetch('/playlists', { method: 'POST', body, keepalive: true }).catch(() => {})
        }
      } catch { /* 页面正在销毁，失败也不影响已经落盘的那份 */ }
    }
    const onHide = () => { if (document.visibilityState === 'hidden') flush() }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [plsReady])

  // 设置页切「空封面用内置黑胶」：立刻按新开关重拉一遍列表。
  // call() 里的 fillCoversDeep 会跟着开关变，所以重拉就等于重新补/不补，
  // 用户不用重启也能看到灰色空框回来或黑胶贴上去。
  useEffect(() => {
    const on = (e: any) => {
      const v = !!e?.detail
      setPoolEnabled(v)
      void fetch('/timing?s=' + encodeURIComponent('封面开关=' + (v ? 1 : 0) + ' 重拉列表'), { cache: 'no-store' }).catch(() => {})
      call<Track[]>('Library').then((l) => setLib(toArr<Track>(l))).catch(() => {})
      const app = G()
      if (app?.LocalLibrary) {
        app.LocalLibrary(false).then((r: any) => {
          const scan = Array.isArray(r) ? (r[0] || {}) : (r || {})
          const tracks = toArr<Track>(scan.tracks)
          if (tracks.length) setLocalTracks(tracks)
        }).catch(() => {})
      }
      call<Playlist[]>('Playlists').then((v2) => {
        const arr = Array.isArray(v2) ? v2 : []
        if (arr.length) setPls(arr)
      }).catch(() => {})
      // 正在播的那首和队列里的封面也得跟着变：开关只影响「以后补封面」时，
      // 用户会看到列表变了、播放条还是老的，观感很割裂。
      const repaint = (t: Track): Track => {
        if (!t) return t
        const isPool = typeof t.cover === 'string' && t.cover.indexOf('/cover/vinyl-') === 0
        if (v) return withPoolCover(t)
        return isPool ? { ...t, cover: '' } : t
      }
      setCur((c) => (c ? repaint(c) : c))
      setQueue((q) => ({ ...q, list: q.list.map(repaint) }))
    }
    window.addEventListener('hulu-pool-changed', on)
    return () => window.removeEventListener('hulu-pool-changed', on)
  }, [])

  // 封面池最后一层兜底：DOM 层面把仍然是空白的封面元素补上池内黑胶。
  // 放 effect 里而不是模块顶层，是因为它要等 document.body 存在。
  useEffect(() => { startCoverFill() }, [])

  // localStorage 仍写一份：WebView 存储被清、后端文件损坏时还能回滚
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
  // 删歌单只删「这个歌单」，歌本身不动（本地曲库和文件都不受影响）
  function deletePlaylist(id: string) {
    const target = pls.find((p) => p.id === id)
    setPls((list) => list.filter((p) => p.id !== id))
    setPlCtx(null)
    setPlDelAsk(null)
    if (plSel === id) openLib()
    setToast('已删除歌单「' + (target?.name || '') + '」')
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
    // 本地曲库的「可见集合」是 localView（可能是某个艺人的 23 首），
    // 别拿歌单页的 shown 来筛，否则加歌单会静默加 0 首。
    const src = tab === 'local' ? localView : shown
    return src.filter((t) => selIds.includes(t.id))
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
    if (tab === 'local') setSelMode(false)
  }
  function bulkToQueue() {
    pickedSel().forEach((t) => enqueue(t))
    setBulkDel(false)
  }

  // ── 本地曲库的批量操作（艺人/专辑筛选页也用同一套）──
  // 和歌单页那套（pickedSel 读 shown）分开写：本地页的可见集合是 localView，
  // 筛选到某个艺人时「全选/播放全部」只作用于当前这 23 首，不是整个 1020。
  function pickedLocal(): Track[] {
    return localView.filter((t) => selIds.includes(t.id))
  }
  function selectAllLocal() {
    setSelIds(localView.map((t) => t.id))
  }
  function playLocalView() {
    if (!localView.length) return
    setQueue({list: localView, idx: 0})
    void play(localView[0], true)
  }
  function bulkLocalToQueue() {
    pickedLocal().forEach((t) => enqueue(t))
    setToast('已加入待播 ' + pickedLocal().length + ' 首')
    setSelIds([])
    setSelMode(false)
  }
  function openPl(id: string) {
    setLibLiked(false)
    setPlgOpen(null)
    setSelMode(false); setSelIds([])
    setPlSel(id)
    setLibAlbum('')
    setTab('library')
    call<Track[]>('Library').then((l) => setLib(toArr<Track>(l))).catch(() => {})
  }

  // 从批量选择里新建歌单：建完直接打开它，并把选择模式收掉

  function openLib(album = '') {
    setLibLiked(false)
    setSelMode(false); setSelIds([])
    setPlgOpen(null)
    setPlSel('')
    setLibAlbum(album)
    setTab('library')
    call<Track[]>('Library').then((l) => setLib(toArr<Track>(l))).catch(() => {})
  }
  function openLocal() {
    setLibLiked(false)
    setPlSel('')
    setLibAlbum('')
    // 本地页属于本地伪源：进它就把音源切成「本地音乐」，侧栏跟着换
    if (!srcLocal) {
      setHomePid('local')
      try { localStorage.setItem('qqqt-home-plugin', 'local') } catch { /* 忽略 */ }
    }
    setTab('local')
    const app = G()
    if (app?.LocalDirs) {
      app.LocalDirs().then((d: any) => setLocalDirs(Array.isArray(d) ? d.map(String) : [])).catch(() => {})
    }
  }

  const contentArea = (
    <main className="main">
      <header className={"head hd-" + tab + (tab === 'library' ? ' dpl-nohd' : '')}>
        <div>
          <h1 className={'page-h1 ph-' + tab}>{tab === 'home' ? (radioPg && homePage === radioPg ? '电台' : '首页') : tab === 'library' ? '歌单' : tab === 'radio' ? '电台' : tab === 'podcast' ? '听书' : tab === 'local' ? '本地音乐' : tab === 'queue' ? '待播清单' : tab === 'plugins' ? '插件' : tab === 'settings' ? '设置' : tab === 'lyric' ? '歌词' : '搜索结果'}</h1>
          <p>{meta || (tab === 'home' ? '当前插件的首页，点卡片直接播' : tab === 'radio' ? '网络直播，点台即听' : tab === 'podcast' ? '搜有声书、播客节目' : tab === 'library' ? (plgOpen ? '插件导出的歌单，只读，点一首直接播' : libLiked ? '插件里标过「喜欢」的歌' : '自建歌单都在这里，点右边「＋ 新建歌单」开始') : tab === 'local' ? (localSub === 'liked' ? `本地曲库里点过♥的 ${localView.length} 首` : localFilter ? `正在看${localFilter.k === 'album' ? '专辑' : '艺人'}「${localFilter.v}」· ${localView.length} 首` : localTracks.length ? `本地曲库 ${localTracks.length} 首 · ${localGroups.albums.length} 张专辑 · ${localGroups.artists.length} 位艺人` : (localInfo || '选一个音乐文件夹，扫出来的歌直接播（同名 .lrc 会当歌词）')) : tab === 'queue' ? '正在放的 + 接下来要放的，点一下就能跳过去' : tab === 'plugins' ? '导入 MyGo / MusicFree 插件，扩展音源' : tab === 'settings' ? '偏好设置，改完记得点保存' : tab === 'lyric' ? '跟着唱，可切卡拉OK 大行 / 整段滚动' : srcLocal ? '在本地曲库里搜歌名、艺人、专辑' : '输入关键词开始搜索')}</p>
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
          page={homePage}
          onPage={setHomePage}
          pluginId={homePid}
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
            {localDirs.map((d) => (
              <span key={d} className="dir-chip" title={d}>
                {d}
                <button onClick={() => forgetLocalDir(d)} title="移出乐库">×</button>
              </span>
            ))}
            <div className="local-tabs">
              {([['songs', '歌曲'], ['albums', '专辑'], ['artists', '艺人'], ['liked', '喜欢']] as const).map(([k, lab]) => (
                <button key={k} className={'local-tab' + (localSub === k ? ' on' : '')}
                        onClick={() => { setLocalSub(k); setLocalFilter(null) }}>
                  {lab}
                  {localTracks.length > 0 && (
                    <em>{k === 'songs' ? localTracks.length : k === 'albums' ? localGroups.albums.length
                      : k === 'artists' ? localGroups.artists.length : localLikedCount || ''}</em>
                  )}
                </button>
              ))}
            </div>
          </div>

          {localFilter && (
            <div className="local-filter">
              <span>{localFilter.k === 'album' ? '专辑' : '艺人'}「{localFilter.v}」· {localView.length} 首</span>
              <button className="ghost-btn" onClick={() => setLocalFilter(null)}>返回全部</button>
            </div>
          )}

          {/* 批量操作条：整库/筛选结果都能整段播、整段挑 */}
          {localTracks.length > 0 && (
            <div className="local-bulk">
              <button className="lb-play" onClick={playLocalView} title="把当前列表整段压进待播，从第一首放">
                <Fi n="play" size={12} />
                播放全部
              </button>
              {!selMode ? (
                <button className="lb-sel" onClick={() => { setSelMode(true); setSelIds([]) }}>选择</button>
              ) : (
                <>
                  <span className="lb-n">已选 {selIds.length} / {localView.length}</span>
                  <button className="lb-sel" onClick={selectAllLocal}>全选</button>
                  <button className="lb-sel" disabled={!selIds.length}
                          onClick={(e) => {
                            const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                            setBulkPl({x: Math.max(8, Math.min(r.left - 60, window.innerWidth - 210)), y: r.bottom + 6})
                          }}>加入歌单</button>
                  <button className="lb-sel" disabled={!selIds.length} onClick={bulkLocalToQueue}>加入待播</button>
                  <button className="lb-sel" onClick={exitSel}>退出选择</button>
                </>
              )}
            </div>
          )}

          {localTracks.length === 0 ? (
            <div className="empty">
              {localBusy
                ? '扫描中…'
                : localInfo
                  ? localInfo + '。没识别到音频文件？确认歌就在这个文件夹里（支持 mp3 / flac / m4a / aac / wav / ogg / opus / wma / ape）。'
                  : '还没扫到歌。点上面的按钮挑一个放音乐的文件夹。'}
            </div>
          ) : (localSub === 'albums' || localSub === 'artists') && !localFilter ? (
            <div className="dpl-shelf-grid">
              {(localSub === 'albums' ? localGroups.albums : localGroups.artists).map((g) => (
                <button key={g.key} className="dpl-book" title={g.name}
                        onClick={() => setLocalFilter({k: localSub === 'albums' ? 'album' : 'artist', v: g.key})}>
                  <div className="dpl-book-c" style={g.cover ? {backgroundImage: `url("${g.cover}")`} : undefined}>
                    {g.cover ? '' : (localSub === 'albums' ? '专' : '人')}
                  </div>
                  <b>{g.name}</b>
                  <span className="dpl-book-n">{g.n} 首</span>
                </button>
              ))}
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
                <span />
                {layout === 'desk' && <span />}
              </div>
              {localView.slice(0, localShown).map((t, i) => (
                <div key={t.id + i}
                     className={'row' + (cur?.id === t.id ? ' on' : '') + (selMode ? ' sel-on' : '')}
                     onContextMenu={(e) => {
                       e.preventDefault()
                       const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 210))
                       const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 250))
                       setRowMenu({t, x, y})
                     }}
                     onClick={selMode ? (e) => {
                       // 行里的播放/收藏/加歌单按钮各管各的，别顺手把行也勾上
                       if ((e.target as HTMLElement).closest('button')) return
                       setSelIds((a) => (a.includes(t.id) ? a.filter((x) => x !== t.id) : [...a, t.id]))
                     } : undefined}>
                  {/* 选择模式借位播放键：不多插一格，列宽不跳 */}
                  {selMode ? (
                    <button className={'idx' + (selIds.includes(t.id) ? ' picked' : '')}
                            onClick={(e) => { e.stopPropagation(); setSelIds((a) => (a.includes(t.id) ? a.filter((x) => x !== t.id) : [...a, t.id])) }}>
                      {selIds.includes(t.id) ? '✓' : ''}
                    </button>
                  ) : (
                    <button className="idx" onClick={() => play(t)}>{playing && cur?.id === t.id ? <Fi n="pause" size={12} /> : <Fi n="play" size={12} />}</button>
                  )}
                  <div className="cover" />
                  <div className="info">
                    <div className="name">{t.name || t.artist || '未命名'}</div>
                    <div className="ca">{t.name ? (t.artist || '未知艺人') : '未知艺人'}</div>
                    <div className="cb">{t.album || ''}</div>
                  </div>
                  <span className="tag">本地</span>
                  <span className="dur">{fmt(t.duration)}</span>
                  <button className="add" onClick={() => grabLyric(t)} title="找歌词（LRCLib，写下同名 .lrc）"><Fi n="type" size={12} /></button>
                  <button className="add" onClick={() => revealTrack(t)} title="定位文件（在文件夹中显示）"><Fi n="locate" size={12} /></button>
                  <button className="add" onClick={() => enqueue(t)} title="加入待播"><Fi n="plus" size={12} /></button>
                  <button className={'heart' + (lib.some((x) => x.id === t.id) ? ' on' : '')} onClick={() => fav(t)}>♥</button>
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
              ))}
              {localShown < localView.length && (
                <div className="list-more" ref={moreRef}>
                  还有 {localView.length - localShown} 首，往下滚继续加载
                </div>
              )}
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
              <button className="ghost-btn" onClick={queueClearNext} disabled={queue.list.length - queue.idx - 1 <= 0}>
                清空待播
              </button>
              <button className="ghost-btn" onClick={queueClear} disabled={!queue.list.length}>全部清空</button>
            </span>
          </div>

          {queue.list.length === 0 ? (
            <div className="empty">
              待播清单是空的。搜索结果或乐库每行右边的「＋」能把歌排进来，点歌名则会直接播。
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
                待播清单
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
        />
      ) : tab === 'plugins' ? (
        <PluginsPage onPlay={play} onChanged={refreshPlugins} />
      ) : tab === 'radio' ? (
        <div className="grid">
          {plgStations.map((s) => (
            <button key={s.id} className={'station pst' + (rcSid === s.id ? ' on' : '')}
                    disabled={loading}
                    onClick={() => void startStation(s)}
                    title={rcSid === s.id ? '已在这个台：点一下再要一批' : '开始收听'}>
              <div className="st-logo"><Fi n="radio" size={22} /></div>
              <div className="st-info">
                <div className="st-name">{s.name}</div>
                <div className="st-desc">{s.desc || '按你的口味一直放下去'}</div>
              </div>
              <span className="st-region">{rcSid === s.id ? `收听着 · ${rcCount} 首` : '开始收听'}</span>
            </button>
          ))}
          {plgStations.length === 0 && stations.map((s) => (
            <button key={s.id} className="station"
                    onClick={() => play({id: s.id, name: s.name, artist: s.desc, album: s.region, cover: s.logo, duration: 0, source: 'radio'})}>
              <div className="st-logo" style={s.logo ? {backgroundImage: `url(${s.logo})`} : undefined} />
              <div className="st-info">
                <div className="st-name">{s.name}</div>
                <div className="st-desc">{s.desc}</div>
              </div>
              <span className="st-region">{s.region}</span>
            </button>
          ))}
          {plgStations.length === 0 && stations.length === 0 && (
            <div className="empty">这个插件没有导出电台（stations()）。<br />带电台的插件装上后，这里会出现「私人FM / 小众FM」这类台。</div>
          )}
          {rcSid && (
            <div className="rc-tip">
              <span>正在收听「{rcName}」· 已排 {rcCount} 首</span>
              <button onClick={() => {
                const st = plgStations.find((x) => x.id === rcSid)
                if (st) void moreStation(st)
              }} disabled={loading}>{loading ? '…' : '再要一批'}</button>
            </div>
          )}
        </div>
      ) : tab === 'podcast' ? (
        <div className="pod-wrap">
          <div className="pod-bar">
            {curShow && <button className="back" onClick={() => { setCurShow(null); setList([]); setMeta('') }}>←</button>}
            <input value={podQ} placeholder="搜有声书 / 播客节目" onChange={(e) => setPodQ(e.target.value)}
                   onKeyDown={(e) => e.key === 'Enter' && doPodSearch()} />
            <button onClick={doPodSearch} disabled={podLoading}>{podLoading ? '…' : '搜节目'}</button>
          </div>

          {!curShow && (
            <div className="grid">
              {shows.map((s) => (
                <button key={s.id} className="card show" onClick={() => openShow(s)}>
                  <div className="show-cover" style={s.cover ? {backgroundImage: `url(${s.cover})`} : undefined} />
                  <div className="show-body">
                    <div className="show-name">{s.name}</div>
                    <div className="show-sub">{s.author}{s.count ? ` · ${s.count} 集` : ''}</div>
                  </div>
                </button>
              ))}
              {shows.length === 0 && <div className="empty">输入关键词，搜有声书或有声节目</div>}
            </div>
          )}

          {curShow && (
            <div className="list">
              {loading && <div className="empty">正在拉单集列表…</div>}
              {!loading && shown.length === 0 && <div className="empty">这个节目没有可播的单集</div>}
              {!loading && shown.map((t, i) => (
                <div key={t.id + i} className={'row' + (cur?.id === t.id ? ' on' : '')}>
                  <button className="idx" onClick={() => play(t)}>{playing && cur?.id === t.id ? <Fi n="pause" size={12} /> : <Fi n="play" size={12} />}</button>
                  <div className="cover" style={t.cover ? {backgroundImage: `url(${t.cover})`} : undefined} />
                  <div className="info">
                    <div className="name">{t.name || t.artist || '未命名'}</div>
                    <div className="ca">{t.artist}</div>
                    <div className="cb">{t.album || ''}</div>
                  </div>
                  <span className="dur">{fmt(t.duration)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : tab === 'library' ? (
        <div className="dpl-songlist">
          {loading && <div className="empty">加载中…</div>}
          {!loading && shown.length === 0 && <div className="empty">
            {plgOpen || libLiked ? '这个歌单还没取到曲目（插件返回 0 首，或登录态过期）' : '这个歌单还没有歌'}
          </div>}
          {!loading && shown.map((t, i) => (
            <div key={t.id + i}
                 className={'dpl-srow' + (cur?.id === t.id ? ' on' : '') + (canReorder ? ' can-drag' : '')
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
                 onDragEnd={() => { setDragFrom(-1); setDragOver(-1) }}
                 onContextMenu={(e) => {
                   e.preventDefault()
                   const x = Math.max(8, Math.min(e.clientX, window.innerWidth - 210))
                   const y = Math.max(8, Math.min(e.clientY, window.innerHeight - 250))
                   setRowMenu({t, x, y})
                 }}
                 onClick={() => { if (!selMode) play(t) }}>
              {selMode && (
                <span className={'selchk' + (selIds.includes(t.id) ? ' on' : '')}
                      onClick={(e) => { e.stopPropagation(); toggleSel(t.id) }} title="选上它">
                  {selIds.includes(t.id) ? '✓' : ''}
                </span>
              )}
              <span className="dpl-num">
                <em>{i + 1}</em>
                <span className="ic">{playing && cur?.id === t.id ? <Fi n="pause" size={12} /> : <Fi n="play" size={12} />}</span>
              </span>
              <div className="dpl-rcover" style={t.cover ? {backgroundImage: `url("${t.cover}")`} : undefined} />
              <div className="dpl-rtitle">
                <b>{t.name}</b>
                <em>{t.artist || '未知艺人'}</em>
              </div>
              <div className="dpl-ralbum">{t.album || ''}</div>
              <button className={'dpl-rheart' + (lib.some((x) => x.id === t.id) ? ' on' : '')}
                      onClick={(e) => { e.stopPropagation(); fav(t) }} title="喜欢">♥</button>
              <span className="dpl-rdur">{fmt(t.duration)}</span>
              {canReorder && <span className="dgrip" aria-hidden="true">⠿</span>}
            </div>
          ))}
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
          {!loading && shown.length === 0 && <div className="empty">{srcLocal && tab === 'search' ? '本地曲库里没有匹配的歌，换个关键词试试' : libHome ? '歌单库在桌面界面里：点左侧「歌单」看卡片，选一个歌单再回来' : '还没有内容'}</div>}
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
              {selMode && (
                <span className={'selchk' + (selIds.includes(t.id) ? ' on' : '')}
                      onClick={(e) => { e.stopPropagation(); toggleSel(t.id) }}
                      title="选上它">
                  {selIds.includes(t.id) ? '✓' : ''}
                </span>
              )}
              {canReorder && !selMode && <span className="dgrip" aria-hidden="true">⠿</span>}
              <button className="idx" onClick={() => play(t)}>{playing && cur?.id === t.id ? <Fi n="pause" size={12} /> : <Fi n="play" size={12} />}</button>
              <div className="cover" style={t.cover ? {backgroundImage: `url(${t.cover})`} : undefined} />
              <div className="info">
                <div className="name">{t.name || t.artist || '未命名'}</div>
                <div className="ca">{t.name ? (t.artist || '未知艺人') : '未知艺人'}</div>
                <div className="cb">{t.album || ''}</div>
              </div>
              <span className="tag">{t.source === 'plugin' && t.plug ? t.plug : srcName(t.source)}</span>
              <span className="dur">{fmt(t.duration)}</span>
              {t.source !== 'radio' && (
                <button className="add" onClick={() => enqueue(t)} title="加入待播"><Fi n="plus" size={12} /></button>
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
      {!mini && !maxedApp && (
        <>
          <div className="edge-resize left" title="拖这里改宽" onPointerDown={(e) => startEdgeResize('left', e)} />
          <div className="edge-resize right" title="拖这里改宽" onPointerDown={(e) => startEdgeResize('right', e)} />
        </>
      )}
      {MYGO_HOST && !mini && (
        <>
          {/* 拖动条只放标题：--app-region 是继承属性，按钮要是落在 drag 容器里，
              点击会被 mygo 当成拖窗口，click 事件就丢了 —— 所以按钮单独一层。 */}
          <div className="mygo-dragbar" onDoubleClick={toggleMaxApp} title="双击最大化 / 还原"><span className="mygo-bar-title">千千静听 <em className="beta-tag">BETA</em></span></div>
          <div className="mygo-winctl">
            {/* 置顶📌 / 桌面歌词♬ 放到右上角：以前它们在底部播放条右侧，
                缩到窄窗口后会跟进度条抢位置，而且图标键在映射表里缺失，
                显示成两个空框。现在统一进窗口按钮这一排。 */}
            <button className={'mygo-win-btn tool' + (ontop ? ' on' : '')} title={ontop ? '取消置顶' : '窗口置顶'}
                    style={{'--app-region': 'no-drag'} as any} onClick={toggleOntop}>
              <Fi n="pin" size={13} />
            </button>
            <button className={'mygo-win-btn tool' + (deskLrc ? ' on' : '')} title={deskLrc ? '关掉桌面歌词' : '桌面歌词（独立小窗，置顶）'}
                    style={{'--app-region': 'no-drag'} as any} onClick={toggleDeskLrc}>
              <Fi n="music" size={13} />
            </button>
            <button className="mygo-win-btn" title="最小化" style={{'--app-region': 'no-drag'} as any}
                    onClick={minimizeApp}><Fi n="minus" size={12} /></button>
            <button className="mygo-win-btn max" title={maxedApp ? '还原窗口' : '最大化'}
                    style={{'--app-region': 'no-drag'} as any} onClick={toggleMaxApp}>
              <Fi n={FN(maxedApp ? 'contract' : 'expand')} size={12} />
            </button>
            <button className="mygo-win-btn close" title="关闭" style={{'--app-region': 'no-drag'} as any}
                    onClick={closeApp}><Fi n="x" size={12} /></button>
          </div>
        </>
      )}
      {layout === 'desk' ? (
        <div className="desk">
          {/* 左侧导航 + 右侧内容 是一排，底部播放条单独占满整条（照参考稿：播放条横贯窗口） */}
          <div className="desk-cols">
          <aside className="desk-nav">
            {/* 品牌位换成音源翻页器：左右箭头循环切换插件，中间显示当前音源，点它进首页 */}
            <div className="dn-user dnp">
              <button className="dnp-box" onClick={() => setPlMenuOpen((v) => !v)}
                      title={curPlugin ? '当前音源：' + curPlugin.name : '还没装音源插件'}>
                {curPlugin ? (
                  <>
                    <span className="dnp-badge">{String(curPlugin.name || '?').trim().slice(0, 1)}</span>
                    <div className="dnp-id">
                      <b>{curPlugin.name}</b>
                      <span className="dnp-sub">{srcLocal ? '本地音源 · 可切回插件' : enabledPl.length > 1 ? '共 ' + (enabledPl.length + 1) + ' 个音源' : '音源'}</span>
                    </div>
                  </>
                ) : (
                  <>
                    <img className="dn-ava" src={logoHulu} alt="" />
                    <div className="dnp-id"><b>千千静听</b><span className="dnp-sub">未装音源</span></div>
                  </>
                )}
                <Fi n="chevron-down" size={12} />
              </button>

              {plMenuOpen && (
                <>
                  <div className="dnp-mask" onClick={() => setPlMenuOpen(false)} />
                  <div className="dnp-menu">
                    {/* 本地伪源：跟插件一起列在音源列表里 */}
                    <button className={srcLocal ? 'on' : ''} onClick={() => pickPlugin('local')}
                            title={localTracks.length ? `本地音乐 · ${localTracks.length} 首` : '本地音乐'}>
                      <span className="dnp-badge sm">本</span>
                      <span className="dnp-name">本地音乐{localTracks.length ? ` · ${localTracks.length} 首` : ''}</span>
                      {srcLocal && <span className="dnp-tick">✓</span>}
                    </button>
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
                   style={cur?.cover ? {backgroundImage: `url("${cur.cover}")`} : undefined}>
                {!cur?.cover && <span>♪</span>}
              </div>
              <button className="dn-card add" onClick={() => setTab('search')} title="去搜索加歌">
                <Fi n="plus" size={17} />
              </button>
            </div>

            <nav className="dn-quick">
              {/* 按 mygo-music 的内置页表渲染：顺序、文案、图标、计数都照它的口径。
                  capabilities 就是 needs 那一列——以后哪项真缺数据，置 false 即可整项隐藏。 */}
              {navItems.filter((it) => !it.sub).map((it) => (
                it.fold ? (
                  <div key={it.key} className={'dn-fold' + (it.on ? ' on' : '')}>
                    <button className={'dn-fold-go' + (it.on ? ' on' : '')} onClick={it.go} title={it.title}>
                      <span className="dn-ico"><Fi n={it.icon} size={14} /></span>
                      <span className="dn-lab">{it.label}</span>
                      {typeof it.count === 'number' && <em>{it.count}</em>}
                    </button>
                    <button className={'dn-fold-tg' + (it.folded ? ' closed' : '')} onClick={it.toggle}
                            title={it.folded ? '展开歌单' : '收起歌单'} aria-label={it.folded ? '展开' : '收起'}>
                      <Fi n="chevron-down" size={12} />
                    </button>
                  </div>
                ) : (
                  <button key={it.key} className={it.on ? 'on' : ''} onClick={it.go} title={it.title}>
                    <span className="dn-ico"><Fi n={it.icon} size={14} /></span>
                    <span className="dn-lab">{it.label}</span>
                    {typeof it.count === 'number' && <em>{it.count}</em>}
                  </button>
                )
              ))}
              {/* 歌单目录的子项单独装盒、自己滚动：主菜单固定在顶上，
                  歌单再多也只会滚这一块，不会把「首页 / 榜单」顶出视野 */}
              {/* 新建歌单：本地音源下侧栏不出歌单目录，这个入口要一直在，
                  否则只能先摸到「歌单库总览」才有新建卡片 */}
              <button className="dn-newpl" title="新建一个空歌单"
                      onClick={() => { const id = newPlaylist(''); if (id) openPl(id) }}>
                <span className="dn-ico"><Fi n="plus" size={14} /></span>
                <span className="dn-lab">新建歌单</span>
              </button>
              {/* 自建歌单直接列在侧栏。以前入口只在「歌单库总览」里，
                  本地音源下建完切回来就再也找不到，等于建了就消失。 */}
              {pls.length > 0 && (
                <div className="dn-pldir">
                  {pls.map((p2) => (
                    <button key={p2.id}
                            className={'sub' + (tab === 'library' && plSel === p2.id ? ' on' : '')}
                            onClick={() => openPl(p2.id)}
                            onDoubleClick={() => setPlRename({id: p2.id, name: p2.name})}
                            onContextMenu={(e) => {
                              e.preventDefault()
                              setPlDelAsk(null)
                              setPlCtx({p: p2,
                                x: Math.max(8, Math.min(e.clientX, window.innerWidth - 220)),
                                y: Math.max(8, Math.min(e.clientY, window.innerHeight - 150))})
                            }}
                            title={p2.name + '（双击改名，右键更多）'}>
                      <span className="dn-ico"><Fi n="list" size={12} /></span>
                      <span className="dn-lab">{p2.name}</span>
                      <em>{p2.tracks.length}</em>
                      {/* 明确的「⋯」入口：右键这条路在触摸板/远程桌面上不总靠谱，
                          留一个点了就出菜单的按钮。 */}
                      <span className="dn-pmore" title="更多（重命名 / 删除）"
                            onMouseDown={(e) => { e.stopPropagation() }}
                            onClick={(e) => {
                              e.stopPropagation()
                              const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                              setPlDelAsk(null)
                              setPlCtx({p: p2,
                                x: Math.max(8, Math.min(r.right - 196, window.innerWidth - 220)),
                                y: Math.max(8, Math.min(r.bottom + 2, window.innerHeight - 150))})
                            }}>⋯</span>
                    </button>
                  ))}
                </div>
              )}
              {navItems.some((it) => it.sub) && (
                <div className="dn-sublist">
                  {navItems.filter((it) => it.sub).map((it) => (
                    <button key={it.key} className={'sub' + (it.on ? ' on' : '')} onClick={it.go} title={it.title}>
                      <span className="dn-ico"><Fi n={it.icon} size={12} /></span>
                      <span className="dn-lab">{it.label}</span>
                      {typeof it.count === 'number' && <em>{it.count}</em>}
                    </button>
                  ))}
                </div>
              )}
            </nav>

            <div className="dn-foot">
              <button className={acctPop ? 'on' : ''} title="账号登录（各音源的登录状态都在这里）"
                      onClick={() => { const n = !acctPop; setAcctPop(n); if (n) void refreshAccounts() }}>
                <Fi n="user" size={14} />
              </button>
              <button title="本地音乐" onClick={openLocal}><Fi n="folder" size={14} /></button>
              <button title="待播清单" onClick={() => setTab('queue')}><Fi n="list" size={14} /></button>
              <button title="设置" onClick={() => setTab('settings')}><Fi n="settings" size={14} /></button>
              <button className="dn-theme" onClick={() => pickTheme(NEXT_THEME[theme])} title={'主题：' + THEME_LABEL[theme]}>{THEME_ICON[theme]}</button>
            </div>

            {acctPop && (
              <>
                <div className="acctpop-mask" onClick={() => setAcctPop(false)} />
                <div className="dn-acctpop">
                  <div className="dn-acctpop-t">账号<span>各音源登录状态</span></div>
                  {accounts.length === 0 ? (
                    <div className="dn-acctpop-empty">还没有可登录的音源。装一个带扫码登录的插件，这里就能直接登。</div>
                  ) : (
                    <div className="dn-acctpop-list">
                      {accounts.map((a) => (
                        <div key={a.id} className="dn-acctpop-row">
                          <div className="dn-acctpop-main">
                            <b>{a.name}</b>
                            <em className={a.signed ? '' : 'off'}>{a.who}</em>
                          </div>
                          {a.canSignIn ? (
                            <button className="act-login" onClick={() => void signInOne(a.id)} disabled={!!acctBusy}>
                              {acctBusy === a.id ? '…' : a.signed ? '重登' : '登录'}
                            </button>
                          ) : null}
                          {a.signed ? <button className="danger" onClick={() => void signOutOne(a.id)}>登出</button> : null}
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="dn-acctpop-foot">
                    <button onClick={() => { setAcctPop(false); setTab('plugins') }}>去插件页登录</button>
                    <button onClick={() => void refreshAccounts()}>刷新</button>
                  </div>
                </div>
              </>
            )}
          </aside>

          <section className="desk-main">
            <div className="desk-top">
              <button className="dt-round" onClick={() => setTab('lyric')} title="歌词">
                <Fi n="music" size={16} />
              </button>
              <button className="dt-round" onClick={() => setTab('plugins')} title="插件">
                <Fi n="package" size={16} />
              </button>
              <button className="dt-round" onClick={() => setTab('settings')} title="设置">
                <Fi n="settings" size={16} />
              </button>
              <div className="desk-search">
                <input value={q} placeholder="搜索音乐、歌手、专辑" onChange={(e) => setQ(e.target.value)}
                       onKeyDown={(e) => e.key === 'Enter' && doSearch()} />
                <button className="search-go" onClick={doSearch} disabled={!q.trim()}
                        title={loading ? '搜索中 · 改关键词再点可立刻重搜' : '搜索'} aria-label="搜索">
                  {loading ? '…' : <Fi n="search" size={16} />}
                </button>
              </div>
              <div className="desk-top-right">
                <button className={'ghost-btn icon-only dt-pool' + (poolOn ? ' on' : '')} onClick={togglePool}
                        title={poolOn ? '空封面用内置黑胶：开（点一下关掉）' : '空封面用内置黑胶：关（点一下打开）'}
                        aria-pressed={poolOn}>
                  <PoolIcon />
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
              {tab === 'library' && (libHome ? (
                // 歌单库总览：自建歌单 + 插件歌单排成卡片网格，点卡片进详情
                <div className="dpl-plhome">
                  <div className="dpl-sec-h">
                    <b>我的歌单</b><span>{pls.length} 个 · 是自建歌单，可改名、可拖排序</span>
                  </div>
                  <div className="dpl-shelf-grid">
                    {pls.map((p2) => (
                      <button key={p2.id} className="dpl-book" title={p2.name + '（双击改名字，右键更多）'}
                              onClick={() => openPl(p2.id)}
                              onDoubleClick={() => setPlRename({id: p2.id, name: p2.name})}
                              onContextMenu={(e) => {
                                e.preventDefault()
                                setPlDelAsk(null)
                                setPlCtx({p: p2,
                                  x: Math.max(8, Math.min(e.clientX, window.innerWidth - 220)),
                                  y: Math.max(8, Math.min(e.clientY, window.innerHeight - 150))})
                              }}>
                        <div className="dpl-book-c"
                             style={p2.tracks[0]?.cover ? {backgroundImage: `url("${p2.tracks[0].cover}")`} : undefined}>
                          {p2.tracks[0]?.cover ? '' : '♪'}
                        </div>
                        <b>{p2.name}</b>
                        <span className="dpl-book-n">{p2.tracks.length} 首</span>
                      </button>
                    ))}
                    <button className="dpl-book" title="新建歌单"
                            onClick={() => { const id = newPlaylist(''); if (id) openPl(id) }}>
                      <div className="dpl-book-c add">＋</div>
                      <b>新建歌单</b>
                      <span className="dpl-book-n">起个名字，先把歌加进去</span>
                    </button>
                  </div>

                  {plgPls.length > 0 && (
                    <>
                      <div className="dpl-sec-h">
                        <b>插件歌单</b><span>{plgPls.length} 个 · 来自 {curPlugin?.name || '插件'}，只读</span>
                      </div>
                      <div className="dpl-shelf-grid">
                        {plgPls.map((p3) => (
                          <button key={'p-' + p3.id} className="dpl-book" title={`${p3.name}（点开取回曲目${p3.fixed ? '，固定歌单' : ''}）`}
                                  onClick={() => void openPlgPl(p3)}>
                            <div className="dpl-book-c plg"
                                 style={p3.cover ? {backgroundImage: `url("${p3.cover}")`} : undefined}>
                              <span className="dpl-book-badge">插件</span>
                              {p3.cover ? '' : String(p3.name || '?').trim().slice(0, 1)}
                            </div>
                            <b>{p3.name}</b>
                            <span className="dpl-book-n">{p3.count} 首</span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}

                  {plRename && (
                    <div className="dpl-plrename">
                      <input autoFocus value={plRename.name} placeholder="歌单名字"
                             onChange={(e) => setPlRename({id: plRename.id, name: e.target.value})}
                             onKeyDown={(e) => {
                               if (e.key === 'Enter') commitRename()
                               if (e.key === 'Escape') setPlRename(null)
                             }} />
                      <button onClick={commitRename}>存</button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="dpl-detail">
                  {/* 上游详情页的返回箭头在内容区左上角 */}
                  <button className="dpl-back" title="返回歌单库"
                          onClick={() => { setPlSel(''); setPlgOpen(null); setLibAlbum(''); setLibLiked(false); setErr(''); setDplMore(false) }}>‹</button>
                  <div className="dpl-hero">
                    <div className="dpl-cover"
                         style={libView[0]?.cover ? {backgroundImage: `url("${libView[0].cover}")`} : undefined}>
                      {libView[0]?.cover ? '' : '♪'}
                    </div>
                    <div className="dpl-info">
                      <span className="dpl-kicker">{curPl ? '自建歌单' : plgOpen ? '插件歌单' : libLiked ? '我喜欢的音乐' : '收藏专辑'}</span>
                      <h2>{curPl ? curPl.name : plgOpen ? plgOpen.name : libLiked ? '我喜欢的音乐' : (libAlbum || '歌单')}</h2>
                      <div className="dpl-n">{libView.length} 首</div>
                      <div className="dpl-desc">{curPl ? (curPl.tracks.length ? '自建歌单 · 可改名、可拖排序' : '自建歌单还没加歌')
                        : plgOpen ? (plgDesc || '来自插件，只读')
                        : libLiked ? '插件里标过「喜欢」的歌'
                        : '收藏专辑 · 只读'}</div>
                      <div className="dpl-btns">
                        <button className="dpl-main" disabled={!libView.length} onClick={() => play(libView[0])}>
                          <Fi n="play" size={13} /> 播放
                        </button>
                        <button className="dpl-sub" disabled={!libView.length}
                                title="从歌单里随机挑一首开始放"
                                onClick={() => play(libView[Math.floor(Math.random() * libView.length)])}>
                          <Fi n="shuffle" size={13} /> 随机播放
                        </button>
                        <button className={'dpl-sub dpl-more-btn' + (dplMore ? ' on' : '')}
                                title="更多操作" onClick={() => setDplMore((v) => !v)}>⋯</button>
                      </div>
                      {dplMore && (
                        <div className="dpl-more">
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
                          {plRename && (
                            <div className="dpl-plrename">
                              <input autoFocus value={plRename.name} placeholder="歌单名字"
                                     onChange={(e) => setPlRename({id: plRename.id, name: e.target.value})}
                                     onKeyDown={(e) => {
                                       if (e.key === 'Enter') commitRename()
                                       if (e.key === 'Escape') setPlRename(null)
                                     }} />
                              <button onClick={commitRename}>存</button>
                            </div>
                          )}
                        </div>
                      )}
                      {err && <div className="err dpl-err">{err}</div>}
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
                    </div>
                  </div>
                </div>
              ))}
              {!libHome && contentArea}
            </div>

          </section>
          </div>

          <footer className="desk-now">
              <div className="dnp-song">
                <div className={'dnp-cover' + (cur ? ' can-open' : '')}
                     onClick={() => { if (cur) setNpOpen(true) }}
                     title={cur ? '打开正在播放 (点击封面)' : ''}
                     style={cur?.cover ? {backgroundImage: `url("${cur.cover}")`} : undefined}>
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
                  <button className="dnp-play" onClick={toggle} title={playing ? '暂停' : '播放'}><Fi n={FN(playing ? 'pause' : 'play')} size={18} /></button>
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
                <button onClick={() => setTab('lyric')} title="歌词界面"><Fi n="type" size={15} /></button>
                <button onClick={() => setTab('queue')} title="待播清单"><Fi n="list" size={15} /></button>
                {/* 置顶 / 桌面歌词 已挪到右上角窗口按钮那一排（见 mygo-winctl） */}
                <button className={'dnp-rec' + (recInfo.recording ? ' on' : '')} onClick={toggleRec}
                        aria-label="录制当前电台"
                        title={recInfo.recording ? '正在录制 ' + recDur(recInfo.seconds) + '，点一下停止（文件在数据目录/录音）' : '把当前电台录成 .aac'}>
                  <span className={'rec-dot' + (recInfo.recording ? ' on' : '')} />
                </button>
                <button onClick={openRecDir} title="打开录音目录（录下来的 .aac 都在这）"><Fi n="folder" size={15} /></button>
              </div>
            </footer>

                        {plCtx && (
                          <>
                            <div className="plmenu-mask" onClick={() => { setPlCtx(null); setPlDelAsk(null) }}
                                 onContextMenu={(e) => { e.preventDefault(); setPlCtx(null); setPlDelAsk(null) }} />
                            <div className="plmenu rowmenu" style={{left: plCtx.x, top: plCtx.y}}>
                              <p className="plmenu-t">{plCtx.p.name} · {plCtx.p.tracks.length} 首</p>
                              <button onClick={() => { const p2 = plCtx.p; setPlCtx(null); setPlDelAsk(null); setPlRename({id: p2.id, name: p2.name}) }}>
                                <span>重命名</span>
                                <em />
                              </button>
                              <button onClick={() => {
                                const p2 = plCtx.p
                                if (plDelAsk !== p2.id) { setPlDelAsk(p2.id); return }
                                deletePlaylist(p2.id)
                              }}>
                                <span className={plDelAsk === plCtx.p.id ? 'danger' : ''}>
                                  {plDelAsk === plCtx.p.id ? '再点一次确认删除' : '删除歌单'}
                                </span>
                                <em>{plDelAsk === plCtx.p.id ? plCtx.p.tracks.length + ' 首' : ''}</em>
                              </button>
                            </div>
                          </>
                        )}

                        {rowMenu && (
                          <>
                            <div className="plmenu-mask" onClick={() => setRowMenu(null)} onContextMenu={(e) => { e.preventDefault(); setRowMenu(null) }} />
                            <div className="plmenu rowmenu" style={{left: rowMenu.x, top: rowMenu.y}}>
                              <p className="plmenu-t">{rowMenu.t.name || rowMenu.t.artist || '未命名'}</p>
                              <button onClick={() => { const t = rowMenu.t; setRowMenu(null); play(t) }}>
                                <span>{cur?.id === rowMenu.t.id && playing ? '暂停' : '播放'}</span>
                                <em />
                              </button>
                              <button onClick={() => { const t = rowMenu.t; setRowMenu(null); enqueue(t) }}>
                                <span>加入待播</span>
                                <em />
                              </button>
                              <button onClick={() => { const m = rowMenu; setRowMenu(null); setPlMenu({t: m.t, x: m.x, y: m.y}) }}>
                                <span>加入歌单…</span>
                                <em />
                              </button>
                              {rowMenu.t.source === 'local' && (
                                <button onClick={() => { const t = rowMenu.t; setRowMenu(null); grabLyric(t) }}>
                                  <span>找歌词（LRCLib）</span>
                                  <em />
                                </button>
                              )}
                              {rowMenu.t.source === 'local' && (
                                <button onClick={() => { const t = rowMenu.t; setRowMenu(null); revealTrack(t) }}>
                                  <span>定位文件</span>
                                  <em>文件夹</em>
                                </button>
                              )}
                              <button onClick={() => { const t = rowMenu.t; setRowMenu(null); fav(t) }}>
                                <span>{lib.some((x) => x.id === rowMenu.t.id) ? '取消喜欢' : '喜欢'}</span>
                                <em />
                              </button>
                            </div>
                          </>
                        )}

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
                                      onClick={() => { const id = newPlaylist('', undefined, pickedSel()); setBulkPl(null); if (id) openPl(id) }}>
                                ＋ 新建歌单并加入
                              </button>
                            </div>
                          </>
                        )}
        </div>
      ) : (
      <div className={'skin-page' + (skinWide ? '' : ' one-col') + (showLrc ? '' : ' only-left') + (lyrMax ? ' lyr-max' : '')
                      + (mainW < 520 ? ' narrow-main' : '')
                      + (skinWide && showLrc && !lyrMax && mainW < 520 ? ' compact-main' : '')}
           style={{ ['--sk-main-w' as any]: mainW + 'px' }}>
        <div className="sk-col">
        {/* ── 主窗口 ── */}
        <section className="sk-panel sk-win">
          <div className="sk-title">
            <img src={logoHulu} alt="" />
            <span className="t">千千静听</span>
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

            <button className={'sk-wb sk-pool' + (poolOn ? ' on' : '')} onClick={togglePool}
                    title={(poolOn ? '空封面用内置黑胶：开' : '空封面用内置黑胶：关') + '（点一下切换）'}
                    aria-pressed={poolOn}>
              <PoolIcon size={11} />
            </button>
            <button className="sk-wb sk-skin-sw" title={'切换皮肤（当前：' + skinName + '）'}
                    onClick={switchSkin}><Fi n="layers" size={13} /></button>
          </div>

          <div className="sk-body">
            <Visualizer ensure={ensureVis} playing={playing} />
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
                {/* 置顶 / 桌面歌词 已挪到右上角窗口按钮那一排（见 mygo-winctl） */}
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
              <span className="sk-ver">v{settings?.version || '—'}</span>
            <span className="t">{skinTheme === 'tt' || skinTheme === 'hifi' || skinTheme === 'steel' || skinTheme === 'neon' ? 'EQUALIZER 均衡器' : '均衡器'}</span>
              <div className="sk-eq-on">
                <button className={eqOn ? 'on' : 'off'} title="开关均衡器（真实作用于音频）" onClick={toggleEq}>ON</button>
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

        {/* ── 歌词秀（大面板收起时的一列小面板：点开大面板，✕ 整块收起） ── */}
        {!showLrc && !lyrHidden && (
          <section className="sk-panel sk-lyr sk-lyr-inline">
            <div className="sk-title">
              <span className="t">{skinTheme === 'tt' || skinTheme === 'hifi' || skinTheme === 'steel' || skinTheme === 'neon' ? 'LYRIC 歌词秀' : '歌词秀'}</span>
              <span style={{ fontSize: 10.5, color: '#b7bff0' }}>{isLive ? '电台无歌词' : ''}</span>
              <div className="sk-win-btns">
                <button className="sk-wb" title="展开大歌词秀（占用右侧一整列）"
                        onClick={toggleLrc}><Fi n="maximize-2" size={11} /></button>
                <button className="sk-wb" title="收起歌词秀（整块收起，播放列表自动上移）"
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
            <span className="t">{skinTheme === 'tt' || skinTheme === 'hifi' || skinTheme === 'steel' || skinTheme === 'neon' ? 'PLAYLIST 播放列表' : '播放列表'}</span>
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
            <button className={tab === 'search' ? 'on' : ''} onClick={() => setTab('search')}><Fi n="search" size={12} /><span>搜索</span></button>
            <button className={tab === 'local' ? 'on' : ''}
                    onClick={openLocal}><Fi n="folder" size={12} /><span>本地音乐</span></button>
            <button className={tab === 'queue' ? 'on' : ''} onClick={() => setTab('queue')}><Fi n="list" size={12} /><span>待播</span></button>
            <div className="sk-search">
              <Fi n="search" size={12} />
              <input value={q} placeholder="搜歌、歌手" onChange={(e) => setQ(e.target.value)}
                     onKeyDown={(e) => e.key === 'Enter' && doSearch()} />
              <button onClick={doSearch} disabled={!q.trim()} title={loading ? '搜索中 · 改关键词再点可立刻重搜' : '搜索'}>{loading ? '…' : '搜'}</button>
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
              <span className="t">{skinTheme === 'tt' || skinTheme === 'hifi' || skinTheme === 'steel' || skinTheme === 'neon' ? 'LYRIC 歌词秀' : '歌词秀'}</span>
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
          poolOn={poolOn}
          onPool={togglePool}
        />
      )}

      <audio
        ref={audio}
        crossOrigin="anonymous"
        onTimeUpdate={(e) => {
          const ms = (e.target as HTMLAudioElement).currentTime * 1000
          posLive.current = ms
          setPos(ms)
        }}
        onDurationChange={(e) => {
          const d = (e.target as HTMLAudioElement).duration
          setDur(isFinite(d) ? d * 1000 : 0)
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={onEnded}
        onError={() => { setErr('这条音频播不了（可能是 VIP 曲、无版权，或电台暂时连不上）'); setPlaying(false) }}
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
          <span className="stale-txt">
            「{staleTrack.name}」的文件已经不在了，留着它每次点都会报错
          </span>
          <button className="ghost-btn danger" onClick={dropStaleTrack}>从曲库移除</button>
          <button className="ghost-btn" onClick={() => setStaleTrack(null)}>先留着</button>
        </div>
      )}
      {signInReq && <SignInModal req={signInReq} onClose={() => setSignInReq(null)} />}
    </div>
  )
}
