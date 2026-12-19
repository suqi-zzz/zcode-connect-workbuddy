// 列出 web-status.ts 中出现的路由路径与状态动作名，用于设计 ZCode 侧面板/工具面。
import { readFileSync } from 'node:fs'
const file = process.argv[2]
const t = readFileSync(file, 'utf8')
const re = /['"`](\/[a-z][a-z0-9/_-]{2,80})['"`]/g
const paths = new Set()
for (const m of t.matchAll(re)) paths.add(m[1])
console.log('=== quoted /paths ===')
console.log([...paths].sort().join('\n'))

console.log('=== path consts ===')
for (const m of t.matchAll(/export const (WORKBUDDY_[A-Z0-9_]*PATH[A-Z0-9_]*)\s*=\s*['"`]([^'"`]+)['"`]/g)) {
  console.log(m[1], '=', m[2])
}

console.log('=== query/body action names ===')
const acts = new Set()
for (const m of t.matchAll(/action\s*===?\s*['"]([a-zA-Z_-]+)['"]/g)) acts.add(m[1])
for (const m of t.matchAll(/case ['"]([a-zA-Z_-]+)['"]/g)) acts.add('case:' + m[1])
console.log([...acts].sort().join('\n'))
