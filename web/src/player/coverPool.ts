/* 内置图床的前端一侧。

   exe 里嵌了 11 张黑胶唱机封面（见 standalone/qianqian/coverpool.go，挂在
   /cover/ 下）。插件、电台、本地文件经常只回来空 artwork，界面上就是一排
   灰色空框。这里按曲目 id 算一个稳定哈希挑一张，所以：

     - 同一首歌每次开机、每个界面都是同一张（不会闪、也不会换色）
     - 相邻几首歌基本不会撞同一张（FNV-1a 打散得够匀）
     - 已经有封面的曲目原样不动，封面池只在 cover 为空时兜底

   图片 URL 用相对路径 /cover/xxx.jpg：页面本身就是从本地服务那个 origin
   加载的，相对路径自动带对端口，不需要知道端口号。 */

export const COVER_POOL_SIZE = 11

// 开关：设置页那个「空封面用内置黑胶」。和主题一样存在 localStorage，
// 模块加载时同步读，这样后端第一次返回数据之前就已经知道要不要兜底。
const POOL_KEY = 'hulu-pool'

let poolEnabled = true
try {
  poolEnabled = localStorage.getItem(POOL_KEY) !== '0'
} catch { /* 非浏览器环境（单测）就按默认开 */ }

export function setPoolEnabled(v: boolean): void {
  poolEnabled = v
}

export function isPoolEnabled(): boolean {
  return poolEnabled
}

// FNV-1a 32 位：短、无依赖、对短字符串（曲目 id）离散性够用
function fnv1a(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

// poolCover 按 seed 挑一张池内封面（1..COVER_POOL_SIZE）。
export function poolCover(seed: string): string {
  const idx = (fnv1a(seed || '') % COVER_POOL_SIZE) + 1
  return `/cover/vinyl-${String(idx).padStart(2, '0')}.jpg`
}

// fallbackCover 给「不是标准曲目形状」的界面元素（插件首页卡片、专辑卡、
// 歌单卡、详情列表）用：开关关着就回空串，调用方按空封面画占位图标。
export function fallbackCover(seed: string): string {
  return poolEnabled ? poolCover(seed) : ''
}

// coverFor：给「可以是任何东西」的条目（专辑卡、歌单、艺人、插件卡片）取封面。
// 有原图用原图；没有就按 seed 从池里挑一张——开关关着时回空串，调用方自己画占位。
export function coverFor(seed: string, cover?: string): string {
  if (cover) return cover
  return fallbackCover(seed || '')
}

// withPoolCover 给没有封面的曲目补一张池内封面；有封面的原样返回同一个对象
// （引用不变，React 的 diff 和拖动排序都靠这个）。
export function withPoolCover<T extends {cover?: string; id?: string; name?: string; artist?: string}>(t: T): T {
  if (!t || t.cover || !poolEnabled) return t
  return {...t, cover: poolCover(t.id || `${t.name || ''}|${t.artist || ''}`)}
}

/* 兜底补封面只靠各处手动 map(withPoolCover) 容易漏：曲目会从 Search /
   Library / Playlists / LocalLibrary / Stations… 十几个方法回来，界面上一共
   二十来处渲染封面，任何一处漏了就是灰空框。所以再做一道「入口统一兜底」：
   后端方法返回的对象树里，凡是 cover 为空字符串的节点，就地补一张池内封面。

   为什么就地改而不是复制：Wails 每次调用都返回新对象，改它不影响别的状态；
   而已经有封面的对象连新建都省了，保持引用不变，React 的 memo / 拖动排序
   不会因为引用变了而重算。 */

const FILL_DEPTH = 5

export function fillCoversDeep<T>(root: T): T {
  if (!poolEnabled) return root
  walk(root, 0)
  return root
}

function walk(node: any, depth: number): void {
  if (!node || typeof node !== 'object' || depth > FILL_DEPTH) return
  if (Array.isArray(node)) {
    for (const it of node) walk(it, depth + 1)
    return
  }
  // 只处理普通字面量对象，Date/Map 这些不碰
  const proto = Object.getPrototypeOf(node)
  if (proto !== Object.prototype && proto !== null) return
  for (const k of Object.keys(node)) {
    const v = node[k]
    if (k === 'cover' && typeof v === 'string' && v === '') {
      node[k] = poolCover(node.id || `${node.name || ''}|${node.artist || ''}`)
      continue
    }
    walk(v, depth + 1)
  }
  // 极少见但确实会出现的形态：对象压根没带 cover 字段（老插件、旧缓存）。
  // 有 id 的条目一律补上（曲目、专辑、歌单、电台都是这个形状）。
  if (!('cover' in node) && typeof node.id === 'string') {
    node.cover = poolCover(node.id)
  }
}
