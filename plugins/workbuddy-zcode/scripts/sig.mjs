import { readFileSync } from 'node:fs'
const [file, ...names] = process.argv.slice(2)
const t = readFileSync(file, 'utf8')
for (const k of names) {
  const re = new RegExp('(^|\\n)[ \\t]*(?:async\\s+)?' + k + '\\s*\\(', 'g')
  let m
  let shown = 0
  while ((m = re.exec(t))) {
    shown += 1
    if (shown > 2) break
    console.log('## ' + k + ' @' + m.index)
    console.log(t.slice(m.index, m.index + 520).replace(/\r/g, ''))
  }
}
