/**
 * ZCode 插件宿主入口。
 *
 * ZCode 拉起本文件有两种方式（manifest 用第二种，便携、不依赖 ZCode 安装路径）：
 *   1. ZCode.exe zcode.cjs __zcode-plugin-host <本文件绝对路径>（官方插件路径）
 *   2. node <本文件绝对路径>（第三方插件规范；ZCode 提供 node 回退运行时）
 * 第一种实现是 import() 后要求模块导出 main 并 await main()；第二种由本文件末尾的
 * 直接运行检测自动调用 main()。所以契约是：导出 main，同时支持直接运行。
 *
 * main 里做四件事：
 *   1. 装引擎，探一次登录态；
 *   2. 确保常驻 shim 在跑（detached，活过本会话）；
 *   3. 把 shim 注册成 ZCode 的 provider（写 provider_config.json，先备份）；
 *   4. 起 MCP stdio，把那三个工具暴露给 ZCode。
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { basename, join } from 'node:path'

import { createMcpServer } from './mcp-server.mjs'
import {
  createEngine, createLogger, ensureShimDaemon, readState, probeHealth,
  TOOL_NAMES, STATE_FILE, DAEMON_LOG, STATE_DIR, REGIONS, regionSpec, mediaToolEnabled,
} from './workbuddy.mjs'
import {
  readProviderRule, removeProvider, purgeLegacyProviders, PROVIDER_CONFIG_PATH,
} from './provider-sync.mjs'
import { removeModelRules } from './model-rules.mjs'
import { syncRegionArtifacts, resolveEnabledModelIds } from './region-sync.mjs'
import { fallbackModelsFor } from '../engine/catalog.js'
import { accountTools } from './account-tools.mjs'
import { extraAccountTools } from './account-extra.mjs'
import { cliTools, cliBridgeToolEnabled } from './cli-tool.mjs'
import { renderPanelHtml } from './panel.mjs'
import { describeSettings, getSetting } from './settings.mjs'
import { accountRowUsable } from './account-runtime.mjs'
import { accountAliases } from '../engine/account-alias-store.js'

const VERSION = '1.7.9'
const SERVER_NAME = 'workbuddy-zcode'
// ZCode 的 ui.surfaces 校验要求 resourceUri 必须以 ui:// 开头（否则整条 surface 被丢弃）。
const STATUS_RESOURCE_URI = 'ui://workbuddy/status'

/* ─────────────────────── 日志：只能写 stderr 与文件 ─────────────────────── */
// stdout 是 MCP 的协议通道，任何一行多余输出都会让 ZCode 的解析器报错。
const log = createLogger((level, message) => {
  const line = `[workbuddy ${new Date().toISOString()}] ${level}: ${message}`
  try { process.stderr.write(line + '\n') } catch { /* ignore */ }
})

/* ─────────────────────── 子进程用的 node ─────────────────────── */

/**
 * 找一个能直接跑 .mjs 的可执行文件。
 *
 * 插件被 ZCode.exe 以 ELECTRON_RUN_AS_NODE 的方式跑起来时，`process.execPath`
 * 是 ZCode.exe 而不是 node。用它 spawn 子进程需要额外带上 ELECTRON_RUN_AS_NODE=1，
 * 而那个变量是否被尊重取决于 Electron 版本。所以优先找真正的 node，找不到再退回。
 */
function resolveNodeBinary() {
  const exe = basename(process.execPath).toLowerCase()
  if (exe === 'node' || exe === 'node.exe') return { command: process.execPath, forceElectron: false }
  return { command: process.execPath, forceElectron: true }
}

/* ─────────────────────── 工具包装 ─────────────────────── */

/**
 * 把引擎工具（DSH 形状：{name, description, parameters, output, execute}）转成
 * MCP 工具（{name, title, description, inputSchema, execute}）。
 *
 * 结果优先走工具自己的 `output.render`——那是原插件精心写过的呈现逻辑（图片
 * 会附上地区、模型、尺寸、水印与积分说明），JSON.stringify 会把这些全丢掉。
 */
