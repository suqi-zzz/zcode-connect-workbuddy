// 从 rollout 第一次请求里提取系统提示之后的用户诉求、末尾 todo 列表与最后一条 assistant 文本输出。
import { readFileSync } from 'node:fs'
const file = process.argv[2]
const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
const rows = lines.map(l => { try { return JSON.parse(l) } catch { return null } }).filter(r => r?.request?.body)
const first = rows[0].request.body.input
console.log('== first input entries ==', first.length)
const text = v => typeof v === 'string' ? v : Array.isArray(v) ? v.map(text).join('\n') : v && typeof v === 'object' ? (v.text ?? v.output ?? JSON.stringify(v)) : String(v ?? '')
for (const [i, m] of first.entries()) {
  if (i < 25) {
    const t = text(m.content ?? m.output ?? '')
    console.log(`#${i} type=${m.type} role=${m.role} name=${m.name ?? ''} :: ${t.replace(/\s+/g, ' ').slice(0, 500)}`)
  }
}
// todo 相关内容（最后一次出现 TodoWrite 或 todo 清单）
const allText = first.map(m => JSON.stringify(m)).join('\n')
const todoMatches = [...allText.matchAll(/todo[s]?[^"\\]{0,40}["']?status[^}]{0,200}/gi)]
console.log('\n== todo-ish matches in first request ==', todoMatches.length)
for (const mm of todoMatches.slice(-5)) console.log(mm[0].slice(0, 300))
// 最后一次请求里最后一条 assistant 纯文本
const last = rows[rows.length - 1].request.body.input
const assistantTexts = last.filter(m => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim() !== '')
console.log('\n== last assistant text (tail request) ==', assistantTexts.length)
for (const m of assistantTexts.slice(-2)) console.log(m.content.slice(0, 2500))
