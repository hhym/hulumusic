/* 主面板「首页」：把当前插件 home() 返回的分区画出来。
   MyGo 插件给的是 JSON（title + sections），不是网页，所以这里是我们自己的
   UI —— 一行一组卡片（歌曲 / 专辑 / 歌单），点「更多」走插件的 browse(page)，
   点专辑或歌单走 album(id) / playlist(id) 换成一整页曲目列表。 */

import {useCallback, useEffect, useRef, useState} from 'react'
import {
  mygoAlbumTracks,
  mygoArtistTracks,
  mygoBrowseView,
  mygoHomeView,
  mygoPlaylistTracks,
  mygoShowTracks,
  mygoStationTracks,
  plugT,
  type CardKind,
  type HomeCard,
  type HomeSection,
  type HomeView,
  type MyGoItem,
} from './mygoRuntime'
import {fallbackCover, isPoolEnabled} from './player/coverPool'

type Plugin = {id: string; name: string; locale?: Record<string, string>}

const PAGE_KEY = 'qqjt-home-page'

const KIND_LABEL: Record<string, string> = {album: '专辑', playlist: '歌单', station: '电台', show: '节目', artist: '艺人', link: '链接'}

// 封面缺失时画个类目图标。用内联 SVG 而不是 ▣ ◉ 这类字符 ——
// 有些系统字体里根本没有这些字形，界面上会变成小方框。
function KindIcon({kind}: {kind: string}) {
  const p = {width: 26, height: 26, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round'} as any
  if (kind === 'album') return <svg {...p}><rect x="4" y="4" width="16" height="16" rx="2" /><circle cx="12" cy="12" r="3" /></svg>
  if (kind === 'playlist') return <svg {...p}><path d="M4 6h11M4 11h11M4 16h7" /><path d="M18 8v7" /><circle cx="16" cy="17.4" r="2" /></svg>
  if (kind === 'station') return <svg {...p}><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="2" /><path d="M12 4v2.5M12 17.5v2.5" /></svg>
  if (kind === 'show') return <svg {...p}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6" /></svg>
  if (kind === 'artist') return <svg {...p}><circle cx="12" cy="9" r="3.4" /><path d="M5.5 19c.7-3.4 3.2-5 6.5-5s5.8 1.6 6.5 5" /></svg>
  if (kind === 'link') return <svg {...p}><path d="M14 5h5v5M19 5l-7 7M9 6H6a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-3" /></svg>
  return <svg {...p}><path d="M9 18V6.5l9-2V16" /><circle cx="6.6" cy="18" r="2.4" /><circle cx="15.6" cy="16" r="2.4" /></svg>
}

function fmt(sec: number) {
  if (!sec) return ''
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return m + ':' + String(s).padStart(2, '0')
}

// 插件首页这一层不走 App 的 call()，所以 fillCoversDeep 兜不到：这里的封面
// 单独补一次。种子带上 kind 和 id，保证同一张卡每次开机都是同一张黑胶，
// 且专辑卡和同名歌单卡不会撞在一起。
function trackArt(t: MyGoItem): string {
  return t.artwork || fallbackCover('home-t:' + (t.id || (t.title || '') + '|' + (t.artist || '')))
}
function cardArt(c: HomeCard): string {
  return c.cover || fallbackCover('home-c:' + c.kind + ':' + (c.id || c.name))
}

export default function PluginHome({
  plugins,
  pluginId,
  page: pageProp,
  onPage,
  onPlayItem,
  onPlayAll,
}: {
  plugins: Plugin[]
  pluginId: string
  // 页码由外面（侧栏自定义导航项 / 卡片「更多」）控制：mygo 里就是 browse({page})
  page?: string
  onPage?: (page: string) => void
  onPlayItem: (pluginId: string, pluginName: string, items: MyGoItem[], index: number) => void
  onPlayAll: (pluginId: string, pluginName: string, items: MyGoItem[]) => void
}) {
  const [view, setView] = useState<HomeView | null>(null)
  const [pageLocal, setPageLocal] = useState<string>(() => localStorage.getItem(PAGE_KEY) || '')
  const page = pageProp !== undefined ? pageProp : pageLocal
  const setPage = (p: string) => {
    setPageLocal(p)
    try { localStorage.setItem(PAGE_KEY, p) } catch { /* 忽略 */ }
    onPage?.(p)
  }
  // more 只有「节目」这种可分页的列表才有：一页 30 集，more=true 就该给「加载更多」
  const [detail, setDetail] = useState<
    {name: string; tracks: MyGoItem[]; kind: CardKind; id: string; more?: boolean} | null
  >(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')

  const enabled = plugins.filter((p) => !!p.id)
  const cur = enabled.find((p) => p.id === pluginId) || enabled[0]

  useEffect(() => {
    if (!cur) setView(null)
  }, [cur?.id])

  // 封面开关在设置页一改，这里的卡片要跟着变：封面是按播放时算的，
  // 不重新渲染的话已经画出来的首页会一直停在旧样子。
  const [, bumpPool] = useState(0)
  useEffect(() => {
    const on = () => bumpPool((n) => n + 1)
    window.addEventListener('hulu-pool-changed', on)
    return () => window.removeEventListener('hulu-pool-changed', on)
  }, [])

  const load = useCallback(async (pluginId: string, p: string, retried = false) => {
    if (!pluginId) return
    // MusicFree 插件没有 home / browse 概念：直接提示去搜索，而不是抛一堆看不懂的错误
    const plug = enabled.find((x: any) => x.id === pluginId) as any
    if (plug?.kind === 'musicfree') {
      setView(null)
      setErr('')
      setLoading(false)
      return
    }
    setLoading(true)
    setErr('')
    setDetail(null)
    try {
      const v = p ? await mygoBrowseView(pluginId, p) : await mygoHomeView(pluginId)
      setView(v)
      // 封面自检：把「首页有多少卡/歌、其中几张还是空封面、开关是否开着」打进
      // qqjt-boot.log。首页封面到底补没补上，靠日志能直接看出来，不用再靠截图猜。
      try {
        const cards = v.sections.reduce((a, s) => a + s.cards.length, 0)
        const tracks = v.sections.reduce((a, s) => a + s.tracks.length, 0)
        const missC = v.sections.reduce((a, s) => a + s.cards.filter((c) => !cardArt(c)).length, 0)
        const missT = v.sections.reduce((a, s) => a + s.tracks.filter((t) => !trackArt(t)).length, 0)
        const msg = `首页封面 ${pluginId}${p ? '/' + p : ''} 卡${cards}缺${missC} 歌${tracks}缺${missT} pool=${isPoolEnabled() ? 1 : 0}`
        void fetch('/timing?s=' + encodeURIComponent(msg))
      } catch { /* 打点失败不影响界面 */ }
    } catch (e: any) {
      setView(null)
      const msg = String(e?.message || e)
      setErr(msg)
      // 站点首包慢（24bit.net 实测 8 秒）时，插件自己 5 秒就放弃了。
      // 这种不是真错误，隔 2.5 秒再拉一次，只重试一次，别把用户卡在空页面上。
      if (!retried && /超时|请求已取消|timeout/i.test(msg)) {
        setTimeout(() => { void load(pluginId, p, true) }, 2500)
      }
    } finally {
      setLoading(false)
    }
  }, [])

  // 换了音源就回到第一页，同一音源里翻页才跟着 page 走 —— 两件事不能混在一个 effect 里
  const prevPid = useRef('')
  useEffect(() => {
    if (!cur) return
    const switched = prevPid.current !== cur.id
    prevPid.current = cur.id
    if (switched) {
      setPage('')
      setDetail(null)
      load(cur.id, '')
      return
    }
    load(cur.id, page)
  }, [cur?.id, page])

  async function openCard(kind: CardKind, id: string) {
    if (!cur || !id) return
    // 六种卡片各有各的打开方式：专辑 album / 歌单 playlist / 节目 show / 电台 station / 艺人 artist。
    // 「链接」是插件自己的跳转页：id 存的就是 browse({page}) 的 page 串（百度网盘这类文件夹/分类入口），
    // 直接切页让 load() 重新拉一遍；若是 http 外链则交给浏览器开。
    if (kind === 'link') {
      if (/^https?:\/\//i.test(id)) {
        try { window.open(id, '_blank') } catch { setErr('打不开这个外链：' + id) }
        return
      }
      if (!id) { setErr('这个链接入口没有给目标页'); return }
      setErr('')
      setPage(id)
      return
    }
    setLoading(true)
    setErr('')
    try {
      let r: {name: string; tracks: MyGoItem[]; more?: boolean}
      if (kind === 'playlist') {
        r = {...(await mygoPlaylistTracks(cur.id, id).catch(() => mygoShowTracks(cur.id, id, kind))), more: false}
      } else if (kind === 'album') {
        r = {...(await mygoAlbumTracks(cur.id, id).catch(() => mygoShowTracks(cur.id, id, kind))), more: false}
      } else if (kind === 'artist') r = await mygoArtistTracks(cur.id, id)
      else if (kind === 'station') r = await mygoStationTracks(cur.id, id)
      else r = await mygoShowTracks(cur.id, id, kind)
      setDetail({...r, kind, id})
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally {
      setLoading(false)
    }
  }

  // 节目列表往下翻：offset 传「已经有多少条」，插件按 offset 返回下一批，追加到列表尾部
  async function loadMore() {
    if (!cur || !detail || detail.kind !== 'show' || loading) return
    setLoading(true)
    setErr('')
    try {
      const next = await mygoShowTracks(cur.id, detail.id, detail.kind, detail.tracks.length)
      setDetail((d) => d && {...d, tracks: [...d.tracks, ...next.tracks], more: next.more})
    } catch (e: any) {
      setErr(String(e?.message || e))
    } finally {
      setLoading(false)
    }
  }

  if (!enabled.length) {
    return (
      <div className="home">
        <div className="home-empty">
          <b>还没有音源插件</b>
          <p>去左侧「插件」页装一个 MyGo 插件，装好回来这里就是它的首页。</p>
        </div>
      </div>
    )
  }

  return (
    <div className="home">
      {err && <div className="home-err">插件返回错误：{err}</div>}

      {detail ? (
        <>
          <div className="home-detail-h">
            <button className="home-btn" onClick={() => setDetail(null)}>← 回到首页</button>
            <h3>{detail.name}</h3>
            <span className="home-count">{detail.tracks.length} 首</span>
            {!!detail.tracks.length && (
              <button className="home-btn primary" onClick={() => onPlayAll(cur!.id, cur!.name, detail.tracks)}>播放全部</button>
            )}
          </div>
          <div className="home-list">
            {detail.tracks.map((t, i) => (
              <button key={t.id + i} className="home-tr" onClick={() => onPlayItem(cur!.id, cur!.name, detail.tracks, i)}>
                <span className="home-tr-cover" style={trackArt(t) ? {backgroundImage: `url("${trackArt(t)}")`} : undefined}>
                  {trackArt(t) ? '' : <KindIcon kind="track" />}
                </span>
                <span className="home-tr-name">{t.title}</span>
                <span className="home-tr-sub">{t.artist}</span>
                <span className="home-tr-dur">{fmt(t.duration)}</span>
              </button>
            ))}
            {!detail.tracks.length && !loading && <div className="home-empty"><p>这个列表是空的</p></div>}
            {detail.kind === 'show' && detail.more && (
              <button className="home-btn home-more" onClick={loadMore} disabled={loading}>
                {loading ? '加载中…' : `加载更多（已 ${detail.tracks.length} 集）`}
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="home-head">
            {view?.title && <h2 className="home-title">{plugT(cur, view.title)}</h2>}
            <div className="home-actions">
              {page && (
                <button className="home-btn" onClick={() => { setPage(''); localStorage.removeItem(PAGE_KEY) }}>返回首页</button>
              )}
              <button className="home-btn" onClick={() => load(cur!.id, page)} disabled={loading}>
                {loading ? '加载中…' : '刷新'}
              </button>
            </div>
          </div>
          {loading && !view && <div className="home-empty"><p>正在读插件首页…</p></div>}
          {!view && !loading && cur && (cur as any).kind === 'musicfree' && (
            <div className="home-empty">
              <p>这个 MusicFree 源没有首页推荐</p>
              <p style={{opacity: 0.7}}>去左边「搜索」里搜歌名或歌手，点结果就能播</p>
            </div>
          )}
          {view && !view.sections.length && !loading && <div className="home-empty"><p>插件首页没有内容</p></div>}
          {(view?.sections || []).map((sec: HomeSection, si: number) => (
            <section className="home-sec" key={si}>
              <div className="home-sec-h">
                <h3>{plugT(cur, sec.title) || '推荐'}</h3>
                {sec.subtitle && <span className="home-sub">{plugT(cur, sec.subtitle)}</span>}
                {sec.page && (
                  <button className="home-btn" onClick={() => { setPage(sec.page) }}>更多</button>
                )}
              </div>
              <div className="home-row">
                {sec.tracks.map((t, i) => (
                  <button key={t.id + i} className="home-card track" onClick={() => onPlayItem(cur!.id, cur!.name, sec.tracks, i)}>
                    <span className="home-cover" style={trackArt(t) ? {backgroundImage: `url("${trackArt(t)}")`} : undefined}>
                      {trackArt(t) ? '' : <KindIcon kind="track" />}
                    </span>
                    <span className="home-name">{t.title}</span>
                    <span className="home-artist">{t.artist}</span>
                  </button>
                ))}
                {sec.cards.map((c: HomeCard, ci: number) => (
                  <button key={c.kind + ':' + c.id + ':' + ci} className="home-card"
                          onClick={() => openCard(c.kind, c.id)} title={c.name}>
                    <span className="home-cover" style={cardArt(c) ? {backgroundImage: `url("${cardArt(c)}")`} : undefined}>
                      {cardArt(c) ? '' : <KindIcon kind={c.kind} />}
                    </span>
                    <span className="home-name">{c.name}</span>
                    <span className="home-artist">{c.sub}</span>
                  </button>
                ))}
                {!sec.tracks.length && !sec.cards.length && (
                  <div className="home-empty inline"><p>{sec.empty || '这一组是空的'}</p></div>
                )}
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  )
}
