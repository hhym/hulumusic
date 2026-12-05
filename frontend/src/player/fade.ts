/* 音量渐变：暂停 / 恢复 / 切歌时把 audio.volume 一步步推过去。
   上游 internal/player/fade.go 那套在 WebView 里没有音频线程可写，只能在元素上做。
   计时器按元素存（WeakMap），不随组件重渲染丢失，也不会两个元素互相打断。 */

const timers = new WeakMap<HTMLAudioElement, number>()

export function stopFade(a: HTMLAudioElement | null | undefined) {
  if (!a) return
  const id = timers.get(a)
  if (id !== undefined) {
    try { window.clearInterval(id) } catch { /* 忽略 */ }
    timers.delete(a)
  }
}

export function fadeTo(a: HTMLAudioElement, to: number, ms = 160, done?: () => void) {
  stopFade(a)
  const from = a.volume
  const target = Math.min(1, Math.max(0, to))
  const steps = Math.max(1, Math.round(ms / 16))
  let i = 0
  const id = window.setInterval(() => {
    i += 1
    const k = i / steps
    try { a.volume = from + (target - from) * k } catch { /* 元素没了就算了 */ }
    if (i >= steps) {
      stopFade(a)
      try { a.volume = target } catch { /* 忽略 */ }
      if (done) done()
    }
  }, 16)
  timers.set(a, id)
}
