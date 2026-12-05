/* 皮肤界面 demo —— 用假数据把 SkinView 单独跑起来，验证 8 套皮肤在脱离主 App 时也能出全貌。
   src/ 里的 SkinView 是原样切片，没改过一行；真实接入时这里换成你自家的状态即可。 */
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import SkinView from '../src/SkinView'
import {
  SKIN_NAME, SKIN_ORDER, nextSkin, loadSkin, saveSkin, SKIN_THEME,
  type Skin, type Theme,
} from '../src/skins'
import { EQ_PRESETS } from '../src/eq'

type Track = { id: string; name: string; artist: string; album: string; duration: number }

const TRACKS: Track[] = [
  { id: 't1', name: '晚风经过老街', artist: '木盒乐团', album: '旧巷子', duration: 243000 },
  { id: 't2', name: '海边的信号灯', artist: '林原', album: '退潮以后', duration: 198000 },
  { id: 't3', name: '午后三点半', artist: '小岛电台', album: '晴天收据', duration: 226000 },
  { id: 't4', name: '玻璃与雨', artist: '安可', album: '一整个雨季', duration: 271000 },
  { id: 't5', name: '慢速列车', artist: '迟到的春天', album: '往返', duration: 214000 },
  { id: 't6', name: '夜航船', artist: '木盒乐团', album: '旧巷子', duration: 259000 },
]

const LYRIC = [
  { t: 0, text: '晚风经过老街' },
  { t: 8000, text: '吹散了一整天的疲惫' },
  { t: 16000, text: '路灯把影子拉得很长' },
  { t: 24000, text: '像是还没说完的话' },
  { t: 32000, text: '玻璃窗上的雨点' },
  { t: 40000, text: '一格一格往下滑' },
  { t: 48000, text: '我把音量调小一点' },
  { t: 56000, text: '让这夜再慢一些' },
  { t: 64000, text: '再慢一些' },
]

const fmt = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

