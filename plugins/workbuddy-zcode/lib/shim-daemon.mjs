/**
 * 常驻 shim 守护进程。
 *
 * 由 MCP 层以 detached 方式拉起，活在 ZCode 会话之外——这样关闭会话、重启
 * ZCode 都不会把 provider 弄断。它只做四件事：
 *   1. 装引擎（凭据 + 目录 + 上游客户端）；
 *   2. 起引擎自带的回环 HTTP 端点（OpenAI 兼容）；
 *   3. 把「实际端口 + 密钥 + pid」写进状态文件，让 MCP 层能找到它；
 *   4. 收到 SIGTERM / 父进程消失时干净退出，并删掉状态文件。
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import {
  createEngine, createLogger, DAEMON_LOG, writeState, clearState, readState,
  regionSpec, envFlag, envString, computeEnvSignature,
} from './workbuddy.mjs'
import { createWorkBuddyShim } from '../engine/shim.js'
import { recordBodyReport } from '../engine/body-report.js'
import { createCompatProxy } from './compat-proxy.mjs'
import { createCascadeGuard } from '../engine/cascade-guard.js'
import { getSetting, selectedAccountFor } from './settings.mjs'
import {
  createPoolRuntime, applyStoredSelection, preparePoolRotation,
  pickNextAccountCredential, markAccountFailure, recordObservedModel,
} from './account-runtime.mjs'
import { startAutoTasks } from './auto-tasks.mjs'
import { syncRegionArtifacts } from './region-sync.mjs'
import { fallbackModelsFor } from '../engine/catalog.js'
import { pruneLedgerFiles } from '../engine/ledger-store.js'

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) { out[key] = 'true'; continue }
    out[key] = next
    i += 1
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const port = Number.parseInt(args.port ?? '', 10)
const secret = args.secret ?? ''
const region = args.region ?? 'cn'
const spec = regionSpec(region)
const stateFile = args.state ?? spec.stateFile

mkdirSync(dirname(DAEMON_LOG), { recursive: true })

/** 守护进程的日志落盘：detached 进程没有 stdio，只能自己写文件。 */
const logLine = (level, message) => {
  try {
    appendFileSync(DAEMON_LOG, `${new Date().toISOString()} [${level}] ${message}\n`, 'utf8')
  } catch { /* 日志写不进去也不能拖垮守护进程 */ }
}
const logger = createLogger(logLine)

if (!Number.isInteger(port) || port <= 0) {
  logger.error(`workbuddy-daemon: 缺少有效 --port（收到 ${args.port}），退出`)
  process.exit(2)
}
if (secret.length < 16) {
  logger.error('workbuddy-daemon: --secret 太短，退出')
  process.exit(2)
}

let shim
let proxy
let shuttingDown = false
let stopAutoTasks

async function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  try { stopAutoTasks?.() } catch { /* ignore */ }
  try { await proxy?.close() } catch { /* ignore */ }
  try { await shim?.close() } catch { /* ignore */ }
  // 只删自己的记录：另一个实例可能已经接手了状态文件。
  try {
    const current = readState(stateFile)
    if (current === undefined || current.pid === process.pid) clearState(stateFile)
  } catch { /* ignore */ }
  process.exit(code)
}

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(signal, () => { void shutdown(0) })
}
process.on('uncaughtException', (error) => {
  logger.error(`workbuddy-daemon: 未捕获异常 ${error?.stack ?? error}`)
  void shutdown(1)
})
process.on('unhandledRejection', (error) => {
  logger.error(`workbuddy-daemon: 未处理的 rejection ${error?.stack ?? error}`)
})

