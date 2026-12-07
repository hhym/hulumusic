/* 9 套皮肤 + 17 档主题的联动表（自 hulu-music-standalone 3.1.2 web/src/App.tsx 509–560 行、theme.ts 原样抽出）。

   两套外观维度本来是平行的：皮肤只给「皮肤界面」定外形，主题给「桌面 / 迷你」定配色。
   各切各的就会切出「桌面橘黄 + 皮肤深紫」这种不搭的组合，所以做成联动——
   切皮肤把主题拉到最搭的那档，切主题把皮肤换成对应款式，三个界面始终是一套。
*/
export type Theme = 'dark' | 'light' | 'amber' | 'teal' | 'green' | 'neon'
  | 'retro-brown' | 'retro-brass' | 'retro-wine'
  | 'cyber-violet' | 'cyber-dusk' | 'cyber-rose'
  | 'mist-blue' | 'sage-green' | 'oat-beige'
  | 'klein-blue' | 'tomato-indigo'

export type Skin = 'winamp' | 'tt' | 'light' | 'glass' | 'hifi' | 'steel' | 'green' | 'neon' | 'casse'

export const SKIN_ORDER: Skin[] = ['winamp', 'tt', 'light', 'glass', 'hifi', 'steel', 'green', 'neon', 'casse']

export const SKIN_NAME: Record<Skin, string> = {
  winamp: '紫夜 Winamp',
  tt: '亮橙',
  light: '冷白浅蓝',
  glass: '天蓝玻璃',
  hifi: 'HiFi 银灰深绿',
  steel: 'Steel 银白绿',
  green: '护眼绿',
  neon: '霓虹紫',
  casse: '磁带机',
}

export const SKIN_MARK: Record<Skin, string> = {
  winamp: '◆', tt: '●', light: '○', glass: '◉', hifi: '◈', steel: '▣', green: '✿', neon: '✦',
  casse: '▤',
}

/** 皮肤 → 最搭的主题 */
export const SKIN_THEME: Record<Skin, Theme> = {
  winamp: 'dark', tt: 'amber', light: 'light', glass: 'light',
  hifi: 'dark', steel: 'light', green: 'green', neon: 'neon', casse: 'retro-brown',
}

/** 17 档主题 → 最接近的皮肤款式（皮肤界面不吃主题变量，只有固定外形，只能就近配） */
export const THEME_SKIN: Record<Theme, Skin> = {
  dark: 'winamp', amber: 'tt', light: 'light', teal: 'hifi', green: 'green', neon: 'neon',
  'retro-brown': 'casse', 'retro-brass': 'hifi', 'retro-wine': 'light',
  'cyber-violet': 'neon', 'cyber-dusk': 'winamp', 'cyber-rose': 'neon',
  'mist-blue': 'light', 'sage-green': 'green', 'oat-beige': 'steel',
  'klein-blue': 'light', 'tomato-indigo': 'tt',
}

export const THEME_LABEL: Record<Theme, string> = {
  dark: '深色', light: '浅色', amber: '橘黄', teal: '深青', green: '护眼绿', neon: '霓虹紫',
  'retro-brown': '暖褐复古', 'retro-brass': '墨绿黄铜', 'retro-wine': '酒红米白',
  'cyber-violet': '深紫霓虹', 'cyber-dusk': '午夜青橙', 'cyber-rose': '电光玫红',
  'mist-blue': '雾蓝岩灰', 'sage-green': '鼠尾草绿', 'oat-beige': '燕麦米杏',
  'klein-blue': '克莱因蓝', 'tomato-indigo': '番茄靛蓝',
}

export const SKIN_KEY = 'qqjt-skin'
export const DEFAULT_SKIN: Skin = 'glass'

/** 从 localStorage 读皮肤，非法值回落到默认 */
export function loadSkin(): Skin {
  try {
    const v = localStorage.getItem(SKIN_KEY)
    return SKIN_ORDER.includes(v as Skin) ? (v as Skin) : DEFAULT_SKIN
  } catch {
    return DEFAULT_SKIN
  }
}

export function saveSkin(s: Skin) {
  try { localStorage.setItem(SKIN_KEY, s) } catch { /* 忽略 */ }
}

/** 轮换到下一套皮肤（标题栏那个 layers 按钮走的就是这条） */
export const nextSkin = (s: Skin): Skin => SKIN_ORDER[(SKIN_ORDER.indexOf(s) + 1) % SKIN_ORDER.length]

/** 把皮肤直接写到 DOM 上：主程序是 React 渲染 data-skin，脱离主程序改样式时可用这个 */
export function applySkinTo(el: HTMLElement, s: Skin) {
  el.setAttribute('data-skin', s)
  saveSkin(s)
}
