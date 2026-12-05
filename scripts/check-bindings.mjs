#!/usr/bin/env node
/* 绑定完整性检查（CI 用）。

   前端所有桥接调用都写成 call('方法名', ...) / callResult<...>('方法名', ...)，
   这些名字必须在 standalone/qianqian/*.go 里有 func (x API) 方法名(...) 对应。
   少一个就是运行时 undefined is not a function —— 而 Go 侧编译完全通过，
   只有真机点到那个按钮才会炸。历史上有过 ToggleMax、StopRecording 这类漏绑。

   反向（API 有、前端没调）不报错，只打印出来供确认（可能是预留或废弃）。
*/

import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const feDir = path.join(root, 'frontend', 'src')
const goDir = path.join(root, 'standalone', 'qianqian')

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(p, out)
    else if (/\.(ts|tsx)$/.test(ent.name)) out.push(p)
  }
  return out
}

// 抓调用点：call / callResult，可带一个泛型参数（call<Record<string, any>>）
const callRe = /(?:call|callResult)\s*<?[^(]*?\(\s*(['"`])([A-Za-z_][A-Za-z0-9_]*)\1/g

const calls = new Map() // 方法名 -> [文件:行]
for (const file of walk(feDir)) {
  const src = fs.readFileSync(file, 'utf8')
  const lines = src.split('\n')
  for (const m of src.matchAll(callRe)) {
    const name = m[2]
    const line = src.slice(0, m.index).split('\n').length
    if (!calls.has(name)) calls.set(name, [])
    calls.get(name).push(`${path.relative(root, file)}:${line}`)
  }
}

// 抓后端注册点：func (x API) Name(...)
const api = new Set()
const apiRe = /func\s*\(\s*x\s+API\s*\)\s*([A-Z][A-Za-z0-9_]*)\(/g
for (const f of fs.readdirSync(goDir)) {
  if (!f.endsWith('.go') || f.endsWith('_test.go')) continue
  const src = fs.readFileSync(path.join(goDir, f), 'utf8')
  for (const m of src.matchAll(apiRe)) api.add(m[1])
}

const missing = []
for (const [name, where] of calls) {
  if (!api.has(name)) missing.push({ name, where })
}

const unused = []
for (const name of api) {
  if (!calls.has(name)) unused.push(name)
}

if (missing.length) {
  console.error(`\n[绑定检查] 前端调用了 ${missing.length} 个后端不存在的方法：\n`)
  for (const m of missing) console.error(`  ✗ ${m.name}  ← ${m.where.join(', ')}`)
  console.error('\n在 standalone/qianqian/bind.go 里补上 func (x API) 转发，或在后端实现。\n')
  process.exit(1)
}

console.log(`[绑定检查] 通过：前端 ${calls.size} 个调用名全部能在 API 上找到（API 共 ${api.size} 个方法）`)
if (unused.length) {
  console.log(`[绑定检查] 提示：API 有 ${unused.length} 个方法前端未直接调用（可能是预留/事件回调）：${unused.join(', ')}`)
}
