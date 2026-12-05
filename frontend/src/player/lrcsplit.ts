/* 桌面歌词的长句切分。
 *
 * 620px 宽的歌词窗，一句 30 个汉字（≈1140px）根本放不下。以前的做法是整行
 * transform 等比缩，缩到 0.4 倍还装不下就只剩一截 —— 用户看到的是「一句话
 * 说了一半」（真有这种歌词：副歌把同一句连唱三遍）。
 *
 * 现在改成两步：先在分隔符处切成两行（最多两行），每行再各自等比缩。
 * 切点取「靠近中点的空格 / 标点」，宁可一边短一点也不从半个词中间劈开。
 */

// 中日韩文字、全角标点按 1 个字宽算，其余（拉丁字母、数字）按 0.56 估。
// 它只用来决定「要不要切」，真正的宽度由页面 DOM 量。
const CJK = /[\u1100-\u11ff\u2e80-\u9fff\ua960-\ua97f\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef\u3000-\u303f]/

export function estWidth(s: string, fs: number): number {
  let w = 0
  for (const ch of s) w += CJK.test(ch) ? fs : fs * 0.56
  return w
}

const SEP = /[\s,，、。;；:：!！?？~～/|·—\-_]/
const isWordChunk = (c: string) => !!c && !CJK.test(c) && !/\s/.test(c)

// splitLrc 把一行歌词切成最多 maxLines 行；装得下就原样返回一行。
export function splitLrc(s: string, fs: number, boxW: number, maxLines = 2): string[] {
  const t = (s || '').replace(/\s+/g, ' ').trim()
  if (!t) return ['']
  if (boxW <= 0 || maxLines < 2 || estWidth(t, fs) <= boxW) return [t]

  const need = Math.min(maxLines, Math.max(2, Math.ceil(estWidth(t, fs) / boxW)))
  const out: string[] = []
  let rest = t
  const per = Math.ceil(t.length / need)
  for (let i = 0; i < need - 1 && rest.length > 1; i++) {
    const mid = Math.min(per, rest.length - 1)
    let cut = -1
    let bestD = Infinity
    const span = Math.max(2, Math.floor(rest.length * 0.3))
    for (let j = Math.max(1, mid - span); j <= Math.min(rest.length - 1, mid + span); j++) {
      if (SEP.test(rest[j - 1])) {
        const d = Math.abs(j - mid)
        if (d < bestD) { bestD = d; cut = j }
      }
    }
    if (cut < 0) {
      // 没有分隔符就硬切，但不把英文单词劈成两半
      cut = mid
      let k = cut
      while (k > 1 && isWordChunk(rest[k - 1]) && isWordChunk(rest[k])) k--
      if (k > 1 && k < cut) cut = k
    }
    const head = rest.slice(0, cut).trim()
    if (head) out.push(head)
    rest = rest.slice(cut).trim()
  }
  if (rest) out.push(rest)
  return out.filter((x) => x.length > 0)
}
