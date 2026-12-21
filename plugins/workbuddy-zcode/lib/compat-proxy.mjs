/**
 * 兼容代理：坐在 shim 前面，专治「stream:false 也回 SSE」。
 *
 * 引擎的 shim 只实现了一条路——不管请求要不要流，一律 `text/event-stream`。
 * 对 ZCode 的 openai-chat-completions provider，流式对话没问题；但任何走
 * 非流式的调用（标题生成、摘要、后台任务）拿到的是 SSE 文本，客户端按 JSON 解
 * 就是硬错。
 *
 * 这里只做两件事：`POST /v1/chat/completions` 且请求体 `stream !== true` 时，
 * 向后端要流，边收边聚合，最后吐一个标准的 `chat.completion` 对象；`stream === true`
 * 时去掉上游每帧携带的空 `tool_calls: []` 占位字段（否则 ZCode 会把每个推理增量当
 * 成一次工具调用，把思考链拆成一个个单字段）。其余请求（`/v1/models`、`/healthz`）
 * 原样透传，不做二次加工。
 *
 * 放在本进程里而不是再起一个进程：代理挂了就不该有 provider，一起生死好排查。
 */
import { createServer } from 'node:http'

/* ─────────────────────── SSE 聚合 ─────────────────────── */

function makeAccumulator() {
  return {
    id: undefined,
    created: undefined,
    model: undefined,
    content: '',
    reasoning: '',
    toolCalls: [],
    finishReason: null,
    usage: undefined,
  }
}

function mergeToolCall(state, delta) {
  const index = Number.isInteger(delta.index) ? delta.index : 0
  const slot = state.toolCalls[index] ?? { id: undefined, name: '', arguments: '' }
  if (typeof delta.id === 'string' && delta.id !== '') slot.id = delta.id
  const fn = delta.function
  if (fn !== undefined && fn !== null) {
    if (typeof fn.name === 'string') slot.name += fn.name
    if (typeof fn.arguments === 'string') slot.arguments += fn.arguments
  }
  state.toolCalls[index] = slot
}

function absorbChunk(state, chunk) {
  if (chunk === null || typeof chunk !== 'object') return
  if (typeof chunk.id === 'string') state.id = chunk.id
  if (typeof chunk.created === 'number') state.created = chunk.created
  if (typeof chunk.model === 'string') state.model = chunk.model
  if (chunk.usage !== undefined && chunk.usage !== null) state.usage = chunk.usage

  const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined
  if (choice === undefined) return
  const delta = choice.delta ?? {}
  if (typeof delta.content === 'string' && delta.content !== '') state.content += delta.content
  const reasoning = delta.reasoning_content ?? delta.reasoning
  if (typeof reasoning === 'string' && reasoning !== '') state.reasoning += reasoning
  if (Array.isArray(delta.tool_calls)) {
    for (const part of delta.tool_calls) mergeToolCall(state, part)
  }
  if (typeof choice.finish_reason === 'string' && choice.finish_reason !== '') {
    state.finishReason = choice.finish_reason
  }
}

function toCompletion(state, fallbackModel) {
  const message = { role: 'assistant', content: state.content }
  if (state.reasoning !== '') message.reasoning_content = state.reasoning
  const calls = state.toolCalls.filter(call => call !== undefined && call.name !== '')
  if (calls.length > 0) {
    message.tool_calls = calls.map((call, index) => ({
      id: call.id ?? `call_${index}`,
      type: 'function',
      function: { name: call.name, arguments: call.arguments === '' ? '{}' : call.arguments },
    }))
  }
  return {
    id: state.id ?? `chatcmpl-${Date.now()}`,
    object: 'chat.completion',
    created: state.created ?? Math.floor(Date.now() / 1000),
    model: state.model ?? fallbackModel ?? '',
    choices: [{
      index: 0,
      message,
      logprobs: null,
      finish_reason: state.finishReason ?? (calls.length > 0 ? 'tool_calls' : 'stop'),
    }],
    ...(state.usage === undefined ? {} : { usage: state.usage }),
  }
}

