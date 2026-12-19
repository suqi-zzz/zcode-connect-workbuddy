import { readFileSync } from 'node:fs'

// 用法：node scripts\enums.mjs <file> <regexWithOneGroup> [max]
const [, , file, pattern, maxArg] = process.argv
const text = readFileSync(file, 'utf8')
const re = new RegExp(pattern, 'g')
const counts = new Map()
let m
while ((m = re.exec(text)) !== null) {
  const key = m[1] ?? m[0]
  counts.set(key, (counts.get(key) ?? 0) + 1)
}
const rows = [...counts].sort((a, b) => b[1] - a[1]).slice(0, Number(maxArg ?? 120))
for (const [k, v] of rows) console.log(`${String(v).padStart(4)}  ${k}`)
