import {useEffect, useRef} from 'react'

/* 磁带视图（AUDIO 界面）
   一套卡带之所以「像在放」，靠三件事：
   1) 两卷半径随进度此消彼长；
   2) 两卷转速是反比 —— 半径大转得慢，半径小转得快（等线速度）；
   3) 卷轴索引标跟着转，暂停时定格。
   所有形状都用 Canvas 矢量画，不依赖任何位图素材，因此随主题换色、零版权负担。 */

type Props = {
  title: string
  artist: string
  pos: number        // 毫秒
  dur: number        // 毫秒
  playing: boolean
  cover?: string     // 只用来取一个主色，没有也不影响
}

// 卡带内部几何，按设计稿 1000 x 643 归一（宽高比 509:327）
const DW = 1000
const DH = 643
const HUB_L = 293
const HUB_R = 705
const HUB_Y = 285
const HUB_RAD = 107
const MAX_RAD = 250

// 原算法常量：空轴周长 1452、满卷 1980，速度 = 360000 / (1452 + 剩余)
const HUB_C = 1452
const TAPE_C = 1980

const clamp = (v: number, a: number, b: number) => v < a ? a : v > b ? b : v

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

const readVar = (el: HTMLElement, name: string, fb: string) =>
  (getComputedStyle(el).getPropertyValue(name).trim() || fb)

