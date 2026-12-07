import {useEffect, useRef} from 'react'

/* 磁带视图（AUDIO 界面）
   一套卡带之所以「像在放」，靠三件事：
   1) 两卷半径随进度此消彼长（供带卷变细、收带卷变粗）；
   2) 两卷转速是反比 —— 半径大转得慢，半径小转得快（等线速度换算）；
   3) 卷轴索引标跟着转，暂停时定格。
   所有形状都用 Canvas 矢量画，不依赖任何位图素材，因此随主题换色、零版权负担。 */

// AUDIO 界面独立版本线，自 1.0.10 起版，与主程序 3.3.x 分开编号
export const AUDIO_VERSION = '1.0.11'

type Props = {
  title: string
  artist: string
  pos: number        // 毫秒
  dur: number        // 毫秒
  playing: boolean
}

// 卡带内部几何，按设计稿 1000 x 643 归一（宽高比 509:327，与真机素材一致）
const DW = 1000
const DH = 643
const HUB_L = 293
const HUB_R = 705
const HUB_Y = 285
const HUB_RAD = 107        // 空轴半径
const MAX_RAD = 250        // 满卷半径
const WIN_R = 156          // 观察窗半径（略大于轴，能看到一圈磁带）

// 原算法常量：空轴周长 1452、满卷 1980，角速度 = 360000 / (1452 + 剩余)
const HUB_C = 1452
const TAPE_C = 1980
const TAU = Math.PI * 2

