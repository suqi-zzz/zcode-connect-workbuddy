// 列出 asar 内所有含指定关键字的文件（路径 + 命中次数），只读。独立实现，不复用 asar-grep（它模块加载时会 close fd）。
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

const re = new RegExp(process.argv[2])
const prefix = process.argv[3] ?? ''
const maxFiles = Number(process.argv[4] ?? 20)
let n = 0
const walk = (node, p) => {
  if (n >= maxFiles) return
  for (const [k, v] of Object.entries(node.files || {})) {
    if (n >= maxFiles) return
    if (v.files) { walk(v, p + k + '/'); continue }
    if (!/\.(js|cjs|mjs|html|json)$/.test(k)) continue
    if (v.unpacked) continue
    const buf = readFile(p + k)
    if (!buf) continue
    const text = buf.toString('utf8')
    const m = text.match(new RegExp(re.source, 'g'))
    if (m) { n++; console.log(String(text.length).padStart(9), String(m.length).padStart(4), p + k) }
  }
}
walk(prefix ? lookup(prefix) : header, prefix ? prefix.replace(/\/$/, '') + '/' : '')
closeSync(fd)
