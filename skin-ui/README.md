# 千千静听 · 皮肤界面独立包（skin-ui 3.2.0）

> 本目录即 3.1.2 抽出、3.2.0 加第九套「磁带机」的皮肤界面复用包，脱离主 App 可单独看、单独改。

把「皮肤界面」（Winamp 风格四窗堆叠那套 UI）从主程序里整块抽出来，做成一个不依赖主 App 就能看、能改、能复用的包。

- 来源：`hulu-music-standalone` @ `737c7cd`（3.1.2），`web/src/App.tsx` 第 **2288–2596 行**
- 原则：**JSX 一行未改**，只把 App 内部的状态和回调收进 props；样式按选择器原样抽取
- 覆盖：9 套皮肤全部可用（winamp / tt / light / glass / hifi / steel / green / neon / casse）

## 目录

```
skin-ui/
├── src/
│   ├── SkinView.tsx      # 皮肤界面主体（原 App.tsx 2288–2596 行，包成组件）
│   ├── cassette.tsx      # 磁带机皮肤的自绘卡带（canvas，两卷反比转速）
│   ├── skin.css          # 皮肤样式（781 条规则 + @keyframes skvis，自 style.css 抽取）
│   ├── skins.ts          # Skin 类型、9 套皮肤名/符号/顺序、皮肤↔主题联动表
│   ├── feather.tsx       # 图标组件 Fi / FN（内联 SVG，自包含）
│   ├── Visualizer.tsx    # 频谱/波形（依赖 visDraw.ts、eq.ts）
│   ├── visDraw.ts        # 画法
│   ├── eq.ts             # 十段均衡器 + EQ_FREQS / EQ_PRESETS
│   └── index.ts          # 统一导出
├── demo/
│   ├── demo.html         # 单文件 demo（CSS+JS 全内联，双击即开，无需构建）
│   ├── main.tsx          # demo 源码：假数据 + 状态接线
│   ├── demo-base.css     # demo 兜底样式（接进主 App 就删掉）
│   └── app.js            # esbuild 产物
└── docs/preview-*.png    # 四套皮肤实拍
```

## 先看效果

直接双击 `demo/demo.html`。底部有皮肤切换条；也可以用 hash 指定初始皮肤：

```
demo.html#winamp   demo.html#tt   demo.html#glass   demo.html#neon ...
```

![glass](docs/preview-glass.png)

demo 里播放进度是假的（500ms 一跳，走完自动下一首），歌词逐字填充按时间算，用来验证「卡拉OK 两行」和「整段滚动」两种模式。

## 接进你自己的 App

```tsx
import { SkinView } from './skin-ui/src'
import './skin-ui/src/skin.css'   // 只引这一份皮肤样式
import { SKIN_NAME, nextSkin, loadSkin, saveSkin, SKIN_THEME } from './skin-ui/src/skins'

const [skin, setSkin] = useState(loadSkin())

<div className="app skin" data-skin={skin}>   {/* 外层必须带这两个类 + data-skin */}
  <SkinView
    cur={cur} playing={playing} pos={pos} dur={dur} lyric={lyric} /* …见下表… */
    skinTheme={skin}
    skinName={SKIN_NAME[skin]}
    switchSkin={() => { const n = nextSkin(skin); setSkin(n); saveSkin(n) }}
    contentArea={<YourPlaylistRows />}
  />
</div>
```

三个硬约束：

1. **外层容器**必须是 `class="app skin"` 且带 `data-skin="<皮肤 id>"` —— 9 套皮肤的配色全是 `.skin[data-skin="x"]` 选择器，缺了就是无样式。
2. **`contentArea`** 是列表区插槽（主程序里皮肤界面和桌面界面共用同一份列表渲染），本包不含列表行代码。行要用 `.row / .idx / .cover / .info / .name / .ca / .cb / .tag / .dur / .add / .heart` 这套类名，皮肤样式里对这些类有配色覆盖。
3. **`ensureVis` 必须返回 `Promise<Analysts | null>`**，`Visualizer` 里是 `ensure().then(...)`。返回 `Promise.resolve(null)` 就是无声谱的正常降级。

## props 一览

状态（读）：

