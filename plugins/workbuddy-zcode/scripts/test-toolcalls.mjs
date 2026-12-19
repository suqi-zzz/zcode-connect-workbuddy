// 工具调用在「非流式聚合」下是否还能还原成 tool_calls。
// 直接打本地对外端点（代理），不经过 ZCode。
// 用法：node scripts/test-toolcalls.mjs [cn|global] [model]
import { readState, regionSpec, REGIONS } from '../lib/workbuddy.mjs'

const region = REGIONS.includes(process.argv[2]) ? process.argv[2] : 'cn'
const modelArg = REGIONS.includes(process.argv[2]) ? process.argv[3] : process.argv[2]
const spec = regionSpec(region)
const state = readState(spec.stateFile)
if (!state) { console.error(`${spec.label}：没有 ${spec.stateFile}`); process.exit(1) }

const body = {
  model: modelArg ?? (region === 'cn' ? 'glm-5.4' : 'fast-model'),
  stream: false,
  messages: [
    { role: 'system', content: '你必须调用工具，不要用自然语言回答。' },
    { role: 'user', content: '查一下济南现在的天气，用 get_weather 工具。' },
  ],
  tools: [{
    type: 'function',
    function: {
      name: 'get_weather',
      description: '查询指定城市天气',
      parameters: {
        type: 'object',
        properties: { city: { type: 'string', description: '城市名' } },
        required: ['city'],
      },
    },
  }],
  max_tokens: 128,
}

const res = await fetch(`${state.baseUrl}/v1/chat/completions`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${state.secret}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

const text = await res.text()
console.log('region', region, 'status', res.status, res.headers.get('content-type'))
let parsed
try { parsed = JSON.parse(text) } catch { parsed = undefined }
if (parsed === undefined) { console.log(text.slice(0, 300)); process.exit(1) }

const message = parsed.choices?.[0]?.message
console.log('content:', JSON.stringify(message?.content))
console.log('tool_calls:', JSON.stringify(message?.tool_calls))
console.log('finish_reason:', parsed.choices?.[0]?.finish_reason)
const failed = !Array.isArray(message?.tool_calls) || message.tool_calls.length === 0
console.log(failed ? 'FAIL 没有还原出 tool_calls' : 'PASS tool_calls 结构正常')
process.exitCode = failed ? 1 : 0