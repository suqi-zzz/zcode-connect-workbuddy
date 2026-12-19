/**
 * 极简 MCP stdio 服务端（零外部依赖）。
 *
 * 只实现 ZCode 真正会用到的那几条：initialize / tools/list / tools/call /
 * resources/list / resources/read / notifications。协议本身是换行分隔的
 * JSON-RPC 2.0，手写比拖一个 SDK 进来更稳——插件装到别人的机器上时不用再装依赖。
 */
import { createInterface } from 'node:readline'

const PROTOCOL_VERSION = '2024-11-05'

export function createMcpServer({ name, version, tools, resources, logger }) {
  // logger 可能是函数，也可能是引擎的 logger 对象（{ info, warn, error }）。
  const log = typeof logger === 'function'
    ? logger
    : logger && typeof logger.info === 'function'
      ? (message) => logger.info(message)
      : () => {}

  const byName = new Map()
  for (const tool of tools) byName.set(tool.name, tool)

  const resourceByUri = new Map()
  for (const resource of resources ?? []) resourceByUri.set(resource.uri, resource)

  const send = (message) => {
    process.stdout.write(JSON.stringify(message) + '\n')
  }

  const reply = (id, result) => send({ jsonrpc: '2.0', id, result })
  const fail = (id, code, message, data) =>
    send({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } })

  const pending = new Map()
  const inflight = new Map()

  async function handleToolsCall(id, params) {
    const toolName = params?.name
    const tool = byName.get(toolName)
    if (!tool) return fail(id, -32602, `Unknown tool: ${toolName}`)
    const args = params?.arguments ?? {}
    const controller = new AbortController()
    // ZCode 取消某个调用时发 notifications/cancelled，这里把 signal 传下去。
    const progressToken = params?._meta?.progressToken
    pending.set(progressToken ?? id, controller)
    inflight.set(id, controller)
    if (progressToken !== undefined) inflight.set(progressToken, controller)
    try {
      const value = await tool.execute(args, { signal: controller.signal })
      const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
      return reply(id, { content: [{ type: 'text', text }], isError: false })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log(`tool ${toolName} failed: ${message}`)
      return reply(id, { content: [{ type: 'text', text: `${toolName} 失败：${message}` }], isError: true })
    } finally {
      pending.delete(progressToken ?? id)
      inflight.delete(id)
      if (progressToken !== undefined) inflight.delete(progressToken)
    }
  }

  async function dispatch(message) {
    const { id, method, params } = message
    if (typeof method !== 'string') return
    log(`mcp <- ${method}`)

    switch (method) {
      case 'initialize':
        return reply(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            ...(resourceByUri.size > 0 ? { resources: { listChanged: false } } : {}),
          },
          serverInfo: { name, version },
        })

      case 'notifications/initialized':
        return undefined

      case 'notifications/cancelled': {
        const requestId = params?.requestId
        const controller = requestId === undefined ? undefined : inflight.get(requestId)
        if (controller !== undefined) controller.abort()
        return undefined
      }

      case 'ping':
        return reply(id, {})

      case 'tools/list':
        return reply(id, {
          tools: tools.map(tool => ({
            name: tool.name,
            title: tool.title,
            description: tool.description,
            inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
          })),
        })

      case 'tools/call':
        return handleToolsCall(id, params)

      case 'resources/list':
        return reply(id, {
          resources: [...resourceByUri.values()].map(r => ({
            uri: r.uri, name: r.name, title: r.title, mimeType: r.mimeType, description: r.description,
          })),
        })

      case 'resources/read': {
        const resource = resourceByUri.get(params?.uri)
        if (!resource) return fail(id, -32602, `Unknown resource: ${params?.uri}`)
        const text = await resource.read()
        return reply(id, {
          contents: [{ uri: resource.uri, mimeType: resource.mimeType, text }],
        })
      }

      default:
        // 未知通知（没有 id）静默忽略；未知请求回 -32601。
        if (id === undefined) return undefined
        return fail(id, -32601, `Method not found: ${method}`)
    }
  }

  function start() {
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
    rl.on('line', (line) => {
      const trimmed = line.trim()
      if (trimmed === '') return
      let message
      try { message = JSON.parse(trimmed) }
      catch { log('mcp: 收到不是 JSON 的一行，忽略'); return }
      void dispatch(message).catch((error) => {
        log(`mcp: 分发 ${message?.method} 抛错 ${error?.message ?? error}`)
        if (message?.id !== undefined) fail(message.id, -32603, String(error?.message ?? error))
      })
    })
    rl.on('close', () => { log('mcp: stdin 关闭，退出'); process.exit(0) })
    return rl
  }

  return { start }
}
