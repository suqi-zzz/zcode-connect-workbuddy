/**
 * ZCode 插件宿主入口。
 *
 * ZCode 用一个专门的命令拉起本文件：
 *   ZCode.exe zcode.cjs __zcode-plugin-host <本文件绝对路径>
 * 它的实现（在 zcode.cjs 里核实过）是 `import(pathToFileURL(path))` 然后要求
 * 模块导出 `main` 函数并 `await main()`。所以这里的契约只有一个：导出 main。
 *
 * main 里做四件事：
 *   1. 装引擎，探一次登录态；
 *   2. 确保常驻 shim 在跑（detached，活过本会话）；
 *   3. 把 shim 注册成 ZCode 的 provider（写 provider_config.json，先备份）；
 *   4. 起 MCP stdio，把那三个工具暴露给 ZCode。
 */
import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

import { createMcpServer } from './mcp-server.mjs'
import {
  createEngine, createLogger, ensureShimDaemon, readState, probeHealth,
  TOOL_NAMES, STATE_FILE, DAEMON_LOG, STATE_DIR, REGIONS, regionSpec, mediaToolEnabled,
} from './workbuddy.mjs'
import {
  syncProvider, readProviderRule, removeProvider, purgeLegacyProviders, readSelection, PROVIDER_CONFIG_PATH,
} from './provider-sync.mjs'
import { syncModelRules, removeModelRules, readManualModelRules } from './model-rules.mjs'
import { accountTools } from './account-tools.mjs'
import { extraAccountTools } from './account-extra.mjs'
import { cliTools, cliBridgeToolEnabled } from './cli-tool.mjs'
import { renderPanelHtml } from './panel.mjs'
import { describeSettings } from './settings.mjs'
import { accountRowUsable } from './account-runtime.mjs'
import { imageDefaultFor } from '../engine/native-modality.js'
import { offDefaultFor, offRefused } from '../engine/off-thinking.js'