async function main() {
  logger.info(`workbuddy-daemon[${region}]: 启动，请求端口 ${port}`)

  const engine = await createEngine({ logger, region })
  // 5.42.0 积分账本：启动时清理超过 60 天的陈旧账号账本文件（失败静默）。
  void pruneLedgerFiles().catch(() => {})
  if (!engine.loggedIn) {
    // 没登录也要起：ZCode 侧能在设置面板里看到「未登录」，而不是 provider 直接消失。
    logger.warn(engine.credentialExpired
      ? `workbuddy-daemon[${region}]: 本区登录已过期且只读（需要在 WorkBuddy 桌面端重新登录），仍会提供 /models 与错误回执`
      : `workbuddy-daemon[${region}]: 本区没有 WorkBuddy 登录态，仍会提供 /models 与错误回执`)
  } else {
    logger.info(`workbuddy-daemon[${region}]: 登录态 domain=${engine.domain ?? '?'}`)
  }

  // 目录刷新与 provider 同步：刷新成功后用最新真实目录更新 provider_config 的
  // 模型列表与模型规则（定时/打开模型选择器按需触发，均走同一个并发保护）。
  let publicPort
  let refreshInFlight
  let syncingProvider = false
  let lastRefreshAttemptAt = Date.now()
  const syncCatalogToProvider = async (reason = '') => {
    if (publicPort === undefined || syncingProvider) return
    let live = false
    try { live = engine.loggedIn === true && engine.catalog.hasLiveRoster() === true } catch { live = false }
    let rows = engine.catalog.current()
    if (!Array.isArray(rows) || rows.length === 0) rows = fallbackModelsFor(region)
    if (!Array.isArray(rows) || rows.length === 0) return
    syncingProvider = true
    try {
      const result = syncRegionArtifacts({ region, port: publicPort, secret, rows, isLive: live })
      if (!result.skipped && (result.providerChanged || result.rulesChanged)) {
        logger.info(`workbuddy-daemon[${region}]: 模型目录已同步到供应商（${result.ids.length} 个模型${result.rulesChanged ? `，规则 ${result.ruleCount} 条` : ''}）${reason ? `，触发：${reason}` : ''}`)
      }
      return result
    } catch (error) {
      logger.warn(`workbuddy-daemon[${region}]: 同步模型目录到供应商失败 ${error?.message ?? error}`)
    } finally {
      syncingProvider = false
    }
  }
  const refreshCatalogAndSync = () => {
    if (refreshInFlight !== undefined) return refreshInFlight
    refreshInFlight = (async () => {
      if (engine.loggedIn !== true) {
        lastRefreshAttemptAt = Date.now()
        await syncCatalogToProvider('refresh')
        return
      }
      try {
        await engine.catalog.refresh(engine.client)
      } finally {
        lastRefreshAttemptAt = Date.now()
      }
      await syncCatalogToProvider('refresh')
    })().finally(() => { refreshInFlight = undefined })
    return refreshInFlight
  }
  const requestCatalogRefresh = () => {
    if (refreshInFlight !== undefined) return
    const minutes = Math.max(1, Number(getSetting('modelRefreshMinutes')) || 10)
    const minGapMs = Math.min(60_000, minutes * 60_000)
    if (Date.now() - lastRefreshAttemptAt < minGapMs) return
    lastRefreshAttemptAt = Date.now()
    void refreshCatalogAndSync().catch((error) => {
      logger.warn(`workbuddy-daemon[${region}]: 按需刷新模型目录失败 ${error?.message ?? error}`)
    })
  }

  // 拉一次真实模型目录；最多等 6 秒，超时先起服务、刷新在后台继续——
  // 目录接口偶尔很慢，不能让它拖住状态文件写入（父进程靠它判定就绪）。
  const catalogRefresh = refreshCatalogAndSync().catch(() => {})
  await Promise.race([catalogRefresh, new Promise(resolve => setTimeout(resolve, 6000))])

  // 请求级开关：来自 settings.json / 环境变量（含 manifest userConfig 映射）。
  const perturbation = getSetting('channelPerturbation')
  const extraPrefixesRaw = getSetting('extraInjectedPrefixes')
  const extraInjectedPrefixes = extraPrefixesRaw === ''
    ? []
    : extraPrefixesRaw.split(/[\n,]+/u).map(entry => entry.trim()).filter(Boolean)
  const accountStore = engine.store.stores?.[region] ?? engine.store
  const poolRuntime = createPoolRuntime({ region, logger })
  // 5.43.3 国内版 6004 连锁限流保护（池开启时生效；跨进程 sidecar 由引擎维护）。
  const cascade = region === 'cn' ? createCascadeGuard({ warn: message => logger.warn(message) }) : undefined
  const cascadeEnabled = () => cascade !== undefined && getSetting('accountPool') === true && getSetting('cascadeGuardCn') !== false
  let lastSelection = selectedAccountFor(region)
  // 最近一轮消耗记录：供面板/状态展示「最近请求消耗」。
  const recordLastTurn = (usage) => {
    try {
      if (!usage || typeof usage !== 'object') return
      const path = join(dirname(DAEMON_LOG), `last-turn.${region}.json`)
      let history = []
      try { history = JSON.parse(readFileSync(path, 'utf8')).history ?? [] } catch { history = [] }
      history = Array.isArray(history) ? history.slice(-19) : []
      history.push({
        atMs: Date.now(),
        ...(typeof usage.credit === 'number' ? { credit: usage.credit } : {}),
        ...(typeof usage.promptTokens === 'number' ? { promptTokens: usage.promptTokens } : {}),
        ...(typeof usage.completionTokens === 'number' ? { completionTokens: usage.completionTokens } : {}),
        ...(typeof usage.cachedTokens === 'number' ? { cachedTokens: usage.cachedTokens } : {}),
      })
      const tmp = `${path}.${process.pid}.tmp`
      writeFileSync(tmp, `${JSON.stringify({ region, history }, null, 2)}
`, 'utf8')
      renameSync(tmp, path)
    } catch { /* 展示优化失败不影响请求 */ }
  }
  // 出站请求清洗：dropAllThinking 开启时剥离历史思考字段（实时读设置）。
  const sanitizeOutgoingBody = (rawJson) => {
    if (getSetting('dropAllThinking') !== true) return rawJson
    try {
      const parsed = JSON.parse(rawJson)
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.messages)) return rawJson
      let changed = false
      for (const message of parsed.messages) {
        if (!message || typeof message !== 'object' || message.role !== 'assistant') continue
        for (const key of ['reasoning_content', 'reasoning', 'reasoning_text']) {
          if (Object.prototype.hasOwnProperty.call(message, key)) {
            delete message[key]
            changed = true
          }
        }
      }
      return changed ? JSON.stringify(parsed) : rawJson
    } catch { return rawJson }
  }
  // body 报告诊断：仅当 WORKBUDDY_BODY_REPORT 设置了目录时才真正落盘。
  let pendingUsage = () => {}
  shim = createWorkBuddyShim({
    store: engine.store,
    client: engine.client,
    catalog: engine.catalog,
    logger,
    sharedSecret: secret,
    port,
    channelPerturbation: ['off', 'failure', 'always'].includes(perturbation) ? perturbation : 'failure',
    keepPromptLast: getSetting('keepPromptLast') === true,
    extraInjectedPrefixes,
    sessionConversationId: () => getSetting('sessionConversationId') === true,
    sessionTitle: {
      enabled: getSetting('sessionTitle') === true,
      model: getSetting('sessionTitleModel'),
    },
    // 账号池：请求前同步选择/池选号；失败时按设置换到下一个可用账号。
    prepareAccount: async (signal, modelId) => {
      const wanted = selectedAccountFor(region)
      if (wanted !== lastSelection) {
        await applyStoredSelection(accountStore, region, logger)
        lastSelection = wanted
      }
      await preparePoolRotation(poolRuntime, { store: accountStore, client: engine.client })
      if (cascadeEnabled() && modelId) {
        // 池内候选都处于模型冷却时，直接返回最早恢复时间，由 shim 暂停本次请求。
        const rows = await accountStore.accounts()
        const resets = await cascade.accountResets(modelId, rows.map(row => row.id))
        const now = Date.now()
        let earliest
        for (const until of resets.values()) if (until > now && (earliest === undefined || until < earliest)) earliest = until
        if (earliest !== undefined && resets.size >= rows.length) return earliest
      }
      return undefined
    },
    sanitizeBody: sanitizeOutgoingBody,
    cascadeGuard: () => (cascadeEnabled() ? cascade : undefined),
    cascadeRetryAt: async (modelId) => {
      if (!cascadeEnabled()) return undefined
      try {
        const rows = await accountStore.accounts()
        const resets = await cascade.accountResets(modelId, rows.map(row => row.id))
        const now = Date.now()
        let earliest = await cascade.check(modelId)
        for (const until of resets.values()) {
          if (until > now && (earliest === undefined || until < earliest)) earliest = until
        }
        return earliest
      } catch { return undefined }
    },
    onRequestModel: (modelId) => { try { recordObservedModel(region, modelId) } catch { /* ignore */ } },
    failoverAccount: async (triedAccountIds, modelId) => {
      if (getSetting('accountPool') !== true) return undefined
      if (cascadeEnabled() && modelId) {
        const blockedUntil = await cascade.check(modelId).catch(() => undefined)
        if (blockedUntil !== undefined) return undefined
      }
      const next = await pickNextAccountCredential(poolRuntime, {
        store: accountStore,
        client: engine.client,
        excludeAccountIds: Array.isArray(triedAccountIds) ? triedAccountIds : [],
        allowFetchCredits: true,
      })
      if (next !== undefined) logger.warn(`workbuddy-daemon[${region}]: 请求失败，自动切换到下一个账号重试`)
      return next
    },
    failoverShortfall: undefined,
    onAccountFailure: (accountId, failure) => {
      void markAccountFailure(poolRuntime, accountId, failure)
        .catch((error) => logger.warn(`workbuddy-daemon[${region}]: 记录账号失败探测出错 ${error?.message ?? error}`))
      logger.warn(`workbuddy-daemon[${region}]: 账号 ${String(accountId).slice(0, 10)}… 失败（${failure?.kind ?? 'unknown'}），已加入冷却`)
    },
    onRequestBody: (body, sourceBody) => {
      void recordBodyReport(region, body, {
        ...(sourceBody === undefined ? {} : { sourceBodyJson: sourceBody }),
        onError: (error) => logger.warn(`workbuddy-daemon[${region}]: body report failed ${error?.message ?? error}`),
      })
        .then(attach => { pendingUsage = attach })
        .catch((error) => logger.warn(`workbuddy-daemon[${region}]: body report failed ${error?.message ?? error}`))
    },
    onUpstreamUsage: (usage) => { try { pendingUsage(usage) } catch { /* ignore */ } try { recordLastTurn(usage) } catch { /* ignore */ } },
    onStreamSummary: (summary) => { try { pendingUsage(undefined, summary) } catch { /* ignore */ } },
  })

  await shim.ready
  const shimUrl = shim.baseUrl()
  const shimPort = Number.parseInt(shimUrl.slice(shimUrl.lastIndexOf(':') + 1), 10)
  logger.info(`workbuddy-daemon[${region}]: 引擎端点就绪 ${shimUrl}`)

  // 对外暴露代理，provider 指向它：非流式请求由它聚合。
  proxy = createCompatProxy({ targetBase: shimUrl, logger, onModelsRequest: requestCatalogRefresh })
  const proxyPort = await proxy.listen(spec.proxyCandidates)
  if (proxyPort === undefined) {
    // 代理起不来就退回直连 shim：流式仍可用，非流式会退化成 SSE。
    logger.error(`workbuddy-daemon[${region}]: 兼容代理没能监听，退回直连 shim（非流式请求会失败）`)
  }
  publicPort = proxyPort ?? shimPort
  const publicUrl = `http://127.0.0.1:${publicPort}`
  logger.info(`workbuddy-daemon[${region}]: 对外端点 ${publicUrl}${proxyPort === undefined ? '（无代理）' : ''}`)

  writeState({
    region,
    port: publicPort,
    shimPort,
    secret,
    pid: process.pid,
    baseUrl: publicUrl,
    shimBaseUrl: shimUrl,
    domain: engine.domain,
    envSignature: computeEnvSignature(),
    startedAt: new Date().toISOString(),
  }, stateFile)

  logger.info(`workbuddy-daemon[${region}]: 状态已写入 ${stateFile}`)
  // 初始目录刷新若在代理就绪前已经完成，这里补一次同步；慢刷新则由刷新流程自己同步。
  void syncCatalogToProvider('startup')
  stopAutoTasks = startAutoTasks({
    engine, region, logger,
    refreshCatalog: refreshCatalogAndSync,
  })
}

main().catch((error) => {
  logger.error(`workbuddy-daemon[${region}]: 启动失败 ${error?.stack ?? error}`)
  void shutdown(1)
})
