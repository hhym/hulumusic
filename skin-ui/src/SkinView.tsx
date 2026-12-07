/* 千千静听 · 皮肤界面（SkinView）
   自 hulu-music-standalone 3.1.2 的 web/src/App.tsx 第 2288–2597 行原样抽出，
   JSX 一行没改，只是把 App 内部的状态与回调收进 props。
   依赖：feather.tsx（图标）、Visualizer.tsx + visDraw.ts（可视化）、eq.ts（EQ 预设）。 */
import React from 'react'
import { Fi, FN } from './feather'
import Visualizer from './Visualizer'
import CassetteDeck from './cassette'
import { EQ_FREQS, EQ_PRESETS } from './eq'

/* 版本串：原 App 里是 BUILD_TAG 常量，这里保留同名占位，需要时改成你的版本号 */
const BUILD_TAG = '3.1.2-skin'

export interface SkinProps {
  cur?: any
  playing?: any
  busy?: any
  isLive?: any
  pos?: any
  dur?: any
  volume?: any
  mute?: any
  shuffle?: any
  repeatOne?: any
  queue?: any
  lyric?: any
  lyricMode?: any
  lrcK?: any
  showEq?: any
  showLrc?: any
  lyrMax?: any
  lyrHidden?: any
  skinWide?: any
  skinTheme?: any
  skinName?: any
  mainW?: any
  tab?: any
  kProgress?: any
  eqOn?: any
  eqPreset?: any
  eqGains?: any
  preamp?: any
  localTracks?: any
  settings?: any
  plugins?: any
  lib?: any
  appIconSrc?: any
  curIndex?: any
  library?: any
  local?: any
  voice?: any
  setShowEq?: any
  setShowLrc?: any
  setLyrMax?: any
  setLyrHidden?: any
  setTab?: any
  setEqGains?: any
  setEqPreset?: any
  setPreamp?: any
  setVolumeState?: any
  setQ?: any
  setNpOpen?: any
  setMainW?: any
  toggleEq?: any
  toggleLrc?: any
  toggleMini?: any
  switchLayout?: any
  switchSkin?: any
  switchLyricMode?: any
  bumpLrcK?: any
  bumpStep?: any
  nextPreset?: any
  prevPreset?: any
  resetEq?: any
  fmt?: any
  step?: any
  play?: any
  pause?: any
  seek?: any
  fav?: any
  queueRemove?: any
  playAt?: any
  doSearch?: any
  ensureVis?: any
  fitLrcWidth?: any
  setPlaying?: any
  setPos?: any
  audio?: any; toggle?: any; shown?: any; G?: any; setLocalDirs?: any; q?: any; loading?: any; contentArea?: any; startSplit?: any; setLrcK?: any
}

