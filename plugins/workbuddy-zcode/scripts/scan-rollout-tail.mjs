// 只读提取 ZCode rollout 里的会话消息摘要：看最后几轮助手计划与 todo，确认原会话停在哪一步。
import { readFileSync, writeFileSync } from 'node:fs'
const file = process.argv[2]
const outFile = process.argv[3]
const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
console.log('lines', lines.length)
const out = []
for (const [i, line] of lines.entries()) {
  let row
  try { row = JSON.parse(line) } catch { continue }
  const req = row.request?.body
  if (!req) continue
  const input = Array.isArray(req.input) ? req.input : []
  const msgs = input.filter(m => m.role === 'user' || m.role === 'assistant' || m.role === 'tool' || m.role === 'function')
  out.push({ i, requestId: row.requestId, model: row.model?.modelId, completedAt: row.completedAt, nInput: input.length, last: msgs.slice(-1).map(m => shrink(m)) })
}
function textOf(m) {
  const c = m.content
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map(p => typeof p === 'string' ? p : (p?.text ?? p?.content ?? JSON.stringify(p).slice(0, 400))).join('\n')
  if (c && typeof c === 'object') return JSON.stringify(c).slice(0, 600)
  return JSON.stringify(m).slice(0, 600)
}
function shrink(m) {
  const t = textOf(m)
  return `${m.role}: ${t.length > 600 ? t.slice(0, 600) + ' …' : t}`
}
const lastIdx = out.map(o => o.requestId)
const uniq = []
for (const o of out) if (!uniq.some(u => u.requestId === o.requestId)) uniq.push(o)
console.log('unique requests', uniq.length)
writeFileSync(outFile, JSON.stringify(uniq.slice(-12), null, 1), 'utf8')
console.log(uniq.slice(-6).map(o => `#${o.i} ${o.completedAt} ${o.model} msgs=${o.nInput}\n  ${o.last.join('')}`).join('\n'))
