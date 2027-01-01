/**
 * 多账号运行时：账号池成员过滤、积分安全线、持久化探测/余额、冷却与失败换号。
 *
 * 复用引擎的 account-pool.js（rankPool / exclusionOf / effectiveMembersOf）与
 * account-pool-store.js（probes / credits / rotation 持久化），只补 ZCode 侧
 * 缺少的：显式账号选择、成员与排序设置、批量测试结果落盘、请求前选号。
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isExpiredReadOnlyOwner } from '../engine/credential-owner.js'
import {
  TRANSPORT_COOLDOWN_MS,
  effectiveMembersOf,
  rankPool,
  resolveProbeModel,
} from '../engine/account-pool.js'
import {
  readPoolProbes,
  writePoolProbes,
  readPoolCredits,
  writePoolCredits,
  writePoolRotation,
} from '../engine/account-pool-store.js'
import { outcomeOfFailure, cooldownOf, redactUpstreamText } from '../engine/probe.js'
import { recordLedgerReading } from './ledger.mjs'
import {
  STATE_DIR, selectedAccountFor, creditFloorFor, accountPoolFor, getSetting, parseIdListSetting,
} from './settings.mjs'

export function createPoolRuntime({ region, logger } = {}) {
  return {
    region,
    logger,
    rotatedId: undefined,
    lastSelection: undefined,
  }
}

export function accountRowUsable(row, nowMs = Date.now()) {
  if (!row || typeof row !== 'object') return false
  const owner = row.credentialOwner ?? 'unknown'
  const expires = row.tokenExpiresAtMs
  return !isExpiredReadOnlyOwner(owner, expires, nowMs)
}

/** 某区账号池偏好（成员/排序/测试模型/安全线）。成员为空表示本机全部账号。 */
export function regionPoolPreferences(region) {
  const suffix = region === 'global' ? 'Global' : 'Cn'
  return {
    enabled: accountPoolFor(),
    memberAccountIds: parseIdListSetting(getSetting(`poolMembers${suffix}`)),
    orderAccountIds: parseIdListSetting(getSetting(`poolOrder${suffix}`)),
    probeModel: getSetting(`probeModel${suffix}`),
    creditFloor: creditFloorFor(),
    expiringSoonDays: Number(getSetting(`expiringSoonDays${suffix}`)) || 0,
  }
}

/** 某区参与账号池的账号行（成员设置为空时返回全部本机账号）。 */
export async function poolAccountRows(region, store) {
  let rows = []
  try { rows = await store.accounts() } catch { rows = [] }
  if (!Array.isArray(rows)) return []
  const prefs = regionPoolPreferences(region)
  if (prefs.memberAccountIds.length === 0) return rows
  const byId = new Map(rows.map(row => [row.id, row]))
  return effectiveMembersOf(rows.map(row => row.id), new Set(prefs.memberAccountIds))
    .map(id => byId.get(id))
    .filter(row => row !== undefined)
}

function poolCreditsOf(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.total !== 'number') return undefined
  const out = {
    total: raw.total,
    expiringSoon: typeof raw.expiringSoon === 'number' ? raw.expiringSoon : 0,
  }
  for (const key of ['nearestExpiryMs', 'resettingSoon', 'nearestResetMs']) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key])) out[key] = raw[key]
  }
  if (Array.isArray(raw.packages)) {
    out.packages = raw.packages
      .filter(pkg => pkg && typeof pkg === 'object')
      .map(pkg => ({
        monthly: pkg.monthly === true,
        remain: typeof pkg.remain === 'number' ? pkg.remain : 0,
        ...(typeof pkg.refreshAtMs === 'number' && Number.isFinite(pkg.refreshAtMs) ? { refreshAtMs: pkg.refreshAtMs } : {}),
      }))
  }
  return out
}

/** 为一个或多个账号读取积分并写入共享池文件（只读，不花积分）。 */
export async function fetchPoolCredits(runtime, { store, client, rows } = {}) {
  const list = Array.isArray(rows) ? rows : await poolAccountRows(runtime.region, store)
  const readings = []
  await Promise.all(list.map(async (row) => {
    if (typeof row?.id !== 'string' || row.id === '') return
    try {
      const credential = await store.credentialForUse(row.id)
      if (credential === undefined) return
      const startedAtMs = Date.now()
      const raw = await client.fetchCredits(credential)
      await recordLedgerReading(runtime.region, row.id, raw)
      const credits = poolCreditsOf(raw)
      if (credits !== undefined) readings.push({ accountId: row.id, atMs: startedAtMs, credits })
    } catch { /* 单账号读取失败不影响其他账号 */ }
  }))
  if (readings.length > 0) await writePoolCredits(runtime.region, readings)
  return readings
}

