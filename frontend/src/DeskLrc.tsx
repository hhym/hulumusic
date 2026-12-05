/* 桌面歌词窗口的页面（独立窗口，由 Go 侧 DeskLrc 建出来，URL 带 ?desklrc=1）。

   这扇窗只负责显示：歌词解析留在主窗口，那边每换一句就调 DeskLrcText 推过来，
   Go 侧再 Eval 这里的 window.__dl(line, title)。

   透明是窗口级的（WindowOptions.Transparent），所以页面底色必须全透明，
   不留一点 rgba，否则桌面上会出现一块灰。拖动用 CSS --app-region: drag。

   三件和「看得清」有关的事：
   1. 长句不截断 —— 一行歌词 20 个字很常见，620px 宽塞不下时整句省略号截掉
      就只剩半句话，没法看。先按分隔符折成两行（player/lrcsplit.ts），两行
      还装不下再整行等比缩，下限 0.35。
   2. 滚轮调字号 —— 缩到 0.5 倍还是看不清就整体调大，字号记在 Go 那边
      （desklrc-win.json），下次开窗按 URL 的 fs 参数带回来。
   3. 双击关窗 —— 置顶小窗压住桌面上的东西时，不用回主界面也能收掉。
      双击自己数（tap()），因为第一下常被系统拿去激活窗口，onDoubleClick
      在真机上并不总触发；右上角还有一个常显淡化的 ×。

   拖动只给左边那条 16px 的竖条（.dl-grip）。以前整窗设 --app-region:drag，
   结果双击被 Windows 当成「点标题栏」先最大化（那张 1936×1056 的尺寸还被
   记进了 desklrc-win.json），紧接着才轮到这里的 onDoubleClick 收窗 ——
   闪一下全屏再消失。正文区域保持可点，双击才真的只是关窗。
*/

import {useEffect, useRef, useState} from 'react'
import {splitLrc} from './player/lrcsplit'

const F_MIN = 18
const F_MAX = 48
// 底板的左右内边距（style.css 里 .dl-plate 的 padding），算可用宽度时要减掉
const PLATE_PAD = 22 + 34

function clampF(n: number) {
  return Math.max(F_MIN, Math.min(F_MAX, n))
}

function fsFromURL() {
  const v = Number(new URLSearchParams(location.search).get('fs'))
  return Number.isFinite(v) && v > 0 ? clampF(v) : 30
}

export default function DeskLrc() {
  const [line, setLine] = useState('')
  const [title, setTitle] = useState('')
  const [fs, setFs] = useState(fsFromURL)
  const [parts, setParts] = useState<string[]>([''])
  const plateRef = useRef<HTMLDivElement | null>(null)
  const lineRefs = useRef<Array<HTMLDivElement | null>>([])
  // 双击自己数：这扇窗点第一下往往被系统拿去「激活窗口」，页面收不到，
  // 于是 onDoubleClick 常常不触发（真机上就是点两下没反应）。
  const lastTap = useRef(0)

  // 收窗只发一次：双击会连带触发两次 click/dblclick，重复打到 /desklrc/off
  // 虽然幂等，但把 Go 侧的「已关」日志刷成两条，排障时容易看花。
  const closingRef = useRef(false)
  function close() {
    if (closingRef.current) return
    closingRef.current = true
    fetch('/desklrc/off').catch(() => { closingRef.current = false })
  }
  function tap() {
    const now = Date.now()
    if (now - lastTap.current < 480) { lastTap.current = 0; close(); return }
    lastTap.current = now
  }

  useEffect(() => {
    // 透明底：html / body 都要清，少一个就会看到窗口底色
    for (const el of [document.documentElement, document.body]) {
      el.style.background = 'transparent'
      el.style.overflow = 'hidden'
    }
    document.body.style.margin = '0'
    // 开机自检横条是给主界面排障用的，桌面歌词里留着会挡字
    document.getElementById('bootdiag')?.remove()
    ;(window as any).__dl = (l: string, t: string) => {
      setLine(String(l || ''))
      setTitle(String(t || ''))
    }

    // 滚轮调字号。这扇窗是置顶的，滚动事件不会传出去，preventDefault 只
    // 拦自己这一层，不影响主窗口。
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const next = clampF(fs + (e.deltaY < 0 ? 2 : -2))
      if (next === fs) return
      setFs(next)
      // 写回 Go 侧，下次开窗还记得。失败就只管这一次运行。
      fetch(`/desklrc/zoom?fs=${next}`).catch(() => {})
    }
    window.addEventListener('wheel', onWheel, {passive: false})
    return () => window.removeEventListener('wheel', onWheel)
  }, [fs])

  // 窗口宽度会被外面改（真机上见过 620 变 868），宽度一变就得重新折行，
  // 否则还按老宽度切，句子会溢出到窗口外。
  const [box, setBox] = useState(0)
  useEffect(() => {
    const el = plateRef.current
    if (!el) return
    setBox(el.clientWidth)
    const ro = new ResizeObserver(() => setBox(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // 一行装不下就折成两行（lrcsplit 决定在哪儿断），硬缩到看不清比多一行更糟。
  useEffect(() => {
    setParts(line ? splitLrc(line, fs, box - PLATE_PAD, 2) : [''])
  }, [line, fs, box])

  // 折完还装不下（超长/连着唱三遍那种）再等比缩，下限 0.35。
  useEffect(() => {
    for (const el of lineRefs.current) {
      if (!el) continue
      el.style.transform = ''
      const box = el.clientWidth
      const need = el.scrollWidth
      if (need > box && box > 0) {
        el.style.transform = `scale(${Math.max(0.35, box / need).toFixed(3)})`
      }
    }
  }, [parts, fs, title, box])

  return (
    <div
      className="dl-root"
      onDoubleClick={close}
      onClick={tap}
    >
      <div className="dl-plate" ref={plateRef}>
        {/* 唯一能拖的地方，鼠标移上去会亮起来 */}
        <div className="dl-grip" title="按住这里拖动歌词窗" />
        <button
          className="dl-x"
          title="收掉桌面歌词（双击歌词也一样）"
          onClick={(e) => { e.stopPropagation(); close() }}
        >×</button>
        {title && <div className="dl-title">{title}</div>}
        {line
          ? parts.map((p, i) => (
            <div
              key={i}
              ref={(el) => { lineRefs.current[i] = el }}
              className="dl-line"
              style={{fontSize: `${fs}px`}}
            >{p}</div>
          ))
          : (
            <div
              ref={(el) => { lineRefs.current[0] = el }}
              className="dl-line dim"
              style={{fontSize: `${Math.round(fs * 0.74)}px`}}
            >{title ? '♪ 暂无歌词' : '♪ 未在播放'}</div>
          )}
      </div>
    </div>
  )
}
