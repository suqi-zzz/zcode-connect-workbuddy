/**
 * WorkBuddy 引擎装载层（ZCode 版）。
 *
 * 只做三件事，业务逻辑一行不重写：
 *   1. 把 engine/ 下原封不动的引擎模块装起来（凭据、目录、上游客户端、工具工厂）；
 *   2. 把 cn / global 两个区聚合成一个「哪儿有登录态就用哪儿」的门面；
 *   3. 管一个常驻 shim 守护进程，让 ZCode 能把它当 OpenAI 兼容 provider 用。
 *
 * 为什么 shim 必须独立进程：ZCode 的 MCP server 是随会话起落的，把回环 HTTP
 * 服务放在 MCP 进程里，会话一结束 provider 就断。所以 shim 起成 detached 进程，
 * 实际端口与密钥由守护进程写进状态文件，MCP 只负责「确保它在跑」。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, openSync, closeSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'

import { WorkBuddyUpstreamClient, regionOf } from '../engine/upstream.js'
import { WorkBuddyCredentialStore, isReadOnlyCredentialError } from '../engine/auth.js'
import { WorkBuddyCatalog } from '../engine/catalog.js'
import { createImageTool, WORKBUDDY_IMAGE_TOOL_NAME } from '../engine/image-tool.js'
import { createVideoTool, WORKBUDDY_VIDEO_TOOL_NAME } from '../engine/video-tool.js'
import { createWorkBuddySearchProvider } from '../engine/web-search.js'
import { createDeviceProfileLookup, readDeviceSettings, setDeviceMode } from '../engine/device-profile.js'
import { createTuringSdk } from '../engine/turing-sdk.js'
import { resolveCnGateway, WORKBUDDY_CN_BASE_ENV } from '../engine/cn-gateway.js'
import { readProviderRule, PROVIDER_CONFIG_PATH } from './provider-sync.mjs'
import { getSetting, earlyRefreshFor, mediaToolAuthorized, anyMediaToolAuthorized } from './settings.mjs'
import {
  applyStoredSelection, createPoolRuntime, pickNextAccountCredential,
} from './account-runtime.mjs'

export const REGIONS = ['cn', 'global']

/** 影响守护进程行为的进程环境变量；变化时 ensureShimDaemon 需要重启守护进程。 */
const SIGNATURE_ENV_KEYS = [
  'WORKBUDDY_EARLY_REFRESH', 'WORKBUDDY_EARLY_REFRESH_CN', 'WORKBUDDY_EARLY_REFRESH_GLOBAL',
  'WORKBUDDY_AUTO_CHECKIN', 'WORKBUDDY_GROWTH_REDEEM', 'WORKBUDDY_GROWTH_ACTIVITY',
  'WORKBUDDY_CREDIT_FLOOR', 'WORKBUDDY_ACCOUNT_POOL',
  'WORKBUDDY_SEARCH_AGENTIC', 'WORKBUDDY_SEARCH_MAX_CHARS', 'WORKBUDDY_KEEP_PROMPT_LAST',
  'WORKBUDDY_SESSION_CONVERSATION_ID', 'WORKBUDDY_SESSION_TITLE', 'WORKBUDDY_SESSION_TITLE_MODEL',
  'WORKBUDDY_EXTRA_INJECTED_PREFIXES', 'WORKBUDDY_CHANNEL_PERTURBATION',
  'WORKBUDDY_STABLE_CONVERSATION_ID', 'WORKBUDDY_USAGE_IDENTITY', 'WORKBUDDY_WIRE_PROFILE',
  'WORKBUDDY_CN_BASE', 'WORKBUDDY_DEVICE_TOKEN_FILE', 'WORKBUDDY_BODY_REPORT',
  'WORKBUDDY_IMAGE_TOOL_CN', 'WORKBUDDY_IMAGE_TOOL_GLOBAL', 'WORKBUDDY_VIDEO_TOOL_CN', 'WORKBUDDY_VIDEO_TOOL_GLOBAL',
  'WORKBUDDY_CLI_BRIDGE', 'WORKBUDDY_DROP_ALL_THINKING', 'WORKBUDDY_PROBE_INPUT_TOKENS', 'WORKBUDDY_POLL_INTERVAL_MS',
  'WORKBUDDY_AUTO_REFRESH_MULTIPLIERS', 'WORKBUDDY_MULTIPLIER_REFRESH_HOURS', 'WORKBUDDY_AUTH_FILE',
  'WORKBUDDY_DEVICE_MODE', 'WORKBUDDY_DEVICE_SDK_ENABLED',
]
/** 改插件版本时递增，确保升级后首次启动会重启旧版守护进程。 */
const DAEMON_PROTOCOL_REVISION = 'workbuddy-zcode/1.7.9'
export function computeEnvSignature() {
  const payload = [DAEMON_PROTOCOL_REVISION, ...SIGNATURE_ENV_KEYS.map(key => [key, process.env[key] ?? ''])]
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24)
}

/** 生图/生视频工具是否在任一区获得授权（未授权时 MCP 工具列表里不出现）。 */
export function mediaToolEnabled(kind) {
  return anyMediaToolAuthorized(kind)
}

