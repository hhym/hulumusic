import {useEffect, useRef} from 'react'

/* CD（唱片机）视图（AUDIO 界面）
   造型对齐参考图：棕色机身 + 米色盘座 + 红边黑胶 + 品红纸标 + 银色唱臂（黄铜转轴）
   + 右侧蜂窝音孔 / 音量旋钮 / 音调旋钮 / 齿轮。
   动画两处：唱片匀速自转；唱臂在播放/停止之间绕转轴起落。 */

type Props = {
  title: string
  artist: string
  pos: number
  dur: number
  playing: boolean
}

const DW = 1000
const DH = 645
const TAU = Math.PI * 2

const CX = 358          // 唱片圆心
const CY = 352
const R_OUT = 205       // 红边外径
const R_VIN = 168       // 黑胶外径（红边内沿）
const R_LAB = 80        // 纸标半径

const PX = 700          // 唱臂转轴
const PY = 100
const ARM_LEN = 348     // 转轴 → 唱头中心
const ARM_REST = 76     // 停靠角度（度，顺时针向下为 90）
const ARM_PLAY = 128    // 落针角度

const FONT = 'system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif'
const SERIF = 'Georgia,"Times New Roman","Songti SC",serif'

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

function lg(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, a: string, b: string, c?: string) {
  const g = ctx.createLinearGradient(x0, y0, x1, y1)
  g.addColorStop(0, a)
  if (c) { g.addColorStop(0.5, b); g.addColorStop(1, c) } else { g.addColorStop(0.5, b); g.addColorStop(1, b) }
  return g
}