export default function SkinView(props: SkinProps) {
  const {
    cur,
    playing,
    busy,
    isLive,
    pos,
    dur,
    volume,
    mute,
    shuffle,
    repeatOne,
    queue,
    lyric,
    lyricMode,
    lrcK,
    showEq,
    showLrc,
    lyrMax,
    lyrHidden,
    skinWide,
    skinTheme,
    skinName,
    mainW,
    tab,
    kProgress,
    eqOn,
    eqPreset,
    eqGains,
    preamp,
    localTracks,
    settings,
    plugins,
    lib,
    appIconSrc,
    curIndex,
    library,
    local,
    voice,
    setShowEq,
    setShowLrc,
    setLyrMax,
    setLyrHidden,
    setTab,
    setEqGains,
    setEqPreset,
    setPreamp,
    setVolumeState,
    setQ,
    setNpOpen,
    setMainW,
    toggleEq,
    toggleLrc,
    toggleMini,
    switchLayout,
    switchSkin,
    switchLyricMode,
    bumpLrcK,
    bumpStep,
    nextPreset,
    prevPreset,
    resetEq,
    fmt,
    step,
    play,
    pause,
    seek,
    fav,
    queueRemove,
    playAt,
    doSearch,
    ensureVis,
    fitLrcWidth,
    setPlaying,
    setPos,
    audio, toggle, shown, G, setLocalDirs, q, loading, contentArea, startSplit, setLrcK
  } = props
  return (
        <div className={'skin-page' + (skinWide ? '' : ' one-col') + (showLrc ? '' : ' only-left') + (lyrMax ? ' lyr-max' : '')
                        + (skinWide && showLrc && !lyrMax && mainW < 520 ? ' compact-main' : '')}
             style={{ ['--sk-main-w' as any]: mainW + 'px' }}>
          <div className="sk-col">
          {/* ── 主窗口 ── */}
          <section className="sk-panel sk-win">
            <div className="sk-title">
              <img src={appIconSrc} alt="" />
              <span className="t">千千静听</span>
              <span className="sk-time" style={{ marginLeft: 'auto' }}>{isLive ? 'LIVE' : fmt(pos)}</span>
              <button className="sk-wb" title="切换到桌面界面（左侧竖排导航 + 底部播放条）"
                      onClick={() => switchLayout('desk')}><Fi n="layout" size={11} /></button>
              {lyrHidden && (
                <button className="sk-wb" title="显示歌词秀"
                        onClick={() => { setLyrHidden(false); try { localStorage.setItem('qqjt-lyr-hidden','0') } catch { /* 忽略 */ } }}>
                  <Fi n="type" size={11} />
                </button>
              )}
              <button className="sk-wb sk-win-mini" title="小窗口模式（缩成迷你条并置顶，按 Esc 或条上按钮还原）"
                      onClick={() => toggleMini(true)}>
                <Fi n="minimize-2" size={11} />
              </button>

              <button className="sk-wb sk-skin-sw" title={'切换皮肤（当前：' + skinName + '）'}
                      onClick={switchSkin}><Fi n="layers" size={13} /></button>
            </div>

            <div className="sk-body">
              {/* 磁带机皮肤：频谱换成自绘卡带（两卷反比转动，暂停定格） */}
              {skinTheme === 'casse'
                ? <CassetteDeck title={cur ? cur.name : '未在播放'} artist={cur ? (cur.artist || '未知歌手') : '—'}
                                pos={pos} dur={dur} playing={playing} isLive={isLive} />
                : <Visualizer ensure={ensureVis} playing={playing} />}
              <div className="sk-side">
                <div className="sk-line"><span className="k">艺术家</span><span className="v">{cur ? (cur.artist || '未知艺人') : '—'}</span></div>
                <div className="sk-line"><span className="k">曲目</span><span className="v">{cur ? cur.name : '未在播放'}</span></div>
                <div className="sk-status">
                  <span className={'sk-led' + (playing ? '' : ' off')} />
                  <span>状态: {playing ? '播放' : '暂停'} {isLive ? '直播' : '立体声'}</span>
                </div>
                <div className="sk-mini-btns">
                  <button className="on" title="播放列表" onClick={() => setTab('search')}><Fi n="search" size={13} /></button>
                  <button className={showEq ? 'on' : ''} title="均衡器" onClick={() => setShowEq(!showEq)}><Fi n="sliders" size={13} /></button>
                  <button className={showLrc ? 'on' : ''} title="歌词秀" onClick={toggleLrc}><Fi n="type" size={13} /></button>
                </div>
              </div>
            </div>

            {isLive ? (
              <div className="sk-seek"><span className="tt">直播中</span></div>
            ) : (
              <div className="sk-seek">
                <span className="tt">{fmt(pos)}</span>
                <input type="range" min={0} max={dur || 1} value={Math.min(pos, dur || 1)}
                       onChange={(e) => { const a = audio.current; if (a) a.currentTime = Number(e.target.value) / 1000 }} />
                <span className="tt">{fmt(dur)}</span>
              </div>
            )}

            <div className="sk-controls">
              <button className="sk-ctl" title="停止" disabled={!cur}
                      onClick={() => { const a = audio.current; if (a) { a.pause(); a.currentTime = 0 } setPlaying(false); setPos(0) }}><Fi n="square" size={13} /></button>
              <button className="sk-ctl" title="上一首" disabled={!cur || busy} onClick={() => step(-1)}><Fi n="skip-back" size={13} /></button>
              <button className="sk-ctl big play" title={playing ? '暂停' : '播放'} disabled={!cur} onClick={toggle}><Fi n={FN(playing ? 'pause' : 'play')} size={17} /></button>
              <button className="sk-ctl big" title="下一首" disabled={!cur || busy} onClick={() => step(1)}><Fi n="skip-forward" size={13} /></button>
              <div className="sk-vol">
                <button className="sk-ctl" style={{ width: 22, height: 22, fontSize: 10 }} title={volume > 0 ? '静音' : '恢复音量'}
                        onClick={() => setVolumeState(volume > 0 ? 0 : 0.5)}><Fi n={FN(volume > 0 ? 'volume-high' : 'volume-mute')} size={13} /></button>
                <input type="range" min={0} max={1} step={0.01} value={volume}
                       onChange={(e) => setVolumeState(Number(e.target.value))} />
              </div>
              <button className="sk-pl-btn" title="音乐窗" onClick={() => cur && setNpOpen(true)}><Fi n="disc" size={12} /><span>音乐窗</span></button>
            </div>
          </section>

          {/* ── 均衡器 ── */}
          {showEq && (
            <section className="sk-panel sk-eq">
              <div className="sk-title">
                <span className="sk-ver">v{BUILD_TAG}</span>
              <span className="t">{skinTheme === 'tt' || skinTheme === 'hifi' || skinTheme === 'steel' || skinTheme === 'neon' ? 'EQUALIZER 均衡器' : '均衡器'}</span>
                <div className="sk-eq-on">
                  <button className={eqOn ? 'on' : 'off'} title="开关均衡器（真实作用于音频）" onClick={toggleEq}>ON</button>
                  <button onClick={resetEq}>RESET</button>
                  <button title={eqPreset >= 0 ? '当前预设：' + EQ_PRESETS[eqPreset].name : '预设'} onClick={nextPreset}>PRESETS</button>
                </div>
                <div className="sk-win-btns">
                  <button className="sk-wb" title="收起均衡器" onClick={() => setShowEq(false)}><Fi n="x" size={13} /></button>
                </div>
              </div>
              <div className="sk-eq-body">
                <div className="sk-eq-row">
                  <div className="lab">前置放大</div>
                  <input type="range" min={0.2} max={2} step={0.01} value={preamp}
                         onChange={(e) => setPreamp(Number(e.target.value))} />
                  <div className="lab">音量</div>
                  <input type="range" min={0} max={1} step={0.01} value={volume}
                         onChange={(e) => setVolumeState(Number(e.target.value))} />
                </div>
                <div className="sk-eq-faders">
                  <div className="scale"><span>+12dB</span><span>0dB</span><span>−12dB</span></div>
                  {EQ_FREQS.map((f, i) => {
                    const g = eqGains[i] || 0

    return (
                      <div className="sk-fader" key={f}>
                        <input className="sk-fader-in" type="range" min={-12} max={12} step={1} value={g}
                               title={(f >= 1000 ? (f / 1000) + 'k' : f) + 'Hz  ' + (g > 0 ? '+' : '') + g + 'dB'}
                               onChange={(e) => {
                                 const v = Number(e.target.value)
                                 setEqGains((prev) => prev.map((x, k) => (k === i ? v : x)))
                                 setEqPreset(-1)
                               }} />
                        <div className="track">
                          <span className="knob" style={{ bottom: ((g + 12) / 24) * 100 + '%' }} />
                        </div>
                        <div className="hz">{f >= 1000 ? f / 1000 + 'k' : f}</div>
                      </div>
                    )
                  })}
                </div>
              </div>
            </section>
          )}

          {/* ── 歌词秀（右侧大面板收起时的单列小面板，点击展开大面板，右上 ✕ 整块收起） ── */}
          {!showLrc && !lyrHidden && (
            <section className="sk-panel sk-lyr sk-lyr-inline">
              <div className="sk-title">
                <span className="t">{skinTheme === 'tt' || skinTheme === 'hifi' || skinTheme === 'steel' || skinTheme === 'neon' ? 'LYRIC 歌词秀' : '歌词秀'}</span>
                <span style={{ fontSize: 10.5, color: '#b7bff0' }}>{isLive ? '电台无歌词' : ''}</span>
                <div className="sk-win-btns">
                  <button className="sk-wb" title="展开大歌词秀（占用右侧一整列）"
                          onClick={toggleLrc}><Fi n="maximize-2" size={11} /></button>
                  <button className="sk-wb" title="收起歌词秀（整块收起，播放列表自动上移；主窗口标题栏可再打开）"
                          onClick={() => { setLyrHidden(true); try { localStorage.setItem('qqjt-lyr-hidden','1') } catch { /* 忽略 */ } }}>
                    <Fi n="x" size={12} />
                  </button>
                </div>
              </div>
              <div className="sk-lyr-body sk-lyr-inline-body"
                   title="点击展开大歌词秀（Ctrl+滚轮调字号）"
                   style={{ '--lrc-k': Math.min(lrcK, 1.3) } as any}
                   onWheel={(e) => { if (e.ctrlKey) { e.preventDefault(); bumpLrcK(e.deltaY < 0 ? 0.1 : -0.1) } }}
                   onClick={toggleLrc}>
                {lyric.length > 0 ? (
                  <>
                    <div className="song">{cur ? cur.name : ''}</div>
                    {lyric.map((l, k) => (
                      k === curIndex ? (
                        <div key={k} className="ln on">
                          <span className="kowrap">
                            <span className="kbase">{l.text}</span>
                            <span className="kfill" style={{ width: (kProgress * 100) + '%' }}>{l.text}</span>
                          </span>
                        </div>
                      ) : (
                        <div key={k} className="ln">{l.text}</div>
                      )
                    ))}
                  </>
                ) : (
                  <div className="none">{isLive ? '电台无歌词' : cur ? '正在取歌词…' : '未在播放'}</div>
                )}
              </div>
            </section>
          )}

          {/* ── 播放列表 ── */}
          <section className="sk-panel sk-pl">
            <div className="sk-title">
              <span className="t">{skinTheme === 'tt' || skinTheme === 'hifi' || skinTheme === 'steel' || skinTheme === 'neon' ? 'PLAYLIST 播放列表' : '播放列表'}</span>
              <span style={{ fontSize: 10.5, color: '#b7bff0' }}>
                {tab === 'local' ? localTracks.length : tab === 'library' ? lib.length : tab === 'queue' ? queue.list.length : shown.length} 首
              </span>
              <div className="sk-win-btns">
                <button className="sk-wb sk-win-mini" title="小窗口模式" onClick={() => toggleMini(true)}>
                  <Fi n="minimize-2" size={10} />
                </button>
              </div>
            </div>

            <div className="sk-tools">
              <button className={tab === 'home' ? 'on' : ''} onClick={() => setTab('home')}><Fi n="home" size={12} /><span>首页</span></button>
              <button className={tab === 'local' ? 'on' : ''}
                      onClick={() => { setTab('local'); G()?.LocalDirs?.().then((d: any) => setLocalDirs(Array.isArray(d) ? d.map(String) : [])).catch(() => {}) }}><Fi n="folder" size={12} /><span>乐库</span></button>
              <button className={tab === 'queue' ? 'on' : ''} onClick={() => setTab('queue')}><Fi n="list" size={12} /><span>播单</span></button>
              <div className="sk-search">
                <Fi n="search" size={12} />
                <input value={q} placeholder="搜歌、歌手" onChange={(e) => setQ(e.target.value)}
                       onKeyDown={(e) => e.key === 'Enter' && doSearch()} />
                <button onClick={doSearch} disabled={loading}>{loading ? '…' : '搜'}</button>
              </div>
            </div>

        {contentArea}

            <div className="sk-pl-foot" title="播放列表快捷操作">
              <button className="sk-pbtn sk-pbtn-M" title="乐库（本地歌曲）"
                      onClick={() => { setTab('local'); G()?.LocalDirs?.().then((d: any) => setLocalDirs(Array.isArray(d) ? d.map(String) : [])).catch(() => {}) }}><Fi n="folder" size={13} /></button>
              <button className="sk-pbtn" title="待播歌单"
                      onClick={() => setTab('queue')}>
                <Fi n="clipboard" size={13} />
              </button>
              <button className="sk-pbtn" title="定位当前歌曲"
                      onClick={() => {
                        setTab('queue')
                        window.setTimeout(() => {
                          const main = document.querySelector('.sk-pl .main') as HTMLElement | null
                          if (!main) return
                          const g = main.querySelector('.q-group') as HTMLElement | null
                          if (g) g.scrollIntoView({ block: 'start', behavior: 'smooth' })
                          else main.scrollTop = 0
                        }, 180)
                      }}>
                <Fi n="crosshair" size={13} />
              </button>
              <button className={'sk-pbtn sk-pbtn-ico' + (tab === 'radio' ? ' on' : '')} title="电台"
                      onClick={() => setTab('radio')}>
                <Fi n="radio" size={13} />
              </button>
              <button className={'sk-pbtn sk-pbtn-ico' + (tab === 'podcast' ? ' on' : '')} title="听书"
                      onClick={() => setTab('podcast')}>
                <Fi n="book-open" size={13} />
              </button>
              <button className={'sk-pbtn sk-pbtn-ico' + (tab === 'plugins' ? ' on' : '')} title="插件（我的音源插件）"
                      onClick={() => setTab('plugins')}>
                <Fi n="package" size={13} />
              </button>
              <button className="sk-pbtn sk-pbtn-ico" title="设置"
                      onClick={() => setTab('settings')}>
                <Fi n="settings" size={13} />
              </button>
            </div>
          </section>

          </div>
          {skinWide && (
            <div className="sk-split" title="拖动调整主区宽度（双击恢复 230px）" onPointerDown={startSplit}
                 onDoubleClick={() => { setMainW(230); try { localStorage.setItem('qqjt-main-w', '230') } catch { /* 忽略 */ } }} />
          )}
          <div className="sk-col sk-col-r">
          {/* ── 歌词秀 ── */}
          {showLrc && (
            <section className="sk-panel sk-lyr">
              <div className="sk-title">
                <span className="t">{skinTheme === 'tt' || skinTheme === 'hifi' || skinTheme === 'steel' || skinTheme === 'neon' ? 'LYRIC 歌词秀' : '歌词秀'}</span>
                <span style={{ fontSize: 10.5, color: '#b7bff0' }}>{isLive ? '电台无歌词' : ''}</span>
                <div className="sk-win-btns">
                  <button className="sk-wb" title="歌词字号缩小（也可 Ctrl+滚轮）"
                          onClick={() => bumpLrcK(-0.1)}><Fi n="minus" size={11} /></button>
                  <span className="sk-wb sk-lrc-k" title="歌词字号（双击恢复 100%）"
                        onDoubleClick={() => { setLrcK(1); try { localStorage.setItem('qqjt-lrc-k','1') } catch { /* 忽略 */ } }}>
                    {Math.round(lrcK * 100)}%
                  </span>
                  <button className="sk-wb" title="歌词字号放大（也可 Ctrl+滚轮）"
                          onClick={() => bumpLrcK(0.1)}><Fi n="plus" size={11} /></button>
                  <button className="sk-wb sk-lrc-mode"
                          title={lyricMode === 'karaoke' ? '当前：卡拉OK 两行（点击切整段滚动）' : '当前：整段滚动（点击切卡拉OK 两行）'}
                          onClick={switchLyricMode}>{lyricMode === 'karaoke' ? 'K' : '≡'}</button>
                  <button className="sk-wb" title={lyrMax ? '还原歌词秀' : '最大化歌词秀（左侧主区收起）'}
                          onClick={() => setLyrMax(v => !v)}><Fi n={lyrMax ? 'minimize-2' : 'maximize-2'} size={11} /></button>
                  <button className="sk-wb" title="收起歌词（窗口收成一列 320）"
                          onClick={() => { setShowLrc(false); setLyrMax(false); fitLrcWidth(false) }}>×</button>
                </div>
              </div>
              <div className="sk-lyr-body" title="双击放大 / 还原歌词秀（Ctrl+滚轮调字号）"
                   style={{ '--lrc-k': lrcK } as any}
                   onWheel={(e) => { if (e.ctrlKey) { e.preventDefault(); bumpLrcK(e.deltaY < 0 ? 0.1 : -0.1) } }}
                   onDoubleClick={() => setLyrMax(v => !v)}>
                {lyric.length > 0 ? (
                  <>
                    <div className="song">{cur ? cur.name : ''}</div>
                    <div className="meta">{cur ? ((cur.artist || '') + (cur.album ? ' · ' + cur.album : '')) : ''}</div>
                    {lyricMode === 'karaoke' ? (
                      <div className="kara">
                        <div className="krow now">
                          {curIndex >= 0 && lyric[curIndex] ? (
                            <span className="kowrap">
                              <span className="kbase">{lyric[curIndex].text}</span>
                              <span className="kfill" style={{ width: (kProgress * 100) + '%' }}>{lyric[curIndex].text}</span>
                            </span>
                          ) : (
                            <span className="kbase"> </span>
                          )}
                        </div>
                        <div className="krow next">
                          {curIndex >= 0 && lyric[curIndex + 1] ? lyric[curIndex + 1].text : ' '}
                        </div>
                      </div>
                    ) : (
                      lyric.map((l, k) => (
                        k === curIndex ? (
                          <div key={k} className="ln on">
                            <span className="kowrap">
                              <span className="kbase">{l.text}</span>
                              <span className="kfill" style={{ width: (kProgress * 100) + '%' }}>{l.text}</span>
                            </span>
                          </div>
                        ) : (
                          <div key={k} className="ln">{l.text}</div>
                        )
                      ))
                    )}
                  </>
                ) : (
                  <div className="none">{busy ? '取流中…' : (cur ? '这首歌还没有歌词' : '选一首歌开始')}</div>
                )}
              </div>
            </section>
          )}
          </div>
        </div>
  )
}