/** 解析后的国内版网关覆盖地址（无效或未设置返回空串）。 */
export function configuredCnBase() {
  const raw = String(getSetting('cnBase') ?? '').trim()
  if (raw === '') return ''
  const resolved = resolveCnGateway(raw)
  return resolved.ok && resolved.overridden ? resolved.base : ''
}
export const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const STATE_DIR = join(homedir(), '.zcode', 'v2', 'workbuddy-zcode')
export const STATE_FILE = join(STATE_DIR, 'state.json')
export const DAEMON_LOG = join(STATE_DIR, 'shim-daemon.log')
export const DAEMON_ENTRY = join(PLUGIN_ROOT, 'lib', 'shim-daemon.mjs')

/** 固定端口候选：provider 配置里 baseUrl 是写死的，端口必须可预测。 */
export const PORT_CANDIDATES = [23119, 23120, 23121, 23122]

/**
 * 兼容代理的候选端口：对外暴露的是这一组，shim 自己留在上面那组。
 * 两段分开，避免代理和 shim 抢同一个端口。
 */
export const PROXY_PORT_CANDIDATES = [23219, 23220, 23221, 23222]

/**
 * 每个区一套独立的守护进程、状态文件与端口段。
 *
 * 为什么必须隔离：国内版与国际版是两个并行供应商（原插件就是这么分的），
 * 一个 provider 只能对应一个 baseUrl，也就只能对应一次登录态。把两区塞进
 * 同一个 shim 会出现「列表里有国际版模型、请求却带国内凭据发出去」。
 * 端口段错开，两个守护进程可以同时在线、互不抢端口。
 */
export const REGION_SPECS = {
  cn: {
    label: '国内版',
    providerId: 'workbuddy-local',
    providerName: 'WorkBuddy 国内版（本机登录态）',
    stateFile: STATE_FILE,
    portCandidates: PORT_CANDIDATES,
    proxyCandidates: PROXY_PORT_CANDIDATES,
  },
  global: {
    label: '国际版',
    providerId: 'workbuddy-global',
    providerName: 'WorkBuddy 国际版（本机登录态）',
    stateFile: join(STATE_DIR, 'state.global.json'),
    portCandidates: [23129, 23130, 23131, 23132],
    proxyCandidates: [23229, 23230, 23231, 23232],
  },
}

export function regionSpec(region) {
  return REGION_SPECS[region] ?? REGION_SPECS.cn
}

/* ─────────────────────────── 环境变量配置 ─────────────────────────── */

/** ZCode 插件没有设置页：原版卡片里的开关/配置用环境变量提供，默认值与卡片默认值一致。 */
export function envFlag(name, defaultValue = false) {
  const raw = process.env[name]
  if (typeof raw !== 'string' || raw.trim() === '') return defaultValue
  const value = raw.trim().toLowerCase()
  if (value === '1' || value === 'true' || value === 'on' || value === 'yes') return true
  if (value === '0' || value === 'false' || value === 'off' || value === 'no') return false
  return defaultValue
}

export function envString(name, defaultValue = '') {
  const raw = process.env[name]
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : defaultValue
}

export function envNumber(name, defaultValue) {
  const raw = envString(name)
  if (raw === '') return defaultValue
  const value = Number(raw)
  return Number.isFinite(value) ? value : defaultValue
}

/* ─────────────────────────── 日志 ─────────────────────────── */

export function createLogger(sink) {
  const emit = (level) => (message) => {
    try { sink?.(level, String(message)) } catch { /* 日志不能反过来影响主流程 */ }
  }
  const logger = {
    info: emit('info'),
    warn: emit('warn'),
    error: emit('error'),
    debug: () => {},
    child: () => logger,
  }
  return logger
}

export const nullLogger = createLogger(() => {})

/* ─────────────────────────── 状态文件 ─────────────────────────── */

export function readState(file = STATE_FILE) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object') return undefined
    if (typeof raw.port !== 'number' || typeof raw.secret !== 'string') return undefined
    if (raw.secret.length < 16) return undefined
    return raw
  } catch { return undefined }
}

export function writeState(state, file = STATE_FILE) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
  renameSync(tmp, file)
}

export function clearState(file = STATE_FILE) {
  try { rmSync(file, { force: true }) } catch { /* ignore */ }
}

/* ─────────────────────── 稳定密钥与目录缓存 ─────────────────────── */

/** 每区一份持久化本地代理密钥：daemon 重启/状态文件丢失时保持不变，避免 ZCode 缓存的 apiKey 失效。 */
function secretFileOf(region) {
  return join(STATE_DIR, `secret.${region}`)
}

function readStoredSecret(region) {
  try {
    const value = readFileSync(secretFileOf(region), 'utf8').trim()
    return value.length >= 16 ? value : undefined
  } catch { return undefined }
}

function persistSecret(region, secret) {
  if (typeof secret !== 'string' || secret.length < 16) return
  try {
    mkdirSync(STATE_DIR, { recursive: true })
    const file = secretFileOf(region)
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, secret, 'utf8')
    renameSync(tmp, file)
  } catch { /* 持久化失败不影响本次启动 */ }
}

/** 每区最近一次成功拉到的实时模型目录（含推理档位/倍率/多模态），网络失败时兜底。 */
function catalogCacheFileOf(region) {
  return join(STATE_DIR, `catalog.${region}.json`)
}

