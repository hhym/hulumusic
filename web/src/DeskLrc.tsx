/* 桌面歌词窗口的页面（独立窗口，由 Go 侧 DeskLrc 建出来，URL 带 ?desklrc=1）。

   这扇窗只负责显示：歌词解析留在主窗口，那边每换一句就调 DeskLrcText 推过来，
   Go 侧再 Eval 这里的 window.__dl(line, title)。

   透明是窗口级的（WindowOptions.Transparent），所以页面底色必须全透明，
   不留一点 rgba，否则桌面上会出现一块灰。拖动用 CSS --app-region: drag。 */

import {useEffect, useRef, useState} from 'react'
import {splitLrc} from './player/lrcsplit'

export default function DeskLrc() {
  const [line, setLine] = useState('')
  const [title, setTitle] = useState('')
  // 一句话超过窗口宽度就切成两行再各自缩，好过整行缩到看不清
  const boxRef = useRef<HTMLDivElement | null>(null)
  const [lines, setLines] = useState<string[]>([''])

  useEffect(() => {
    // 透明底：html / body 都要清，少一个就会看到窗口底色
    for (const el of [document.documentElement, document.body]) {
      el.style.background = 'transparent'
      el.style.overflow = 'hidden'
    }
    document.body.style.margin = '0'
    // 开机自检横条是给主界面排障用的，桌面歌词里留着会挡字
    document.getElementById('bootdiag')?.remove()
    ;(window as any).__dl = (l: string, t: string) => {
      setLine(String(l || ''))
      setTitle(String(t || ''))
    }
  }, [])

  useEffect(() => {
    const el = boxRef.current
    const w = el ? el.clientWidth : 0
    const fs = line.length > 24 ? 24 : 30
    setLines(splitLrc(line || '♪ 未在播放', fs, Math.max(0, w - 36), 2))
  }, [line])

  return (
    <div className="dl-root" ref={boxRef}>
      {title && <div className="dl-title">{title}</div>}
      {lines.map((l, i) => (
        <div key={i} className={line ? 'dl-line' : 'dl-line dim'}
             style={lines.length > 1 ? {fontSize: 22, lineHeight: '28px'} : undefined}>{l}</div>
      ))}
    </div>
  )
}