function aggregateSse(text, fallbackModel) {
  const state = makeAccumulator()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line.startsWith('data:')) continue
    const payload = line.slice(5).trim()
    if (payload === '' || payload === '[DONE]') continue
    try { absorbChunk(state, JSON.parse(payload)) } catch { /* 单帧坏掉不影响其余 */ }
  }
  return toCompletion(state, fallbackModel)
}

/* ─────────────────────── 流式帧规整 ─────────────────────── */

/*
 * 上游 WorkBuddy 的流式 delta 每帧都带全量占位字段：推理帧是
 * `{"content":"","reasoning_content":"…","tool_calls":[]}`，正文帧是
 * `{"content":"…","reasoning_content":"","tool_calls":[]}`。
 *
 * ZCode 的 openai-compatible 流解析器判断工具调用用的是 `delta.tool_calls != null`，
 * 空数组也算「有工具调用」，于是每来一帧推理就把 reasoning 块关掉、下一帧再开一个，
 * UI 里变成几十个「思考 持续了 1 秒」、每块只有一个字。这里在流式转发的路上把空的
 * `tool_calls` 删掉（其它字段 ZCode 按真值判断，空串无害），还原成标准增量帧。
 */
function stripEmptyPlaceholders(chunk) {
  const choices = chunk?.choices
  if (!Array.isArray(choices)) return false
  let changed = false
  for (const choice of choices) {
    const delta = choice?.delta
    if (delta === null || typeof delta !== 'object') continue
    if (Array.isArray(delta.tool_calls) && delta.tool_calls.length === 0) {
      delete delta.tool_calls
      changed = true
    }
  }
  return changed
}

/** 重写一行 SSE；不是可解析的 data 帧、或无需改动时原样返回。 */
function rewriteSseLine(line) {
  const hasCR = line.endsWith('\r')
  const body = hasCR ? line.slice(0, -1) : line
  if (!body.startsWith('data:')) return line
  const payload = body.slice(5).trim()
  if (payload === '' || payload === '[DONE]') return line
  let chunk
  try { chunk = JSON.parse(payload) } catch { return line }
  if (!stripEmptyPlaceholders(chunk)) return line
  return `data: ${JSON.stringify(chunk)}${hasCR ? '\r' : ''}`
}

/* ─────────────────────── HTTP ─────────────────────── */

function forwardHeaders(headers) {
  const out = {}
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue
    const lower = key.toLowerCase()
    // host 必须重算，content-length 由 fetch 按实际 body 重写。
    if (lower === 'host' || lower === 'content-length' || lower === 'connection') continue
    out[key] = value
  }
  return out
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = []
    req.on('data', chunk => parts.push(chunk))
    req.on('end', () => resolve(Buffer.concat(parts)))
    req.on('error', reject)
  })
}