export function readCachedCatalog(region) {
  try {
    const parsed = JSON.parse(readFileSync(catalogCacheFileOf(region), 'utf8'))
    const rows = Array.isArray(parsed) ? parsed : parsed?.rows
    if (!Array.isArray(rows)) return undefined
    const valid = rows.filter(row => row && typeof row === 'object' && typeof row.id === 'string' && row.id !== '')
    return valid.length > 0 ? valid : undefined
  } catch { return undefined }
}

export function writeCachedCatalog(region, rows) {
  try {
    if (!Array.isArray(rows) || rows.length === 0) return
    mkdirSync(STATE_DIR, { recursive: true })
    const file = catalogCacheFileOf(region)
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify({ version: 1, savedAt: new Date().toISOString(), rows }, null, 2), 'utf8')
    renameSync(tmp, file)
  } catch { /* 缓存失败不影响主流程 */ }
}

/**
 * 探测 shim 是否活着。
 *
 * 注意 `/healthz` 在引擎里是在 bearer 校验之后才路由的，所以这里必须带密钥，
 * 不然后台看起来很健康、实际根本没通。
 */
export async function probeHealth(port, secret, timeoutMs = 1200) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`http://127.0.0.1:${port}/healthz`, {
      headers: { Authorization: `Bearer ${secret}` },
      signal: controller.signal,
    })
    if (!res.ok) return false
    const body = await res.json().catch(() => null)
    return body?.ok === true
  } catch { return false }
  finally { clearTimeout(timer) }
}

export function randomSecret() {
  const bytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(bytes)
  return Buffer.from(bytes).toString('base64url')
}

/* ─────────────────────────── 跨区聚合 ─────────────────────────── */

/**
 * 跨区聚合的凭据门面。
 *
 * 原插件一个区一个 store，由宿主按区选。ZCode 侧没有区的概念，所以这里按
 * 「有登录态的先用」聚合：`activeRegion` 记住上次成功的区，让目录与后续请求
 * 保持同一区，避免出现「目录里是国际版模型、实际用国内版凭据去请求」。
 */
function createAggregateStore(client, logger, scope) {
  // scope 给定 = 单区 store：只认这一区的凭据，绝不回退到另一区。
  // 回退会造出最难查的故障——国际版 provider 拿着国内凭据去请求。
  const regions = scope === undefined ? [...REGIONS] : [scope]
  const stores = {}
  for (const region of regions) {
    stores[region] = new WorkBuddyCredentialStore({
      region,
      refresh: credential => client.refreshToken(credential),
      // 5.43.0 无令牌 refresh audit：只记来源分类/哈希账号 id/到期与结果，不记 token/uid/昵称。
      onRefreshAudit: event => {
        try {
          logger.info(`workbuddy: credential refresh ${event.outcome}: path=${event.reason} owner=${event.owner} source=${event.source} account=${event.accountId} file=${event.file} expires=${event.expiresAtMs} early=${event.early}`)
        } catch { /* ignore */ }
      },
      ...(getSetting('authFile') === '' ? {} : { desktopPath: getSetting('authFile') }),
      // 原版「自动刷新即将过期的登录」为 opt-out（默认开），值来自 settings.json
      // （面板/工具可写）或环境变量 WORKBUDDY_EARLY_REFRESH[_CN|_GLOBAL]。
      // 另外原版 5.41.1 起桌面端/导入凭据只读，过期时抛只读错误，不拿它们的
      // refresh token 去上游轮换（#439）。
      earlyRefreshEnabled: () => earlyRefreshFor(region),
    })
  }

  let activeRegion
  let pinned

  const order = () => {
    const head = pinned ?? activeRegion
    if (head === undefined) return [...regions]
    return [head, ...regions.filter(r => r !== head)]
  }

  const pick = async (method, ...args) => {
    const errors = []
    let readOnlyError
    for (const region of order()) {
      try {
        const value = await stores[region][method](...args)
        if (value) { activeRegion = region; return value }
      } catch (error) {
        if (isReadOnlyCredentialError(error)) readOnlyError = error
        errors.push(`${region}: ${error?.message ?? error}`)
      }
    }
    if (errors.length > 0) logger.warn(`workbuddy: 取凭据失败 ${errors.join(' | ')}`)
    // 原版 5.41.1：桌面端/导入凭据已过期且只读时，把只读错误抛给调用方，
    // 而不是静默变成「没有登录」——用户需要知道该去客户端重新登录或重新导入。
    if (method === 'resolve' && readOnlyError !== undefined) throw readOnlyError
    return undefined
  }

  return {
    resolve: () => pick('resolve'),
    current: () => pick('current'),
    async accounts() {
      const all = []
      for (const region of regions) {
        try {
          const list = await stores[region].accounts()
          if (Array.isArray(list)) all.push(...list.map(row => ({ ...row, region })))
        } catch { /* 某区读不出来不影响另一区 */ }
      }
      return all
    },
    /**
     * ZCode 侧不做账号池轮换——轮换是宿主插件的设置项，这里没有对应界面。
     * 返回 undefined 让引擎退化成单次调用，正好等于原插件「无宿主」时的行为。
     */
    async resolveNext() { return undefined },
    demoteEdgeRejectedFile(filePath, domain) {
      let targets
      if (scope !== undefined) targets = [scope]
      else if (typeof domain === 'string' && domain !== '') {
        const matched = regionOf(domain)
        targets = stores[matched] === undefined ? regions : [matched]
      } else targets = activeRegion === undefined ? regions : [activeRegion]
      for (const region of targets) {
        try { stores[region].demoteEdgeRejectedFile(filePath) } catch { /* ignore */ }
      }
    },
    getActiveRegion() { return activeRegion },
    getScope() { return scope },
    setPinnedRegion(region) {
      pinned = regions.includes(region) ? region : undefined
    },
    getPinnedRegion() { return pinned },
    stores,
  }
}