function toMcpTool(tool) {
  return {
    name: tool.name,
    title: tool.name.replace(/^workbuddy_/, '').replace(/_/g, ' '),
    description: tool.description,
    inputSchema: tool.parameters,
    async execute(args, exec) {
      const value = await tool.execute(args, exec)
      const rendered = typeof tool.output?.render === 'function'
        ? tool.output.render(args, value)
        : undefined
      if (Array.isArray(rendered) && rendered.length > 0) {
        const parts = rendered
          .filter(part => part?.type === 'text' && typeof part.text === 'string')
          .map(part => part.text)
        if (parts.length > 0) return parts.join('\n\n')
      }
      if (typeof value === 'string') return value
      return JSON.stringify(value, null, 2)
    },
  }
}

/** 搜索 provider 不是工具，这里包一层，让它也能被 ZCode 的模型调用。 */
function searchTool(provider) {
  return {
    name: TOOL_NAMES.search,
    title: 'WorkBuddy 联网搜索',
    description: '用本机 WorkBuddy 登录态做联网搜索，返回结构化摘要与来源链接。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, description: '检索词' },
        maxResults: { type: 'integer', minimum: 1, maximum: 20, description: '最多返回多少条' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      if (!provider) throw new Error('搜索 provider 未装配（引擎装载失败）')
      const query = String(args?.query ?? '').trim()
      if (query === '') throw new Error('query 不能为空')
      const result = await provider.search(
        { query, maxResults: args?.maxResults, llmProvider: SERVER_NAME },
        exec?.signal,
      )
      const summary = typeof result?.content === 'string'
        ? result.content
        : typeof result?.summary === 'string' ? result.summary : ''
      const sources = Array.isArray(result?.sources) ? result.sources : []
      const lines = []
      if (summary !== '') lines.push(summary)
      for (const [index, source] of sources.entries()) {
        const title = source?.title ?? source?.url ?? `结果 ${index + 1}`
        let entry = `${index + 1}. [${title}](${source?.url ?? ''})`
        const snippet = typeof source?.snippet === 'string' ? source.snippet.trim() : ''
        if (snippet !== '') entry += `\n   ${snippet}`
        lines.push(entry)
      }
      return lines.length > 0 ? lines.join('\n\n') : JSON.stringify(result, null, 2)
    },
  }
}

/* ─────────────────────── 状态与面板 ─────────────────────── */

/** 面板与 workbuddy_status 工具共用的一份状态：每个区一行。 */
async function collectStatus(engines, toolNames) {
  const regions = {}
  for (const region of REGIONS) {
    const engine = engines[region]
    const spec = regionSpec(region)
    const state = readState(spec.stateFile)
    const rule = readProviderRule({ region })
    let models = []
    try { models = (engine?.catalog?.current() ?? []).map(row => row.id).filter(Boolean) } catch { models = [] }
    let accounts = []
    try {
      const store = engine?.store?.stores?.[region] ?? engine?.store
      const rows = store && typeof store.accounts === 'function' ? await store.accounts() : []
      const aliases = await accountAliases().list(region).catch(() => ({}))
      const nowMs = Date.now()
      accounts = (Array.isArray(rows) ? rows : []).map(row => ({
        id: row.id,
        name: row.accountName || '',
        ...(typeof aliases[row.id] === 'string' && aliases[row.id] !== '' ? { alias: aliases[row.id] } : {}),
        domain: row.domain || '',
        source: row.source || '',
        owner: row.credentialOwner || 'unknown',
        expiresAtMs: typeof row.tokenExpiresAtMs === 'number' ? row.tokenExpiresAtMs : undefined,
        issuedAtMs: typeof row.credentialIssuedAtMs === 'number' ? row.credentialIssuedAtMs : undefined,
        selected: row.selected === true,
        enterprise: row.enterprise === true,
        expiredReadOnly: !accountRowUsable(row, nowMs),
      }))
    } catch { accounts = [] }
    let shim
    if (state === undefined) {
      shim = { running: false }
    } else {
      const alive = await probeHealth(state.port, state.secret, 800)
      shim = { running: alive, port: state.port, upstreamPort: state.shimPort, pid: state.pid, baseUrl: state.baseUrl }
    }
    let lastTurn
    try {
      const parsed = JSON.parse(readFileSync(join(STATE_DIR, `last-turn.${region}.json`), 'utf8'))
      const history = Array.isArray(parsed?.history) ? parsed.history : []
      lastTurn = history.length > 0 ? history[history.length - 1] : undefined
    } catch { lastTurn = undefined }
    regions[region] = {
      label: spec.label,
      providerId: spec.providerId,
      loggedIn: engine?.loggedIn === true,
      // 5.41.1：桌面端/导入凭据只读，过期后不能自动续期——面板要能区分
      // 「未登录」与「登录已过期（只读）」。
      credentialExpired: engine?.credentialExpired === true,
      credentialError: engine?.credentialError,
      domain: engine?.domain,
      models,
      accounts,
      lastTurn,
      shim,
      provider: rule === undefined
        ? { registered: false }
        : { registered: true, enabled: rule.enabled !== false, baseUrl: rule.config?.api?.baseUrl, modelCount: rule.config?.personalModelIds?.length ?? 0 },
    }
  }
  return {
    regions,
    settings: describeSettings(),
    tools: toolNames,
    stateFile: STATE_FILE,
    providerConfigPath: PROVIDER_CONFIG_PATH,
    logFile: DAEMON_LOG,
    version: VERSION,
    generatedAt: new Date().toISOString(),
  }
}

