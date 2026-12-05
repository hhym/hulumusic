/* 批量异步任务的两个小工具：限流并发 + 超时 + 取消。

   搜索以前是 Promise.all(所有插件)，装十个音源就是十路并发同时打出去：
   上游一限流全是 429，前端还分不清是哪一路慢。这里把并发压到 2–3 路，
   单路再挂一个超时，慢的那个插件不会拖住整次搜索。

   取消（AbortSignal）是 beta68 加的：以前超时只是「不再等」，那一路上游
   请求还在跑，而且 loading 锁着，用户想换个关键词必须等满 12 秒。现在
   新的搜索会 abort 上一次：正在等的立刻抛 CancelledError 让出并发槽，
   后面还没派发的任务直接不派发。 */

// 取消时抛的错误。带上 cancelled 标记，调用方不必靠名字判断。
export class CancelledError extends Error {
  readonly cancelled = true
  constructor(label = '') {
    super(label ? `已取消（${label}）` : '已取消')
    this.name = 'CancelledError'
  }
}

export function isCancelled(e: unknown): boolean {
  return !!(e as any)?.cancelled
}

// withTimeout 给任意 Promise 包一个上限；超时抛 `超时（label）`，signal
// abort 时抛 CancelledError。原始 Promise 的晚到结果一律丢弃 —— 插件请求
// 本身在 WebView 里跑，没有可传进去的 AbortSignal。
export function withTimeout<T>(
  p: Promise<T>,
  ms: number,
  label = '',
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(new CancelledError(label))
  if (!(ms > 0) && !signal) return p
  let timer: any = 0
  let onAbort: (() => void) | null = null
  const guard = new Promise<never>((_, reject) => {
    if (ms > 0) {
      timer = setTimeout(() => reject(new Error(label ? `超时（${label}）` : '超时')), ms)
    }
    if (signal) {
      onAbort = () => reject(new CancelledError(label))
      signal.addEventListener('abort', onAbort, {once: true})
    }
  })
  return Promise.race([p, guard]).finally(() => {
    if (timer) clearTimeout(timer)
    if (signal && onAbort) signal.removeEventListener('abort', onAbort)
  })
}

// mapLimit 按固定并发跑 fn，结果顺序与输入一致（不是完成顺序）。
// limit <= 0 时按 1 处理；空数组直接返回空数组。
// signal abort 后：正在跑的那几路照常收尾（或按 fn 自己的取消逻辑抛错），
// 但不再派发新任务；全部收尾后抛 CancelledError，不会把半截结果当结果。
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  const n = Math.max(1, Math.floor(limit || 1))
  const out: R[] = new Array(items.length)
  let next = 0
  let cancelled = false
  const worker = async () => {
    for (;;) {
      if (signal?.aborted) {
        cancelled = true
        return
      }
      const i = next++
      if (i >= items.length) return
      try {
        out[i] = await fn(items[i], i)
      } catch (e) {
        if (isCancelled(e) || signal?.aborted) {
          cancelled = true
          return
        }
        throw e
      }
    }
  }
  const workers = Array.from({length: Math.min(n, items.length)}, () => worker())
  const settled = await Promise.allSettled(workers)
  const failed = settled.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
  if (failed) throw failed.reason
  if (cancelled || signal?.aborted) throw new CancelledError()
  return out
}
