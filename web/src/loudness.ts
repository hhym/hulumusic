/* 响度均衡（ReplayGain 式静态增益）。

   问题：86 个音源插件出来的音量完全不在一个量级，本地库里也有整轨 -8 LUFS 的
   重混母带和 -22 LUFS 的老录音，切一首就要拧一次音量。

   做法：把整段音频解码成 PCM，按 ITU-R BS.1770 算积分响度（K 加权 + 400ms
   分块 + 绝对/相对门限），然后按「目标 -16 LUFS」算一个固定增益，播放时套在
   均衡器的前置增益上。每首歌只算一次，结果按 track id 存 localStorage。

   为什么不调 ffmpeg：内置那份是极简构建（只留 aac/mp3 解码与封装），没有
   ebur128；机器上也不一定有完整 ffmpeg。前端 decodeAudioData 对 mp3/aac/flac/
   wav/ogg 都能解，反而不依赖外部条件。

   代价是每首第一次要整段拉一遍（本地文件走 127.0.0.1，插件流会多一份流量），
   所以有三个闸：开关关着不算、超过 60MB 不算、算过的直接读缓存。 */

export const TARGET_LUFS = -16
const MAX_BOOST_DB = 6 // 往上补最多 6dB，再多底噪就浮起来了
const MAX_CUT_DB = -12
const MAX_BYTES = 60 << 20
const CACHE_KEY = 'qqjt-lufs'
const CACHE_MAX = 3000

type LufsCache = Record<string, number>

function readCache(): LufsCache {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return {}
    const obj = JSON.parse(raw)
    return obj && typeof obj === 'object' ? obj : {}
  } catch {
    return {}
  }
}

export function cachedLufs(id: string): number | null {
  const v = readCache()[id]
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

export function storeLufs(id: string, lufs: number) {
  try {
    const c = readCache()
    c[id] = Math.round(lufs * 10) / 10
    const keys = Object.keys(c)
    if (keys.length > CACHE_MAX) {
      // 超了就把前一半丢掉：简单、可预期，不至于每次都重写整个表
      for (const k of keys.slice(0, keys.length - CACHE_MAX / 2)) delete c[k]
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(c))
  } catch {
    /* localStorage 满了就算了，下次再算 */
  }
}

/** 按测出来的 LUFS 算增益：补最多 +6dB，削最多 -12dB。 */
export function gainDbFor(lufs: number): number {
  const db = TARGET_LUFS - lufs
  return Math.max(MAX_CUT_DB, Math.min(MAX_BOOST_DB, db))
}

/* BS.1770 的 K 加权两级滤波器（48kHz 标称系数）。采样率不是 48k 时理论上有
   一点偏差，但所有曲目都用同一套系数，横向比较是一致的，够用。 */
const SHELF_B = [1.53512485958697, -2.69169618940638, 1.19839281085285]
const SHELF_A = [1, -1.69065929318241, 0.73248077421585]
const HPF_B = [1.0, -2.0, 1.0]
const HPF_A = [1, -1.99004745483398, 0.99007225036621]

function biquad(x: Float32Array, b: number[], a: number[]): Float32Array {
  const y = new Float32Array(x.length)
  const b0 = b[0], b1 = b[1], b2 = b[2], a1 = a[1], a2 = a[2]
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  for (let i = 0; i < x.length; i++) {
    const v = x[i]
    const o = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
    x2 = x1; x1 = v
    y2 = y1; y1 = o
    y[i] = o
  }
  return y
}

/** 从解码后的 PCM 算积分响度（LUFS）。算不出来返回 null。 */
export function loudnessOf(buf: AudioBuffer): number | null {
  const sr = buf.sampleRate
  const chs = Math.min(2, buf.numberOfChannels)
  if (!sr || !chs || !buf.length) return null
  const block = Math.max(1, Math.round(0.4 * sr))
  const hop = Math.max(1, Math.round(0.1 * sr))
  const blocks = Math.floor((buf.length - block) / hop) + 1
  if (blocks <= 0) return null

  const sums = new Float64Array(blocks)
  for (let c = 0; c < chs; c++) {
    const k = biquad(biquad(buf.getChannelData(c), SHELF_B, SHELF_A), HPF_B, HPF_A)
    for (let b = 0; b < blocks; b++) {
      const start = b * hop
      let acc = 0
      for (let i = start; i < start + block; i++) acc += k[i] * k[i]
      sums[b] += acc / block
    }
  }

  // 绝对门限 -70 LUFS（对应 mean square 约 1e-7），再按相对门限 -10 LU 二次筛
  const absGate = 1e-7
  let kept = 0
  let total = 0
  const above: number[] = []
  for (let b = 0; b < blocks; b++) {
    const z = sums[b] / chs
    if (z > absGate) {
      above.push(z)
      total += z
      kept++
    }
  }
  if (!kept) return null
  const relGate = total / kept / 10
  let sum = 0
  let n = 0
  for (const z of above) {
    if (z > relGate) { sum += z; n++ }
  }
  if (!n) return null
  const mean = sum / n
  if (!(mean > 0)) return null
  return -0.691 + 10 * Math.log10(mean)
}

/** 整段拉下来解码再测。失败（跨源、格式不认、太大）返回 null。 */
export async function measureUrl(url: string): Promise<number | null> {
  try {
    const res = await fetch(url, { mode: 'cors' })
    if (!res.ok) return null
    const len = Number(res.headers.get('content-length') || 0)
    if (len > MAX_BYTES) return null
    const data = await res.arrayBuffer()
    if (data.byteLength > MAX_BYTES) return null
    const AC = window.AudioContext || (window as any).webkitAudioContext
    if (!AC) return null
    const ac: AudioContext = new AC()
    let buf: AudioBuffer
    try {
      buf = await ac.decodeAudioData(data)
    } finally {
      try { await ac.close() } catch { /* 忽略 */ }
    }
    return loudnessOf(buf)
  } catch {
    return null
  }
}