/** 状态工具：面板点「刷新」时通过宿主桥回来取数，模型也能直接读。 */
function statusTool(getStatus, waitReady) {
  return {
    name: 'workbuddy_status',
    title: 'WorkBuddy 接入状态',
    description: '读取本机 WorkBuddy 登录态、shim 端口、provider 登记情况与模型目录。不发起任何上游请求。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute() {
      try { await waitReady?.() } catch { /* 后台初始化失败也返回当前可见状态 */ }
      return JSON.stringify(await getStatus(), null, 2)
    },
  }
}

/**
 * 面板资源。
 *
 * mimeType 必须是 `text/html;profile=mcp-app`（宿主只认这一个和 `text/html`），
 * 内容由 panel.mjs 渲染成自带快照的 HTML——桥没连上也不至于白屏。
 */
function buildResources(getState, waitReady) {
  return [
    {
      uri: STATUS_RESOURCE_URI,
      name: 'status',
      title: 'WorkBuddy 接入状态',
      mimeType: 'text/html;profile=mcp-app',
      description: '登录态、shim 端口、provider 注册情况与模型目录',
      async read() {
        // 面板可能在后台初始化还没结束时就打开：最多等 8 秒拿更完整的状态，超时按当前快照渲染。
        try { await Promise.race([waitReady?.() ?? Promise.resolve(), sleep(8000)]) } catch { /* ignore */ }
        return renderPanelHtml(await getState())
      },
    },
  ]
}

/* ─────────────────────── main ─────────────────────── */

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * 后台初始化：目录刷新、守护进程、provider 与模型规则写入。
 *
 * 这些步骤要发网络请求、等守护进程就绪，可能耗时十几秒；绝不能放在 MCP 的
 * initialize 之前——ZCode 等 MCP 握手只有 30 秒，超时会把整个服务器判失败
 * （表现为面板报 MCP App connection is unavailable，工具也全部不可用）。
 */
