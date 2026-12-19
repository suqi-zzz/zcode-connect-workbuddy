// 从 ZCode app.asar 抽取指定路径的文件内容，或对 out/renderer 下的文件做正则扫描。
// 只读，不落盘（除非 --out）。
import { openSync, readSync, closeSync } from 'node:fs'

const ASAR = 'D:/Program Files/ZCode/resources/app.asar'
const fd = openSync(ASAR, 'r')
const b = Buffer.alloc(64)
readSync(fd, b, 0, 64, 0)
const headerSize = b.readUInt32LE(12)
const hb = Buffer.alloc(headerSize)
readSync(fd, hb, 0, headerSize, 16)
const header = JSON.parse(hb.toString('utf8').replace(/\0+$/, ''))
const dataOffset = 8 + b.readUInt32LE(4)

function lookup(path) {
  let node = header
  for (const part of path.split('/')) {
    node = node.files?.[part]
    if (!node) return undefined
  }
  return node
}
function readFile(path) {
  const node = lookup(path)
  if (!node || node.files) return undefined
  const buf = Buffer.alloc(Number(node.size))
  readSync(fd, buf, 0, buf.length, dataOffset + Number(node.offset))
  return buf
}

export { lookup, readFile, header }

const mode = process.argv[2]
if (mode === 'cat') {
  const buf = readFile(process.argv[3])
  if (!buf) { console.log('NOT FOUND', process.argv[3]); process.exit(1) }
  console.log(buf.toString('utf8'))
} else if (mode === 'ls') {
  const node = lookup(process.argv[3])
  if (!node) { console.log('NOT FOUND'); process.exit(1) }
  for (const [k, v] of Object.entries(node.files || {})) console.log(v.files ? 'DIR  ' + k : String(v.size).padStart(10) + ' ' + k)
} else if (mode === 'grep') {
  const re = new RegExp(process.argv[3])
  const prefix = process.argv[4] ?? 'out/renderer'
  const max = Number(process.argv[5] ?? 40)
  const ctx = Number(process.argv[6] ?? 160)
  let n = 0
  const walk = (node, p) => {
    for (const [k, v] of Object.entries(node.files || {})) {
      if (n >= max) return
      if (v.files) { walk(v, p + k + '/'); continue }
      if (!/\.(js|cjs|mjs|html|json)$/.test(k)) continue
      const text = readFile(p + k).toString('utf8')
      let i = text.search(re)
      while (i >= 0 && n < max) {
        n++
        console.log(`### ${p + k} @${i}\n${text.slice(Math.max(0, i - ctx), i + ctx).replace(/\n/g, ' ')}`)
        if (!re.global) break
        i = re.lastIndex < text.length ? text.slice(re.lastIndex).search(re) : -1
        if (i >= 0) i = re.lastIndex + i
      }
    }
  }
  walk(prefix ? lookup(prefix) : header, prefix ? prefix + '/' : '')
}
closeSync(fd)
