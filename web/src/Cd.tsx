import {useEffect, useRef} from 'react'

/* CD（唱片机）视图（AUDIO 界面）
   和磁带同一套思路：Canvas 矢量绘制，零位图、随主题换色。
   动的东西只有两处：
   1) 唱片按 33⅓ 的观感匀速自转，暂停时定格；
   2) 唱臂在播放/暂停之间起落——落时压到唱片约 0.65R，停时退回右侧臂架。 */

type Props = {
  title: string
  artist: string
  pos: number
  dur: number
  playing: boolean
}

const DW = 1000
const DH = 1000
const TAU = Math.PI * 2
const CX = 448          // 唱片圆心
const CY = 486
const RAD = 318         // 唱片半径
const ARM_PX = 838      // 唱臂轴
const ARM_PY = 206
const ARM_LEN = 470
const ARM_REST = 86     // 停靠角度（度，顺时针为正）
const ARM_PLAY = 117    // 落针角度
const FONT = 'system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif'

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

export default function Cd(p: Props) {
  const box = useRef<HTMLDivElement | null>(null)
  const cv = useRef<HTMLCanvasElement | null>(null)
  const ang = useRef(0)             // 唱片角度
  const arm = useRef(ARM_REST)      // 唱臂当前角度
  const last = useRef(0)
  const raf = useRef(0)
  const live = useRef(p)

  live.current = p

  useEffect(() => {
    const el = box.current
    const canvas = cv.current
    if (!el || !canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let W = 0, H = 0, dpr = 1

    const paint = () => {
      if (W < 2) return
      const s = Math.min(W / DW, H / DH)
      const ox = (W - DW * s) / 2
      const oy = (H - DH * s) / 2
      const gx = (x: number) => ox + x * s
      const gy = (y: number) => oy + y * s
      const q = live.current
      const acc = readVar(el, '--np-acc', '#2fbf8f')
      const dim = readVar(el, '--np-dim', 'rgba(255,255,255,.55)')

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, W, H)

      // 背景暖光（跟主题强调色）
      const glow = ctx.createRadialGradient(gx(CX), gy(CY), 10 * s, gx(CX), gy(CY), RAD * 1.75 * s)
      glow.addColorStop(0, acc.replace(/^#/, '') === acc ? 'rgba(255,255,255,.10)' : hexA(acc, 0.16))
      glow.addColorStop(1, hexA(acc, 0))
      ctx.fillStyle = glow
      ctx.fillRect(0, 0, W, H)

      // 机身
      const deck = ctx.createLinearGradient(0, gy(24), 0, gy(DH - 24))
      deck.addColorStop(0, '#fdfdfc')
      deck.addColorStop(0.55, '#f3f0ea')
      deck.addColorStop(1, '#e2ded6')
      rr(ctx, gx(24), gy(24), (DW - 48) * s, (DH - 48) * s, 44 * s)
      ctx.fillStyle = deck
      ctx.fill()
      ctx.lineWidth = Math.max(1, 2.5 * s)
      ctx.strokeStyle = 'rgba(40,46,54,.20)'
      ctx.stroke()
      // 机身内圈高光
      rr(ctx, gx(32), gy(32), (DW - 64) * s, (DH - 64) * s, 38 * s)
      ctx.lineWidth = Math.max(0.8, 1.2 * s)
      ctx.strokeStyle = 'rgba(255,255,255,.85)'
      ctx.stroke()

      // 四角螺丝
      ctx.fillStyle = 'rgba(120,128,136,.35)'
      for (const [sx, sy] of [[74, 74], [DW - 74, 74], [74, DH - 74], [DW - 74, DH - 74]]) {
        ctx.beginPath()
        ctx.arc(gx(sx), gy(sy), 7 * s, 0, TAU)
        ctx.fill()
      }

      // 唱片投影
      ctx.save()
      ctx.beginPath()
      ctx.ellipse(gx(CX), gy(CY + 14), RAD * 1.02 * s, RAD * 1.0 * s, 0, 0, TAU)
      ctx.fillStyle = 'rgba(28,34,44,.16)'
      ctx.filter = `blur(${Math.max(2, 10 * s)}px)`
      ctx.fill()
      ctx.restore()

      // 唱片本体
      const vinyl = ctx.createRadialGradient(gx(CX), gy(CY), 40 * s, gx(CX), gy(CY), RAD * s)
      vinyl.addColorStop(0, '#1c47b4')
      vinyl.addColorStop(0.45, '#1a3f9f')
      vinyl.addColorStop(0.82, '#122f80')
      vinyl.addColorStop(1, '#0a1e58')
      ctx.beginPath()
      ctx.arc(gx(CX), gy(CY), RAD * s, 0, TAU)
      ctx.fillStyle = vinyl
      ctx.fill()

      // 纹槽 + 反光（跟着唱片一起转）
      ctx.save()
      ctx.beginPath()
      ctx.arc(gx(CX), gy(CY), RAD * s, 0, TAU)
      ctx.clip()

      ctx.strokeStyle = 'rgba(255,255,255,.075)'
      ctx.lineWidth = Math.max(0.5, 1.1 * s)
      for (let r = 148; r < RAD - 6; r += 7) {
        ctx.beginPath()
        ctx.arc(gx(CX), gy(CY), r * s, 0, TAU)
        ctx.stroke()
      }

      const ar = arm.current * 0 + ang.current * Math.PI / 180
      ctx.translate(gx(CX), gy(CY))
      ctx.rotate(ar)
      const sheen = ctx.createLinearGradient(-RAD * s, 0, RAD * s, 0)
      sheen.addColorStop(0, 'rgba(255,255,255,0)')
      sheen.addColorStop(0.26, 'rgba(255,255,255,.13)')
      sheen.addColorStop(0.34, 'rgba(255,255,255,.02)')
      sheen.addColorStop(0.66, 'rgba(255,255,255,.05)')
      sheen.addColorStop(0.74, 'rgba(255,255,255,.11)')
      sheen.addColorStop(1, 'rgba(255,255,255,0)')
      ctx.fillStyle = sheen
      ctx.fillRect(-RAD * s, -RAD * s, RAD * 2 * s, RAD * 2 * s)
      ctx.restore()

      // 唱片外沿
      ctx.beginPath()
      ctx.arc(gx(CX), gy(CY), RAD * s, 0, TAU)
      ctx.strokeStyle = 'rgba(255,255,255,.22)'
      ctx.lineWidth = Math.max(0.8, 2 * s)
      ctx.stroke()

      // 纸标：盘面转，字不转（保证可读），只用内圈刻痕和定位点表达转动
      ctx.save()
      ctx.translate(gx(CX), gy(CY))
      ctx.beginPath()
      ctx.arc(0, 0, 98 * s, 0, TAU)
      ctx.fillStyle = '#f7f3e7'
      ctx.fill()
      ctx.strokeStyle = 'rgba(178,142,62,.55)'
      ctx.lineWidth = Math.max(0.8, 2.2 * s)
      ctx.stroke()

      ctx.rotate(ar)
      ctx.beginPath()
      ctx.arc(0, 0, 108 * s, 0, TAU)
      ctx.strokeStyle = 'rgba(178,142,62,.30)'
      ctx.lineWidth = Math.max(0.6, 1.2 * s)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(0, -80 * s, 6 * s, 0, TAU)
      ctx.fillStyle = 'rgba(150,118,52,.55)'
      ctx.fill()
      ctx.restore()

      ctx.save()
      ctx.translate(gx(CX), gy(CY))
      ctx.textAlign = 'center'
      ctx.fillStyle = 'rgba(38,44,52,.86)'
      ctx.font = `700 ${Math.round(30 * s)}px ${FONT}`
      ctx.fillText(fit(ctx, q.title || '未在播放', 150 * s), 0, -6 * s)
      ctx.fillStyle = 'rgba(90,98,108,.85)'
      ctx.font = `${Math.round(20 * s)}px ${FONT}`
      ctx.fillText(fit(ctx, q.artist || '未知歌手', 150 * s), 0, 26 * s)
      ctx.fillStyle = 'rgba(150,120,60,.75)'
      ctx.font = `600 ${Math.round(13 * s)}px ${FONT}`
      ctx.fillText('33⅓  SIDE A', 0, 54 * s)
      ctx.textAlign = 'left'

      ctx.beginPath()
      ctx.arc(0, 0, 9 * s, 0, TAU)
      ctx.fillStyle = '#e9e5d9'
      ctx.fill()
      ctx.strokeStyle = 'rgba(60,66,74,.35)'
      ctx.lineWidth = Math.max(0.6, 1.2 * s)
      ctx.stroke()
      ctx.restore()

      // 唱臂（轴 + 臂杆 + 配重 + 唱头）
      const rad = arm.current * Math.PI / 180
      ctx.save()
      ctx.translate(gx(ARM_PX), gy(ARM_PY))
      // 影子
      ctx.save()
      ctx.rotate(rad)
      ctx.fillStyle = 'rgba(30,36,46,.14)'
      rr(ctx, 0, -4 * s + 8 * s, ARM_LEN * s, 12 * s, 7 * s)
      ctx.fill()
      ctx.restore()
      // 轴承
      ctx.beginPath()
      ctx.arc(0, 0, 40 * s, 0, TAU)
      const bg = ctx.createLinearGradient(-40 * s, -40 * s, 40 * s, 40 * s)
      bg.addColorStop(0, '#f5d98b')
      bg.addColorStop(0.45, '#c99a34')
      bg.addColorStop(1, '#8d6516')
      ctx.fillStyle = bg
      ctx.fill()
      ctx.strokeStyle = 'rgba(80,58,12,.45)'
      ctx.lineWidth = Math.max(0.8, 1.6 * s)
      ctx.stroke()
      // 臂杆
      ctx.save()
      ctx.rotate(rad)
      const ag = ctx.createLinearGradient(0, -7 * s, 0, 7 * s)
      ag.addColorStop(0, '#f7e3a6')
      ag.addColorStop(0.5, '#d3a53f')
      ag.addColorStop(1, '#9a7020')
      rr(ctx, -52 * s, -6.5 * s, (ARM_LEN + 46) * s, 13 * s, 6.5 * s)
      ctx.fillStyle = ag
      ctx.fill()
      // 配重
      ctx.beginPath()
      ctx.arc(-46 * s, 0, 20 * s, 0, TAU)
      ctx.fillStyle = '#8b8f95'
      ctx.fill()
      ctx.strokeStyle = 'rgba(50,54,60,.5)'
      ctx.stroke()
      // 唱头壳
      ctx.save()
      ctx.translate(ARM_LEN * s, 0)
      ctx.rotate(-0.22)
      rr(ctx, -10 * s, -13 * s, 46 * s, 26 * s, 6 * s)
      ctx.fillStyle = '#c9922e'
      ctx.fill()
      ctx.strokeStyle = 'rgba(70,50,10,.5)'
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(30 * s, 6 * s)
      ctx.lineTo(40 * s, 16 * s)
      ctx.strokeStyle = '#6d6f74'
      ctx.lineWidth = Math.max(0.8, 2.4 * s)
      ctx.stroke()
      ctx.restore()
      ctx.restore()
      ctx.restore()

      // 左下 START 键
      rr(ctx, gx(66), gy(900), 118 * s, 42 * s, 10 * s)
      ctx.fillStyle = 'rgba(246,242,232,.95)'
      ctx.fill()
      ctx.strokeStyle = 'rgba(90,96,104,.45)'
      ctx.lineWidth = Math.max(0.6, 1.4 * s)
      ctx.stroke()
      ctx.fillStyle = dim
      ctx.font = `600 ${Math.round(15 * s)}px ${FONT}`
      ctx.textAlign = 'center'
      ctx.fillText(q.playing ? 'PLAY' : 'STOP', gx(125), gy(927))
      ctx.textAlign = 'left'

      // 右下两个金色旋钮
      for (const [kx, kr] of [[806, 26], [884, 20]]) {
        ctx.beginPath()
        ctx.arc(gx(kx), gy(921), kr * s, 0, TAU)
        const kg = ctx.createRadialGradient(gx(kx - kr / 3), gy(921 - kr / 3), 2 * s, gx(kx), gy(921), kr * s)
        kg.addColorStop(0, '#f6dd9b')
        kg.addColorStop(0.6, '#cfa03a')
        kg.addColorStop(1, '#8a6417')
        ctx.fillStyle = kg
        ctx.fill()
      }

      // 版本烙印
      ctx.fillStyle = 'rgba(90,98,106,.30)'
      ctx.font = `500 ${Math.round(20 * s)}px ${FONT}`
      ctx.textAlign = 'center'
      ctx.fillText('AUDIO 1.0.11', gx(500), gy(972))
      ctx.textAlign = 'left'
    }

    function hexA(hex: string, a: number) {
      const h = hex.trim()
      if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(h)) return `rgba(255,255,255,${a})`
      let c = h.slice(1)
      if (c.length === 3) c = c.split('').map(x => x + x).join('')
      const n = parseInt(c, 16)
      return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
    }

    function fit(c: CanvasRenderingContext2D, text: string, max: number) {
      if (c.measureText(text).width <= max) return text
      let t = text
      while (t.length > 1 && c.measureText(t + '…').width > max) t = t.slice(0, -1)
      return t + '…'
    }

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

    const step = (t: number) => {
      const dt = last.current ? Math.min(0.1, (t - last.current) / 1000) : 0
      last.current = t
      const q = live.current
      if (q.playing) ang.current = (ang.current + 124 * dt) % 360
      // 唱臂缓动到目标角度
      const target = q.playing ? ARM_PLAY : ARM_REST
      arm.current += (target - arm.current) * (1 - Math.exp(-dt * 7))
      paint()
      return !q.playing && Math.abs(target - arm.current) < 0.25
    }

    let stopped = false
    const loop = (t: number) => {
      if (stopped) return
      if (step(t)) { raf.current = 0; last.current = 0; return }
      raf.current = requestAnimationFrame(loop)
    }

    const start = () => {
      if (raf.current || stopped) return
      last.current = 0
      raf.current = requestAnimationFrame(loop)
    }

    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(el)
    start()

    const id = window.setInterval(() => {
      if (live.current.playing) start()
      else if (!raf.current) paint()
    }, 200)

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
    <div ref={box} className="np-cover np-cd" role="img" aria-label="CD 视图">
      <canvas ref={cv} />
    </div>
  )
}
