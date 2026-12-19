import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const d = process.argv[2]
const files = readdirSync(d).filter(f => f.endsWith('.js'))
const pats = [
  /ctx\.(?:settings|tools|llm|webServer|slots)\b/,
  /@deepseek-ai\//,
  /@earendil-works\//,
  /resolveDshHome\(/,
  /process\.env\.DSH_/,
  /from '\.\/.*\.ts'/,
]
for (const f of files) {
  const t = readFileSync(join(d, f), 'utf8')
  for (const p of pats) {
    const m = t.match(p)
    if (m) {
      const i = m.index
      console.log(f.padEnd(30), String(m[0]).padEnd(24), '@' + i, JSON.stringify(t.slice(Math.max(0, i - 50), i + 90).replace(/\s+/g, ' ')).slice(0, 175))
    }
  }
}
