// 只读提取 rollout 里最后一次 TodoWrite 的完整 todo 列表（status/content）与之后所有的 assistant 文本消息。
import { readFileSync } from 'node:fs'
const file = process.argv[2]
const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
const rows = lines.map(l => { try { return JSON.parse(l) } catch { return null } }).filter(r => r?.request?.body)
const input = rows[rows.length - 1].request.body.input
let lastTodo = null
for (const m of input) {
  const raw = JSON.stringify(m)
  if (m.type === 'function_call' && m.name === 'TodoWrite') {
    try { const a = JSON.parse(m.arguments); lastTodo = a.todos } catch {
      // 半截 JSON：用正则抓
      const parts = [...m.arguments.matchAll(/\{"content":"((?:[^"\\]|\\.)*)","status":"(\w+)"/g)].map(x => ({ content: x[1], status: x[2] }))
      if (parts.length) lastTodo = parts
    }
  }
}
console.log('== last TodoWrite ==')
if (lastTodo) for (const t of lastTodo) console.log(`[${t.status}] ${t.content}${t.priority ? ' (' + t.priority + ')' : ''}`)
else console.log('none found in last request')

console.log('\n== assistant text messages (later ones, first 1600 chars each) ==')
const texts = []
for (const [i, m] of input.entries()) {
  if (m.role === 'assistant' && typeof m.content === 'string' && m.content.trim()) texts.push({ i, t: m.content })
}
console.log('count', texts.length)
for (const x of texts.slice(-4)) console.log(`--- #${x.i} ---\n${x.t.slice(0, 1600)}`)
