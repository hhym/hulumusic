# 千千静听 · 独立版源码

基于 [mygo-music](https://github.com/egoist/mygo-music)（v0.9.0 窗口层）+ 自研前端
`hulu-music-desktop` 的独立播放器。不依赖 mygo-music 安装，自带插件系统。

## 目录

```
hulu-music-src/
├── standalone/            Go 端（独立版，可直接 go build）
│   ├── main.go            入口 + 后端方法（Plugins/PluginSource/PluginFile/…）
│   ├── go.mod go.sum
│   ├── qianqian/          窗口层（webview2 封装、page.html、window.go）
│   │   ├── window.go      窗口尺寸 / SetMiniMode / ResizeEdge 拖宽
│   │   ├── page.html      已拼装好的页面（前端 dist + 桥接 shim）
│   │   └── …
│   ├── appicon.ico       图标（7 个尺寸，来自 1024 源图裁圆）
│   └── rsrc_windows_amd64.syso   由 appicon.ico 生成的资源
├── frontend/              前端（React + Vite）
│   ├── src/App.tsx        主界面：皮肤布局(skin) / 桌面布局(desk)
│   ├── src/PluginHome.tsx 主面板「首页」= 当前插件的 home() 分区卡片
│   ├── src/mygoRuntime.ts 插件运行时（加载 index.js、search/home/browse/stream/lyric）
│   ├── src/style.css
│   ├── dist/              已构建产物（单文件内联，index.html 约 665 KB）
│   └── package.json vite.config.ts tsconfig*.json
└── README.md
```

## 构建

### 1. 前端

```bash
cd frontend
npm i
npx tsc --noEmit
npx vite build          # 产物：dist/index.html（全部内联）+ dist/assets
```

### 2. 把前端产物拼进 page.html

`qianqian/page.html` 不是裸的 dist，它 = **dist 的 HTML 头 + 桥接 shim + dist 的 body**。
shim 有独立源文件 `qianqian/shim.html`（localStorage 兜底 + 注入
`window.go.main.App` 调用代理），不再从旧 page.html 里抠——旧做法一旦在
page.html 已被覆盖时重跑，shim 就丢了，页面里 `window.go` 为空、整页点不动。

```bash
node scripts/assemble-page.mjs
```

脚本会校验产物里有 `window.go.main.App`、没有残留的 `assets/` 外链，长度也做了下限检查。
另外它把 `frontend/index.html` 里的 `__BUILD_TAG__` 占位替换成 `settings.go` 的 `appVersion`，
并断言「页面里出现的任何 `3.0.50-betaXX` 都必须等于当前版本」——开机自检串以前写死过
beta61/beta16，boot 日志报的版本号跟 exe 对不上，排查时白绕一圈。

### 3. 编译 Windows 二进制

```bash
export HOME=/home/user GOPATH=/home/user/go GOMODCACHE=/home/user/go/pkg/mod
export PATH=/home/user/go/bin:$PATH GOPROXY=off GOFLAGS=-mod=mod
cd standalone
GOOS=windows GOARCH=amd64 go build -ldflags "-H windowsgui -s -w" -o qianqianmusic-3.0.50-beta72.exe .
```

`-H windowsgui` 是必须的，否则会多出一个控制台窗口。

版本号只有一处来源：`standalone/qianqian/settings.go` 的 `appVersion`。
界面上的 `vX.Y.Z` 由 `GetSettings` 回填显示，前端不再写死。

### 3.5 发布前校验（CI 也跑这几步）

```bash
node scripts/check-bindings.mjs      # 前端每个 call('X') 都必须在 API 上有对应方法
node scripts/assemble-page.mjs       # 前端改过之后重拼 page.html
cd frontend && node --experimental-strip-types --test test/*.test.ts   # 纯函数单测
cd standalone && go vet ./... && go test ./...
```

`check-bindings` 挡的是「Go 编译通过、但前端点到那个按钮才炸」的漏绑；
`api_contract_test.go` 挡的是返回值签名不合 mygo 绑定契约（启动即 panic）。
前端单测用 Node 22 的 `--experimental-strip-types` 直接跑 .ts，不引 vitest/jsdom：
`player/limit.ts`（限流并发 + 超时）和 `player/playChain.ts`（直连→重试→转码）
都是纯逻辑，用假 audio 就能把失败分支走完。

### 4. 换图标（可选）

```bash
# 源图裁成圆形、导出 7 个尺寸的 ico，再生成 syso
rsrc -ico appicon.ico -o rsrc_windows_amd64.syso
```

## 运行时

- 数据目录：`~/.hulu-music`（可用环境变量 `HULU_DATA_DIR` 覆盖）
  内含 `plugins/ plugin-data/ plugins.json plugin-settings.json settings.json library.json playlists.json library-index.json qqjt-boot.log`
- 首次启动若检测到 `~/.hulu-music-desktop`（旧加装版目录），会把插件和设置复制过来
- 插件规范同 mygo-music：`index.js` 里 export `search/home/browse/album/playlist/stream/lyric`
- 主面板布局（desk）侧栏：首页 / 搜索 / 喜欢 / 待播清单 / 歌曲 / 歌词 + 我的歌单 / 按专辑；
  顶部品牌位是音源下拉选择器
- 窗口左右边缘各 8 px 热区可拖动改宽（900 ~ 2600 px），后端方法 `ResizeEdge(w, dir)`

## 遗留接口（legacy）

下面这些还编译、还能调，但**不再维护**，新界面不要接：

| 接口 | 位置 | 说明 |
| --- | --- | --- |
| `App.Search` | `app.go` | 内置 ne/qq 搜索，只有显式传 `sources` 才走；界面搜索已全部走插件 |
| `App.Charts` / `App.ChartTracks` | `app.go` | QQ 榜单，仅老收藏/调试用 |
| `searchQQ` / `qqChartTracks` | `qq.go` | 上面两个的底层实现 |

源码里统一标了 `[legacy]` 注释，改之前先 grep 这个tag。

## 已知情况

- 歌单存在 `playlists.json`（后端权威副本，写前留 `.bak`），localStorage 只做首屏缓存；
  老版本首次启动会自动把 localStorage 里的歌单迁过去
- 完整版 ffmpeg 可在「设置 → 转码」一键下载（约 100 MB，落到数据目录 `bin/`）：
  默认源 gyan.dev essentials，被挡时自动退到 GitHub BtbN；可用 `HULU_FFMPEG_URL` 固定镜像
- 本地 http 服务（`/a` 取流、`/t` 转码）带进程内随机 token：地址由 Go 拼接，
  前端无感知；手工 curl 需要带 `t=`，否则 403
- 转码失败原因按曲目（`u` 参数）分开存，连切歌时不会串到别的歌上
- 依赖 WebView2（Windows 一般自带），Linux 需 WebKitGTK 才能跑窗口
- 前端产物里中文会被 esbuild 转成大写 `\uXXXX` 转义，搜中文字面可能搜不到，要搜转义形式
- 本地曲库索引：扫描结果落 `library-index.json`，启动时 `LocalLibrary(false)` 直接读缓存。
  目录签名是「根目录 + 深度 ≤3 的子目录」的 mtime 与条目数取 sha1（`d2:` 前缀），
  所以往「歌手/专辑」目录里放新歌下次开机就能命中失效、自动重扫；目录数超过 3000 的
  大库降级为只看根目录（`d1:` 前缀），不拿开机速度换准确性。更深的第 4 层以下仍
  需要手动重扫（`force=true`）
- 插件搜索压到 3 路并发、单插件 12 秒超时；beta68 起带取消：换关键词再搜会 abort
  上一次，正在等的那几路立刻让出并发槽、没派发的插件不再打上游。取消只在前端生效，
  Go 里那次插件调用没法中断，但它的结果会被丢弃、不会再写回列表
- 启动计时进启动日志：前端在 mount / settings / library / local 四个点把
  `performance.now()` 通过本地服务 `/timing`（同源 fetch，204 只写日志）打进
  `qqjt-boot.log`，首屏慢能直接定位到段；不走后端方法桥接，避免新方法在桥接层静默失败
- 设置页「空封面用内置黑胶」开关（`poolCovers`，默认开）：localStorage 记一份快读副本，
  settings.json 记真源，关掉后不再兜底（重启/重开页面生效）
- 封面兜底统一在 `call()` 这一层做（`player/coverPool.ts` 的 `fillCoversDeep`）：
  后端返回的整棵对象树里 `cover` 为空就补一张池内封面，所以在 `App.tsx` 里不再需要
  每个界面都手动 map 一遍，新增页面也不会再漏成灰框；`settings.json` 的 `version`
  写回时归一到 `appVersion`
- 启动页默认是「本地音乐」（`DefaultTab` 默认值改 local，`Settings` 页选项文案也叫本地音乐）：
  老用户 settings.json 里存着旧默认 `search` 的，靠 `startTabMigrated` 迁一次；
  用户按过「保存」后（`saveSettings` 置 true）就不再覆盖他的选择。首屏 tab 初值也改成
  local，开机不会先闪别的页再跳过来
- 窗口状态按显示器分开记（`window.json` 里 `displays` 的 key = 标签+分辨率+缩放）：
  笔记本外接屏各记一套，启动时取「鼠标所在那块屏」的记录，坐标完全在屏外（拔了外接线）
  就夹回屏内居中，不会再开着看不见；旧格式的平铺 `x/y/w/h` 会被当成 `last` 读进来
- 迷你卡用 `SetContentSize(348×124)` 而不是 `SetSize`：外框和内容区在高 DPI 下差几像素，
  用 SetSize 会把卡片右边下边切掉；拖动位移按 DIP 走，不再乘 devicePixelRatio
- `App.tsx` 的播放链路已拆出「直连 → 原地重试 → 转码兜底」到 `player/playChain.ts`
  （有单测覆盖 7 种失败分支）；读 5 个状态、写 8 个状态的部分仍然留在 play() 里
- 置顶📌 / 桌面歌词♬ 收在右上角窗口按钮那一排（最小化左边）：这两个按钮原先把
  `n="pin"`、`n="monitor"` 传给图标组件，但映射表里两个键都不存在，`Fi` 直接返回 null，
  界面上就是两个能点却空着的圆角框；本轮补了 `pin` 图标并把 `monitor` 别名到 `music`
- 迷你模式下顶栏拖动条与窗口按钮整排隐藏（卡片只有 348×124，五个按钮会糊在封面上）
- 本仓库未推送到远程，只有本地提交</content>