export function createCompatProxy({ targetBase, logger, onModelsRequest }) {
  const target = targetBase.replace(/\/$/, '')
  const log = logger ?? { info() {}, warn() {}, error() {} }

  const server = createServer((req, res) => {
    void handle(req, res).catch((error) => {
      log.error(`compat-proxy: ${req.method} ${req.url} 失败 ${error?.stack ?? error}`)
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' })
      }
      try {
        res.end(JSON.stringify({
          error: { message: `本地兼容代理转发失败：${error?.message ?? error}`, type: 'proxy_error' },
        }))
      } catch { /* 已经断了 */ }
    })
  })
  // 服务端 keep-alive 要长于客户端连接池的空闲回收时间，避免「客户端复用刚被服务端
  // 关闭的套接字」导致的偶发 read ECONNRESET（表现为模型请求偶发失败后自动重试）。
  server.keepAliveTimeout = 120_000
  server.headersTimeout = 125_000

  async function handle(req, res) {
    const url = req.url ?? '/'
    const path = url.split('?')[0].replace(/\/+$/u, '')
    // ZCode 的 OpenAI SDK 同时会用带 /v1 与不带 /v1 的 chat 路径；两者都要走兼容聚合，
    // 否则不带 /v1 的非流式请求会被原样透传成 SSE 文本，客户端按 JSON 解析失败。
    const isChat = req.method === 'POST' && (path === '/v1/chat/completions' || path === '/chat/completions')

    if (!isChat) {
      // ZCode 读取 /v1/models（或别名 /models）时通知守护进程按需刷新真实目录，
      // 刷新完成后自动回写 provider_config，选择器随即拿到上游最新模型。
      if (req.method === 'GET' && (path === '/v1/models' || path === '/models') && typeof onModelsRequest === 'function') {
        try { void Promise.resolve(onModelsRequest()).catch(() => {}) } catch { /* 触发失败不影响本次透传 */ }
      }
      // 透传：/v1/models、/healthz 等。流式响应直接 pipe。
      const init = { method: req.method, headers: forwardHeaders(req.headers) }
      if (req.method !== 'GET' && req.method !== 'HEAD') init.body = await readBody(req)
      const upstream = await fetch(target + url, init)
      res.writeHead(upstream.status, Object.fromEntries(upstream.headers))
      const body = Buffer.from(await upstream.arrayBuffer())
      res.end(body)
      return
    }

    const raw = await readBody(req)
    let parsed
    try { parsed = JSON.parse(raw.toString('utf8')) }
    catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: { message: '请求体不是合法 JSON' } }))
      return
    }

    const wantsStream = parsed?.stream === true
    if (wantsStream) {
      // 流式：边收边转发，逐帧去掉上游的全量空占位字段（见 rewriteSseLine）。
      const upstream = await fetch(target + url, {
        method: 'POST',
        headers: { ...forwardHeaders(req.headers), 'Content-Type': 'application/json' },
        body: raw,
      })
      const headers = Object.fromEntries(upstream.headers)
      // 帧内容被重写后长度会变，不能沿用上游的 content-length。
      delete headers['content-length']
      res.writeHead(upstream.status, headers)
      if (upstream.body === null) { res.end(); return }
      const decoder = new TextDecoder()
      let carry = ''
      for await (const chunk of upstream.body) {
        carry += decoder.decode(chunk, { stream: true })
        let out = ''
        let newline
        while ((newline = carry.indexOf('\n')) !== -1) {
          const line = carry.slice(0, newline)
          carry = carry.slice(newline + 1)
          out += `${rewriteSseLine(line)}\n`
        }
        if (out !== '') res.write(out)
      }
      carry += decoder.decode()
      if (carry !== '') res.write(rewriteSseLine(carry))
      res.end()
      return
    }

    // 非流式：让后端照旧流，我们聚合成一个 JSON。
    const upstream = await fetch(target + url, {
      method: 'POST',
      headers: { ...forwardHeaders(req.headers), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ ...parsed, stream: true }),
    })

    const text = await upstream.text()
    if (!upstream.ok) {
      res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json' })
      res.end(text)
      return
    }

    const completion = aggregateSse(text, parsed?.model)
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(completion))
  }

  return {
    /** 在候选端口里挑第一个能监听的。 */
    async listen(ports) {
      for (const port of ports) {
        const ok = await new Promise((resolve) => {
          const onError = () => { server.removeListener('listening', onListening); resolve(false) }
          const onListening = () => { server.removeListener('error', onError); resolve(true) }
          server.once('error', onError)
          server.once('listening', onListening)
          server.listen(port, '127.0.0.1')
        })
        if (ok) {
          const address = server.address()
          const actual = typeof address === 'object' && address !== null ? address.port : port
          log.info(`compat-proxy: 监听 http://127.0.0.1:${actual} → ${target}`)
          return actual
        }
        log.warn(`compat-proxy: 端口 ${port} 不可用，换下一个`)
      }
      return undefined
    },
    async close() {
      await new Promise(resolve => server.close(() => resolve(undefined)))
    },
    port() {
      const address = server.address()
      return typeof address === 'object' && address !== null ? address.port : undefined
    },
  }
}

export { aggregateSse }