async function initRegionProviders(engines) {
  try {
    const purged = purgeLegacyProviders()
    if (purged.changed) log.info('已清理旧版单 provider 条目')
  } catch (error) {
    log.warn(`清理旧 provider 失败 ${error?.message ?? error}`)
  }

  await Promise.all(REGIONS.map(async (region) => {
    const regional = engines[region]
    if (!regional) return
    const spec = regionSpec(region)

    // 即使本区未登录也登记 provider：全新 ZCode（没有任何可用模型）里用户需要先看到
    // WorkBuddy 供应商，登录/OAuth 后无需重启即可使用。未登录时用静态兜底模型列表占位，
    // 登录后刷新目录会自动更新为真实模型清单与规则。
    if (!regional.loggedIn) {
      log.info(regional.credentialExpired
        ? `${spec.label}：登录已过期且只读，仍登记 provider（${regional.credentialError ?? '桌面端/导入凭据只读'}）；请到 WorkBuddy 桌面端重新登录`
        : `${spec.label}：本区未登录，先用静态模型列表登记 provider；登录后会自动刷新`)
    }

    // 目录刷新在后台进行，不阻塞守护进程与 provider 登记：首装/新环境时 provider
    // 必须尽快出现（缓存里的上次实时目录会立即使用；慢刷新完成后守护进程会自动再同步）。
    const refreshPromise = (async () => {
      try {
        await regional.catalog.refresh(regional.client)
      } catch (error) {
        log.warn(`${spec.label}：模型目录刷新失败 ${error?.message ?? error}`)
      }
      const count = regional.catalog.current().length
      log.info(`${spec.label}：模型目录 ${count} 条${regional.catalog.hasLiveRoster() ? '（远端）' : '（本地兜底）'}`)
    })()

    let daemon
    try {
      daemon = await ensureShimDaemon({ logger: log, region })
    } catch (error) {
      log.error(`${spec.label}：shim 守护进程启动异常 ${error?.message ?? error}`)
    }
    if (!daemon) {
      log.error(`${spec.label}：shim 没起来，跳过 provider 写入（避免写入一个连不上的地址）`)
      return
    }

    // 给目录刷新最多 3 秒；超时就用当前目录（缓存/兜底）先完成登记。
    await Promise.race([refreshPromise, sleep(3000)])

    // 以守护进程实际能服务的清单为准（防止守护进程已拉到新目录而宿主进程还在兜底）。
    const fallbackRows = fallbackModelsFor(region)
    let pool = regional.catalog.current().map(row => row?.id).filter(Boolean)
    if (pool.length === 0) pool = fallbackRows.map(row => row?.id).filter(Boolean)
    try {
      const res = await fetch(`${daemon.baseUrl}/v1/models`, {
        headers: { Authorization: `Bearer ${daemon.secret}` },
        signal: AbortSignal.timeout(3000),
      })
      const json = await res.json()
      const served = Array.isArray(json?.data) ? json.data.map(row => row?.id).filter(Boolean) : []
      if (served.length > 0) pool = served
      else if (pool.length === 0) pool = fallbackRows.map(row => row?.id).filter(Boolean)
    } catch (error) {
      log.warn(`${spec.label}：读取守护进程模型清单失败，沿用进程内目录 ${error?.message ?? error}`)
    }

    // syncRegionArtifacts 内部带跨进程锁并统一更新 provider + 模型规则；
    // 兜底目录缺元数据时 model-rules 会保留已有的实时规则（避免把推理档位冲成 default）。
    try {
      const result = syncRegionArtifacts({
        region,
        port: daemon.port,
        secret: daemon.secret,
        rows: regional.catalog.current().length > 0 ? regional.catalog.current() : (fallbackRows.length > 0 ? fallbackRows : pool.map(id => ({ id }))),
        modelIds: resolveEnabledModelIds(region, pool),
        isLive: regional.loggedIn === true && regional.catalog.hasLiveRoster() === true,
        keepModelIds: pool,
      })
      if (result.skipped) {
        log.warn(`${spec.label}：跳过 provider 写入（${result.skipped}）`)
      } else {
        log.info(
          `${spec.label}：provider 与模型规则已同步（${result.ids.length} 个模型`
          + `${result.ruleCount !== undefined ? `，规则 ${result.ruleCount} 条` : ''}`
          + `${result.providerChanged ? '，provider 已更新' : ''}${result.rulesChanged ? '，模型规则已更新' : ''}）`,
        )
      }
    } catch (error) {
      log.error(`${spec.label}：provider / 模型规则写入失败 ${error?.message ?? error}`)
    }
  }))
}

