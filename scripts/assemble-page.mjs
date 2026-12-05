#!/usr/bin/env node
/* 拼 page.html（替代以前那段一次性 python 片段）。

   page.html = dist 的 HTML 头 + 桥接 shim + dist 的 body。
   shim 现在有独立源文件 standalone/qianqian/shim.html，不再「从旧 page.html
   里抠第一个 <script>」——以前只要有人先重跑一次覆盖了 page.html，shim 就
   丢了，页面里 window.go 为空，整页点不动。

   用法：node scripts/assemble-page.mjs
   前置：cd frontend && npx vite build
*/

import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const distPath = path.join(root, 'frontend', 'dist', 'index.html')
const shimPath = path.join(root, 'standalone', 'qianqian', 'shim.html')
const pagePath = path.join(root, 'standalone', 'qianqian', 'page.html')
const settingsPath = path.join(root, 'standalone', 'qianqian', 'settings.go')

for (const p of [distPath, shimPath, settingsPath]) {
  if (!fs.existsSync(p)) {
    console.error(`[assemble] 缺文件：${p}\n          先跑 cd frontend && npx vite build，再跑本脚本`)
    process.exit(1)
  }
}

const dist = fs.readFileSync(distPath, 'utf8')
const shim = fs.readFileSync(shimPath, 'utf8').trim()

// 版本号的唯一来源是 settings.go 的 appVersion。页面里的开机自检串用
// __BUILD_TAG__ 占位，在这里注入 —— 以前 frontend/index.html 里写死了
// beta61 / beta16，boot 日志里报的版本号跟实际 exe 对不上，排查时白绕一圈。
const verMatch = fs.readFileSync(settingsPath, 'utf8').match(/const appVersion\s*=\s*"([^"]+)"/)
if (!verMatch) {
  console.error('[assemble] settings.go 里找不到 appVersion，版本号没有唯一来源')
  process.exit(1)
}
const version = verMatch[1]

if (!/^<!DOCTYPE html>/i.test(dist)) {
  console.error('[assemble] dist/index.html 不是以 <!DOCTYPE html> 开头，产物不对')
  process.exit(1)
}
if (!shim.includes('window.go')) {
  console.error('[assemble] shim.html 里没有 window.go，桥接代理丢了')
  process.exit(1)
}

// 插在 doctype 之后、<html> 之前：shim 只做 window 上的挂载与 localStorage 兜底，
// 不碰 DOM，越早执行越好。与之前手工拼的结果保持同一位置。
const i = dist.indexOf('>') + 1
const page = (dist.slice(0, i) + '\n' + shim + '\n' + dist.slice(i)).split('__BUILD_TAG__').join(version)

// 产物校验：桥接在、没有外链 assets（页面只由本地服务提供，指不到 assets）
if (!page.includes('window.go.main.App')) {
  console.error('[assemble] 产物里没有 window.go.main.App')
  process.exit(1)
}
if (page.includes('__BUILD_TAG__')) {
  console.error('[assemble] 还有没被替换的 __BUILD_TAG__ 占位符')
  process.exit(1)
}
// 版本串：出现就必须等于 appVersion，别的版本号一律当回归
const seen = new Set((page.match(/3\.0\.50-beta[0-9a-z]+/g) || []))
for (const v of seen) {
  if (v !== version) {
    console.error(`[assemble] 页面里写死了别的版本号：${v}（应为 ${version}）`)
    process.exit(1)
  }
}
if (/(?:src|href)=["'][^"']*assets\/[^"']+["']/.test(page)) {
  console.error('[assemble] 产物还引用 dist/assets，说明前端没内联成功')
  process.exit(1)
}
if (!page.includes(`构建 ${version}`)) {
  console.error('[assemble] 开机自检串里没有注入构建号，index.html 的 __BUILD_TAG__ 占位丢了')
  process.exit(1)
}
if (page.length < 200 * 1024) {
  console.error(`[assemble] 产物只有 ${page.length} 字节，前端可能没构建`)
  process.exit(1)
}

fs.writeFileSync(pagePath, page)
console.log(`[assemble] page.html 已更新：${page.length} 字节（dist ${dist.length} + shim ${shim.length}，构建号 ${version}）`)
