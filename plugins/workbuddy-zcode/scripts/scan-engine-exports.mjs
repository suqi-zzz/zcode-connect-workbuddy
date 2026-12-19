// 提取 engine/*.js 的导出名单（export function/const/class/async function），并简单打印签名首行。
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'engine')
const only = process.argv.slice(2)
const files = readdirSync(root).filter(f => f.endsWith('.js') && (only.length === 0 || only.some(o => f.includes(o))))
for (const f of files) {
  const s = readFileSync(join(root, f), 'utf8')
  const lines = s.split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const m = /^export\s+(?:async\s+)?(function|const|let|class|var)\s+([A-Za-z_$][\w$]*)/.exec(line)
    if (m) {
      let sig = line.trim()
      let j = i
      while (!/[{(=]\s*$/.test(sig) && !sig.endsWith(';') && j - i < 12 && j + 1 < lines.length) { j++; sig += ' ' + lines[j].trim() }
      out.push('  ' + sig.slice(0, 220))
    }
    if (/^export\s*\{/.test(line)) {
      let j = i, block = line
      while (!block.includes('}') && j + 1 < lines.length) { j++; block += ' ' + lines[j].trim() }
      out.push('  ' + block.slice(0, 400))
    }
  }
  if (out.length) console.log(`\n### ${f}\n${out.join('\n')}`)
}