export default function Cassette(p: Props) {
  const box = useRef<HTMLDivElement | null>(null)
  const cv = useRef<HTMLCanvasElement | null>(null)
  const aL = useRef(0)          // 左卷角度
  const aR = useRef(0)          // 右卷角度
  const last = useRef(0)
  const raf = useRef(0)
  const live = useRef(p)        // 给 raf 循环读最新值，避免每帧重建闭包

  live.current = p

  useEffect(() => {
    const el = box.current
    const canvas = cv.current
    if (!el || !canvas) return

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let W = 0, H = 0, dpr = 1

    const resize = () => {
      const r = el.getBoundingClientRect()
      if (r.width < 2) return
      dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1))
      W = r.width
      H = r.height
      canvas.width = Math.round(W * dpr)
      canvas.height = Math.round(H * dpr)
      canvas.style.width = W + 'px'
      canvas.style.height = H + 'px'
      paint()
    }

    const paint = () => {
      const q = live.current
      const pct = q.dur > 0 ? clamp(q.pos / q.dur, 0, 1) : 0
      const acc = readVar(el, '--np-acc', '#7c8cff')
      const dim = readVar(el, '--np-dim', 'rgba(200,208,230,.62)')
      const panel = readVar(el, '--np-track', 'rgba(255,255,255,.08)')

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, W, H)

      // 机身底板：跟主题走的暗面
      ctx.save()
      rr(ctx, 0, 0, W, H, 14)
      ctx.clip()
      const bgGrad = ctx.createLinearGradient(0, 0, 0, H)
      bgGrad.addColorStop(0, panel)
      bgGrad.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = bgGrad
      ctx.fillRect(0, 0, W, H)
      const glow = ctx.createRadialGradient(W * 0.5, H * 0.30, 0, W * 0.5, H * 0.30, W * 0.72)
      glow.addColorStop(0, hexA(acc, 0.16))
      glow.addColorStop(1, hexA(acc, 0))
      ctx.fillStyle = glow
      ctx.fillRect(0, 0, W, H)
      ctx.restore()

      // 卡带尺寸：宽度占 88%，整体略偏上，下面留给走带机构
      const cw = W * 0.88
      const ch = cw * DH / DW
      const cx = (W - cw) / 2
      const cy = H * 0.5 - ch * 0.56
      const u = cw / DW          // 设计单位 → 屏幕像素

      // 投影
      ctx.save()
      ctx.shadowColor = 'rgba(0,0,0,.42)'
      ctx.shadowBlur = cw * 0.07
      ctx.shadowOffsetY = cw * 0.035
      rr(ctx, cx, cy, cw, ch, 26 * u)
      ctx.fillStyle = '#dfe4e8'
      ctx.fill()
      ctx.restore()

      const gx = (x: number) => cx + x * u
      const gy = (y: number) => cy + y * u

      // 壳体：上亮下暗的塑料
      const shell = ctx.createLinearGradient(0, cy, 0, cy + ch)
      shell.addColorStop(0, '#f4f6f7')
      shell.addColorStop(0.45, '#e3e8ea')
      shell.addColorStop(1, '#c9d0d4')
      rr(ctx, cx, cy, cw, ch, 26 * u)
      ctx.fillStyle = shell
      ctx.fill()
      ctx.lineWidth = Math.max(1, 2 * u)
      ctx.strokeStyle = 'rgba(30,40,46,.30)'
      ctx.stroke()

      // 四角螺丝
      for (const [sx, sy] of [[40, 40], [DW - 40, 40], [40, DH - 40], [DW - 40, DH - 40]]) {
        ctx.beginPath()
        ctx.arc(gx(sx), gy(sy), 15 * u, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(70,80,86,.20)'
        ctx.fill()
        ctx.beginPath()
        ctx.arc(gx(sx), gy(sy), 9 * u, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(70,80,86,.35)'
        ctx.fill()
      }

      // 两卷：磁带圈 + 卷轴
      const packL = HUB_RAD + (1 - pct) * (MAX_RAD - HUB_RAD)
      const packR = HUB_RAD + pct * (MAX_RAD - HUB_RAD)
      wheel(ctx, gx(HUB_L), gy(HUB_Y), packL * u, HUB_RAD * u, aL.current, acc, true)
      wheel(ctx, gx(HUB_R), gy(HUB_Y), packR * u, HUB_RAD * u, aR.current, acc, false)

      // 纸标：曲名 + 歌手
      const lx = gx(70), ly = gy(415), lw = (DW - 140) * u, lh = 96 * u
      rr(ctx, lx, ly, lw, lh, 4 * u)
      ctx.fillStyle = '#fbfbf8'
      ctx.fill()
      ctx.lineWidth = Math.max(0.6, 1 * u)
      ctx.strokeStyle = 'rgba(0,0,0,.16)'
      ctx.stroke()

      // 左侧 A 面标记
      ctx.fillStyle = acc
      ctx.font = `700 ${Math.round(34 * u)}px system-ui,-apple-system,"Segoe UI",sans-serif`
      ctx.textBaseline = 'middle'
      ctx.fillText('A', lx + 16 * u, ly + lh * 0.56)

      // 文字区
      const tx = lx + 62 * u
      const tw = lw - 76 * u
      ctx.save()
      ctx.beginPath()
      ctx.rect(tx, ly + 8 * u, tw, lh - 16 * u)
      ctx.clip()
      ctx.fillStyle = '#2b2f33'
      ctx.font = `600 ${Math.round(30 * u)}px system-ui,-apple-system,"Segoe UI",sans-serif`
      ctx.fillText(fit(ctx, p.title || '未在播放', tw), tx, ly + 32 * u)
      ctx.fillStyle = 'rgba(43,47,51,.58)'
      ctx.font = `${Math.round(21 * u)}px system-ui,-apple-system,"Segoe UI",sans-serif`
      ctx.fillText(fit(ctx, p.artist || '未知歌手', tw), tx, ly + 68 * u)
      ctx.restore()

      // 底部走带机构：压带轮 + 导柱
      const by = gy(DH - 60)
      ctx.save()
      rr(ctx, gx(150), by - 26 * u, (DW - 300) * u, 68 * u, 14 * u)
      ctx.fillStyle = 'rgba(46,54,60,.16)'
      ctx.fill()
      ctx.restore()
      for (const [hx, hr] of [[300, 20], [500, 26], [700, 20]]) {
        ctx.beginPath()
        ctx.arc(gx(hx), by + 8 * u, hr * u, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(46,54,60,.28)'
        ctx.fill()
        ctx.beginPath()
        ctx.arc(gx(hx), by + 8 * u, hr * 0.5 * u, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(20,26,30,.42)'
        ctx.fill()
      }

      // 品牌小字
      ctx.fillStyle = 'rgba(60,70,76,.42)'
      ctx.font = `600 ${Math.round(15 * u)}px system-ui,sans-serif`
      ctx.textAlign = 'right'
      ctx.fillText('HULU', gx(DW - 44), gy(DH - 26))
      ctx.textAlign = 'left'

      // 机身底部一行走带状态（跟随主题的弱色）
      ctx.fillStyle = dim
      ctx.font = `${Math.round(Math.max(10, W * 0.030))}px system-ui,sans-serif`
      ctx.textAlign = 'center'
      const state = q.playing ? 'PLAY ▶' : (q.dur > 0 ? 'PAUSE ❚❚' : 'STOP ■')
      ctx.fillText(state, W / 2, H * 0.955)
      ctx.textAlign = 'left'
    }

    // 一卷：磁带圈 + 带齿卷轴 + 索引标
    const wheel = (ctx: CanvasRenderingContext2D, x: number, y: number,
                   packR: number, hubR: number, ang: number, acc: string, left: boolean) => {
      // 半透明观察窗
      ctx.beginPath()
      ctx.arc(x, y, Math.max(packR, hubR) * 1.02, 0, Math.PI * 2)
      ctx.fillStyle = 'rgba(16,20,24,.13)'
      ctx.fill()

      // 磁带圈：环
      const tape = ctx.createRadialGradient(x, y, hubR * 0.98, x, y, Math.max(packR, hubR * 1.01))
      tape.addColorStop(0, '#332a23')
      tape.addColorStop(0.75, '#251e19')
      tape.addColorStop(1, '#3d322a')
      ctx.beginPath()
      ctx.arc(x, y, Math.max(packR, hubR * 1.01), 0, Math.PI * 2)
      ctx.fillStyle = tape
      ctx.fill()
      // 把轴心挖空
      ctx.save()
      ctx.globalCompositeOperation = 'destination-out'
      ctx.beginPath()
      ctx.arc(x, y, hubR * 0.99, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()

      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(ang)

      // 白色带齿轮毂
      ctx.beginPath()
      ctx.arc(0, 0, hubR, 0, Math.PI * 2)
      const hub = ctx.createLinearGradient(-hubR, -hubR, hubR, hubR)
      hub.addColorStop(0, '#ffffff')
      hub.addColorStop(0.55, '#eef1f3')
      hub.addColorStop(1, '#c8cfd4')
      ctx.fillStyle = hub
      ctx.fill()

      // 六齿
      ctx.fillStyle = 'rgba(120,132,140,.55)'
      for (let i = 0; i < 6; i++) {
        ctx.save()
        ctx.rotate(i * Math.PI / 3)
        rr(ctx, -hubR * 0.20, -hubR * 0.80, hubR * 0.40, hubR * 0.30, hubR * 0.10)
        ctx.fill()
        ctx.restore()
      }

      // 中心孔
      ctx.beginPath()
      ctx.arc(0, 0, hubR * 0.40, 0, Math.PI * 2)
      ctx.fillStyle = '#161b20'
      ctx.fill()

      // 索引标：随转，用来一眼看出在动
      ctx.beginPath()
      ctx.arc(0, 0, hubR * 0.86, -Math.PI * 0.62, -Math.PI * 0.38)
      ctx.lineWidth = hubR * 0.18
      ctx.strokeStyle = acc
      ctx.lineCap = 'round'
      ctx.stroke()

      ctx.restore()

      // 玻璃高光
      ctx.save()
      ctx.beginPath()
      ctx.arc(x, y, Math.max(packR, hubR) * 1.02, Math.PI * 1.08, Math.PI * 1.42)
      ctx.strokeStyle = 'rgba(255,255,255,.55)'
      ctx.lineWidth = Math.max(1, hubR * 0.07)
      ctx.stroke()
      ctx.restore()
    }

    const tick = (t: number) => {
      const q = live.current
      const dt = last.current ? Math.min(0.1, (t - last.current) / 1000) : 0
      last.current = t
      if (q.playing && q.dur > 0) {
        const pct = clamp(q.pos / q.dur, 0, 1)
        // 反比转速：360000 / (空轴 + 剩余)，单位 度/秒
        const spdL = 360000 / (HUB_C + TAPE_C * (1 - pct))
        const spdR = 360000 / (HUB_C + TAPE_C * pct)
        aL.current = (aL.current + spdL * dt) % 360
        aR.current = (aR.current + spdR * dt) % 360
      }
      paint()
      raf.current = requestAnimationFrame(tick)
    }

    // 稳定 30fps：只在一帧结束时决定要不要继续
    let stopped = false
    const loop = (t: number) => {
      if (stopped) return
      tick(t)
      if (!live.current.playing) {
        cancelAnimationFrame(raf.current)
        raf.current = 0
        last.current = 0
        if (live.current.dur > 0) paint()   // 暂停定格一帧
        return
      }
      raf.current = requestAnimationFrame(loop)
    }

    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(el)

    const start = () => {
      if (raf.current) return
      last.current = 0
      raf.current = requestAnimationFrame(loop)
    }

    if (p.playing) start()

    // 播放状态 / 进度变化时刷新
    const watch = () => {
      paint()
      if (live.current.playing) start()
    }
    const id = window.setInterval(watch, 120)

    return () => {
      stopped = true
      ro.disconnect()
      window.clearInterval(id)
      if (raf.current) cancelAnimationFrame(raf.current)
      raf.current = 0
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div ref={box} className="np-cover np-tape" role="img" aria-label="磁带视图">
      <canvas ref={cv} />
    </div>
  )
}

// 超出宽度就截断加省略号
function fit(ctx: CanvasRenderingContext2D, s: string, max: number) {
  if (ctx.measureText(s).width <= max) return s
  let t = s
  while (t.length > 1 && ctx.measureText(t + '…').width > max) t = t.slice(0, -1)
  return t + '…'
}

// 把主题色转成带透明度的 rgba（主题变量可能是 hex 或 rgba）
function hexA(c: string, a: number) {
  const s = c.trim()
  if (s.startsWith('#')) {
    let h = s.slice(1)
    if (h.length === 3) h = h.split('').map(x => x + x).join('')
    const n = parseInt(h, 16)
    if (isNaN(n)) return `rgba(124,140,255,${a})`
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
  }
  const m = s.match(/rgba?\(([^)]+)\)/)
  if (m) {
    const v = m[1].split(',').map(x => x.trim())
    return `rgba(${v[0]},${v[1]},${v[2]},${a})`
  }
  return `rgba(124,140,255,${a})`
}