const VERSION = '1.6.1'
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
      const nowMs = Date.now()
      accounts = (Array.isArray(rows) ? rows : []).map(row => ({
        id: row.id,
        name: row.accountName || '',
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
        : { registered: true, baseUrl: rule.config?.api?.baseUrl, modelCount: rule.config?.personalModelIds?.length ?? 0 },
    }
  }
  return {
    regions,
    settings: describeSettings(),
    tools: toolNames,
    stateFile: STATE_FILE,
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

    // 没登录就不登记 provider：下拉里放一个一发就报错的供应商没有意义。
    // 同时撤掉之前登录时留下的旧登记，避免登出后选择器里残留连不上的条目。
    if (!regional.loggedIn) {
      log.info(regional.credentialExpired
        ? `${spec.label}：登录已过期且只读，跳过 provider 登记（${regional.credentialError ?? '桌面端/导入凭据只读'}）`
        : `${spec.label}：未登录，跳过 provider 登记`)
      try {
        const removed = removeProvider({ region })
        if (removed.changed) log.info(`${spec.label}：已撤下旧的 provider 登记`)
        const removedRules = removeModelRules({ region })
        if (removedRules.changed) log.info(`${spec.label}：已清理旧的模型规则`)
      } catch (error) {
        log.warn(`${spec.label}：清理旧 provider 失败 ${error?.message ?? error}`)
      }
      return
    }

    // 目录刷新与守护进程启动并行：目录慢（或失败）不拖慢守护进程就绪。
    const catalogTask = (async () => {
      try {
        await Promise.race([regional.catalog.refresh(regional.client), sleep(12_000)])
      } catch (error) {
        log.warn(`${spec.label}：模型目录刷新失败 ${error?.message ?? error}`)
      }
      const rows = regional.catalog.current().map(row => row.id).filter(Boolean)
      log.info(`${spec.label}：模型目录 ${rows.length} 条${regional.catalog.hasLiveRoster() ? '（远端）' : '（本地兜底）'}`)
      return rows
    })()

    let daemon
    try {
      daemon = await ensureShimDaemon({ logger: log, region })
    } catch (error) {
      log.error(`${spec.label}：shim 守护进程启动异常 ${error?.message ?? error}`)
    }
    const modelIds = await catalogTask

    if (!daemon) {
      log.error(`${spec.label}：shim 没起来，跳过 provider 写入（避免写入一个连不上的地址）`)
      return
    }

    // 以守护进程实际能服务的清单为准：MCP 进程内的目录刷新可能慢一步而落在本地
    // 兜底上，而守护进程自己拉到的是远端目录——两边不一致时下拉里会少模型。
    let ids = modelIds
    let ruleRows = []
    let rulePool = modelIds
    const buildRuleRows = () => {
      const servedSet = new Set(rulePool)
      return regional.catalog.current()
        .filter(row => row?.id && servedSet.has(row.id))
        .map(row => ({ ...row, supportsImage: imageDefaultFor(row), allowOff: offDefaultFor(row) && !offRefused(row.id) }))
    }
    try {
      const res = await fetch(`${daemon.baseUrl}/v1/models`, {
        headers: { Authorization: `Bearer ${daemon.secret}` },
        signal: AbortSignal.timeout(8000),
      })
      const json = await res.json()
      const served = Array.isArray(json?.data) ? json.data.map(row => row?.id).filter(Boolean) : []
      const pool = served.length > 0 ? served : ids
      rulePool = pool
      // 用户通过 workbuddy_set_models 显式勾选过子集时保留它（只取当前仍被上游提供的）；
      // 没勾选过（all=true 或无标记）就用守护进程的全量清单，上游新增模型会自动加入。
      const configured = readSelection({ region }) ?? []
      if (configured.length > 0) {
        const poolSet = new Set(pool)
        const kept = configured.filter(id => poolSet.has(id))
        ids = kept.length > 0 ? kept : pool
      } else {
        ids = pool
      }
      // 模型规则只给「守护进程真的在服务」的模型写；元数据取进程内目录（含推理档位/看图核验）。
      ruleRows = buildRuleRows()
      if (ruleRows.length < pool.length) {
        const produced = new Set(ruleRows.map(row => row.id))
        const haveRule = new Set(readManualModelRules({ region }).map(rule => rule.modelId))
        const uncovered = pool.filter(id => !produced.has(id) && !haveRule.has(id))
        if (uncovered.length > 0) {
          // 只有「缺元数据且没有旧规则可保留」的模型才再拉一次目录（限时）。
          try { await Promise.race([regional.catalog.refresh(regional.client), sleep(8000)]) } catch { /* ignore */ }
          ruleRows = buildRuleRows()
        }
      }
    } catch (error) {
      log.warn(`${spec.label}：读取守护进程模型清单失败，沿用进程内目录 ${error?.message ?? error}`)
    }
    // 用户用 workbuddy_set_region 关掉的区，重启后不能被这里悄悄打开。
    const enabled = readProviderRule({ region })?.enabled ?? true
    try {
      const result = syncProvider({ region, port: daemon.port, secret: daemon.secret, modelIds: ids, enabled })
      log.info(result.changed
        ? `${spec.label}：provider 已写入 ${result.path}（${ids.length} 条模型）${result.backupPath ? `（备份 ${result.backupPath}）` : ''}`
        : `${spec.label}：provider 配置已是最新，未改动`)
    } catch (error) {
      log.error(`${spec.label}：provider 写入失败 ${error?.message ?? error}`)
    }
    try {
      const result = syncModelRules({ region, rows: ruleRows, keepModelIds: rulePool })
      log.info(result.changed
        ? `${spec.label}：模型规则已写入（${result.count} 条：上下文/看图/推理档位/最大输出）`
        : `${spec.label}：模型规则已是最新（${result.count} 条）`)
    } catch (error) {
      log.error(`${spec.label}：模型规则写入失败 ${error?.message ?? error}`)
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
  tools.push(searchTool(engine.searchProvider))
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

export { removeProvider, removeModelRules, existsSync }
