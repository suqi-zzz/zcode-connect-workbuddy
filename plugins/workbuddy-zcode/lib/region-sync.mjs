/**
 * 把一次模型目录刷新同步到 ZCode 的 provider 配置。
 *
 * MCP 宿主（启动时）与常驻 shim 守护进程（定时/收到 /models 请求时）都会调用：
 *   - providerConfigRules.providerRules 里的 personalModelIds / modelOrder 更新为最新目录；
 *   - modelConfigRules.manualProviderModelRules 更新为最新元数据（推理档位/看图/窗口）。
 * 写入函数内部有跨进程锁，避免两区/多会话并发覆盖。
 */
import { readProviderRule, readSelection, syncProvider } from './provider-sync.mjs'
import { syncModelRules } from './model-rules.mjs'
import { imageDefaultFor } from '../engine/native-modality.js'
import { offDefaultFor, offRefused } from '../engine/off-thinking.js'

/** 用户通过 workbuddy_set_models 保存过子集就取「子集 ∩ 当前目录」（子集全失效则回退全量）。 */
export function resolveEnabledModelIds(region, rows) {
  const all = (Array.isArray(rows) ? rows : [])
    .map(row => typeof row === 'string' ? row : row?.id)
    .filter(id => typeof id === 'string' && id !== '')
  if (all.length === 0) return []
  const selected = readSelection({ region }) ?? []
  if (selected.length > 0) {
    const pool = new Set(all)
    const kept = selected.filter(id => pool.has(id))
    if (kept.length > 0) return kept
  }
  return all
}

/** 给模型行补上引擎核验后的默认标志，供 modelRuleFor 使用（与启动路径一致）。 */
export function ruleRowsFor(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter(row => row && typeof row.id === 'string' && row.id !== '')
    .map(row => ({
      ...row,
      supportsImage: imageDefaultFor(row),
      allowOff: offDefaultFor(row) && !offRefused(row.id),
    }))
}

/**
 * 同步一个区的 provider 规则与模型规则。
 * rows 为空或没有可用模型 id 时跳过（不能把一个没有模型的供应商写进 ZCode）。
 */
export function syncRegionArtifacts({ region, port, secret, rows, modelIds, enabled, isLive = true, keepModelIds }) {
  if (!Number.isInteger(port) || port <= 0) throw new Error(`无效端口 ${port}`)
  if (typeof secret !== 'string' || secret.length < 16) throw new Error('无效密钥')
  const list = (Array.isArray(rows) ? rows : []).filter(row => row && typeof row.id === 'string' && row.id !== '')
  if (list.length === 0) return { skipped: 'no-models', ids: [] }
  const existingRule = readProviderRule({ region })
  const existingIds = Array.isArray(existingRule?.config?.personalModelIds)
    ? existingRule.config.personalModelIds.filter(id => typeof id === 'string' && id !== '')
    : []
  // 尚未拿到实时目录（只有兜底快照）且 provider 里已有上次的模型清单时，不要用兜底覆盖它。
  let ids
  if (isLive === false && existingIds.length > 0) {
    ids = existingIds
  } else {
    ids = Array.isArray(modelIds) && modelIds.length > 0
      ? modelIds.filter(id => typeof id === 'string' && id !== '')
      : resolveEnabledModelIds(region, list)
    if (ids.length === 0) ids = existingIds
  }
  if (ids.length === 0) return { skipped: 'no-enabled-models', ids: [] }
  const enabledFlag = typeof enabled === 'boolean' ? enabled : (existingRule?.enabled ?? true)

  const provider = syncProvider({ region, port, secret, modelIds: ids, enabled: enabledFlag })
  // 实时目录成功时以新列表为准（清掉上游已下线的旧模型规则）；非实时目录才保留全部旧 id。
  const keep = new Set(list.map(row => row.id))
  if (isLive === false) for (const id of existingIds) keep.add(id)
  if (Array.isArray(keepModelIds)) for (const id of keepModelIds) if (typeof id === 'string' && id !== '') keep.add(id)
  const rules = syncModelRules({ region, rows: ruleRowsFor(list), keepModelIds: [...keep] })
  return {
    skipped: false,
    ids,
    providerChanged: provider.changed === true,
    rulesChanged: rules.changed === true,
    ruleCount: rules.count,
  }
}
