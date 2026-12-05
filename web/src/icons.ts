/* 应用图标（设置页「图标」那两排）。
   classic = 葫芦音乐图标（也是 exe 自带），neon / sunset 是早期两套，
   其余 11 套跟配色主题一一对应，id 直接用主题 key。
   窗口 / 任务栏图标由 Go 的 SetAppIcon 走 Win32 WM_SETICON 换，
   这里只管界面里显示哪张图。 */
import classic from './assets/images/icon-classic.png'
import neon from './assets/images/icon-neon.png'
import sunset from './assets/images/icon-sunset.png'
import cyberViolet from './assets/images/icon-cyber-violet.png'
import cyberDusk from './assets/images/icon-cyber-dusk.png'
import cyberRose from './assets/images/icon-cyber-rose.png'
import oatBeige from './assets/images/icon-oat-beige.png'

export const ICON_SRC: Record<string, string> = {
  classic,
  neon,
  sunset,
  'cyber-violet': cyberViolet,
  'cyber-dusk': cyberDusk,
  'cyber-rose': cyberRose,
  'oat-beige': oatBeige,
}

export const ICON_LABEL: Record<string, string> = {
  classic: '经典',
  neon: '霓虹',
  sunset: '暖橙',
  'cyber-violet': '深紫霓虹',
  'cyber-dusk': '午夜青橙',
  'cyber-rose': '电光玫红',
  'oat-beige': '燕麦米杏',
}

// 第一排三套常用，第二排是四套深色霓虹（其余配色图标已剔除）
export const ICON_TOP = ['classic', 'neon', 'sunset'] as const
export const ICON_THEME_KEYS = ['cyber-violet', 'cyber-dusk', 'cyber-rose', 'oat-beige']

export const isIconId = (v: unknown): v is string => typeof v === 'string' && v in ICON_SRC

export function iconSrc(id: string): string {
  return ICON_SRC[id] || classic
}