const clamp = (v: number, a: number, b: number) => v < a ? a : v > b ? b : v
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

    // 一卷：磁带圈（裁剪进观察窗）+ 带齿轮毂 + 索引标 + 玻璃高光
    const wheel = (x: number, y: number, packR: number, hubR: number, winR: number, ang: number, acc: string) => {
      const pr = Math.max(packR, hubR * 1.02)

      ctx.save()
      ctx.beginPath()
      ctx.arc(x, y, winR, 0, TAU)
      ctx.clip()

      if (pr > hubR * 1.04) {
        const tape = ctx.createRadialGradient(x, y, hubR * 0.92, x, y, pr)
        tape.addColorStop(0, '#2f2720')
        tape.addColorStop(0.72, '#221b16')
        tape.addColorStop(0.96, '#332a22')
        tape.addColorStop(1, '#171310')
        ctx.beginPath()
        ctx.arc(x, y, pr, 0, TAU)
        ctx.fillStyle = tape
        ctx.fill()
        // 轴心位置不铺磁带
        ctx.save()
        ctx.globalCompositeOperation = 'destination-out'
        ctx.beginPath()
        ctx.arc(x, y, hubR * 0.98, 0, TAU)
        ctx.fill()
        ctx.restore()
        // 磁带外沿细亮边，像一层层叠起来
        ctx.beginPath()
        ctx.arc(x, y, pr - Math.max(0.6, pr * 0.014), 0, TAU)
        ctx.strokeStyle = 'rgba(255,235,210,.10)'
        ctx.lineWidth = Math.max(0.8, pr * 0.02)
        ctx.stroke()
      }
      ctx.restore()

      // 白色带齿轮毂
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(ang)

      ctx.beginPath()
      ctx.arc(0, 0, hubR, 0, TAU)
      const hub = ctx.createLinearGradient(-hubR, -hubR, hubR, hubR)
      hub.addColorStop(0, '#ffffff')
      hub.addColorStop(0.5, '#eef1f3')
      hub.addColorStop(1, '#c4ccd1')
      ctx.fillStyle = hub
      ctx.fill()
      ctx.lineWidth = Math.max(0.8, hubR * 0.02)
      ctx.strokeStyle = 'rgba(60,72,80,.35)'
      ctx.stroke()

      // 六齿
      ctx.fillStyle = 'rgba(112,124,132,.50)'
      for (let i = 0; i < 6; i++) {
        ctx.save()
        ctx.rotate(i * Math.PI / 3)
        rr(ctx, -hubR * 0.19, -hubR * 0.78, hubR * 0.38, hubR * 0.28, hubR * 0.09)
        ctx.fill()
        ctx.restore()
      }

      // 中心孔
      ctx.beginPath()
      ctx.arc(0, 0, hubR * 0.38, 0, TAU)
      ctx.fillStyle = '#12171c'
      ctx.fill()

      // 索引标：随转，一眼看出在动
      ctx.beginPath()
      ctx.arc(0, 0, hubR * 0.84, -Math.PI * 0.66, -Math.PI * 0.44)
      ctx.lineWidth = hubR * 0.13
      ctx.strokeStyle = acc
      ctx.lineCap = 'round'
      ctx.stroke()

      ctx.restore()

      // 观察窗的烟熏玻璃 + 上沿高光
      ctx.beginPath()
      ctx.arc(x, y, winR, 0, TAU)
      ctx.fillStyle = 'rgba(14,18,22,.11)'
      ctx.fill()
      ctx.beginPath()
      ctx.arc(x, y, winR, Math.PI * 1.10, Math.PI * 1.40)
      ctx.strokeStyle = 'rgba(255,255,255,.55)'
      ctx.lineWidth = Math.max(1, hubR * 0.055)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(x, y, winR, 0, TAU)
      ctx.strokeStyle = 'rgba(40,50,58,.28)'
      ctx.lineWidth = Math.max(0.8, hubR * 0.03)
      ctx.stroke()
    }

    const paint = () => {
      const q = live.current
      const pct = q.dur > 0 ? clamp(q.pos / q.dur, 0, 1) : 0
      const acc = readVar(el, '--np-acc', '#7c8cff')
      const dim = readVar(el, '--np-dim', 'rgba(200,208,230,.62)')
      const panel = readVar(el, '--np-track', 'rgba(255,255,255,.08)')

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, W, H)

      // 机身底板：跟随主题
      ctx.save()
      rr(ctx, 0, 0, W, H, 14)
      ctx.clip()
      const bgGrad = ctx.createLinearGradient(0, 0, 0, H)
      bgGrad.addColorStop(0, panel)
      bgGrad.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = bgGrad
      ctx.fillRect(0, 0, W, H)
      const glow = ctx.createRadialGradient(W * 0.5, H * 0.26, 0, W * 0.5, H * 0.26, W * 0.75)
      glow.addColorStop(0, hexA(acc, 0.15))
      glow.addColorStop(1, hexA(acc, 0))
      ctx.fillStyle = glow
      ctx.fillRect(0, 0, W, H)
      ctx.restore()

      // 卡带尺寸：宽 92%，整体偏上，下面留给走带状态
      const cw = W * 0.92
      const ch = cw * DH / DW
      const cx = (W - cw) / 2
      const cy = (H - ch) / 2 - H * 0.035
      const u = cw / DW

      const gx = (x: number) => cx + x * u
      const gy = (y: number) => cy + y * u

      // 机身凹陷：让卡带像嵌在机器里
      ctx.save()
      rr(ctx, cx - 10 * u, cy - 10 * u, cw + 20 * u, ch + 20 * u, 26 * u)
      ctx.fillStyle = 'rgba(0,0,0,.20)'
      ctx.fill()
      ctx.strokeStyle = 'rgba(255,255,255,.12)'
      ctx.lineWidth = Math.max(0.8, 1.4 * u)
      ctx.stroke()
      ctx.restore()

      // 投影
      ctx.save()
      ctx.shadowColor = 'rgba(0,0,0,.45)'
      ctx.shadowBlur = cw * 0.06
      ctx.shadowOffsetY = cw * 0.03
      rr(ctx, cx, cy, cw, ch, 24 * u)
      ctx.fillStyle = '#dfe4e8'
      ctx.fill()
      ctx.restore()

      // 壳体：上亮下暗的塑料
      const shell = ctx.createLinearGradient(0, cy, 0, cy + ch)
      shell.addColorStop(0, '#f6f8f9')
      shell.addColorStop(0.42, '#e4e9eb')
      shell.addColorStop(1, '#c6ced3')
      rr(ctx, cx, cy, cw, ch, 24 * u)
      ctx.fillStyle = shell
      ctx.fill()
      ctx.lineWidth = Math.max(1, 2 * u)
      ctx.strokeStyle = 'rgba(28,38,44,.32)'
      ctx.stroke()

      // 顶部一道凸棱
      ctx.beginPath()
      ctx.moveTo(gx(48), gy(96))
      ctx.lineTo(gx(DW - 48), gy(96))
      ctx.strokeStyle = 'rgba(255,255,255,.55)'
      ctx.lineWidth = Math.max(0.8, 1.6 * u)
      ctx.stroke()

      // 四角螺丝
      for (const [sx, sy] of [[42, 42], [DW - 42, 42], [42, DH - 42], [DW - 42, DH - 42]]) {
        ctx.beginPath()
        ctx.arc(gx(sx), gy(sy), 15 * u, 0, TAU)
        ctx.fillStyle = 'rgba(70,80,86,.16)'
        ctx.fill()
        ctx.beginPath()
        ctx.arc(gx(sx), gy(sy), 8.5 * u, 0, TAU)
        ctx.fillStyle = 'rgba(70,80,86,.34)'
        ctx.fill()
      }

      // 两卷
      const packL = HUB_RAD + (1 - pct) * (MAX_RAD - HUB_RAD)
      const packR = HUB_RAD + pct * (MAX_RAD - HUB_RAD)
      wheel(gx(HUB_L), gy(HUB_Y), packL * u, HUB_RAD * u, WIN_R * u, aL.current, acc)
      wheel(gx(HUB_R), gy(HUB_Y), packR * u, HUB_RAD * u, WIN_R * u, aR.current, acc)

      // 纸标
      const lx = gx(66), ly = gy(418)
      const lw = (DW - 132) * u, lh = 104 * u
      rr(ctx, lx, ly, lw, lh, 4 * u)
      ctx.fillStyle = '#fbfbf8'
      ctx.fill()
      ctx.lineWidth = Math.max(0.6, 1 * u)
      ctx.strokeStyle = 'rgba(0,0,0,.18)'
      ctx.stroke()

      // 左侧 A 面标记
      ctx.fillStyle = acc
      ctx.font = `700 ${Math.round(40 * u)}px ${FONT}`
      ctx.textBaseline = 'middle'
      ctx.fillText('A', lx + 18 * u, ly + lh * 0.54)

      // 文字区
      const tx = lx + 70 * u
      const tw = lw - 90 * u
      ctx.save()
      ctx.beginPath()
      ctx.rect(tx, ly, tw, lh)
      ctx.clip()
      ctx.fillStyle = '#2b2f33'
      ctx.font = `600 ${Math.round(40 * u)}px ${FONT}`
      ctx.fillText(fit(ctx, q.title || '未在播放', tw), tx, ly + lh * 0.36)
      ctx.fillStyle = 'rgba(43,47,51,.60)'
      ctx.font = `${Math.round(28 * u)}px ${FONT}`
      ctx.fillText(fit(ctx, q.artist || '未知歌手', tw), tx, ly + lh * 0.74)
      ctx.restore()

      // 底部走带机构：压带轮 + 导柱
      const by = gy(DH - 74)
      rr(ctx, gx(140), by - 30 * u, (DW - 280) * u, 74 * u, 16 * u)
      ctx.fillStyle = 'rgba(46,54,60,.13)'
      ctx.fill()
      ctx.strokeStyle = 'rgba(46,54,60,.18)'
      ctx.lineWidth = Math.max(0.6, u)
      ctx.stroke()
      for (const [hx, hr] of [[292, 21], [500, 27], [708, 21]]) {
        ctx.beginPath()
        ctx.arc(gx(hx), by + 7 * u, hr * u, 0, TAU)
        ctx.fillStyle = 'rgba(46,54,60,.26)'
        ctx.fill()
        ctx.beginPath()
        ctx.arc(gx(hx), by + 7 * u, hr * 0.48 * u, 0, TAU)
        ctx.fillStyle = 'rgba(18,24,28,.45)'
        ctx.fill()
      }

      // 品牌字
      ctx.fillStyle = 'rgba(60,70,76,.40)'
      ctx.font = `600 ${Math.round(16 * u)}px ${FONT}`
      ctx.textAlign = 'right'
      ctx.fillText('HULU', gx(DW - 46), gy(DH - 28) + 5 * u)
      ctx.textAlign = 'left'

      // 版本烙印：AUDIO 1.0.10（左下角，跟机身同色，不抢视线）
      ctx.fillStyle = 'rgba(60,70,76,.34)'
      ctx.font = `600 ${Math.round(21 * u)}px ${FONT}`
      ctx.fillText('AUDIO ' + AUDIO_VERSION, gx(46), gy(DH - 24) + 4 * u)

      // 走带状态
      ctx.fillStyle = dim
      ctx.font = `${Math.round(Math.max(11, W * 0.032))}px ${FONT}`
      ctx.textAlign = 'center'
      const state = q.playing ? 'PLAY ▶' : (q.dur > 0 ? 'PAUSE ❚❚' : 'STOP ■')
      ctx.fillText(state, W / 2, H * 0.955)
      ctx.textAlign = 'left'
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

    // 播放时推进角度；暂停时停掉 raf 只重绘一帧定格
    const step = (t: number) => {
      const dt = last.current ? Math.min(0.1, (t - last.current) / 1000) : 0
      last.current = t
      const q = live.current
      if (q.playing && q.dur > 0) {
        const pct = clamp(q.pos / q.dur, 0, 1)
        // 反比转速：360000 / (空轴 + 剩余)，单位 度/秒
        aL.current = (aL.current + (360000 / (HUB_C + TAPE_C * (1 - pct))) * dt) % 360
        aR.current = (aR.current + (360000 / (HUB_C + TAPE_C * pct)) * dt) % 360
      }
      paint()
    }

    let stopped = false
    const loop = (t: number) => {
      if (stopped) return
      step(t)
      if (!live.current.playing) {
        raf.current = 0
        last.current = 0
        return
      }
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
    if (p.playing) start()

    // 播放状态变化 / 拖动进度时兜底刷新
    const id = window.setInterval(() => {
      if (live.current.playing) start()
      else if (raf.current) { cancelAnimationFrame(raf.current); raf.current = 0 }
      paint()
    }, 150)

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

// 主题色 → 带透明度 rgba（变量可能是 hex 或 rgb/rgba）
function hexA(c: string, a: number) {
  const s = c.trim()
  if (s.startsWith('#')) {
    let h = s.slice(1)
    if (h.length === 3) h = h.split('').map(x => x + x).join('')
    const n = parseInt(h, 16)
    if (isNaN(n) || h.length !== 6) return `rgba(124,140,255,${a})`
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
  }
  const m = s.match(/rgba?\(([^)]+)\)/)
  if (m) {
    const v = m[1].split(',').map(x => x.trim())
    return `rgba(${v[0]},${v[1]},${v[2]},${a})`
  }
  return `rgba(124,140,255,${a})`
}
