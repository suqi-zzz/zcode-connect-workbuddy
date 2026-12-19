// 只读扫描：列出 engine/*.js 的导出名，判断哪些原插件能力可以直接复用。
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2]
const only = process.argv.slice(3)
for (const name of readdirSync(dir).filter(f => f.endsWith('.js'))) {
  if (only.length && !only.some(o => name.includes(o))) continue
  const s = readFileSync(join(dir, name), 'utf8')
  const exports = new Set()
  for (const m of s.matchAll(/^export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z0-9_$]+)/gm)) exports.add(m[1])
  for (const m of s.matchAll(/^export\s*\{([^}]+)\}/gm)) {
    for (const part of m[1].split(',')) {
      const t = part.trim().split(/\s+as\s+/)
      if (t.length) exports.add(t[t.length - 1].trim())
    }
  }
  console.log(`\n## ${name} (${s.length}B, ${s.split('\n').length} 行)\n  ` + [...exports].join(', '))
}
