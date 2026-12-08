/* 磁带机皮肤的核心视图：一台自绘的卡带机（CassetteDeck）
   之所以「像在放」，只靠三条规则（与原 Compact Cassette Player 一致）：
   1) 两卷半径随进度此消彼长；
   2) 两卷转速是反比 —— 带多的一卷转得慢（等线速度，不是匀速转盘）；
   3) 卷轴索引标跟着转，暂停时定格。
   全部用 Canvas 矢量画，不引任何位图，因此可随皮肤换色、零版权负担。 */
import { useEffect, useRef } from 'react'

export type CassetteDeckProps = {
  title?: string
  artist?: string
  pos?: number          // 毫秒
  dur?: number          // 毫秒
  playing?: boolean
  isLive?: boolean
}

/* 极简 props 兜底：SkinView 传进来的都是 any，这里保证拿到数字 */
const num = (v: any) => (typeof v === 'number' && isFinite(v) ? v : 0)

// 设计稿几何（卡带 1000 × 643，与原素材 509:327 同比例）
const DW = 1000
const DH = 643
const HUB_L = 293
const HUB_R = 705
const HUB_Y = 285
const HUB_RAD = 107
const MAX_RAD = 250

// 原算法常量：空轴周长 1452、满卷 1980；速度（度/秒）= 360000 / (1452 + 剩余带长)
const HUB_C = 1452
const TAPE_C = 1980

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v)

const FONT = 'system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif'
const MONO = 'ui-monospace,"SF Mono",Menlo,Consolas,monospace'

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const k = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + k, y)
  ctx.lineTo(x + w - k, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + k)
  ctx.lineTo(x + w, y + h - k)
  ctx.quadraticCurveTo(x + w, y + h, x + w - k, y + h)
  ctx.lineTo(x + k, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - k)
  ctx.lineTo(x, y + k)
  ctx.quadraticCurveTo(x, y, x + k, y)
  ctx.closePath()
}

/* 皮肤配色：由 skin.css 的 .skin[data-skin="casse"] 注入，缺了就吃这套兜底 */
const readVar = (el: HTMLElement, n: string, fb: string) =>
  (getComputedStyle(el).getPropertyValue(n).trim() || fb)

// 超出宽度就截断加省略号
function fit(ctx: CanvasRenderingContext2D, s: string, max: number) {
  if (max <= 0) return ''
  if (ctx.measureText(s).width <= max) return s
  let t = s
  while (t.length > 1 && ctx.measureText(t + '…').width > max) t = t.slice(0, -1)
  return t + '…'
}