/** 升级兜底：从现有 provider_config 的模型规则还原一份目录行（含推理档位/看图等）。 */
function catalogRowsFromProviderRules(region) {
  try {
    const existing = JSON.parse(readFileSync(PROVIDER_CONFIG_PATH, 'utf8'))
    const providerId = regionSpec(region).providerId
    const manual = existing?.config?.modelConfigRules?.manualProviderModelRules
    if (!Array.isArray(manual)) return undefined
    const rows = []
    for (const rule of manual) {
      if (rule?.providerId !== providerId || typeof rule?.modelId !== 'string') continue
      const p = rule.config?.properties ?? {}
      const values = Array.isArray(rule.config?.optionSpecs?.reasoningLevel?.values)
        ? rule.config.optionSpecs.reasoningLevel.values
        : []
      const efforts = values.filter(v => v !== 'off' && v !== 'default')
      const row = {
        id: rule.modelId,
        name: rule.modelId,
        contextWindow: Number.isInteger(p.contextWindow) && p.contextWindow > 0 ? p.contextWindow : 128_000,
        maxTokens: Number.isInteger(rule.config?.optionSpecs?.maxOutputTokens?.max)
          ? rule.config.optionSpecs.maxOutputTokens.max
          : 8192,
        supportsImages: p.inputFormat?.supportsImage === true,
        supportsToolCall: p.supportsJsonSchemaOutput === true,
      }
      if (efforts.length > 0 || values.includes('off')) {
        row.reasoning = {
          ...(efforts.length > 0 ? { supportedEfforts: efforts } : {}),
          canDisableThinking: values.includes('off'),
        }
      }
      rows.push(row)
    }
    return rows.length > 0 ? rows : undefined
  } catch { return undefined }
}

function createAggregateCatalog(store, logger, scope) {
  const regions = scope === undefined ? [...REGIONS] : [scope]
  const catalogs = {}
  for (const region of regions) {
    const catalog = new WorkBuddyCatalog(region)
    // 先用上次成功拉到的实时目录（保留推理档位/倍率等元数据），刷新成功后再覆盖；
    // 升级后首次运行没有缓存文件时，从现有模型规则还原目录行。
    const cached = readCachedCatalog(region) ?? catalogRowsFromProviderRules(region)
    if (cached !== undefined) {
      try { catalog.set(cached, 'upstream') } catch { /* 缓存坏了退回静态兜底 */ }
    }
    catalogs[region] = catalog
  }
  let lastSync = 0

  /** 跟着活动区走：有活动区就先只给那一区，避免跨区混排模型。 */
  const order = () => {
    const active = store.getActiveRegion()
    return active === undefined ? [...regions] : [active, ...regions.filter(r => r !== active)]
  }

  const facade = {
    current() {
      const rows = []
      const seen = new Set()
      for (const region of order()) {
        const list = catalogs[region].current() ?? []
        for (const row of list) {
          if (!row?.id || seen.has(row.id)) continue
          seen.add(row.id)
          rows.push(row)
        }
        // 活动区已经有内容就不再掺另一区的模型。
        if (rows.length > 0 && store.getActiveRegion() !== undefined) break
      }
      return rows
    },
    hasLiveRoster() {
      return order().some((region) => {
        try { return catalogs[region].hasLiveRoster() === true } catch { return false }
      })
    },
    set(models, origin = 'upstream', degraded) {
      for (const region of regions) {
        try { catalogs[region].set(models, origin, degraded) } catch { /* 单区失败不阻塞 */ }
      }
      lastSync = Date.now()
    },
    degradation() {
      for (const region of order()) {
        try {
          const d = catalogs[region].degradation()
          if (d !== undefined) return { region, ...d }
        } catch { /* ignore */ }
      }
      return undefined
    },
    get lastSync() { return lastSync },
    raw: catalogs,
  }

  /** 从上游拉一次真实模型目录。失败只记日志，绝不清空已有目录。 */
  facade.refresh = async (client, signal) => {
    const credential = await store.resolve()
    if (!credential) {
      logger.warn('workbuddy: 刷新模型目录跳过——没有可用凭据')
      return facade.current()
    }
    try {
      const roster = await client.fetchModels(credential, signal, [])
      const rows = Array.isArray(roster) ? roster : (roster?.models ?? [])
      const degraded = !Array.isArray(roster) && roster?.degraded !== undefined ? roster.degraded : undefined
      if (rows.length > 0) {
        const matched = regionOf(String(credential.domain ?? ''))
        const cacheRegion = scope ?? (catalogs[matched] !== undefined ? matched : regions[0])
        let finalRows = rows
        if (degraded !== undefined && cacheRegion !== undefined) {
          // 上游两个通道只成功了一个（降级回答）：把本地缓存/现有目录里缺的行补回来，
          // 避免一次通道抖动把供应商模型列表和推理规则缩水。
          const cached = readCachedCatalog(cacheRegion) ?? (() => {
            try { return catalogs[cacheRegion]?.current?.() ?? [] } catch { return [] }
          })()
          const byId = new Map(rows.map(row => [row?.id, row]).filter(([id]) => typeof id === 'string' && id !== ''))
          let added = 0
          for (const row of cached) {
            if (!row || typeof row.id !== 'string' || byId.has(row.id)) continue
            byId.set(row.id, row)
            added += 1
          }
          if (added > 0) finalRows = [...byId.values()]
          logger.warn(`workbuddy: ${cacheRegion} 模型目录降级（缺 ${degraded.missing}），已用本地缓存补齐 ${added} 条 -> ${finalRows.length} 条`)
        }
        facade.set(finalRows)
        if (cacheRegion !== undefined) writeCachedCatalog(cacheRegion, finalRows)
      }
      return facade.current()
    } catch (error) {
      logger.warn(`workbuddy: 刷新模型目录失败 ${error?.message ?? error}`)
      return facade.current()
    }
  }

  return facade
}