async function buildPoolMembers(region, rows) {
  const probes = await readPoolProbes(region).catch(() => ({}))
  const creditsMap = await readPoolCredits(region).catch(() => ({}))
  return rows.map(row => ({
    account: {
      id: row.id,
      accountName: row.accountName || '',
      ...(row.enterprise === true ? { enterprise: true } : {}),
      credentialOwner: row.credentialOwner,
    },
    ...(creditsMap[row.id]?.credits === undefined ? {} : { credits: creditsMap[row.id].credits }),
    ...(probes[row.id] === undefined ? {} : { probe: probes[row.id] }),
    ...(typeof row.tokenExpiresAtMs === 'number' ? { tokenExpiresAtMs: row.tokenExpiresAtMs } : {}),
    ...(typeof row.credentialIssuedAtMs === 'number' ? { tokenIssuedAtMs: row.credentialIssuedAtMs } : {}),
  }))
}

/**
 * 按引擎 rankPool 排序本区账号池成员，返回未被排除且不在 excludeAccountIds 中的账号行
 * （顺序即推荐顺序）。`allowFetchCredits` 为 true 时会先刷新余额快照（批量测试/换号时用）。
 */
export async function rankPoolAccounts(runtime, {
  store, client, excludeAccountIds = [], allowFetchCredits = false, nowMs = Date.now(),
} = {}) {
  const prefs = regionPoolPreferences(runtime.region)
  let rows = await poolAccountRows(runtime.region, store)
  const rowMap = new Map(rows.map(row => [row.id, row]))
  if (allowFetchCredits) {
    await fetchPoolCredits(runtime, { store, client, rows })
  }
  const members = await buildPoolMembers(runtime.region, rows)
  const incumbent = rows.find(row => row.selected === true)?.id
  const ranked = rankPool(members, nowMs, prefs.orderAccountIds, incumbent, prefs.creditFloor, prefs.expiringSoonDays)
  const excluded = new Set(excludeAccountIds)
  return ranked
    .filter(entry =>
      entry.excludedBy === undefined
      && !excluded.has(entry.account.id)
      && accountRowUsable(rowMap.get(entry.account.id), nowMs))
    .map(entry => rowMap.get(entry.account.id))
    .filter(row => row !== undefined)
}

/** 换号/失败重试：取下一个可用账号的凭据；无候选返回 undefined。 */
export async function pickNextAccountCredential(runtime, {
  store, client, excludeAccountIds = [], allowFetchCredits = true,
} = {}) {
  const rows = await rankPoolAccounts(runtime, { store, client, excludeAccountIds, allowFetchCredits })
  for (const row of rows) {
    try {
      const credential = await store.credentialForUse(row.id)
      if (credential !== undefined) return credential
    } catch { /* 该账号凭据不可用（例如只读过期），继续下一个 */ }
  }
  return undefined
}

/**
 * 把 settings.json 里的显式账号选择应用到 store；账号已不在本机登录列表时回落默认
 * 并记一条日志。
 */
export async function applyStoredSelection(store, region, logger) {
  const wanted = selectedAccountFor(region)
  if (!wanted) {
    try { store.selectAccount(undefined) } catch { /* ignore */ }
    return ''
  }
  let rows = []
  try { rows = await store.accounts() } catch { rows = [] }
  if (!Array.isArray(rows) || !rows.some(row => row?.id === wanted)) {
    try { store.selectAccount(undefined) } catch { /* ignore */ }
    logger?.warn?.(`workbuddy: 保存的账号 ${wanted} 不在本机登录列表中，已回落自动选择`)
    return ''
  }
  try { store.selectAccount(wanted) } catch { /* ignore */ }
  return wanted
}

/**
 * 请求前同步账号池选号：开启多账号自动换号时，按引擎 rankPool 选出当前最佳账号
 * （积分到期优先、手工顺序、安全线、探测冷却）并设为运行时轮换账号；关闭时清掉轮换。
 * 只读本地池快照，不在每个请求上打上游。
 */