function App() {
  // 支持 demo.html#tt 这种直接指定皮肤，方便对比
  const initialSkin = (): Skin => {
    const h = (location.hash || '').replace('#', '') as Skin
    return SKIN_ORDER.includes(h) ? h : loadSkin()
  }
  const [skinTheme, setSkinTheme] = useState<Skin>(initialSkin)
  const [theme, setTheme] = useState<Theme>(() => SKIN_THEME[initialSkin()])
  const [curIndex, setCurIndex] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [pos, setPos] = useState(12000)
  const [showEq, setShowEq] = useState(true)
  const [showLrc, setShowLrc] = useState(true)
  const [lyrMax, setLyrMax] = useState(false)
  const [lyrHidden, setLyrHidden] = useState(false)
  const [skinWide, setSkinWide] = useState(true)
  const [mainW, setMainW] = useState(340)
  const [tab, setTab] = useState('local')
  const [q, setQ] = useState('')
  const [loading] = useState(false)
  const [eqOn, setEqOn] = useState(true)
  const [eqPreset, setEqPreset] = useState('流行')
  const [eqGains, setEqGains] = useState<number[]>(() => EQ_PRESETS[1].gains.slice())
  const [preamp, setPreamp] = useState(0)
  const [volume, setVolume] = useState(0.72)
  const [mute, setMute] = useState(false)
  const [lrcK, setLrcK] = useState(1)
  const [lyricMode, setLyricMode] = useState<'karaoke' | 'scroll'>('karaoke')
  const audio = useRef<HTMLAudioElement>(null)

  const cur = TRACKS[curIndex]
  const dur = cur.duration

  // 假装在播：pos 走字，走完自动下一首
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!playing) return
      setPos((p) => {
        if (p + 500 >= dur) { setCurIndex((i) => (i + 1) % TRACKS.length); return 0 }
        return p + 500
      })
    }, 500)
    return () => window.clearInterval(timer)
  }, [playing, dur])

  // 当前行 + 逐字进度（真程序里由 requestAnimationFrame 推）
  const curLine = useMemo(() => {
    let idx = -1
    for (let i = 0; i < LYRIC.length; i++) if (pos >= LYRIC[i].t) idx = i
    return idx >= 0 ? LYRIC[idx].text : ''
  }, [pos])

  const kProgress = useMemo(() => {
    let idx = -1
    for (let i = 0; i < LYRIC.length; i++) if (pos >= LYRIC[i].t) idx = i
    if (idx < 0) return 0
    const start = LYRIC[idx].t
    const end = idx + 1 < LYRIC.length ? LYRIC[idx + 1].t : start + 6000
    return Math.min(1, Math.max(0, (pos - start) / (end - start)))
  }, [pos])

  const pickSkin = (s: Skin) => {
    setSkinTheme(s)
    setTheme(SKIN_THEME[s])
    saveSkin(s)
  }

  const props: any = {
    cur, playing, busy: false, isLive: false, pos, dur, volume, mute,
    queue: { list: TRACKS, idx: curIndex }, curIndex, lyric: LYRIC, lrcK, lyricMode,
    showEq, showLrc, lyrMax, lyrHidden, skinWide, skinTheme, skinName: SKIN_NAME[skinTheme],
    mainW, tab, kProgress, eqOn, eqPreset, eqGains, preamp,
    localTracks: TRACKS, plugins: [], settings: {}, lib: [], appIconSrc: '',
    audio,
    // setters / 回调：demo 里一律降级成界面反馈
    setShowEq: (v: boolean) => setShowEq(v),
    setShowLrc: (v: boolean) => setShowLrc(v),
    setLyrMax: (f: any) => setLyrMax(typeof f === 'function' ? f(lyrMax) : f),
    setLyrHidden: (v: boolean) => setLyrHidden(v),
    setTab, setQ, setPlaying, setPos, setMainW,
    setEqGains, setEqPreset, setPreamp,
    setVolumeState: (v: number) => setVolume(v),
    bumpLrcK: (d: number) => setLrcK((k) => Math.min(2, Math.max(0.6, +(k + d).toFixed(2)))),
    setLrcK,
    fitLrcWidth: () => {},
    // Visualizer 要求 ensureVis 返回 Promise<Analysts|null>，给 null 就是无声谱（正常降级）
    ensureVis: () => Promise.resolve(null),
    doSearch: () => {},
    resetEq: () => setEqGains(EQ_PRESETS[1].gains.slice()),
    nextPreset: () => {},
    toggleEq: () => setEqOn((v) => !v),
    toggleLrc: () => setShowLrc((v) => !v),
    toggleMini: () => {},
    switchLayout: () => {},
    switchLyricMode: () => setLyricMode((m) => (m === 'karaoke' ? 'scroll' : 'karaoke')),
    switchSkin: () => pickSkin(nextSkin(skinTheme)),
    step: (d: number) => setCurIndex((i) => (i + d + TRACKS.length) % TRACKS.length),
    toggle: () => setPlaying((v) => !v),
    fmt,
    // 皮肤块里会用 G()?.LocalDirs?.().then(...) 去拿本地乐库目录，必须给个真 Promise
    G: () => ({ LocalDirs: () => Promise.resolve(['D:\\Music', 'D:\\Music\\旧巷子']) }),
    setLocalDirs: (_d: string[]) => {},
    loading,
    shown: TRACKS,
  }

  // 播放列表区：真程序里由 App 的 contentArea 传进来（皮肤与桌面界面共用一份），这里给个最简版
  const rows = TRACKS.filter((t) => !q || t.name.includes(q) || t.artist.includes(q))
  props.contentArea = (
    <main className="main">
      {rows.map((t, i) => (
        <div key={t.id} className={'row' + (cur.id === t.id ? ' on' : '')}
             onDoubleClick={() => { setCurIndex(i); setPos(0); setPlaying(true) }}>
          <button className="idx">{(cur.id === t.id && playing) ? '❚❚' : '▶'}</button>
          <div className="cover" />
          <div className="info">
            <div className="name">{t.name}</div>
            <div className="ca">{t.artist}</div>
            <div className="cb">{t.album}</div>
          </div>
          <span className="tag">本地</span>
          <span className="dur">{fmt(t.duration)}</span>
          <button className="add" title="加入待播">＋</button>
          <button className={'heart' + (i % 3 === 0 ? ' on' : '')}>♥</button>
        </div>
      ))}
      {!rows.length && <div className="empty">没搜到</div>}
    </main>
  )

  return (
    <>
      <div className="app skin" data-skin={skinTheme} data-theme={theme}>
        <SkinView {...props} />
      </div>
      {/* demo 专供的皮肤切换条，真程序里换成设置页里的选择器 */}
      <div className="demo-bar">
        <span>皮肤</span>
        {SKIN_ORDER.map((s) => (
          <button key={s} className={s === skinTheme ? 'on' : ''} onClick={() => pickSkin(s)}>{SKIN_NAME[s]}</button>
        ))}
        <span className="demo-note">主题联动：{theme}</span>
      </div>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