/* ─────────────────────────── 引擎 ─────────────────────────── */

/**
 * 建立进程内引擎：客户端、凭据、目录、两个工具、搜索 provider。
 * 不含 shim——shim 由 ensureShimDaemon 单独管。
 */
export async function createEngine(options = {}) {
  const logger = options.logger ?? nullLogger
  const region = options.region === undefined ? undefined : (REGION_SPECS[options.region] ? options.region : undefined)

  // 构造签名已核对：constructor(onFallback, identity = {}, options = {})
  // 设备档案 / 真实设备 SDK / 设备 token 文件与原版保持同一条链路：
  // 默认虚拟档；真实档需要本机 SDK（默认关闭），拿不到时按引擎约定不伪造设备头。
  const deviceProfiles = createDeviceProfileLookup()
  // 设备档位/真实 SDK 开关：默认 virtual、不触碰第三方原生模块；开启后才会取真实 token。
  try {
    const desiredMode = getSetting('deviceMode')
    const currentDevice = await readDeviceSettings().catch(() => undefined)
    if (currentDevice !== undefined && currentDevice.mode !== desiredMode) await setDeviceMode(desiredMode)
  } catch { /* 设备档位写入失败不阻塞引擎 */ }
  const sdkEnabled = getSetting('deviceSdkEnabled') === true
  const turing = sdkEnabled ? createTuringSdk({ dirSource: () => deviceProfiles.sdkDir() }) : undefined
  let warnedCnBase = ''
  const cnBase = () => {
    const configured = typeof options.cnBase === 'string' && options.cnBase.trim() !== '' ? options.cnBase : getSetting('cnBase')
    const raw = String(configured ?? '').trim()
    if (raw === '') return ''
    const resolved = resolveCnGateway(raw)
    if (!resolved.ok) {
      const key = `${resolved.reason}:${resolved.value}`
      if (warnedCnBase !== key) {
        warnedCnBase = key
        logger.warn(`workbuddy: 忽略 ${WORKBUDDY_CN_BASE_ENV}=${resolved.value}（${resolved.reason}）`)
      }
      return ''
    }
    return resolved.overridden ? resolved.base : ''
  }
  let storeRef
  // 与原版卡片默认值一致：stableConversationId 默认开（路线 A，复用上游前缀缓存），
  // usageIdentity 默认关，wireProfile 默认 balanced；均可用环境变量覆盖。
  const wireProfile = getSetting('wireProfile')
  const identity = {
    stableConversationId: getSetting('stableConversationId'),
    usageIdentity: getSetting('usageIdentity') === true,
    ...(wireProfile === 'conservative' || wireProfile === 'balanced' ? { profile: wireProfile } : {}),
  }
  const client = new WorkBuddyUpstreamClient(
    (message) => logger.warn(`workbuddy: ${message}`),
    identity,
    {
      cnBase,
      // 5.43.6/5.43.12：国际版目录对齐 WorkBuddy AI 桌面客户端 roster（默认 desktop）。
      globalCatalogMode: 'desktop',
      // 5.43.12：临期窗口可由每区 expiringSoonDays 覆盖（默认 3 天；0 关闭临期优先）。
      expiringSoonWindowMsOf: credential => {
        const r = regionOf(String(credential?.domain ?? '')) === 'global' ? 'global' : 'cn'
        const days = Number(getSetting(r === 'global' ? 'expiringSoonDaysGlobal' : 'expiringSoonDaysCn'))
        return Number.isFinite(days) && days >= 0 ? days * 86_400_000 : 3 * 86_400_000
      },
      // edge-auth 401 只降级被拒的那份凭据文件，让同账号的 vault 凭据接管（#404）。
      onGatewayAuth: (provenance) => {
        try { storeRef?.demoteEdgeRejectedFile(provenance?.filePath, provenance?.domain) } catch { /* ignore */ }
      },
      deviceProfiles,
      ...(turing === undefined ? {} : { realDevice: turing.tokens }),
      deviceTokenFile: getSetting('deviceTokenFile'),
      deviceTokenTtlMs: getSetting('deviceTokenTtlMs'),
    },
  )

  const store = createAggregateStore(client, logger, region)
  storeRef = store
  for (const r of (region === undefined ? [...REGIONS] : [region])) {
    const regionalStore = store.stores?.[r]
    if (regionalStore !== undefined) await applyStoredSelection(regionalStore, r, logger)
  }
  const poolRuntimes = {}
  const runtimeFor = (r) => (poolRuntimes[r] ??= createPoolRuntime({ region: r, logger }))
  const regionStoreOf = (credential) => {
    if (!credential) return undefined
    const regions = region === undefined ? [...REGIONS] : [region]
    const matched = regionOf(String(credential.domain ?? ''))
    const candidates = regions.includes(matched) ? [matched] : regions
    for (const key of candidates) {
      const candidate = store.stores?.[key]
      if (candidate !== undefined && typeof candidate.refreshAfterSessionDead === 'function') return candidate
    }
    return undefined
  }
  const catalog = createAggregateCatalog(store, logger, region)

  let credential
  let credentialError
  try {
    credential = await store.resolve()
  } catch (error) {
    credentialError = error
    credential = undefined
    if (!isReadOnlyCredentialError(error)) logger.warn(`workbuddy: 解析凭据失败 ${error?.message ?? error}`)
  }

  // 单区引擎：这一区没登录就明确标成不可用，别把静态 fallback 当成本区模型
  // 端出去（否则会出现「选择器里有国际版模型、一发就报错」）。
  if (region !== undefined) {
    try { catalog.raw?.[region]?.setRegionUsable?.(credential !== undefined) } catch { /* 老引擎没有这个方法 */ }
  }

  const explainCredentialError = (error) => {
    if (!isReadOnlyCredentialError(error)) return error
    const owner = error?.owner
    return new Error(owner === 'import'
      ? 'WorkBuddy 导入的凭据已过期且只读，无法自动续期；请重新导入一份有效凭据后再试。'
      : 'WorkBuddy 桌面端登录已过期且只读，插件不会自动续期；请在 WorkBuddy 桌面端重新登录后再试。')
  }
  const providerEnabledOf = (r) => {
    try {
      const rule = readProviderRule({ region: r })
      return rule === undefined ? true : rule.enabled !== false
    } catch { return true }
  }
  const mediaRegions = () => (region === undefined ? [...REGIONS] : [region])
  /** 逐区授权：只有「该区开着对应授权 + 供应商未被关闭 + 有可用凭据」的区参与。 */
  const mediaCredentialFor = async (kind) => {
    let readOnlyError
    for (const r of mediaRegions()) {
      if (!mediaToolAuthorized(kind, r)) continue
      if (!providerEnabledOf(r)) continue
      const regionalStore = store.stores?.[r]
      if (regionalStore === undefined) continue
      try {
        const found = await regionalStore.resolve()
        if (found !== undefined) return found
      } catch (error) {
        if (isReadOnlyCredentialError(error)) readOnlyError = error
        // 未登录或临时错误：尝试下一个已授权区
      }
    }
    if (readOnlyError !== undefined) throw explainCredentialError(readOnlyError)
    return undefined
  }
  const mediaNextCredential = async (kind, current, code, tried) => {
    if (getSetting('accountPool') !== true) return undefined
    const targetRegion = region ?? regionOf(String(current?.domain ?? ''))
    if (!mediaToolAuthorized(kind, targetRegion)) return undefined
    if (!providerEnabledOf(targetRegion)) return undefined
    const targetStore = store.stores?.[targetRegion]
    if (targetStore === undefined) return undefined
    const next = await pickNextAccountCredential(runtimeFor(targetRegion), {
      store: targetStore,
      client,
      excludeAccountIds: Array.isArray(tried) ? tried : [],
      allowFetchCredits: true,
    })
    if (next !== undefined) logger.warn(`workbuddy: 媒体工具账号失败（${String(code ?? '')}），切换到下一个账号重试`)
    return next
  }
  const preferredImageModel = options.preferredImageModel ?? ((credential, tag) => {
    if (tag !== 'text-to-image') return undefined
    const r = regionOf(String(credential?.domain ?? '')) === 'global' ? 'global' : 'cn'
    const picked = getSetting(r === 'cn' ? 'preferredImageModelCn' : 'preferredImageModelGlobal')
    return typeof picked === 'string' && picked.trim() !== '' ? picked.trim() : undefined
  })
  const preferredVideoModel = options.preferredVideoModel ?? ((credential, tag) => {
    const r = regionOf(String(credential?.domain ?? '')) === 'global' ? 'global' : 'cn'
    let key = ''
    if (tag === 'text-to-video') key = r === 'cn' ? 'preferredVideoTextCn' : 'preferredVideoTextGlobal'
    else if (tag === 'image-to-video') key = r === 'cn' ? 'preferredVideoImageCn' : 'preferredVideoImageGlobal'
    if (key === '') return undefined
    const picked = getSetting(key)
    return typeof picked === 'string' && picked.trim() !== '' ? picked.trim() : undefined
  })
  const baseMediaDeps = {
    listMediaModels: (cred, signal) => client.fetchMediaModels(cred, signal),
    logger,
  }

  const engine = {
    client, store, catalog, logger,
    credential,
    loggedIn: credential !== undefined,
    // 桌面端/导入凭据已过期且只读：仍算「有登录文件」但 resolver 抛只读错误，
    // 状态与工具文案要区分「未登录」和「登录已过期（只读，不能自动续期）」。
    credentialExpired: isReadOnlyCredentialError(credentialError),
    credentialError: credentialError === undefined ? undefined : String(credentialError?.message ?? credentialError),
    domain: credential?.domain,
    uid: credential?.uid,
  }

  try {
    engine.imageTool = createImageTool({
      ...baseMediaDeps,
      resolveCredential: () => mediaCredentialFor('image'),
      resolveNextCredential: (current, code, tried) => mediaNextCredential('image', current, code, tried),
      preferredImageModel,
      generateImage: (cred, request, signal) => client.generateImage(cred, request, signal),
      editImage: (cred, request, signal) => client.editImage(cred, request, signal),
    })
  } catch (error) { logger.warn(`workbuddy: 生图工具装配失败 ${error?.message ?? error}`) }

  try {
    engine.videoTool = createVideoTool({
      ...baseMediaDeps,
      resolveCredential: () => mediaCredentialFor('video'),
      resolveNextCredential: (current, code, tried) => mediaNextCredential('video', current, code, tried),
      preferredVideoModel,
      submitVideo: (cred, request, signal) => client.submitVideo(cred, request, signal),
      pollVideoTask: (cred, taskId, signal) => client.pollVideoTask(cred, taskId, signal),
      downloadVideo: (cred, url, signal) => client.downloadVideo(cred, url, signal),
    })
  } catch (error) { logger.warn(`workbuddy: 生视频工具装配失败 ${error?.message ?? error}`) }

  try {
    engine.searchProvider = createWorkBuddySearchProvider({
      // 这三个是 getter：引擎内部调用 deps.agentic?.() / deps.cnBase?.() / deps.maxContentChars?.()
      agentic: () => options.agenticSearch === true || getSetting('searchAgentic') === true,
      cnBase,
      maxContentChars: () => options.maxContentChars ?? getSetting('searchMaxChars'),
      fetcher: globalThis.fetch,
      logger,
      // 原版 5.41.1（#439）：搜索重试的续期也走凭据库的 owner 闸门——可续期来源
      // 刷新并写回本区 vault，桌面来源只重读，导入来源只读报错，绝不绕过凭据库
      // 直接拿桌面/导入凭据的 refresh token 去上游轮换。
      refreshToken: cred => regionStoreOf(cred)?.refreshAfterSessionDead(cred) ?? client.refreshToken(cred),
      resolveCredential: llmProvider => store.resolve(llmProvider).catch((error) => { throw explainCredentialError(error) }),
    })
  } catch (error) { logger.warn(`workbuddy: 搜索 provider 装配失败 ${error?.message ?? error}`) }

  return engine
}

