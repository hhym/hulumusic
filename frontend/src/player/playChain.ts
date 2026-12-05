/* 起播链路：直连 → 原地重试一次 → 转码兜底。

   从 App.tsx 的 play() 里搬出来的那一小段。搬出来的原因不是"想拆大文件"，
   而是这段全是失败分支：三次重试、切歌抢回、转码报错串拼装，藏在 30 行
   play() 里没有任何办法验证。现在它只依赖注入进来的几个函数，测试里可以
   用假 audio 走完全部分支（见 player/playChain.test.ts）。

   留在 play() 里的仍然是「读 5 个状态、写 8 个状态」的部分，那才是搬不动的。 */

export type AudioLike = {
  src: string
  load(): void
  play(): Promise<void>
}

export type PlayChainDeps = {
  audio: AudioLike
  // 切歌判定：重试等待期间用户已经换了曲目，就别把旧地址抢回来
  isStillCurrent: () => boolean
  // 直连失败后的兜底：返回转码后的地址，空串表示没法转
  transcode: (url: string) => Promise<string>
  // 转码地址播放失败时问后端要细节（按 u 存的错误）
  transcodeError?: (url: string) => Promise<string>
  onTranscoding?: () => void
  retryDelayMs?: number
  sleep?: (ms: number) => Promise<void>
}

const REAL_HINT = '（可在设置→转码里下载完整版 ffmpeg，或换个音源）'

function msgOf(e: unknown): string {
  const m = (e as any)?.message
  return m ? String(m) : String(e)
}

// 重试等待期间用户已经切歌：这个失败不该再走转码 —— 否则又会把旧曲目
// 的转码地址塞进播放器，用户刚点的新歌被顶掉。
class StaleTrackError extends Error {
  readonly stale = true
  constructor(cause: unknown) {
    super(msgOf(cause))
    this.name = 'StaleTrackError'
  }
}

function isStale(e: unknown): boolean {
  return !!(e as any)?.stale
}

// playWithFallback 成功返回真正在用的地址（直连为 url，转码为转码地址），
// 失败抛出的 Error 已经带好「转码失败：…」这类前缀，调用方直接显示即可。
export async function playWithFallback(url: string, deps: PlayChainDeps): Promise<string> {
  const a = deps.audio
  const sleep = deps.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const delay = deps.retryDelayMs ?? 400

  const srcPlay = async (src: string) => {
    a.src = src
    a.load()
    await a.play()
  }

  const tryPlay = async (src: string) => {
    try {
      await srcPlay(src)
    } catch (e) {
      await sleep(delay)
      if (!deps.isStillCurrent()) throw new StaleTrackError(e)
      await srcPlay(src)
    }
  }

  try {
    await tryPlay(url)
    return url
  } catch (first) {
    if (isStale(first)) throw first
    let tu = ''
    try {
      tu = String((await deps.transcode(url)) || '')
    } catch {
      tu = ''
    }
    if (!tu) throw first
    deps.onTranscoding?.()
    try {
      await tryPlay(tu)
      return tu
    } catch (tcErr) {
      if (isStale(tcErr)) throw tcErr
      let detail = ''
      if (deps.transcodeError) {
        try { detail = String((await deps.transcodeError(tu)) || '') } catch { detail = '' }
      }
      throw new Error(detail
        ? '转码失败：' + detail
        : '转码失败：' + msgOf(tcErr) + REAL_HINT)
    }
  }
}
