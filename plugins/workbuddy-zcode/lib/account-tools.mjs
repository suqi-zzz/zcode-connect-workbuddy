/**
 * 账号 / 模型运维工具：原插件「设置页」里那些按钮在 ZCode 的对应物。
 *
 * ZCode 的插件宿主只提供会话内 MCP App（ui.surfaces.availability 只认 "session"），
 * 没有设置页、侧边栏这些常驻界面，所以原版「设置 → WorkBuddy」四栏里的动作
 * 在这里一律做成工具：模型能调，用户也能在对话里说一句就触发。
 *
 *   workbuddy_models        列出某区模型（倍率、推理档、看图、繁忙度）
 *   workbuddy_set_models    勾选/取消勾选模型（改写 provider 的 personalModelIds）
 *   workbuddy_set_region    单独关闭/开启某个供应商
 *   workbuddy_model_test    模型可用性测试（真实体积请求，真的花积分）
 *   workbuddy_busy          国内版繁忙程度
 *   workbuddy_credits       积分余额
 *   workbuddy_checkin       每日签到（真实领取）
 *   workbuddy_benefits      福利活动（可领取）
 *
 * 所有写配置的动作只动本插件自己的条目，改前留 .bak。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { readProviderRule, syncProvider, writeSelection, clearSelection } from './provider-sync.mjs'
import { readState, regionSpec, REGIONS, PLUGIN_ROOT, DAEMON_LOG } from './workbuddy.mjs'
import { describeSettings, updateSettings, setSelectedAccount, selectedAccountFor, getSetting } from './settings.mjs'
import { accountRowUsable, poolAccountRows, resolveProbeTargetModelFor } from './account-runtime.mjs'
import { runCheckinBatch, runGrowthBatch, runTravelBatch, listEngineAccounts, regionAccountTargets } from './auto-tasks.mjs'
import { testAllAccounts } from '../engine/account-pool-run.js'
import { probeModel, resolveProbeInputTokens, parseUpstreamResetAt } from '../engine/probe.js'
import { createCascadeGuard } from '../engine/cascade-guard.js'
import { rateResetAt } from '../engine/cascade-policy.js'
import { businessCodeOf } from '../engine/upstream.js'
import { writePoolProbes, writePoolCredits } from '../engine/account-pool-store.js'
import { probeUpdatesOf } from '../engine/account-pool-run.js'
import { measureTps } from '../engine/tps.js'
import { busyLabel } from '../engine/busy.js'
import { claimableBenefits, benefitOf, WORKBUDDY_BENEFIT_TITLES } from '../engine/benefits.js'
import { imageDefaultFor } from '../engine/native-modality.js'
import { effectiveModelFlags } from './model-rules.mjs'
import { syncRegionArtifacts } from './region-sync.mjs'
import { selectPromoBadge, selectPromoMultiplier } from '../engine/promo.js'
import { isReadOnlyCredentialError, WorkBuddyReadOnlyCredentialError, workbuddyAccountId, credentialOwnerOf } from '../engine/auth.js'
import { isRenewableCredentialOwner } from '../engine/credential-owner.js'
import { recordLedgerReading, ledgerStatsFor } from './ledger.mjs'
import { accountAliases } from '../engine/account-alias-store.js'

/** 福利状态的中文说法（benefitOf 返回的 state 是内部枚举）。 */
function benefitStateText(state) {
  switch (state) {
    case 'claimable': return '可领取'
    case 'claimed': return '已领取'
    case 'expired': return '已过期'
    default: return String(state ?? '未知')
  }
}

/** 上游 fetchModelBusy 返回的是 Map（modelId → level）；也兼容普通对象/数组形状。 */
function busyLevelOf(levels, id) {
  if (levels === undefined || levels === null) return undefined
  if (levels instanceof Map) return levels.get(id)
  if (Array.isArray(levels)) return levels.find(item => item?.modelId === id)?.level
  return levels[id]
}

/** 繁忙度文案：busyLabel 对 normal/unknown 返回 undefined，这里补一个可读的兜底。 */
function busyText(level) {
  if (level === undefined || level === 'unknown') return undefined
  return busyLabel(level) ?? (level === 'normal' ? '正常' : String(level))
}