export const TOOL_NAMES = {
  image: WORKBUDDY_IMAGE_TOOL_NAME,
  video: WORKBUDDY_VIDEO_TOOL_NAME,
  search: 'workbuddy_web_search',
}

/* ─────────────────────────── shim 守护进程 ─────────────────────────── */

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

/**
 * 跨进程启动锁：多个 ZCode 会话同时启动时，只让一个去拉起守护进程，其余等它就绪后复用。
 * 返回 release 函数；超时未拿到锁返回 undefined（调用方退回「尽力而为」继续启动）。
 */
async function acquireDaemonLock(lockFile, waitMs) {
  mkdirSync(dirname(lockFile), { recursive: true })
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    try {
      const fd = openSync(lockFile, 'wx')
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8')
      } finally { closeSync(fd) }
      return () => {
        try {
          const info = JSON.parse(readFileSync(lockFile, 'utf8'))
          if (info?.pid === process.pid) rmSync(lockFile, { force: true })
        } catch { /* 已经不在或坏了 */ }
      }
    } catch (error) {
      if (error?.code !== 'EEXIST') return undefined
      try {
        const info = JSON.parse(readFileSync(lockFile, 'utf8'))
        const age = Date.now() - (Number(info?.at) || 0)
        let alive = false
        if (Number.isInteger(info?.pid)) {
          try { process.kill(info.pid, 0); alive = true } catch { alive = false }
        }
        if (!alive || age > 90_000) { rmSync(lockFile, { force: true }); continue }
      } catch {
        try { rmSync(lockFile, { force: true }) } catch { /* ignore */ }
        continue
      }
      await sleep(250)
    }
  }
  return undefined
}

