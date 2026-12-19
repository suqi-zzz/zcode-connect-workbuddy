import { readFileSync } from 'node:fs'

// 用法：node scripts\lines.mjs <file> <regex> [ctx] [max]
const [, , file, pattern, ctxArg, maxArg] = process.argv
const text = readFileSync(file, 'utf8')
const lines = text.split(/\r?\n/)
const re = new RegExp(pattern)
const ctx = Number(ctxArg ?? 0)
const max = Number(maxArg ?? 40)
let shown = 0
for (let i = 0; i < lines.length && shown < max; i++) {
  if (!re.test(lines[i])) continue
  shown++
  const from = Math.max(0, i - ctx)
  const to = Math.min(lines.length - 1, i + ctx)
  console.log(`----- L${i + 1}`)
  for (let j = from; j <= to; j++) console.log(`${String(j + 1).padStart(4)}: ${lines[j].slice(0, 240)}`)
}
console.log(`(matches shown: ${shown}, total lines ${lines.length})`)
