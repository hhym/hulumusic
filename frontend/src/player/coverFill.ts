/* 封面池的最后一层兜底：直接补 DOM。

   前面几层（withPoolCover / fillCoversDeep / PluginHome 的 fallbackCover）都是
   「在数据流里补」，问题是界面渲染封面的地方太多 —— 列表行、首页卡片、详情页、
   搜索结果、播放条、节目页……每加一个新界面就得记得再补一次，漏一处就是一排
   灰空框（beta79/beta80 的首页就是这样漏掉的）。

   这一层不看数据，只看成品 DOM：凡是长得像封面、却没有背景图的元素，按它所在
   条目的文字算一个稳定种子，贴一张池内黑胶。所以：

     - 新界面不用再单独接，只要用了 .cover / .home-cover 这些类就自动被兜住
     - 种子取自已渲染出来的文字，同一首歌每次都是同一张，不会闪
     - 开关（设置页「空封面用内置黑胶」）关掉时只摘掉自己贴的那些，原生封面不动

   代价是每次 DOM 变化要扫一遍新增节点，只做一次 querySelectorAll，可接受。 */

import {isPoolEnabled, poolCover} from './coverPool'

// 所有画封面用的容器类（见 style.css）。np-cover / mini-cover-ph 是 <img> 或
// 占位块，也一并处理。
const COVER_SEL = [
  '.cover',
  '.home-cover',
  '.home-tr-cover',
  '.show-cover',
  '.dpl-cover',
  '.dpl-rcover',
  '.np-cover',
  '.np-bg-cover',
  '.mini-cover-ph',
  '.mini',
  '.st-logo',
].join(',')

const MARK = 'poolFilled'

// seedOf 用「最近一层有文字的父节点」当种子：列表行的父节点文字是
// 「歌名 艺人 专辑」，卡片的是「名字 副标题」，同一张卡每次渲染文字都一样。
function seedOf(el: Element): string {
  let p = el.parentElement
  for (let i = 0; i < 3 && p; i++) {
    const txt = (p.textContent || '').replace(/\s+/g, ' ').trim()
    if (txt) return `${txt.slice(0, 80)}#${i}`
    p = p.parentElement
  }
  return 'cover'
}

function isEmptyImage(el: HTMLElement): boolean {
  if (el.tagName === 'IMG') {
    const img = el as HTMLImageElement
    return !img.getAttribute('src') || (img.complete && img.naturalWidth === 0)
  }
  const inline = el.style.backgroundImage
  if (inline && inline !== 'none') return false
  const cs = getComputedStyle(el)
  return !cs.backgroundImage || cs.backgroundImage === 'none'
}

function fillEl(el: HTMLElement): void {
  if (el.dataset[MARK] === '1') return
  if (!isEmptyImage(el)) return
  if (!isPoolEnabled()) return
  const url = poolCover(seedOf(el))
  if (el.tagName === 'IMG') {
    ;(el as HTMLImageElement).src = url
  } else {
    el.style.backgroundImage = `url("${url}")`
    if (!el.style.backgroundSize) {
      el.style.backgroundSize = 'cover'
      el.style.backgroundPosition = 'center'
    }
  }
  el.dataset[MARK] = '1'
  filledCount++
  logFilled()
}

// clearFilled 摘掉本模块贴的所有封面（只有开关关掉时才需要）。
function clearFilled(root: ParentNode): number {
  let n = 0
  root.querySelectorAll<HTMLElement>('[data-pool-filled="1"]').forEach((el) => {
    if (el.tagName === 'IMG') {
      el.removeAttribute('src')
    } else {
      el.style.backgroundImage = ''
    }
    delete el.dataset[MARK]
    n++
  })
  filledCount = Math.max(0, filledCount - n)
  return n
}

function sweep(root: ParentNode): void {
  // 开关关着不是「什么都不做」，而是把之前贴的那些收回去（设置页和顶栏 ◎
  // 都是切换开关即生效，不重新拉一遍列表也能看到灰框回来）。
  if (!isPoolEnabled()) {
    if (clearFilled(root) > 0) logFilled()
    return
  }
  if (root instanceof HTMLElement && root.matches(COVER_SEL)) fillEl(root)
  root.querySelectorAll<HTMLElement>(COVER_SEL).forEach(fillEl)
}

let started = false
let filledCount = 0 // 当前还贴在界面上的张数（关开关会被撤回来，所以要能减）
let logTimer: any = 0

// 兜底到底补了几张，写进 qqjt-boot.log 一行，验收时不用靠截图猜。
function logFilled(): void {
  if (logTimer) return
  logTimer = setTimeout(() => {
    logTimer = 0
    try {
      void fetch('/timing?s=' + encodeURIComponent(`封面兜底 已补${filledCount}张 pool=${isPoolEnabled() ? 1 : 0}`))
    } catch { /* 打点失败不影响界面 */ }
  }, 800)
}

// refillCoverFill 给「设置刚读完」那一刻用：开关初值可能来自 localStorage 的
// 旧值（关着），这时首屏已经画完、没有可填的东西；等 settings.json 把开关
// 拨回开，必须再扫一遍，否则要等下一次 DOM 变化才补。
export function refillCoverFill(): void {
  if (typeof document === 'undefined') return
  sweep(document.body)
  logFilled()
}

export function startCoverFill(): void {
  if (started || typeof document === 'undefined') return
  started = true

  const run = () => {
    sweep(document.body)
    logFilled()
  }
  // 首屏：挂载立刻跑一次，再等两帧（React 提交完、字体排版完）补一次
  run()
  requestAnimationFrame(() => {
    run()
    requestAnimationFrame(run)
  })
  // 图片加载失败（外链封面 404 / 防盗链）也算「没有封面」，换池内图
  document.addEventListener(
    'error',
    (e) => {
      const t = e.target as HTMLElement | null
      if (t && t.tagName === 'IMG' && t.matches(COVER_SEL)) {
        ;(t as HTMLImageElement).removeAttribute('src')
        delete t.dataset[MARK]
        fillEl(t)
      }
    },
    true,
  )

  const mo = new MutationObserver((recs) => {
    if (!isPoolEnabled()) return
    for (const r of recs) {
      if (r.type === 'attributes') {
        const el = r.target as HTMLElement
        // 自己的写入会再触发一次，靠 dataset 标记跳过
        if (el.dataset[MARK] === '1') continue
        if (el.matches(COVER_SEL)) fillEl(el)
        continue
      }
      for (const n of Array.from(r.addedNodes)) {
        if (n.nodeType === 1) sweep(n as Element)
      }
    }
  })
  mo.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['style', 'src'],
  })

  window.addEventListener('hulu-pool-changed', () => {
    if (isPoolEnabled()) run()
    else { clearFilled(document.body); filledCount = 0 }
  })
}
