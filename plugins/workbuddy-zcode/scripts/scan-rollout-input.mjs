// 读取 rollout 最后一次请求，输出末尾 40 条消息的摘要与全部 todo 状态文本，确认原会话停在哪一步。
import { readFileSync, writeFileSync } from 'node:fs'
const file = process.argv[2]
const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
const rows = lines.map(l => { try { return JSON.parse(l) } catch { return null } }).filter(r => r?.request?.body)
const last = rows[rows.length - 1]
const input = last.request.body.input
console.log('last completedAt', last.completedAt, 'model', last.model?.modelId, 'input', input.length)
const dump = []
const brief = (m, n = 700) => {
  const c = m.content
  let t = ''
  if (typeof c === 'string') t = c
  else if (Array.isArray(c)) t = c.map(p => typeof p === 'string' ? p : (p?.text ?? (p?.type ? `[${p.type}:${JSON.stringify(p).slice(0, 300)}]` : JSON.stringify(p).slice(0, 300)))).join('\n')
  else t = JSON.stringify(c ?? m).slice(0, n)
  return t
}
for (const [i, m] of input.entries()) {
  const t = brief(m)
  dump.push(`#${i} ${m.role}${m.name ? '(' + m.name + ')' : ''}${m.tool_call_id ? ' tc=' + m.tool_call_id : ''} len=${t.length} :: ${t.replace(/\s+/g, ' ').slice(0, 260)}`)
  if (m.tool_calls) for (const tc of m.tool_calls) dump.push(`   -> call ${tc.function?.name} ${String(tc.function?.arguments ?? '').slice(0, 300)}`)
}
writeFileSync(process.argv[3], dump.join('\n'), 'utf8')
console.log('written', dump.length, 'lines')
console.log(dump.slice(-70).join('\n'))