/** 上游返回里可能夹带凭据字段，出口处统一抹掉。 */
function redact(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => redact(item, depth + 1))
  const out = {}
  for (const [key, item] of Object.entries(value)) {
    if (/token|secret|cookie|authorization|key/i.test(key)) continue
    out[key] = redact(item, depth + 1)
  }
  return out
}

const READ_ONLY_PROBE_MESSAGE = 'desktop/import credential is read-only; chat probe skipped so the WorkBuddy app is not signed out'
const READ_ONLY_TPS_MESSAGE = 'desktop/import credential is read-only; speed probe skipped so the WorkBuddy app is not signed out'

function isRenewableCredential(credential) {
  try { return isRenewableCredentialOwner(credentialOwnerOf(credential)) } catch { return false }
}

function readOnlyWriteMessage(region, action) {
  return `${regionSpec(region).label}当前账号是桌面端/导入只读凭据，不能由插件${action}；请在 WorkBuddy 客户端操作，或使用插件 OAuth 登录的可续期账号`
}

let sharedCascadeGuard
function cascadeGuardFor(region) {
  if (region !== 'cn' || getSetting('accountPool') !== true || getSetting('cascadeGuardCn') === false) return undefined
  sharedCascadeGuard ??= createCascadeGuard()
  return sharedCascadeGuard
}

async function limitCascadeOn6004(region, guard, modelId, accountId, result) {
  if (!guard || !result || result.outcome !== 'rate-limited' || !result.message) return false
  if (businessCodeOf(result.message) !== 6004) return false
  const now = Date.now()
  const retryAt = Math.max(result.retryAtMs ?? 0, parseUpstreamResetAt(result.message) ?? 0)
  await guard.limit(modelId, accountId, retryAt > now ? retryAt : rateResetAt(result.message, undefined, now), 'probe')
  return true
}

function regionOf(args) {
  const region = String(args?.region ?? 'cn').trim()
  if (!REGIONS.includes(region)) throw new Error(`region 只能是 ${REGIONS.join(' / ')}`)
  return region
}

/**
 * 原版 5.41.1（#439）：桌面端/导入凭据只读，过期后插件不能拿它们的 refresh token
 * 去上游轮换（会顶掉桌面端自己的登录）。把只读错误翻成用户能照做的一句话。
 */
function readOnlyMessage(region, error) {
  const label = regionSpec(region).label
  const owner = error instanceof WorkBuddyReadOnlyCredentialError ? error.owner : undefined
  if (owner === 'import') return `${label}的导入凭据已过期且只读，无法自动续期；请重新导入一份有效凭据后再试`
  return `${label}的桌面端登录凭据已过期且只读，插件不会自动续期；请在 WorkBuddy 桌面端重新登录后再试`
}

async function credentialOf(engines, region) {
  const engine = engines[region]
  if (!engine) throw new Error(`${regionSpec(region).label}引擎未装载`)
  let credential
  try {
    credential = await engine.store.resolve()
  } catch (error) {
    if (isReadOnlyCredentialError(error)) throw new Error(readOnlyMessage(region, error))
    throw error
  }
  if (!credential) throw new Error(`${regionSpec(region).label}未登录`)
  return { engine, credential }
}

