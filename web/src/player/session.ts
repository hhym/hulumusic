// 会话恢复（取自 mygo-music 的 session restore）：记住上次的曲目、队列和进度，
// 下次打开先把它们摆回界面，点一下播放就从中断的地方接着走。一周前的就不认了。

export type SessionTrack = {
  id: string
  name: string
  artist: string
  album: string
  cover: string
  duration: number
  source: string
  plug?: string
}

export type Session = {
  track: SessionTrack
  queue: {list: SessionTrack[]; idx: number}
  pos: number
  at: number
}

const SESSION_KEY = 'qqjt-session'
const SESSION_TTL = 7 * 864e5

export function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const v = JSON.parse(raw) as Session
    if (!v?.track?.id || !Array.isArray(v?.queue?.list)) return null
    if (Date.now() - Number(v.at || 0) > SESSION_TTL) return null
    return v
  } catch { return null }
}

export function saveSession(v: Session) {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(v)) } catch { /* 存不下就算了 */ }
}