export default function Cd(p: Props) {
  const box = useRef<HTMLDivElement | null>(null)
  const cv = useRef<HTMLCanvasElement | null>(null)
  const ang = useRef(0)
  const arm = useRef(ARM_REST)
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
      const R = (v: number) => v * s
      const q = live.current
      const acc = readVar(el, '--np-acc', '#e2543f')

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, W, H)

      /* ---------- 落地阴影 ---------- */
      ctx.save()
      rr(ctx, gx(64), gy(48), R(876), R(566), R(24))
      ctx.fillStyle = 'rgba(24,16,10,.22)'
      ctx.filter = `blur(${Math.max(2, R(14))}px)`
      ctx.fill()
      ctx.restore()

      /* ---------- 四只脚（先画，压在机身边缘下） ---------- */
      ctx.fillStyle = '#3a271c'
      for (const [fx, fy] of [[74, 26], [854, 26], [74, 570], [854, 570]]) {
        rr(ctx, gx(fx), gy(fy), R(72), R(50), R(9))
        ctx.fill()
      }

      /* ---------- 机身 ---------- */
      const body = ctx.createLinearGradient(0, gy(36), 0, gy(602))
      body.addColorStop(0, '#7a5439')
      body.addColorStop(0.28, '#654430')
      body.addColorStop(0.75, '#553827')
      body.addColorStop(1, '#452b1d')
      rr(ctx, gx(64), gy(36), R(876), R(566), R(24))
      ctx.fillStyle = body
      ctx.fill()

      // 机身内侧高光（左上打光）
      ctx.save()
      rr(ctx, gx(70), gy(42), R(864), R(554), R(20))
      const hl = ctx.createLinearGradient(gx(64), gy(36), gx(940), gy(602))
      hl.addColorStop(0, 'rgba(255,228,190,.30)')
      hl.addColorStop(0.35, 'rgba(255,228,190,.05)')
      hl.addColorStop(1, 'rgba(255,228,190,0)')
      ctx.fillStyle = hl
      ctx.fill()
      ctx.restore()

      ctx.lineWidth = Math.max(1, R(2.4))
      ctx.strokeStyle = 'rgba(255,236,208,.42)'
      rr(ctx, gx(65.5), gy(37.5), R(873), R(563), R(24))
      ctx.stroke()
      ctx.lineWidth = Math.max(1, R(6))
      ctx.strokeStyle = 'rgba(30,16,8,.28)'
      rr(ctx, gx(70), gy(43), R(864), R(553), R(20))
      ctx.stroke()

      /* ---------- 米色盘座 ---------- */
      rr(ctx, gx(104), gy(78), R(556), R(516), R(34))
      const plate = ctx.createLinearGradient(gx(104), gy(78), gx(660), gy(594))
      plate.addColorStop(0, '#eddac0')
      plate.addColorStop(0.45, '#e0c5a3')
      plate.addColorStop(1, '#c19b74')
      ctx.fillStyle = plate
      ctx.fill()
      ctx.strokeStyle = 'rgba(96,62,38,.28)'
      ctx.lineWidth = Math.max(1, R(2))
      ctx.stroke()

      // 盘座左上角柔光
      ctx.save()
      ctx.beginPath()
      rr(ctx, gx(104), gy(78), R(556), R(516), R(34))
      ctx.clip()
      const pg = ctx.createRadialGradient(gx(180), gy(150), R(20), gx(180), gy(150), R(420))
      pg.addColorStop(0, 'rgba(255,250,240,.35)')
      pg.addColorStop(1, 'rgba(255,250,240,0)')
      ctx.fillStyle = pg
      ctx.fillRect(gx(104), gy(78), R(556), R(516))
      ctx.restore()

      // 盘座四角螺丝
      for (const [sx, sy] of [[136, 112], [626, 112], [136, 566], [626, 566]]) {
        ctx.beginPath()
        ctx.arc(gx(sx), gy(sy), R(9), 0, TAU)
        const sg = ctx.createRadialGradient(gx(sx - 3), gy(sy - 3), R(1), gx(sx), gy(sy), R(9))
        sg.addColorStop(0, '#d8bd9a')
        sg.addColorStop(1, '#8a6642')
        ctx.fillStyle = sg
        ctx.fill()
        ctx.strokeStyle = 'rgba(90,60,34,.5)'
        ctx.lineWidth = Math.max(0.6, R(1.4))
        ctx.stroke()
        ctx.beginPath()
        ctx.moveTo(gx(sx - 4), gy(sy))
        ctx.lineTo(gx(sx + 4), gy(sy))
        ctx.strokeStyle = 'rgba(70,48,28,.45)'
        ctx.lineWidth = Math.max(0.5, R(1.6))
        ctx.stroke()
      }

      /* ---------- 唱片投影 ---------- */
      ctx.save()
      ctx.beginPath()
      ctx.ellipse(gx(CX + 8), gy(CY + 14), R(R_OUT) * 1.01, R(R_OUT) * 0.99, 0, 0, TAU)
      ctx.fillStyle = 'rgba(48,28,16,.26)'
      ctx.filter = `blur(${Math.max(2, R(12))}px)`
      ctx.fill()
      ctx.restore()

      /* ---------- 红边 ---------- */
      ctx.beginPath()
      ctx.arc(gx(CX), gy(CY), R(R_OUT), 0, TAU)
      const red = ctx.createLinearGradient(gx(CX - R_OUT), gy(CY - R_OUT), gx(CX + R_OUT), gy(CY + R_OUT))
      red.addColorStop(0, '#f0603f')
      red.addColorStop(0.35, '#df4227')
      red.addColorStop(0.75, '#c22b16')
      red.addColorStop(1, '#9d1c0d')
      ctx.fillStyle = red
      ctx.fill()
      ctx.strokeStyle = 'rgba(96,16,6,.45)'
      ctx.lineWidth = Math.max(0.8, R(3))
      ctx.stroke()

      // 红边内沿阴影
      ctx.beginPath()
      ctx.arc(gx(CX), gy(CY), R(R_VIN) + R(2), 0, TAU)
      ctx.strokeStyle = 'rgba(80,10,4,.45)'
      ctx.lineWidth = Math.max(1, R(7))
      ctx.stroke()

      /* ---------- 黑胶 ---------- */
      ctx.beginPath()
      ctx.arc(gx(CX), gy(CY), R(R_VIN), 0, TAU)
      const vin = ctx.createRadialGradient(gx(CX - 40), gy(CY - 50), R(10), gx(CX), gy(CY), R(R_VIN))
      vin.addColorStop(0, '#211d19')
      vin.addColorStop(0.55, '#14110f')
      vin.addColorStop(0.92, '#0d0b09')
      vin.addColorStop(1, '#1c1815')
      ctx.fillStyle = vin
      ctx.fill()

      // 纹槽 + 转动痕迹（随唱片转）
      ctx.save()
      ctx.beginPath()
      ctx.arc(gx(CX), gy(CY), R(R_VIN), 0, TAU)
      ctx.clip()

      const ar = ang.current * Math.PI / 180
      ctx.translate(gx(CX), gy(CY))
      ctx.rotate(ar)

      for (let r = R_LAB + 4; r < R_VIN - 3; r += 4.6) {
        ctx.beginPath()
        ctx.arc(0, 0, R(r), 0, TAU)
        ctx.strokeStyle = r % 9.2 < 4.6 ? 'rgba(255,255,255,.055)' : 'rgba(255,255,255,.032)'
        ctx.lineWidth = Math.max(0.4, R(1))
        ctx.stroke()
      }
      // 斜向反光（诡异的高光弧，随盘转）
      const sheen = ctx.createLinearGradient(-R(R_VIN), 0, R(R_VIN), 0)
      sheen.addColorStop(0, 'rgba(255,255,255,0)')
      sheen.addColorStop(0.22, 'rgba(255,255,255,.07)')
      sheen.addColorStop(0.3, 'rgba(255,255,255,.015)')
      sheen.addColorStop(0.7, 'rgba(255,255,255,.02)')
      sheen.addColorStop(0.8, 'rgba(255,255,255,.06)')
      sheen.addColorStop(1, 'rgba(255,255,255,0)')
      ctx.fillStyle = sheen
      ctx.fillRect(-R(R_VIN), -R(R_VIN), R(R_VIN) * 2, R(R_VIN) * 2)

      // 转动定位点（压在外圈，用来看出在转）
      ctx.beginPath()
      ctx.arc(0, -R(R_VIN - 16), R(5), 0, TAU)
      ctx.fillStyle = 'rgba(255,255,255,.16)'
      ctx.fill()
      ctx.restore()

      // 黑胶外沿高光
      ctx.beginPath()
      ctx.arc(gx(CX), gy(CY), R(R_VIN), 0, TAU)
      ctx.strokeStyle = 'rgba(255,255,255,.14)'
      ctx.lineWidth = Math.max(0.6, R(2))
      ctx.stroke()

      /* ---------- 品红纸标 ---------- */
      ctx.save()
      ctx.translate(gx(CX), gy(CY))
      ctx.beginPath()
      ctx.arc(0, 0, R(R_LAB), 0, TAU)
      const lab = ctx.createRadialGradient(R(-18), R(-24), R(4), 0, 0, R(R_LAB))
      lab.addColorStop(0, '#e0429b')
      lab.addColorStop(0.6, '#c22286')
      lab.addColorStop(1, '#8e1163')
      ctx.fillStyle = lab
      ctx.fill()

      // 纸标上的细环 + 小字（装饰，不转）
      ctx.beginPath()
      ctx.arc(0, 0, R(R_LAB - 10), 0, TAU)
      ctx.strokeStyle = 'rgba(255,210,235,.30)'
      ctx.lineWidth = Math.max(0.4, R(1.2))
      ctx.stroke()

      ctx.textAlign = 'center'
      ctx.fillStyle = 'rgba(255,236,246,.92)'
      ctx.font = `italic 600 ${Math.round(R(23))}px ${SERIF}`
      ctx.fillText('Classic', 0, R(-2))
      ctx.fillStyle = 'rgba(255,222,240,.70)'
      ctx.font = `${Math.round(R(10))}px ${FONT}`
      ctx.fillText('33⅓ RPM · SIDE A', 0, R(22))
      ctx.fillText('✦', 0, R(-30))
      ctx.textAlign = 'left'

      // 中心孔
      ctx.beginPath()
      ctx.arc(0, 0, R(9), 0, TAU)
      ctx.fillStyle = '#2b1a12'
      ctx.fill()
      ctx.strokeStyle = 'rgba(255,255,255,.18)'
      ctx.lineWidth = Math.max(0.4, R(1.4))
      ctx.stroke()
      ctx.restore()

      /* ---------- 唱臂 ---------- */
      const rad = arm.current * Math.PI / 180
      // 臂影（落在盘座上）
      ctx.save()
      ctx.translate(gx(PX + 14), gy(PY + 16))
      ctx.rotate(rad)
      ctx.fillStyle = 'rgba(56,32,18,.20)'
      ctx.filter = `blur(${Math.max(1.5, R(8))}px)`
      rr(ctx, -R(26), -R(7), R(ARM_LEN + 60), R(14), R(7))
      ctx.fill()
      ctx.restore()

      ctx.save()
      ctx.translate(gx(PX), gy(PY))

      // 转轴底座
      ctx.beginPath()
      ctx.arc(0, 0, R(30), 0, TAU)
      const base = ctx.createRadialGradient(R(-8), R(-8), R(2), 0, 0, R(30))
      base.addColorStop(0, '#7d5a3c')
      base.addColorStop(1, '#4b3222')
      ctx.fillStyle = base
      ctx.fill()
      ctx.strokeStyle = 'rgba(30,18,10,.5)'
      ctx.lineWidth = Math.max(0.6, R(2))
      ctx.stroke()

      // 黄铜轴盘
      ctx.beginPath()
      ctx.arc(0, 0, R(20), 0, TAU)
      const brass = ctx.createRadialGradient(R(-6), R(-7), R(1), 0, 0, R(20))
      brass.addColorStop(0, '#f2d79a')
      brass.addColorStop(0.55, '#cf9f45')
      brass.addColorStop(1, '#8d6416')
      ctx.fillStyle = brass
      ctx.fill()
      ctx.beginPath()
      ctx.arc(0, 0, R(11), 0, TAU)
      ctx.fillStyle = 'rgba(70,46,12,.35)'
      ctx.fill()

      ctx.rotate(rad)

      // 臂杆：银白金属管
      rr(ctx, R(-12), R(-7), R(ARM_LEN + 16), R(14), R(7))
      const rod = ctx.createLinearGradient(0, R(-7), 0, R(7))
      rod.addColorStop(0, '#ffffff')
      rod.addColorStop(0.32, '#f0efec')
      rod.addColorStop(0.62, '#cfceca')
      rod.addColorStop(1, '#9d9c98')
      ctx.fillStyle = rod
      ctx.fill()
      ctx.strokeStyle = 'rgba(60,52,44,.35)'
      ctx.lineWidth = Math.max(0.5, R(1.2))
      ctx.stroke()
      // 管顶高光
      rr(ctx, R(-9), R(-4.6), R(ARM_LEN + 8), R(2.6), R(1.3))
      ctx.fillStyle = 'rgba(255,255,255,.85)'
      ctx.fill()

      // 配重（靠近轴）
      rr(ctx, R(-40), R(-10), R(24), R(20), R(4))
      ctx.fillStyle = '#8e8b86'
      ctx.fill()

      // 唱头（米色壳 + 深色针尖）
      ctx.save()
      ctx.translate(R(ARM_LEN - 10), 0)
      ctx.rotate(-0.34)
      rr(ctx, R(-24), R(-23), R(84), R(46), R(16))
      const shell = ctx.createLinearGradient(0, R(-24), 0, R(24))
      shell.addColorStop(0, '#fbf1de')
      shell.addColorStop(0.55, '#eddfc4')
      shell.addColorStop(1, '#cbb492')
      ctx.fillStyle = shell
      ctx.fill()
      ctx.strokeStyle = 'rgba(110,84,56,.4)'
      ctx.lineWidth = Math.max(0.5, R(1.4))
      ctx.stroke()
      // 针尖
      ctx.beginPath()
      ctx.moveTo(R(58), R(16))
      ctx.lineTo(R(80), R(30))
      ctx.strokeStyle = '#5b544c'
      ctx.lineWidth = Math.max(1, R(5))
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(R(81), R(31), R(5), 0, TAU)
      ctx.fillStyle = '#33302b'
      ctx.fill()
      ctx.restore()

      ctx.restore()

      /* ---------- 右侧音孔 ---------- */
      const gx0 = 758, gy0 = 104, gW = 132, gN = 7, gBar = 11, gGap = (gW - gBar * gN) / (gN - 1)
      for (let i = 0; i < gN; i++) {
        const sx = gx0 + i * (gBar + gGap)
        rr(ctx, gx(sx), gy(gy0), R(gBar), R(176), R(5.5))
        const sg = ctx.createLinearGradient(gx(sx), 0, gx(sx + gBar), 0)
        sg.addColorStop(0, '#2c1d13')
        sg.addColorStop(0.5, '#1a100a')
        sg.addColorStop(1, '#3a2818')
        ctx.fillStyle = sg
        ctx.fill()
        ctx.strokeStyle = 'rgba(255,226,188,.10)'
        ctx.lineWidth = Math.max(0.4, R(1))
        ctx.stroke()
      }

      /* ---------- 音孔下方黄铜拨杆 ---------- */
      for (const ty of [452, 470]) {
        ctx.beginPath()
        ctx.arc(gx(716), gy(ty), R(6), 0, TAU)
        ctx.fillStyle = '#d7ab55'
        ctx.fill()
        rr(ctx, gx(722), gy(ty - 4), R(22), R(8), R(4))
        ctx.fillStyle = '#e2b962'
        ctx.fill()
        ctx.strokeStyle = 'rgba(80,52,10,.4)'
        ctx.lineWidth = Math.max(0.4, R(1))
        ctx.stroke()
      }

      /* ---------- 音量 / 音调旋钮 ---------- */
      // 大旋钮（音量）
      ctx.beginPath()
      ctx.arc(gx(872), gy(506), R(30), 0, TAU)
      const k1 = ctx.createRadialGradient(gx(862), gy(496), R(3), gx(872), gy(506), R(30))
      k1.addColorStop(0, '#ffffff')
      k1.addColorStop(0.6, '#e6e2da')
      k1.addColorStop(1, '#b9b2a6')
      ctx.fillStyle = k1
      ctx.fill()
      ctx.strokeStyle = 'rgba(90,74,58,.35)'
      ctx.lineWidth = Math.max(0.5, R(1.4))
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(gx(872), gy(506), R(12), 0, TAU)
      ctx.strokeStyle = 'rgba(120,100,80,.35)'
      ctx.stroke()

      // 小旋钮（音调）
      ctx.beginPath()
      ctx.arc(gx(786), gy(512), R(18), 0, TAU)
      const k2 = ctx.createRadialGradient(gx(780), gy(505), R(2), gx(786), gy(512), R(18))
      k2.addColorStop(0, '#ffffff')
      k2.addColorStop(0.6, '#e4dfd7')
      k2.addColorStop(1, '#b5aea2')
      ctx.fillStyle = k2
      ctx.fill()
      ctx.strokeStyle = 'rgba(90,74,58,.3)'
      ctx.stroke()

      /* ---------- 黄铜齿轮 ---------- */
      ctx.save()
      ctx.translate(gx(722), gy(544))
      ctx.beginPath()
      ctx.arc(0, 0, R(24), 0, TAU)
      const gear = ctx.createRadialGradient(R(-6), R(-6), R(2), 0, 0, R(24))
      gear.addColorStop(0, '#f4d894')
      gear.addColorStop(0.55, '#c99a3e')
      gear.addColorStop(1, '#8a6114')
      ctx.fillStyle = gear
      ctx.fill()
      for (let i = 0; i < 14; i++) {
        const a = i / 14 * TAU
        ctx.save()
        ctx.rotate(a)
        rr(ctx, R(20), R(-3), R(8), R(6), R(2))
        ctx.fillStyle = 'rgba(214,168,74,.92)'
        ctx.fill()
        ctx.restore()
      }
      ctx.beginPath()
      ctx.arc(0, 0, R(8), 0, TAU)
      ctx.fillStyle = 'rgba(88,58,12,.45)'
      ctx.fill()
      ctx.restore()

      /* ---------- 小刻度标签 ---------- */
      ctx.fillStyle = 'rgba(60,38,24,.55)'
      ctx.font = `${Math.round(R(11))}px ${FONT}`
      ctx.textAlign = 'center'
      ctx.fillText('TONE', gx(786), gy(556))
      ctx.fillText('VOLUME', gx(872), gy(556))
      ctx.fillStyle = 'rgba(60,38,24,.42)'
      ctx.font = `${Math.round(R(9))}px ${FONT}`
      ctx.fillText('SPEAKER', gx(722), gy(582))
      ctx.textAlign = 'left'

      /* ---------- 机体转角暖光 ---------- */
      ctx.save()
      ctx.beginPath()
      rr(ctx, gx(64), gy(36), R(876), R(566), R(24))
      ctx.clip()
      const vg = ctx.createLinearGradient(gx(940), gy(500), gx(760), gy(640))
      vg.addColorStop(0, hexA(acc, 0.10))
      vg.addColorStop(1, hexA(acc, 0))
      ctx.fillStyle = vg
      ctx.fillRect(gx(700), gy(380), R(260), R(240))
      ctx.restore()

      /* ---------- 版本烙印 ---------- */
      ctx.fillStyle = 'rgba(64,40,24,.34)'
      ctx.font = `600 ${Math.round(R(15))}px ${FONT}`
      ctx.textAlign = 'center'
      ctx.fillText('AUDIO 1.0.13', gx(210), gy(578))
      ctx.textAlign = 'left'
      ctx.fillStyle = dim0(acc)
      void q
    }

    function dim0(_: string) { return 'rgba(0,0,0,0)' }

    function hexA(hex: string, a: number) {
      const h = hex.trim()
      if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(h)) return `rgba(226,84,63,${a})`
      let c = h.slice(1)
      if (c.length === 3) c = c.split('').map(x => x + x).join('')
      const n = parseInt(c, 16)
      return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
    }

    const readVar = (e: HTMLElement, name: string, fb: string) =>
      (getComputedStyle(e).getPropertyValue(name).trim() || fb)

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
