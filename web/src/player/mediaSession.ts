/* 系统媒体集成：任务栏 / 键盘媒体键 / SMTC 的播放信息与上一首下一首。
   WebView2 认 navigator.mediaSession，这一层不加就只能靠窗口焦点键。

   回调是组件内的 toggle/step/seek，注册时是旧闭包，所以用一个 ref 每轮刷新。 */

import {useEffect, useRef} from 'react'

type TrackLike = { name?: string; artist?: string; album?: string } | null

export type MediaSessionDeps = {
  audio: { current: HTMLAudioElement | null }
  cur: TrackLike
  playing: boolean
  onToggle: () => void
  onStep: (delta: number) => void
  onSeek?: (ms: number) => void
}

export function useMediaSession({audio, cur, playing, onToggle, onStep, onSeek}: MediaSessionDeps) {
  const fns = useRef({onToggle, onStep, onSeek})
  useEffect(() => { fns.current = {onToggle, onStep, onSeek} })

  // 曲目信息 + 播放状态
  useEffect(() => {
    const ms: any = (navigator as any).mediaSession
    if (!ms) return
    if (!cur) { try { ms.metadata = null } catch { /* 忽略 */ } return }
    try {
      const MM = (window as any).MediaMetadata
      if (MM) {
        ms.metadata = new MM({
          title: cur.name || '葫芦音乐',
          artist: cur.artist || '',
          album: cur.album || '',
        })
      }
    } catch { /* 老 WebView2 不认就算了 */ }
    try { ms.playbackState = playing ? 'playing' : 'paused' } catch { /* 忽略 */ }
  }, [cur, playing])

  // 二级窗口按钮：注册一次，回调走 ref
  useEffect(() => {
    const ms: any = (navigator as any).mediaSession
    if (!ms || typeof ms.setActionHandler !== 'function') return
    const on = (k: string, fn: (d?: any) => void) => { try { ms.setActionHandler(k, fn) } catch { /* 不支持的动作忽略 */ } }
    on('play', () => fns.current.onToggle())
    on('pause', () => { const a = audio.current; if (a && !a.paused) fns.current.onToggle() })
    on('previoustrack', () => fns.current.onStep(-1))
    on('nexttrack', () => fns.current.onStep(1))
    on('seekto', (d?: any) => {
      const a = audio.current
      if (a && d && typeof d.seekTime === 'number') {
        a.currentTime = d.seekTime
        fns.current.onSeek?.(d.seekTime * 1000)
      }
    })
    on('seekforward', () => {
      const a = audio.current
      if (a) a.currentTime = Math.min(a.duration || 0, a.currentTime + 10)
    })
    on('seekbackward', () => {
      const a = audio.current
      if (a) a.currentTime = Math.max(0, a.currentTime - 10)
    })
    return () => {
      for (const k of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto', 'seekforward', 'seekbackward']) {
        try { ms.setActionHandler(k, null) } catch { /* 忽略 */ }
      }
    }
  }, [audio])
}