export async function main() {
  const node = resolveNodeBinary()
  if (node.forceElectron && process.env.ELECTRON_RUN_AS_NODE !== '1') {
    // 记一条就好：ZCode 通常已经设好了，这一行只是排障时的线索。
    log.info('当前进程不是独立 node，spawn 守护进程时会补 ELECTRON_RUN_AS_NODE=1')
  }
  process.env.ELECTRON_RUN_AS_NODE = '1'

  log.info(`插件启动 v${VERSION}，execPath=${process.execPath}`)

  // ── 第一阶段：纯本地装配（凭据扫描 + 工具对象），不碰网络、不等守护进程 ──
  // 工具用的引擎：不绑定区，哪一区有登录态就用哪一区（生图/生视频/搜索）。
  const engine = await createEngine({ logger: log })
  log.info(engine.loggedIn
    ? `工具引擎登录态可用 domain=${engine.domain ?? '?'}`
    : '没有 WorkBuddy 登录态，工具会返回结构化错误')

  const engines = {}
  for (const region of REGIONS) {
    const spec = regionSpec(region)
    try {
      const regional = await createEngine({ logger: log, region })
      engines[region] = regional
      log.info(regional.loggedIn
        ? `${spec.label}：登录态可用 domain=${regional.domain ?? '?'}`
        : regional.credentialExpired
          ? `${spec.label}：登录已过期且只读（需要在 WorkBuddy 桌面端重新登录）`
          : `${spec.label}：本区未登录`)
    } catch (error) {
      log.error(`${spec.label}：引擎装载失败 ${error?.message ?? error}`)
    }
  }

  let resolveReady
  const readyPromise = new Promise(resolve => { resolveReady = resolve })
  const waitReady = () => readyPromise

  const tools = []
  // 生图/生视频默认关闭：只有对应任一一区开启授权（imageToolCn/Global、videoToolCn/Global）
  // 且重启后工具才会出现在 MCP 工具列表里（等价原版「未授权区不注册工具」）。
  const imageAuthorized = mediaToolEnabled('image')
  const videoAuthorized = mediaToolEnabled('video')
  if (engine.imageTool && imageAuthorized) tools.push(toMcpTool(engine.imageTool))
  if (engine.videoTool && videoAuthorized) tools.push(toMcpTool(engine.videoTool))
  if (!imageAuthorized) log.info('生图工具未授权（imageToolCn / imageToolGlobal 均为 false），不注册 workbuddy_draw_image')
  if (!videoAuthorized) log.info('生视频工具未授权（videoToolCn / videoToolGlobal 均为 false），不注册 workbuddy_draw_video')
  if (getSetting('searchEnabled') !== false && engine.searchProvider) tools.push(searchTool(engine.searchProvider))
  else log.info('联网搜索工具未注册（searchEnabled=false 或搜索 provider 装配失败）')
  tools.push(...accountTools(engines, { waitReady, rootEngine: engine }))
  tools.push(...extraAccountTools(engines, { waitReady, rootEngine: engine }))
  if (cliBridgeToolEnabled()) tools.push(...cliTools(engines))
  else log.info('CodeBuddy CLI 路线未开启（cliBridgeEnabled=false），不注册 workbuddy_codebuddy_ask')

  // 状态工具要报「有哪些工具」，所以放在工具集合定下来之后追加。
  let getStatus
  const status = statusTool(async () => getStatus(), waitReady)
  tools.push(status)
  getStatus = () => collectStatus(engines, tools.map(tool => tool.name))

  const resources = buildResources(getStatus, waitReady)

  const server = createMcpServer({
    name: SERVER_NAME,
    version: VERSION,
    tools,
    resources,
    logger: log,
  })
  server.start()
  log.info(`MCP 已就绪，工具 ${tools.map(t => t.name).join('、')}`)

  // ── 第二阶段：后台初始化（目录、守护、provider、模型规则），不阻塞 MCP 握手 ──
  void initRegionProviders(engines)
    .catch((error) => log.error(`后台初始化失败 ${error?.stack ?? error}`))
    .finally(() => resolveReady())

  // 不主动退出：ZCode 要的是一条常连的 stdio。stdin 关闭时 createMcpServer 会自己结束。
  await new Promise(() => {})
}

/** 是否以 `node index.mjs` 直接启动（而不是被插件宿主 import 后调用 main）。 */
function invokedDirectly() {
  try {
    if (typeof process.argv[1] !== 'string' || process.argv[1] === '') return false
    const entry = realpathSync(process.argv[1])
    const self = realpathSync(fileURLToPath(import.meta.url))
    return process.platform === 'win32'
      ? entry.toLowerCase() === self.toLowerCase()
      : entry === self
  } catch { return false }
}

if (invokedDirectly()) {
  void main().catch((error) => {
    log.error(`插件入口异常退出 ${error?.stack ?? error}`)
    process.exitCode = 1
  })
}

export { removeProvider, removeModelRules, existsSync }