export function accountTools(engines, options = {}) {
  const waitReady = options.waitReady
  const rootEngine = options.rootEngine
  const tools = []

  /** 把账号选择同步到本进程里的所有 store 实例（主/单区引擎各有一套）。 */
  function applySelectionEverywhere(region, accountId) {
    const targets = []
    const pushStore = (store) => {
      const regional = store?.stores?.[region]
      if (regional !== undefined && !targets.includes(regional)) targets.push(regional)
    }
    pushStore(rootEngine?.store)
    for (const engine of Object.values(engines)) pushStore(engine?.store)
    for (const store of targets) {
      try { store.selectAccount(accountId === '' ? undefined : accountId) } catch { /* ignore */ }
    }
  }

  tools.push({
    name: 'workbuddy_models',
    title: 'WorkBuddy 模型列表',
    description: '列出 WorkBuddy 某个区域（cn 国内版 / global 国际版）当前可选的模型：倍率、推理档位、能否看图、繁忙度（仅国内版）。不发对话请求，不花积分。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'], description: '区域，默认 cn' },
        busy: { type: 'boolean', description: '是否顺带查繁忙度（仅国内版有数据）' },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      const region = regionOf(args)
      const { engine, credential } = await credentialOf(engines, region)
      let rows = engine.catalog.current()
      try {
        await engine.catalog.refresh(engine.client, exec?.signal)
        rows = engine.catalog.current()
        // 实时目录变化后顺手同步到 provider（模型列表与推理档位等规则立即更新）。
        const state = readState(regionSpec(region).stateFile)
        if (state && rows.length > 0 && engine.catalog.hasLiveRoster() === true) {
          syncRegionArtifacts({ region, port: state.port, secret: state.secret, rows })
        }
      } catch { /* 用缓存 */ }
      const now = Date.now()
      let levels
      if (args?.busy === true && region === 'cn') {
        try { levels = await engine.client.fetchModelBusy(credential, rows.map(r => r.id), exec?.signal) } catch { levels = undefined }
      }
      const rule = readProviderRule({ region })
      // 只数「目录里存在且被勾选」的模型：provider 里的 personalModelIds 可能比当前
      // 目录多（守护进程清单与进程内目录不同步时），直接读它会出现「共 29 个，已启用 37 个」。
      const configured = new Set(rule?.config?.personalModelIds ?? [])
      const enabledCount = configured.size === 0 ? rows.length : rows.filter(row => configured.has(row.id)).length
      const enabled = configured.size === 0 ? new Set(rows.map(row => row.id)) : configured
      const lines = rows.map((row) => {
        const bits = []
        if (typeof row.creditMultiplier === 'number') bits.push(`x${row.creditMultiplier}`)
        if (row.reasoning?.supportedEfforts?.length) bits.push(`推理:${row.reasoning.supportedEfforts.join('/')}`)
        if (effectiveModelFlags(region, row).supportsImage === true) bits.push('可看图')
        const promo = selectPromoBadge(row.promos, now)
        if (promo !== undefined) {
          const label = promo?.badge?.label
          if (typeof label === 'string' && label !== '') bits.push(`活动:${label}`)
          const effective = selectPromoMultiplier(row.promos, now)
          if (typeof effective === 'number' && typeof row.creditMultiplier === 'number' && effective !== row.creditMultiplier) {
            bits.push(`折后 x${effective}`)
          }
        }
        const level = busyLevelOf(levels, row.id)
        const busy = busyText(level)
        if (busy) bits.push(busy)
        if (!enabled.has(row.id)) bits.push('已关闭')
        return `- ${row.id}${row.name ? `（${row.name}）` : ''}  ${bits.join(' · ')}`
      })
      return `【${regionSpec(region).label}】共 ${rows.length} 个模型，已启用 ${enabledCount} 个\n${lines.join('\n')}`
    },
  })

  tools.push({
    name: 'workbuddy_set_models',
    title: 'WorkBuddy 启用指定模型',
    description: '设置 WorkBuddy 某个区域在 ZCode 模型选择器里显示哪些模型（对应原插件的逐项勾选）。传入 all=true 恢复全部。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        modelIds: { type: 'array', items: { type: 'string' }, description: '要启用的模型 id 列表' },
        all: { type: 'boolean', description: 'true = 恢复为全部模型' },
      },
      required: ['region'],
      additionalProperties: false,
    },
    async execute(args) {
      await waitReady?.()
      const region = regionOf(args)
      const state = readState(regionSpec(region).stateFile)
      if (!state) throw new Error(`${regionSpec(region).label}守护进程未运行`)
      const served = []
      const res = await fetch(`${state.baseUrl}/v1/models`, {
        headers: { Authorization: `Bearer ${state.secret}` },
        signal: AbortSignal.timeout(8000),
      })
      const json = await res.json()
      for (const row of json?.data ?? []) if (row?.id) served.push(row.id)
      let ids = served
      if (args?.all !== true) {
        const wanted = new Set((args?.modelIds ?? []).map(String))
        if (wanted.size === 0) throw new Error('请传 modelIds 或 all=true')
        const unknown = [...wanted].filter(id => !served.includes(id))
        if (unknown.length > 0) throw new Error(`这些模型不在 ${region} 区目录里：${unknown.join(', ')}`)
        ids = served.filter(id => wanted.has(id))
      }
      const result = syncProvider({ region, port: state.port, secret: state.secret, modelIds: ids, enabled: readProviderRule({ region })?.enabled ?? true })
      // 记录「用户显式选择」：all=true 清除标记（让上游新增模型以后自动加入），否则记住子集。
      if (args?.all === true) clearSelection({ region })
      else writeSelection({ region, ids })
      return `${regionSpec(region).label}已启用 ${ids.length} 个模型${result.changed ? '（已写入 provider_config.json，重启 ZCode 生效）' : '（无变化）'}\n${ids.join(', ')}`
    },
  })

  tools.push({
    name: 'workbuddy_set_region',
    title: 'WorkBuddy 开关供应商',
    description: '单独关闭或开启 WorkBuddy 国内版 / 国际版供应商。关闭后该供应商从 ZCode 模型选择器撤下，账号与配置保留；开启即恢复。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        enabled: { type: 'boolean' },
      },
      required: ['region', 'enabled'],
      additionalProperties: false,
    },
    async execute(args) {
      await waitReady?.()
      const region = regionOf(args)
      const rule = readProviderRule({ region })
      if (!rule) throw new Error(`${regionSpec(region).label}尚未登记 provider，请先在 ZCode 里重启一次会话让插件完成登记`)
      const state = readState(regionSpec(region).stateFile)
      const port = state?.port ?? Number.parseInt(String(rule.config.api.baseUrl).split(':').pop(), 10)
      const secret = state?.secret ?? rule.config.access?.apiKey
      syncProvider({ region, port, secret, modelIds: rule.config.personalModelIds ?? [], enabled: args.enabled !== false })
      return `${regionSpec(region).label}${args.enabled === false ? '已关闭（重启 ZCode 后从模型选择器撤下）' : '已开启'}`
    },
  })

  tools.push({
    name: 'workbuddy_model_test',
    title: 'WorkBuddy 模型可用性测试',
    description: '对 WorkBuddy 某个模型发一次真实体积的请求（约 25k 输入 token），回答此刻能否使用、不能用时何时恢复。注意：真的消耗积分（实测一次约 0.02）。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        model: { type: 'string', minLength: 1 },
        inputTokens: { type: 'integer', minimum: 10000, maximum: 100000 },
      },
      required: ['model'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      const region = regionOf(args)
      const { engine, credential } = await credentialOf(engines, region)
      if (!isRenewableCredential(credential)) {
        return JSON.stringify({ modelId: String(args.model), outcome: 'skipped', status: 0, message: READ_ONLY_PROBE_MESSAGE }, null, 2)
      }
      const inputTokens = args.inputTokens ?? resolveProbeInputTokens(getSetting('probeInputTokens'))
      const guard = cascadeGuardFor(region)
      if (guard) {
        const accountId = workbuddyAccountId(credential)
        if (!await guard.canProbe(String(args.model), accountId)) {
          return JSON.stringify({ modelId: String(args.model), outcome: 'skipped', status: 0, message: '国内池冷却或等待对话恢复，已跳过本次测试。' }, null, 2)
        }
      }
      const result = await probeModel({ client: engine.client, credential, modelId: String(args.model), inputTokens, signal: exec?.signal })
      if (guard) await limitCascadeOn6004(region, guard, String(args.model), workbuddyAccountId(credential), result)
      return JSON.stringify(redact(result), null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_model_tps',
    title: 'WorkBuddy 模型输出速度测试',
    description: '测量某个 WorkBuddy 模型的输出速度（tok/s）：发 3 次小请求（max_tokens=256）取中位数，回答此刻写得多快。注意：是真实请求，会消耗少量积分（视模型倍率，单次约 0.01–0.15，三次合计以返回的 credit 为准）。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        model: { type: 'string', minLength: 1 },
      },
      required: ['model'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      const region = regionOf(args)
      const { engine, credential } = await credentialOf(engines, region)
      if (!isRenewableCredential(credential)) {
        return JSON.stringify({ modelId: String(args.model), outcome: 'skipped', samples: 0, message: READ_ONLY_TPS_MESSAGE }, null, 2)
      }
      const sample = await measureTps({
        client: engine.client,
        credential,
        modelId: String(args.model),
        ...(exec?.signal === undefined ? {} : { signal: exec.signal }),
      })
      const result = {
        modelId: sample.modelId,
        outcome: sample.tokensPerSecond === undefined ? 'failed' : 'ok',
        ...(sample.tokensPerSecond === undefined ? {} : { tokensPerSecond: sample.tokensPerSecond }),
        ...(sample.timeToFirstTokenMs === undefined ? {} : { timeToFirstTokenMs: sample.timeToFirstTokenMs }),
        ...(sample.outputTokens === undefined ? {} : { outputTokens: sample.outputTokens }),
        samples: sample.samples,
        ...(sample.reason === undefined ? {} : { reason: sample.reason }),
        ...(sample.credit === undefined ? {} : { credit: sample.credit }),
      }
      return JSON.stringify(redact(result), null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_busy',
    title: 'WorkBuddy 繁忙程度',
    description: '查询国内版模型此刻的排队情况（国际版上游没有此接口）。只读，不花积分。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(args, exec) {
      const { engine, credential } = await credentialOf(engines, 'cn')
      const ids = engine.catalog.current().map(r => r.id)
      const levels = await engine.client.fetchModelBusy(credential, ids, exec?.signal)
      // fetchModelBusy 返回 Map，不是普通对象——Object.entries(Map) 永远是空数组。
      const entries = levels instanceof Map
        ? [...levels.entries()]
        : Array.isArray(levels)
          ? levels.map(item => [item?.modelId, item?.level])
          : Object.entries(levels ?? {})
      // 原版约定 unknown 不画：没被告知不等于「一切正常」，也不该列成未知噪声。
      const known = entries.filter(([, level]) => level !== undefined && level !== 'unknown')
      if (known.length === 0) return '上游没有返回可判定的繁忙度数据'
      return known
        .map(([id, level]) => `- ${id}: ${busyText(level) ?? String(level)}`)
        .join('\n')
    },
  })

  tools.push({
    name: 'workbuddy_credits',
    title: 'WorkBuddy 积分余额',
    description: '读取 WorkBuddy 某个区域的账号积分余额与到期情况。只读，不花积分。',
    inputSchema: { type: 'object', properties: { region: { type: 'string', enum: ['cn', 'global'] } }, additionalProperties: false },
    async execute(args, exec) {
      const region = regionOf(args)
      const { engine, credential } = await credentialOf(engines, region)
      const credits = await engine.client.fetchCredits(credential, exec?.signal)
      await recordLedgerReading(region, workbuddyAccountId(credential), credits)
      return JSON.stringify(redact(credits), null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_checkin',
    title: 'WorkBuddy 每日签到',
    description: '为 WorkBuddy 某个区域的账号执行每日签到（真实领取奖励，一天一次）。',
    inputSchema: { type: 'object', properties: { region: { type: 'string', enum: ['cn', 'global'] } }, additionalProperties: false },
    async execute(args, exec) {
      const region = regionOf(args)
      const { engine, credential } = await credentialOf(engines, region)
      if (!isRenewableCredential(credential)) throw new Error(readOnlyWriteMessage(region, '签到'))
      const result = await engine.client.claimDailyCheckin(credential, exec?.signal)
      return JSON.stringify(redact(result), null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_benefits',
    title: 'WorkBuddy 福利活动',
    description: '列出 WorkBuddy 某个区域账号尚未领取的福利活动；claim=true 时领取其中一项（一次一个，领取前重读状态）。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        claim: { type: 'boolean', description: 'true = 领取第一项可领取的活动' },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      const region = regionOf(args)
      const { engine, credential } = await credentialOf(engines, region)
      const benefits = await engine.client.fetchBenefits(credential, exec?.signal)
      const list = Array.isArray(benefits?.benefits) ? benefits.benefits : Array.isArray(benefits) ? benefits : []
      const now = Date.now()
      const claimable = claimableBenefits(list, now)
      if (args?.claim === true) {
        if (!isRenewableCredential(credential)) throw new Error(readOnlyWriteMessage(region, '领取福利'))
        if (claimable.length === 0) return '当前没有可领取的活动'
        const first = claimable[0]
        await engine.client.claimBenefit(credential, first.kind)
        // 领取后重读状态：接口成功不代表真的到账，以重读结果为准。
        let after
        try {
          const reread = await engine.client.fetchBenefits(credential, exec?.signal)
          after = (Array.isArray(reread?.benefits) ? reread.benefits : Array.isArray(reread) ? reread : [])
            .map(item => benefitOf(item, Date.now()))
            .find(view => view.kind === first.kind)
        } catch { /* 重读失败不否定已成功的领取 */ }
        const name = WORKBUDDY_BENEFIT_TITLES[first.kind] ?? first.kind
        return `已领取：${name}${after ? `（重读状态：${benefitStateText(after.state)}）` : ''}`
      }
      if (list.length === 0) return '当前没有福利活动'
      // 与原版卡片一致：只列可领取的；已领取与已过期不展示（claimableBenefits 已过滤并按临期排序）。
      if (claimable.length === 0) return '当前没有可领取的福利活动'
      const lines = claimable.map((info) => {
        const name = WORKBUDDY_BENEFIT_TITLES[info.kind] ?? info.kind ?? '活动'
        const bits = [benefitStateText(info.state)]
        if (typeof info.creditNum === 'number' && info.creditNum > 0) bits.push(`${info.creditNum} 积分`)
        if (typeof info.daysLeft === 'number') bits.push(info.urgent ? `${info.daysLeft} 天内到期` : `${info.daysLeft} 天后到期`)
        return `- ${name}：${bits.join(' · ')}`
      })
      return `【${regionSpec(region).label}】可领取的福利活动\n${lines.join('\n')}`
    },
  })


  tools.push({
    name: 'workbuddy_accounts',
    title: 'WorkBuddy 本机账号列表',
    description: '列出某个区域（或两区）本机可用的 WorkBuddy 账号：名称、账号 ID、来源、凭据所有者、到期时间、是否当前选中、是否过期只读。withCredits=true 时顺带读取每个账号的积分余额（只读，不花积分，可能较慢）。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        withCredits: { type: 'boolean', description: 'true = 顺带读取每个账号的积分余额' },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      const regions = args?.region ? [regionOf(args)] : [...REGIONS]
      const out = {}
      for (const region of regions) {
        const engine = engines[region]
        if (!engine) { out[region] = { error: '引擎未装载' }; continue }
        const rows = await listEngineAccounts(engine, region)
        const aliases = await accountAliases().list(region).catch(() => ({}))
        const now = Date.now()
        const accounts = []
        const creditReadings = []
        const store = engine.store?.stores?.[region] ?? engine.store
        for (const row of rows) {
          const usable = accountRowUsable(row, now)
          const item = {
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
            expiredReadOnly: !usable,
          }
          if (args?.withCredits === true) {
            try {
              const credential = typeof store?.credentialForUse === 'function'
                ? await store.credentialForUse(row.id)
                : await engine.store.resolve()
              if (credential !== undefined) {
                const startedAtMs = Date.now()
                const rawCredits = await engine.client.fetchCredits(credential)
                item.credits = redact(rawCredits)
                if (rawCredits && typeof rawCredits === 'object') {
                  await recordLedgerReading(region, row.id, rawCredits)
                  creditReadings.push({ accountId: row.id, atMs: startedAtMs, credits: rawCredits })
                }
              }
            } catch (error) {
              item.creditsError = String(error?.message ?? error)
            }
          }
          accounts.push(item)
        }
        if (creditReadings.length > 0) {
          try { await writePoolCredits(region, creditReadings) } catch { /* 快照写入失败不影响返回 */ }
        }
        out[region] = { selectedAccount: selectedAccountFor(region), accounts }
      }
      return JSON.stringify(out, null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_ledger',
    title: 'WorkBuddy 积分账本',
    description: '读取某区本地积分账本统计（每日获取/消耗/过期/余额，最多保留 60 天）。scope=all（默认）汇总本区全部账号账本；scope=account 只看当前选中账号。纯本地只读，不发上游请求、不写盘；需在设置里开启对应区的积分账本。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        scope: { type: 'string', enum: ['all', 'account'], description: 'all=汇总本区全部账号（默认）；account=当前选中/指定账号' },
        accountId: { type: 'string', description: '可选账号 ID（scope=account 时生效）；不传取当前选中/默认账号' },
      },
      additionalProperties: false,
    },
    async execute(args) {
      const region = regionOf(args)
      const engine = engines[region]
      if (!engine) throw new Error(`${regionSpec(region).label}引擎未装载`)
      const scope = args?.scope === 'account' ? 'account' : 'all'
      let accountId = typeof args?.accountId === 'string' ? args.accountId.trim() : ''
      if (scope === 'account' && accountId === '') {
        const rows = await listEngineAccounts(engine, region)
        const selected = rows.find(row => row.selected === true)
          || rows.find(row => row.id === selectedAccountFor(region))
        accountId = selected?.id || selectedAccountFor(region) || ''
      }
      const answer = await ledgerStatsFor(region, accountId, scope)
      return JSON.stringify(answer, null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_set_account',
    title: '切换 WorkBuddy 当前账号',
    description: '切换某个区域使用的本机 WorkBuddy 账号。accountId 传空字符串表示恢复自动选择。写入 settings.json 并立即生效（聊天守护进程在下一个请求生效）。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        accountId: { type: 'string', description: '账号 ID；传空字符串恢复自动选择' },
      },
      required: ['region', 'accountId'],
      additionalProperties: false,
    },
    async execute(args) {
      const region = regionOf(args)
      const engine = engines[region]
      if (!engine) throw new Error(`${regionSpec(region).label}引擎未装载`)
      const id = String(args?.accountId ?? '').trim()
      if (id !== '') {
        const rows = await listEngineAccounts(engine, region)
        if (!rows.some(row => row.id === id)) {
          throw new Error(`账号 ${id} 不在${regionSpec(region).label}本机登录列表中`)
        }
      }
      setSelectedAccount(region, id)
      applySelectionEverywhere(region, id)
      return id === ''
        ? `${regionSpec(region).label}已恢复自动选择账号`
        : `${regionSpec(region).label}已切换到账号 ${id}（下一个请求生效）`
    },
  })

  tools.push({
    name: 'workbuddy_batch_checkin',
    title: 'WorkBuddy 批量签到',
    description: '为该区本机全部账号执行每日签到（真实领取；已签到不会重复领取）。仅国内版支持每日签到。',
    inputSchema: {
      type: 'object',
      properties: { region: { type: 'string', enum: ['cn', 'global'] } },
      additionalProperties: false,
    },
    async execute(args) {
      const region = regionOf(args)
      if (region !== 'cn') return '国际版没有每日签到功能'
      const engine = engines[region]
      if (!engine) throw new Error(`${regionSpec(region).label}引擎未装载`)
      const rows = await runCheckinBatch(engine, region)
      return JSON.stringify({ region, rows }, null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_batch_test',
    title: 'WorkBuddy 批量账号测试',
    description: '为该区每个本机账号发一次模型可用性探测，回答各账号此刻是否可用。会真实消耗积分（每个账号一次真实请求）。不传 model 时用该区目录第一个模型。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        model: { type: 'string', description: '可选；不传用该区目录第一个模型' },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      const region = regionOf(args)
      const engine = engines[region]
      if (!engine) throw new Error(`${regionSpec(region).label}引擎未装载`)
      const store = engine.store?.stores?.[region] ?? engine.store
      const rows = await poolAccountRows(region, store)
      const targets = regionAccountTargets(rows)
      if (targets.length === 0) return '本区没有可测试的账号（账号池成员为空或没有登录账号）'
      let modelId = typeof args?.model === 'string' && args.model.trim() !== '' ? args.model.trim() : ''
      if (modelId === '') modelId = resolveProbeTargetModelFor(engine, region)
      else if (!engine.catalog.current().some(row => row?.id === modelId)) {
        throw new Error(`模型 ${modelId} 不在该区目录里`)
      }
      const inputTokens = resolveProbeInputTokens(getSetting('probeInputTokens'))
      const guard = cascadeGuardFor(region)
      const stopped = new Set()
      const results = await testAllAccounts(targets, modelId, {
        credentialFor: id => store.credentialForUse(id),
        probe: async (credential, id) => {
          if (guard) {
            const accountId = workbuddyAccountId(credential)
            if (stopped.has(id) || !await guard.canProbe(id, accountId)) {
              return { modelId: id, outcome: 'skipped', status: 0, message: '国内池冷却或等待对话恢复，已跳过本次测试。' }
            }
            const result = await probeModel({
              client: engine.client, credential, modelId: id, inputTokens, nowMs: Date.now(),
              ...(exec?.signal === undefined ? {} : { signal: exec.signal }),
            })
            if (await limitCascadeOn6004(region, guard, id, accountId, result)) stopped.add(id)
            return result
          }
          return probeModel({
            client: engine.client,
            credential,
            modelId: id,
            inputTokens,
            nowMs: Date.now(),
            ...(exec?.signal === undefined ? {} : { signal: exec.signal }),
          })
        },
      })
      try { await writePoolProbes(region, probeUpdatesOf(results.map(row => ({ ...row, accountName: row.accountName || '' })))) } catch { /* 测量写入失败不影响结果 */ }
      return JSON.stringify({ region, model: modelId, inputTokens, results }, null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_growth',
    title: 'WorkBuddy 成长任务',
    description: '手动对某区全部账号执行成长任务：action=redeem 兑换已解锁的成长奖励（两区）；action=activity 点亮今日活跃（两区，会消耗少量积分）；action=travel 推进国内版猫猫旅行（领取已完成奖励并派出空闲猫咪，仅国内版）。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        action: { type: 'string', enum: ['redeem', 'activity', 'travel'] },
      },
      required: ['region', 'action'],
      additionalProperties: false,
    },
    async execute(args) {
      const region = regionOf(args)
      const engine = engines[region]
      if (!engine) throw new Error(`${regionSpec(region).label}引擎未装载`)
      const action = String(args?.action ?? '').trim()
      if (action !== 'redeem' && action !== 'activity' && action !== 'travel') throw new Error('action 只能是 redeem、activity 或 travel')
      if (action === 'travel') {
        if (region !== 'cn') throw new Error('国际版没有猫猫旅行功能')
        const rows = await runTravelBatch(engine, region)
        return JSON.stringify({ region, action, rows }, null, 2)
      }
      const cap = action === 'redeem' ? 'growth-redeem' : 'growth-activity'
      const rows = await runGrowthBatch(engine, region, cap)
      return JSON.stringify({ region, action, rows }, null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_settings',
    title: 'WorkBuddy 插件设置',
    description: '读取或修改插件设置（自动刷新、自动签到、成长任务、积分安全线、多账号自动换号、搜索与会话选项）。不传 set 时只读取当前有效值与来源；传 set 时写入 settings.json 并返回更新后的设置。restartOnly 选项需重启 ZCode 生效。',
    inputSchema: {
      type: 'object',
      properties: {
        set: { type: 'object', description: '要修改的设置键值对，例如 {"autoCheckin": true, "creditFloor": 50}', additionalProperties: true },
      },
      additionalProperties: false,
    },
    async execute(args) {
      if (args?.set && typeof args.set === 'object' && !Array.isArray(args.set)) {
        updateSettings(args.set)
      }
      return JSON.stringify(describeSettings(), null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_diagnostics',
    title: 'WorkBuddy 诊断信息',
    description: '运行本地 doctor 诊断（登录态、环境、凭据文件、宿主环）并返回最近守护进程日志。只读（doctor 不会提前刷新有效凭据）。',
    inputSchema: {
      type: 'object',
      properties: {
        logLines: { type: 'integer', minimum: 10, maximum: 500, description: '返回的日志末尾行数，默认 80' },
      },
      additionalProperties: false,
    },
    async execute(args) {
      const logLines = Number.isInteger(args?.logLines) ? Math.max(10, Math.min(500, args.logLines)) : 80
      const doctor = await new Promise((resolve) => {
        execFile(
          process.execPath,
          [join(PLUGIN_ROOT, 'engine', 'bin.js'), 'doctor', '--json'],
          { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 20000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
          (error, stdout, stderr) => {
            // doctor --json 在「未登录 / 未找到桌面端凭据文件」时仍会输出完整 JSON 报告，
            // 但进程退出码为 1；execFile 会把它当 error 传入。先尝试解析 stdout，
            // 否则会丢掉真实诊断报告，只显示一句 Command failed。
            const raw = String(stdout || '')
            if (raw.trim() !== '') {
              try {
                const parsed = JSON.parse(raw)
                if (parsed && typeof parsed === 'object') { resolve(parsed); return }
              } catch { /* 非 JSON 输出按错误/raw 处理 */ }
            }
            if (error) {
              const code = typeof error.code === 'number' || typeof error.code === 'string' ? ` (exit ${error.code})` : ''
              resolve({ error: String(error.message || error) + code, stdout: raw.slice(0, 2000), stderr: String(stderr || '').slice(0, 2000) })
              return
            }
            resolve({ raw: raw.slice(0, 4000) })
          },
        )
      })
      let logTail = []
      try { logTail = readFileSync(DAEMON_LOG, 'utf8').split(/\r?\n/).slice(-logLines) } catch { /* ignore */ }
      return JSON.stringify({ doctor, logTail }, null, 2)
    },
  })

  return tools
}
