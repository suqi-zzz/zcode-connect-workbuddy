import { readFileSync } from 'node:fs'

const file = process.argv[2]
const names = process.argv.slice(3)
const L = readFileSync(file, 'utf8').split('\n')
const headLines = Number(process.env.PEEK_HEAD ?? 12)
const tailLines = Number(process.env.PEEK_TAIL ?? 8)

for (const name of names) {
  const i = L.findIndex(l => l.startsWith(`    async ${name}(`) || l.startsWith(`    ${name}(`))
  if (i < 0) { console.log('!! not found', name); continue }
  let j = i
  while (j < L.length && !/^    \}$/.test(L[j])) j++
  const body = L.slice(i, j + 1)
  console.log(`=== ${name} (${body.length} lines) L${i + 1}`)
  console.log(body.slice(0, headLines).join('\n').slice(0, 1400))
  if (body.length > headLines + tailLines) {
    console.log('   ...')
    console.log(body.slice(-tailLines).join('\n').slice(0, 900))
  }
}