/**
 * 确保常驻 shim 在跑，返回 { port, secret, baseUrl, spawned, pid }。
 *
 * 端口由守护进程自己写进状态文件——引擎的 `listenOnClientReachablePort` 在客户端
 * 拒绝某端口时会自己重掷，实际端口不一定等于我们请求的那个。所以这里不猜端口，
 * 只轮询状态文件里「pid 等于我们刚起的进程」的记录，再对它做健康检查。
 */
export async function ensureShimDaemon(options = {}) {
  const logger = options.logger ?? nullLogger
  const timeoutMs = options.timeoutMs ?? 20_000
  const region = options.region === undefined ? 'cn' : options.region
  const spec = regionSpec(region)
  const stateFile = spec.stateFile

  const reuse = (state) => ({
    region,
    port: state.port,
    secret: state.secret,
    baseUrl: `http://127.0.0.1:${state.port}`,
    spawned: false,
    pid: state.pid,
  })

  const expectedSignature = computeEnvSignature()
  const signatureMatches = (state) => state?.envSignature === expectedSignature
  const validSecret = value => typeof value === 'string' && value.length >= 16
  const ruleSecret = (() => {
    try { return readProviderRule({ region })?.config?.access?.apiKey } catch { return undefined }
  })()
  const secretMatchesRule = (value) => !validSecret(ruleSecret) || value === ruleSecret
  const stopDaemon = async (pid) => {
    if (!Number.isInteger(pid)) return
    try { process.kill(pid) } catch { /* 已退出 */ }
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      let alive = false
      try { process.kill(pid, 0); alive = true } catch { alive = false }
      if (!alive) break
      await sleep(150)
    }
    await sleep(250)
  }
  let preferredPort
  let preferredSecret
  const existing = readState(stateFile)
  if (existing) {
    const healthy = await probeHealth(existing.port, existing.secret)
    if (healthy && signatureMatches(existing) && secretMatchesRule(existing.secret)) {
      // 正常复用：顺手补齐持久化密钥文件，供下次状态丢失时沿用。
      if (validSecret(existing.secret)) persistSecret(region, existing.secret)
      return reuse(existing)
    }
    // 注意 state.port 是兼容代理的对外端口，state.shimPort 才是引擎端点端口；
    // 重启时优先复用引擎端口，避免把引擎端点绑到原代理端口上。
    preferredPort = Number.isInteger(existing.shimPort) && existing.shimPort > 0 ? existing.shimPort : undefined
    preferredSecret = existing.secret
    if (healthy) {
      // 插件级环境配置（userConfig/env）变了，或密钥与 provider_config 里的不一致：
      // 重启守护进程；优先复用原端口并采用 provider_config 的 apiKey（ZCode 可能已缓存）。
      logger.info(healthy && !secretMatchesRule(existing.secret)
        ? `workbuddy: ${spec.label} 密钥与 provider 配置不一致，重启 shim 守护进程`
        : `workbuddy: ${spec.label} 配置已变化，重启 shim 守护进程`)
      await stopDaemon(existing.pid)
      clearState(stateFile)
    }
  }

  const lockFile = join(STATE_DIR, `daemon.${region}.lock`)
  const release = await acquireDaemonLock(lockFile, options.lockWaitMs ?? 25_000)
  if (release === undefined) logger.warn(`workbuddy: ${spec.label} 获取启动锁超时，仍尝试拉起守护进程`)
  try {
    // 等锁期间别的会话可能已经把守护拉起来并写好状态文件。
    let again = readState(stateFile)
    if (again && await probeHealth(again.port, again.secret) && signatureMatches(again) && secretMatchesRule(again.secret)) {
      if (validSecret(again.secret)) persistSecret(region, again.secret)
      return reuse(again)
    }
    if (again && await probeHealth(again.port, again.secret)) {
      // 并发启动留下的旧密钥实例：停掉后按 provider_config 的密钥重启。
      await stopDaemon(again.pid)
      clearState(stateFile)
      again = undefined
    }

    if (preferredPort === undefined && again !== undefined) {
      preferredPort = Number.isInteger(again.shimPort) && again.shimPort > 0 ? again.shimPort : undefined
      preferredSecret = again.secret
    }
    // 密钥必须稳定：provider_config 里已经写着的 apiKey（ZCode 可能已缓存在内存里）
    // 优先沿用；其次状态文件、持久化密钥文件；都没有才生成新的并落盘。
    const stableSecret = [ruleSecret, again?.secret, preferredSecret, readStoredSecret(region)].find(validSecret)
    const secret = stableSecret ?? randomSecret()
    persistSecret(region, secret)
    // 先抹掉旧状态：否则轮询会把上一次的端口当成本次的结果。
    clearState(stateFile)

    const portCandidates = preferredPort === undefined
      ? spec.portCandidates
      : [preferredPort, ...spec.portCandidates.filter(p => p !== preferredPort)]
    for (const port of portCandidates) {
      const child = spawn(
        process.execPath,
        [DAEMON_ENTRY, '--port', String(port), '--secret', secret, '--state', stateFile, '--region', region],
        {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
          env: { ...process.env, WORKBUDDY_ZCODE_DAEMON: '1' },
        },
      )
      child.unref()

      const deadline = Date.now() + timeoutMs
      let settled
      while (Date.now() < deadline) {
        await sleep(300)
        const state = readState(stateFile)
        if (state && state.pid === child.pid && await probeHealth(state.port, state.secret, 800)) {
          settled = state
          break
        }
        if (child.exitCode !== null && child.exitCode !== 0) break
      }

      if (settled) {
        logger.info(`workbuddy: ${spec.label} shim 守护进程就绪 :${settled.port}`)
        return {
          region,
          port: settled.port,
          secret: settled.secret,
          baseUrl: `http://127.0.0.1:${settled.port}`,
          spawned: true,
          pid: child.pid,
        }
      }

      logger.warn(`workbuddy: ${spec.label} shim 在 :${port} 没起来，换下一个候选端口`)
      try { process.kill(child.pid) } catch { /* 已经退了 */ }
      const current = readState(stateFile)
      if (current === undefined || current.pid === child.pid) clearState(stateFile)
    }

    logger.error(`workbuddy: ${spec.label} 所有候选端口都没能起 shim 守护进程`)
    return undefined
  } finally {
    release?.()
  }
}

export function stopShimDaemon(region = 'cn') {
  const stateFile = regionSpec(region).stateFile
  const state = readState(stateFile)
  if (state?.pid !== undefined) {
    try { process.kill(state.pid) } catch { /* 已退出 */ }
  }
  clearState(stateFile)
}

export { existsSync }