export default function CassetteDeck(p: CassetteDeckProps) {
  const box = useRef<HTMLDivElement | null>(null)
  const cv = useRef<HTMLCanvasElement | null>(null)
  const aL = useRef(0)      // 左卷角度
  const aR = useRef(0)      // 右卷角度
  const last = useRef(0)
  const raf = useRef(0)
  const live = useRef(p)
  const api = useRef<{ paint: () => void; start: () => void } | null>(null)

  live.current = p

  useEffect(() => {
    const el = box.current
    const canvas = cv.current
    if (!el || !canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let W = 0, H = 0, dpr = 1

    const paint = () => {
      const q = live.current
      const dur = num(q.dur)
      const pos = Math.min(num(q.pos), dur || Infinity)
      const pct = dur > 0 ? clamp(pos / dur, 0, 1) : 0

      // 配色：皮肤变量 → 兜底（深灰塑料壳 + 琥珀字）
      const acc = readVar(el, '--cas-acc', '#f0a03c')
      const shellHi = readVar(el, '--cas-shell-hi', '#3d434a')
      const shellLo = readVar(el, '--cas-shell-lo', '#191c20')
      const ink = readVar(el, '--cas-ink', '#1b1e21')
      const label = readVar(el, '--cas-label', '#f3eddc')
      const tape = readVar(el, '--cas-tape', '#2b231d')

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, W, H)
      if (W < 4 || H < 4) return

      // 卡带尺寸：宽度占 94%，竖向略偏上，下面留一点走带机构的位置
      const cw = W * 0.94
      const ch = cw * DH / DW
      const cx = (W - cw) / 2
      const cy = (H - ch) * 0.48
      const u = cw / DW
      const gx = (x: number) => cx + x * u
      const gy = (y: number) => cy + y * u

      // ── 壳体 ──
      ctx.save()
      ctx.shadowColor = 'rgba(0,0,0,.55)'
      ctx.shadowBlur = cw * 0.06
      ctx.shadowOffsetY = cw * 0.022
      rr(ctx, cx, cy, cw, ch, 30 * u)
      ctx.fillStyle = shellLo
      ctx.fill()
      ctx.restore()

      ctx.save()
      rr(ctx, cx, cy, cw, ch, 30 * u)
      ctx.clip()
      const shellG = ctx.createLinearGradient(0, cy, 0, cy + ch)
      shellG.addColorStop(0, shellHi)
      shellG.addColorStop(0.42, shellLo)
      shellG.addColorStop(1, shellHi)
      ctx.fillStyle = shellG
      ctx.fillRect(cx, cy, cw, ch)

      // 顶部一道横向高光，塑料感
      const gloss = ctx.createLinearGradient(0, cy, 0, cy + ch * 0.30)
      gloss.addColorStop(0, 'rgba(255,255,255,.16)')
      gloss.addColorStop(1, 'rgba(255,255,255,0)')
      ctx.fillStyle = gloss
      ctx.fillRect(cx, cy, cw, ch * 0.30)

      // 观察窗：两卷共用一条圆角带（原素材是两个圆孔，这里做成一条更现代）
      const winTop = gy(118)
      const winBot = gy(430)
      rr(ctx, gx(96), winTop, (DW - 192) * u, winBot - winTop, 120 * u)
      ctx.fillStyle = 'rgba(0,0,0,.42)'
      ctx.fill()
      ctx.restore()

      // ── 两卷（画在窗口里，裁到窗口形状内）──
      const packL = HUB_RAD + (1 - pct) * (MAX_RAD - HUB_RAD)
      const packR = HUB_RAD + pct * (MAX_RAD - HUB_RAD)
      ctx.save()
      rr(ctx, gx(96), winTop, (DW - 192) * u, winBot - winTop, 120 * u)
      ctx.clip()
      wheel(gx(HUB_L), gy(HUB_Y), packL * u, HUB_RAD * u, aL.current, acc, tape, ctx)
      wheel(gx(HUB_R), gy(HUB_Y), packR * u, HUB_RAD * u, aR.current, acc, tape, ctx)
      ctx.restore()

      // 窗口内壁的暗边 + 上沿反光
      ctx.save()
      rr(ctx, gx(96), winTop, (DW - 192) * u, winBot - winTop, 120 * u)
      ctx.lineWidth = Math.max(1, 5 * u)
      ctx.strokeStyle = 'rgba(0,0,0,.55)'
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(gx(150), winTop + 7 * u)
      ctx.lineTo(gx(DW - 150), winTop + 7 * u)
      ctx.lineWidth = Math.max(0.8, 2.4 * u)
      ctx.strokeStyle = 'rgba(255,255,255,.20)'
      ctx.stroke()
      ctx.restore()

      // ── 纸标 ──
      const lx = gx(76), ly = gy(462), lw = (DW - 152) * u, lh = 108 * u
      ctx.save()
      ctx.shadowColor = 'rgba(0,0,0,.35)'
      ctx.shadowBlur = 8 * u
      rr(ctx, lx, ly, lw, lh, 5 * u)
      ctx.fillStyle = label
      ctx.fill()
      ctx.restore()
      rr(ctx, lx, ly, lw, lh, 5 * u)
      ctx.lineWidth = Math.max(0.6, 1.2 * u)
      ctx.strokeStyle = 'rgba(0,0,0,.22)'
      ctx.stroke()

      // 左侧 A 面
      const chipW = 54 * u
      ctx.save()
      rr(ctx, lx + 10 * u, ly + 14 * u, chipW, lh - 28 * u, 4 * u)
      ctx.fillStyle = acc
      ctx.fill()
      ctx.fillStyle = 'rgba(0,0,0,.66)'
      ctx.font = `800 ${Math.round(40 * u)}px ${FONT}`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('A', lx + 10 * u + chipW / 2, ly + lh / 2)
      ctx.textAlign = 'left'
      ctx.restore()

      // 曲名 / 艺人
      const tx = lx + 10 * u + chipW + 18 * u
      const tw = lx + lw - 16 * u - tx
      ctx.save()
      ctx.beginPath()
      ctx.rect(tx, ly + 10 * u, tw, lh - 20 * u)
      ctx.clip()
      ctx.fillStyle = ink
      ctx.textBaseline = 'middle'
      ctx.font = `700 ${Math.round(34 * u)}px ${FONT}`
      ctx.fillText(fit(ctx, q.title || '未在播放', tw), tx, ly + lh * 0.35)
      ctx.fillStyle = 'rgba(27,30,33,.58)'
      ctx.font = `${Math.round(24 * u)}px ${FONT}`
      ctx.fillText(fit(ctx, q.artist || '未知歌手', tw), tx, ly + lh * 0.72)
      ctx.restore()

      // 角上小字：型号 + 类型
      ctx.save()
      ctx.fillStyle = 'rgba(255,255,255,.30)'
      ctx.font = `600 ${Math.round(19 * u)}px ${MONO}`
      ctx.textAlign = 'right'
      ctx.textBaseline = 'middle'
      ctx.fillText('C-90 · TYPE II · HULU', gx(DW - 60), gy(64))
      ctx.textAlign = 'left'
      ctx.restore()

      // 状态灯 + 计时（琥珀）
      const ledX = gx(78), ledY = gy(64)
      ctx.save()
      ctx.beginPath()
      ctx.arc(ledX, ledY, 9 * u, 0, Math.PI * 2)
      ctx.fillStyle = q.playing ? acc : 'rgba(255,255,255,.16)'
      ctx.fill()
      if (q.playing) {
        ctx.beginPath()
        ctx.arc(ledX, ledY, 20 * u, 0, Math.PI * 2)
        const gl = ctx.createRadialGradient(ledX, ledY, 0, ledX, ledY, 20 * u)
        gl.addColorStop(0, withA(acc, 0.45))
        gl.addColorStop(1, withA(acc, 0))
        ctx.fillStyle = gl
        ctx.fill()
      }
      ctx.fillStyle = q.isLive ? acc : 'rgba(255,255,255,.72)'
      ctx.font = `600 ${Math.round(21 * u)}px ${MONO}`
      ctx.textBaseline = 'middle'
      const clock = q.isLive ? 'LIVE' : (dur > 0 ? clockOf(pos) + ' / ' + clockOf(dur) : '--:--')
      ctx.fillText(clock, ledX + 22 * u, ledY + 1 * u)
      ctx.restore()

      // ── 底部走带机构：两个压带轮孔 + 中心定位孔 ──
      const by = gy(DH - 34)
      for (const hx of [228, 772]) {
        ctx.beginPath()
        ctx.arc(gx(hx), by, 26 * u, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(0,0,0,.55)'
        ctx.fill()
        ctx.beginPath()
        ctx.arc(gx(hx), by, 13 * u, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(255,255,255,.10)'
        ctx.fill()
      }
      ctx.beginPath()
      ctx.arc(gx(DW / 2), by, 15 * u, 0, Math.PI * 2)
      ctx.fillStyle = 'rgba(0,0,0,.45)'
      ctx.fill()
    }

    // 一卷：磁带圈 + 带齿轮毂 + 索引标
    const wheel = (x: number, y: number, packR: number, hubR: number,
                   ang: number, acc: string, tape: string, c: CanvasRenderingContext2D) => {
      const outer = Math.max(packR, hubR * 1.02)

      // 磁带圈
      const tg = c.createRadialGradient(x, y, hubR * 0.98, x, y, outer)
      tg.addColorStop(0, shade(tape, 1.25))
      tg.addColorStop(0.55, tape)
      tg.addColorStop(1, shade(tape, 0.72))
      c.beginPath()
      c.arc(x, y, outer, 0, Math.PI * 2)
      c.fillStyle = tg
      c.fill()

      // 带层纹理：几道同心细线，转起来才有「带在绕」的观感
      c.save()
      c.beginPath()
      c.arc(x, y, outer, 0, Math.PI * 2)
      c.arc(x, y, hubR * 1.02, 0, Math.PI * 2, true)
      c.clip()
      const rings = Math.max(2, Math.min(7, Math.round((outer / Math.max(1, hubR) - 1) * 6)))
      c.lineWidth = Math.max(0.5, hubR * 0.012)
      c.strokeStyle = 'rgba(255,255,255,.07)'
      for (let i = 1; i <= rings; i++) {
        const rr2 = hubR * 1.02 + (outer - hubR * 1.02) * (i / (rings + 1))
        c.beginPath()
        c.arc(x, y, rr2, 0, Math.PI * 2)
        c.stroke()
      }
      c.restore()

      c.save()
      c.translate(x, y)
      c.rotate(ang * Math.PI / 180)

      // 白色带齿轮毂
      const hg = c.createLinearGradient(-hubR, -hubR, hubR, hubR)
      hg.addColorStop(0, '#ffffff')
      hg.addColorStop(0.55, '#eef1f3')
      hg.addColorStop(1, '#c6ced4')
      c.beginPath()
      c.arc(0, 0, hubR, 0, Math.PI * 2)
      c.fillStyle = hg
      c.fill()

      // 六齿
      c.fillStyle = 'rgba(118,130,138,.55)'
      for (let i = 0; i < 6; i++) {
        c.save()
        c.rotate(i * Math.PI / 3)
        rr(c, -hubR * 0.20, -hubR * 0.82, hubR * 0.40, hubR * 0.32, hubR * 0.10)
        c.fill()
        c.restore()
      }

      // 中心孔
      c.beginPath()
      c.arc(0, 0, hubR * 0.38, 0, Math.PI * 2)
      c.fillStyle = '#14181c'
      c.fill()

      // 索引标：随转，一眼看出在动
      c.beginPath()
      c.arc(0, 0, hubR * 0.85, -Math.PI * 0.62, -Math.PI * 0.38)
      c.lineWidth = hubR * 0.17
      c.strokeStyle = acc
      c.lineCap = 'round'
      c.stroke()

      c.restore()
    }

    const resize = () => {
      const r = el.getBoundingClientRect()
      if (r.width < 2 || r.height < 2) return
      dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1))
      W = r.width
      H = r.height
      canvas.width = Math.round(W * dpr)
      canvas.height = Math.round(H * dpr)
      canvas.style.width = W + 'px'
      canvas.style.height = H + 'px'
      paint()
    }

    // 30fps 循环：只在播放时跑，暂停就停掉并定格一帧
    let stopped = false
    const loop = (t: number) => {
      if (stopped) return
      const q = live.current
      const dt = last.current ? Math.min(0.1, (t - last.current) / 1000) : 0
      last.current = t
      const dur = num(q.dur)
      if (q.playing && dur > 0) {
        const pct = clamp(num(q.pos) / dur, 0, 1)
        const spdL = 360000 / (HUB_C + TAPE_C * (1 - pct))
        const spdR = 360000 / (HUB_C + TAPE_C * pct)
        aL.current = (aL.current + spdL * dt) % 360
        aR.current = (aR.current + spdR * dt) % 360
      }
      paint()
      if (!q.playing) {
        raf.current = 0
        last.current = 0
        return
      }
      raf.current = requestAnimationFrame(loop)
    }

    const start = () => {
      if (raf.current || !live.current.playing) return
      last.current = 0
      raf.current = requestAnimationFrame(loop)
    }

    api.current = { paint, start }

    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(el)
    start()

    return () => {
      stopped = true
      api.current = null
      ro.disconnect()
      if (raf.current) cancelAnimationFrame(raf.current)
      raf.current = 0
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 暂停/播放切换、拖进度、换歌：立刻补一帧，不必等 rAF 循环
  const prevTitle = useRef(p.title)
  useEffect(() => {
    if (prevTitle.current !== p.title) {
      prevTitle.current = p.title
      aL.current = 0            // 换歌退回起始位
      aR.current = 0
    }
    api.current?.paint()
    if (p.playing) api.current?.start()
  }, [p.pos, p.dur, p.playing, p.title, p.artist])


  return (
    <div ref={box} className="sk-casse" role="img"
         aria-label={'磁带机' + (p.title ? '：' + p.title : '')}>
      <canvas ref={cv} />
    </div>
  )
}

const clockOf = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0')
}

// #rrggbb → 带透明度的 rgba
function withA(c: string, a: number) {
  const s = c.trim()
  if (s.startsWith('#')) {
    let h = s.slice(1)
    if (h.length === 3) h = h.split('').map((x) => x + x).join('')
    const n = parseInt(h, 16)
    if (isNaN(n)) return 'rgba(240,160,60,' + a + ')'
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')'
  }
  const m = s.match(/rgba?\(([^)]+)\)/)
  if (m) {
    const v = m[1].split(',').map((x) => x.trim())
    return 'rgba(' + v[0] + ',' + v[1] + ',' + v[2] + ',' + a + ')'
  }
  return 'rgba(240,160,60,' + a + ')'
}

// 变亮/变暗一个颜色（k>1 变亮）
function shade(c: string, k: number) {
  const s = c.trim()
  const m = s.startsWith('#')
    ? (() => {
        let h = s.slice(1)
        if (h.length === 3) h = h.split('').map((x) => x + x).join('')
        const n = parseInt(h, 16)
        return isNaN(n) ? null : [(n >> 16) & 255, (n >> 8) & 255, n & 255]
      })()
    : (() => {
        const mm = s.match(/rgba?\(([^)]+)\)/)
        if (!mm) return null
        const v = mm[1].split(',').map((x) => parseFloat(x))
        return [v[0], v[1], v[2]]
      })()
  if (!m) return c
  const f = (x: number) => Math.max(0, Math.min(255, Math.round(x * k)))
  return 'rgb(' + f(m[0]) + ',' + f(m[1]) + ',' + f(m[2]) + ')'
}