| 组 | props |
|---|---|
| 播放 | `cur` `playing` `busy` `isLive` `pos` `dur` `queue{list,idx}` `curIndex` |
| 歌词 | `lyric`（`{t,text}[]`）`curIndex` `kProgress`（0–1）`lrcK`（字号倍率）`lyricMode`（`'karaoke'｜'scroll'`）`showLrc` `lyrMax` `lyrHidden` |
| 布局 | `skinWide` `mainW`（主区像素宽）`tab` `showEq` |
| 均衡器 | `eqOn` `eqPreset` `eqGains[10]` `preamp` `volume` `mute` |
| 皮肤 | `skinTheme` `skinName` `appIconSrc` |
| 其它 | `audio`（`RefObject<HTMLAudioElement>`，进度条拖动会写 `currentTime`）`localTracks` `plugins` `settings` `lib` `G` `loading` `shown` `contentArea` |

回调：

`setShowEq` `setShowLrc` `setLyrMax` `setLyrHidden` `setTab` `setQ` `setEqGains` `setEqPreset` `setPreamp` `setVolumeState` `setPlaying` `setPos` `setMainW` `setLrcK` `setLocalDirs` `toggleEq` `toggleLrc` `toggleMini` `switchLayout` `switchSkin` `switchLyricMode` `bumpLrcK` `fitLrcWidth` `ensureVis` `doSearch` `resetEq` `nextPreset` `toggle` `step` `fmt`（`(ms)=>'mm:ss'`）

`SkinProps` 里这些字段刻意标成 `?: any`：原 JSX 是闭合在 App 闭包里的，逐个补精确类型容易出偏差，标 `any` 让切片保持原样、TypeScript 也不拦。要收紧类型就照上表补。

## 样式说明

- `skin.css` 是从 `web/src/style.css`（2883 行）里按选择器抽的：**含 `.skin` / `.sk-` / `skin-page` 的 781 条规则**，加上它们真正用到的 `@keyframes`（只有 `skvis`，频谱条跳动）。皮肤样式本身不吃主题变量，只有两个自定义属性由 JS 注入：
  - `--sk-main-w`：主区宽度，由 SkinView 的 `style={{'--sk-main-w': mainW+'px'}}` 写；
  - `--lrc-k`：歌词字号倍率，读的时候都带兜底 `var(--lrc-k,1)`。
- 另外补了一条皮肤块里用到、但原文写在皮肤区块之外的通用类：`.kowrap`（歌词行不换行），见文件末尾。
- **列表行**（`.main/.row/.idx/...`）的排版本体在 style.css 的通用区块里、且吃主题变量（`--cover/--dim/--line/--acc` 等），本包没搬；`demo/demo-base.css` 里给了一份带静态兜底变量的最简版，仅供 demo 独立打开时好看，接进主 App 请删掉。

## 皮肤 ↔ 主题联动

皮肤只定「皮肤界面」外形，主题定「桌面 / 迷你」配色；两者做了联动，避免切成不搭的组合（表在 `skins.ts`）。

| 皮肤 | 名称 | 符号 | 联动主题 |
|---|---|---|---|
| winamp | 紫夜 Winamp | ◆ | dark |
| tt | 亮橙 | ● | amber |
| light | 冷白浅蓝 | ○ | light |
| glass | 天蓝玻璃（默认） | ◉ | light |
| hifi | HiFi 银灰深绿 | ◈ | dark |
| steel | Steel 银白绿 | ▣ | light |
| green | 护眼绿 | ✿ | green |
| neon | 霓虹紫 | ✦ | neon |
| casse | 磁带机 | ▤ | `retro-brown` |

反向 17 档主题 → 最近皮肤（`THEME_SKIN`）也一并带上了。localStorage key：`qqjt-skin`。

## 没抽的部分（有意的）

- `MiniPlayer`（迷你条）、`Settings`、桌面布局、插件页：它们是另外几套界面，不属于「皮肤界面」。
- 列表行渲染（`contentArea`）、主题变量表（`[data-theme]` 那批 `--bg/--acc/...`）：属于主 App 外壳，用插槽/外部样式解决。
- 上游已知小瑕疵：`tt` 亮橙皮肤的列表行文字（`#ffe6bd`）压在后期改亮的面板渐变上，对比度偏低 —— 原样保留，未改。

## 构建

```bash
npm i -D typescript esbuild          # 或直接用主仓库 web/node_modules
npx tsc -p tsconfig.json             # 类型检查（src + demo 全过）
npx esbuild demo/main.tsx --bundle --minify --format=iife --jsx=automatic \
  --define:process.env.NODE_ENV='"production"' --outfile=demo/app.js
# 再把 skin.css + demo-base.css + app.js 内联进 demo.html
```

版本：3.1.2 / 抽包日期 2026-12-04
