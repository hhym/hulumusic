// 播放相关的纯函数：时间格式化、音源名映射。
// 放在这里是为了能脱离 React 单测（App.tsx 里只剩 UI 逻辑）。

export const fmt = (ms: number) => {
  if (!ms || !isFinite(ms) || ms < 0) return ''
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// 录制时长 mm:ss（超过一小时显示 h:mm:ss）
export const recDur = (sec?: number) => {
  const n = Math.max(0, Math.floor(Number(sec) || 0))
  const h = Math.floor(n / 3600)
  const m = Math.floor((n % 3600) / 60)
  const ss = n % 60
  return h ? h + ':' + String(m).padStart(2, '0') + ':' + String(ss).padStart(2, '0')
    : m + ':' + String(ss).padStart(2, '0')
}

export const srcName = (s: string) =>
  s === 'qq' ? 'QQ' : s === 'ne' ? '网易云' : s === 'radio' ? '电台' : s === 'pod' ? '听书'
  : s === 'plugin' ? '插件' : s === 'local' ? '本地' : s
