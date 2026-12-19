// 扫描 engine/*.js 的 import 来源，找出不依赖外部/DSH 专有模块的模块。
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'engine')
const files = readdirSync(root).filter(f => f.endsWith('.js'))
const re = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g
const rows = []
for (const f of files) {
  const s = readFileSync(join(root, f), 'utf8')
  const ext = new Set()
  let m
  while ((m = re.exec(s))) {
    const spec = m[1] ?? m[2]
    if (!spec) continue
    if (spec.startsWith('.')) ext.add('.' + spec.replace(/^.*\./, ''))
    else ext.add(spec.replace(/^node:/, 'node:'))
  }
  // 列出非相对、非 node: 的第三方包
  const third = [...ext].filter(x => !x.startsWith('.') && !x.startsWith('node:'))
  rows.push({ f, third })
}
for (const r of rows) {
  if (r.third.length === 0) console.log(`OK    ${r.f}`)
  else console.log(`EXT   ${r.f}  <- ${r.third.join(', ')}`)
}
