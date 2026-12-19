// 干净的 app.asar 读取器：asar.mjs ls|cat|find|grep <...>
import { openSync, readSync, closeSync } from 'node:fs'

const ASAR = 'D:/Program Files/ZCode/resources/app.asar'
const fd = openSync(ASAR, 'r')
const b = Buffer.alloc(16)
readSync(fd, b, 0, 16, 0)
const headerSize = b.readUInt32LE(12)
const hb = Buffer.alloc(headerSize)
readSync(fd, hb, 0, headerSize, 16)
const header = JSON.parse(hb.toString('utf8').replace(/\0+$/, ''))
const dataOffset = 8 + b.readUInt32LE(4)

function lookup(path) {
  let node = header
  for (const part of path.split('/')) { node = node?.files?.[part]; if (!node) return undefined }
  return node
}
function readFile(path) {
  const node = lookup(path)
  if (!node || node.files || node.unpacked) return undefined
  const buf = Buffer.alloc(Number(node.size))
  readSync(fd, buf, 0, buf.length, dataOffset + Number(node.offset))
  return buf
}
function walkAll(cb, prefix = '') {
  const start = prefix ? lookup(prefix) : header
  if (!start) return
  const rec = (node, p) => {
    for (const [k, v] of Object.entries(node.files || {})) {
      if (v.files) rec(v, p + k + '/')
      else cb(p + k, v)
    }
  }
  rec(start, prefix ? prefix.replace(/\/$/, '') + '/' : '')
}

const mode = process.argv[2]
if (mode === 'ls') {
  const node = lookup(process.argv[3])
  if (!node) { console.log('NOT FOUND'); process.exit(1) }
  for (const [k, v] of Object.entries(node.files || {})) console.log(v.files ? 'DIR  ' + k : String(v.size).padStart(10) + ' ' + k)
} else if (mode === 'cat') {
  const buf = readFile(process.argv[3])
  if (!buf) { console.log('NOT FOUND', process.argv[3]); process.exit(1) }
  process.stdout.write(buf)
} else if (mode === 'find') {
  const re = new RegExp(process.argv[3])
  const prefix = process.argv[4] ?? ''
  const maxFiles = Number(process.argv[5] ?? 20)
  let n = 0
  walkAll((p, v) => {
    if (n >= maxFiles) return
    if (!/\.(js|cjs|mjs|html|json)$/.test(p)) return
    const buf = readFile(p); if (!buf) return
    const text = buf.toString('utf8')
    const m = text.match(new RegExp(re.source, 'g'))
    if (m) { n++; console.log(String(text.length).padStart(9), String(m.length).padStart(4), p) }
  }, prefix)
} else if (mode === 'grep') {
  const re = new RegExp(process.argv[3], 'g')
  const path = process.argv[4]
  const max = Number(process.argv[5] ?? 10)
  const ctx = Number(process.argv[6] ?? 220)
  const s = readFile(path)?.toString('utf8') ?? ''
  let m, n = 0
  while ((m = re.exec(s)) && n < max) {
    n++
    console.log(`### ${path} @${m.index}\n${s.slice(Math.max(0, m.index - ctx), m.index + ctx).replace(/\n/g, ' ')}\n`)
    if (m[0].length === 0) re.lastIndex++
  }
}
closeSync(fd)
