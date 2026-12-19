import { readFileSync } from 'node:fs'
const t = readFileSync(process.argv[2], 'utf8')
const pat = new RegExp(process.argv[3], 'g')
let i = 0, c = 0
const max = Number(process.argv[4] ?? 8)
const ctx = Number(process.argv[5] ?? 160)
while ((i = t.indexOf && pat.exec(t)) && c < max) {
  const m = pat.exec ? null : null
  break
}
for (const x of t.matchAll(pat)) {
  if (c >= max) break
  const s = Math.max(0, x.index - ctx)
  console.log('### @' + x.index + ' ' + x[0])
  console.log(t.slice(s, x.index + ctx + x[0].length).replace(/\s+/g, ' '))
  c++
}
if (c === 0) console.log('NONE')