export async function preparePoolRotation(runtime, { store, client } = {}) {
  if (!accountPoolFor()) {
    if (runtime.rotatedId !== undefined) {
      try { store.setRotatedAccount(undefined) } catch { /* ignore */ }
      runtime.rotatedId = undefined
    }
    return
  }
  const region = runtime.region
  let rows = []
  try { rows = await poolAccountRows(region, store) } catch { rows = [] }
  const nowMs = Date.now()
  const prefs = regionPoolPreferences(region)
  const members = await buildPoolMembers(region, rows)
  const incumbent = rows.find(row => row.selected === true)?.id
  const ranked = rankPool(members, nowMs, prefs.orderAccountIds, incumbent, prefs.creditFloor, prefs.expiringSoonDays)
  const winner = ranked.find(entry => entry.excludedBy === undefined)?.account.id
  try { store.setRotatedAccount(winner) } catch { /* ignore */ }
  const previous = runtime.rotatedId
  runtime.rotatedId = winner
  if ((winner ?? '') !== (incumbent ?? '')) {
    void writePoolRotation(region, winner ?? '', nowMs).catch(() => {})
  }
  if (previous !== winner) {
    const name = rows.find(row => row.id === winner)?.accountName || winner || '默认账号'
    runtime.logger?.warn?.(`workbuddy: 账号池选号 → ${name}`)
  }
}

/**
 * 记录一次请求失败到池探测文件（source=live-request），让后续选号避开该账号。
 * 规则与上游 recordAccountFailure 一致：仅在池开启时记录；客户端错误/取消不记；
 * 传输失败只在真实 fetch failed 时写入短冷却；传输瞬时失败不覆盖结论性旧记录。
 */
export async function markAccountFailure(runtime, accountId, failure) {
  if (!runtime || typeof accountId !== 'string' || accountId === '') return
  if (!accountPoolFor()) return
  if (!failure || failure.kind === 'client') return
  const status = Number.isFinite(failure.status) ? failure.status : 0
  const message = String(failure.message ?? '')
  const transport = status === 0
  if (transport) {
    if (message === 'cancelled before send') return
    if (!/transport error:.*fetch failed/iu.test(message)) return
    const existing = (await readPoolProbes(runtime.region).catch(() => ({})))[accountId]
    if (existing !== undefined
      && (existing.outcome === 'out-of-credit'
        || existing.outcome === 'credential-rejected'
        || existing.outcome === 'account-restricted')) return
  }
  const prefs = regionPoolPreferences(runtime.region)
  if (prefs.memberAccountIds.length > 0 && !prefs.memberAccountIds.includes(accountId)) return
  const outcome = transport ? 'unavailable' : outcomeOfFailure(status, message)
  const cooled = cooldownOf({ outcome, retryAfter: null, nowMs: Date.now(), body: message })
  const retryAtMs = transport ? Date.now() + TRANSPORT_COOLDOWN_MS : cooled.retryAtMs
  const text = message === '' ? '' : redactUpstreamText(message)
  await writePoolProbes(runtime.region, {
    [accountId]: {
      outcome,
      atMs: Date.now(),
      source: 'live-request',
      ...(failure.modelId === undefined ? {} : { modelId: failure.modelId }),
      ...(retryAtMs === undefined ? {} : { retryAtMs }),
      ...(text === '' ? {} : { message: text }),
    },
  })
}

/* ── 最近聊天模型（批量测试默认模型） ── */

export function observedModelPath(region) {
  return join(STATE_DIR, `observed-model.${region}.json`)
}

export function recordObservedModel(region, modelId) {
  if (typeof modelId !== 'string' || modelId.trim() === '') return
  try {
    const path = observedModelPath(region)
    const current = observedModelFor(region)
    if (current === modelId.trim()) return
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify({ modelId: modelId.trim(), atMs: Date.now() })}\n`, 'utf8')
    renameSync(tmp, path)
  } catch { /* 观测模型是优化，不影响请求 */ }
}

export function observedModelFor(region) {
  try {
    const path = observedModelPath(region)
    if (!existsSync(path)) return undefined
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return typeof parsed?.modelId === 'string' && parsed.modelId !== '' ? parsed.modelId : undefined
  } catch {
    return undefined
  }
}

/** 为批处理/模型测试选目标模型：显式设置 > 最近聊天模型（仍在目录中）> 目录免费模型。 */
export function resolveProbeTargetModelFor(engine, region) {
  const catalog = Array.isArray(engine?.catalog?.current?.()) ? engine.catalog.current() : []
  const prefs = regionPoolPreferences(region)
  const resolved = resolveProbeModel(catalog, prefs.probeModel || '', observedModelFor(region))
  if (resolved.staleModelId !== undefined) {
    throw new Error(`设置里的测试模型 ${resolved.staleModelId} 已不在${region === 'global' ? '国际版' : '国内版'}目录里，请在 workbuddy_settings 修改 probeModelCn / probeModelGlobal 或清空`)
  }
  if (resolved.modelId !== undefined) return resolved.modelId
  const first = catalog.find(row => typeof row?.id === 'string' && row.id !== '')?.id
  if (first === undefined) throw new Error('该区模型目录为空，无法选择测试模型')
  return first
}
