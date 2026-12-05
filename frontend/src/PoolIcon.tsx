/* ◎：空封面用内置黑胶的开关图标。桌面顶栏、皮肤界面底栏、迷你卡三处共用，
   所以单独放一个组件，免得同一个 path 写三份、改一处漏两处。

   造型按用户要求做成「同心圆」：外圈 + 内圈 + 中心实心点，就是一张黑胶俯视图。
   on=false 时不换图形（关闭态用 CSS 压暗 + 去色），保持图标恒定，只在颜色上区分。 */

export default function PoolIcon({size = 16}: {size?: number}) {
  // viewBox 固定 16×16，线宽按比例走，放大到 16 以上也不会糊
  const sw = size >= 14 ? 1.25 : 1.1
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor"
         strokeWidth={sw} strokeLinecap="round" aria-hidden="true">
      <circle cx="8" cy="8" r="6.3" />
      <circle cx="8" cy="8" r="3.7" />
      <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  )
}
