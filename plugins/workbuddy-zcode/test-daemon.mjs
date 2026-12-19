/**
 * 守护进程端到端验证：起 shim → 探 /healthz → 拉 /models → 真发一次对话。
 * 只读验证，不改任何配置。
 */
import { createLogger, createEngine, ensureShimDaemon, readState, probeHealth, regionSpec, REGIONS } from './lib/workbuddy.mjs'

const region = REGIONS.includes(process.argv[2]) ? process.argv[2] : 'cn'
const spec = regionSpec(region)
const log = createLogger((level, msg) => console.log(`[${level}] ${msg}`))

console.log(`=== 1. 起守护进程（${spec.label}） ===`)
const daemon = await ensureShimDaemon({ logger: log, region })
console.log('daemon =', JSON.stringify({ ...daemon, secret: daemon?.secret ? `${daemon.secret.slice(0, 6)}…` : undefined }))
if (!daemon) { console.log('守护进程没起来，终止'); process.exit(1) }

console.log('\n=== 2. /healthz（带 Bearer） ===')
console.log('health =', await probeHealth(daemon.port, daemon.secret))
const noAuth = await fetch(`http://127.0.0.1:${daemon.port}/healthz`)
console.log('无 Bearer 状态码 =', noAuth.status, '(应为 401)')

console.log('\n=== 3. GET /models（ZCode 的 /v1-less 别名） ===')
const modelsRes = await fetch(`http://127.0.0.1:${daemon.port}/models`, {
  headers: { Authorization: `Bearer ${daemon.secret}` },
})
console.log('status =', modelsRes.status)
const modelsBody = await modelsRes.json()
console.log('条数 =', modelsBody.data?.length)
console.log('前 5 =', modelsBody.data?.slice(0, 5).map(m => m.id).join(', '))

console.log('\n=== 4. 真发一次对话（openai-chat-completions 流式） ===')
const picked = modelsBody.data?.find(m => m.id === 'hy4flash')?.id ?? modelsBody.data?.[0]?.id
console.log('用模型 =', picked)
const chatRes = await fetch(`http://127.0.0.1:${daemon.port}/v1/chat/completions`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${daemon.secret}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    model: picked,
    stream: true,
    messages: [{ role: 'user', content: '只回复两个字：收到' }],
  }),
})
console.log('status =', chatRes.status, chatRes.headers.get('content-type'))
if (chatRes.status !== 200) {
  console.log('body =', (await chatRes.text()).slice(0, 800))
} else {
  const raw = await chatRes.text()
  const chunks = raw.split('\n').filter(line => line.startsWith('data:'))
  let text = ''
  let sawDone = false
  for (const line of chunks) {
    const payload = line.slice(5).trim()
    if (payload === '[DONE]') { sawDone = true; continue }
    try {
      const json = JSON.parse(payload)
      const delta = json.choices?.[0]?.delta?.content
      if (typeof delta === 'string') text += delta
    } catch { /* 非 JSON 片段忽略 */ }
  }
  console.log('SSE 片段数 =', chunks.length, '收到 [DONE] =', sawDone)
  console.log('回复正文 =', JSON.stringify(text))
}

console.log('\n=== 5. 状态文件 ===')
console.log(JSON.stringify({ ...readState(spec.stateFile), secret: '***' }, null, 2))
