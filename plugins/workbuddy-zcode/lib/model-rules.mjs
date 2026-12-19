/**
 * 把引擎对每个模型的了解（上下文窗口、最大输出、推理档位、能否关思考、能否看图）
 * 翻译成 ZCode 的「手动模型规则」（modelConfigRules.manualProviderModelRules）。
 *
 * 这是原插件「模型管理」里几项能力在 ZCode 的对应物：
 *   - 默认推理档 / 可关闭思考   → optionSpecs.reasoningLevel.values
 *   - 图片输入按核验表判定       → properties.inputFormat.supportsImage
 *   - 上下文预算                 → properties.contextWindow
 *   - 最大输出                   → optionSpecs.maxOutputTokens.max
 *
 * schema 在 zcode.cjs 核实过：manualProviderModelRules[] 每项
 *   { providerId, modelId, config: { enabled, properties?, optionSpecs? } }，
 * 其中 properties 只允许 contextWindow / supportsJsonSchemaOutput /
 * supportsNativeWebSearch / supportsMidConversationSystem / inputFormat{supportsImage,
 * supportsVideo, supportsPdf}；optionSpecs 只允许 reasoningLevel{values,map} 与
 * maxOutputTokens{max}。多写一个键就是 strict 校验失败、整条规则被丢。
 */
import { readFileSync, writeFileSync, existsSync, copyFileSync, mkdirSync, renameSync } from 'node:fs'
import { dirname } from 'node:path'

import { PROVIDER_CONFIG_PATH, PROVIDERS } from './provider-sync.mjs'
import { getSetting } from './settings.mjs'
import { imageDefaultFor } from '../engine/native-modality.js'
import { offDefaultFor, offRefused } from '../engine/off-thinking.js'

/** ZCode 推理档 → 请求体字段的映射表达式（宿主的 option map 语言）。 */
const REASONING_MAP = '{"reasoning_effort": reasoningLevel}'

/**
 * 手动模型规则的完整形状（与 zcode.cjs 的 bU 一致，全部必填，strict）。
 * 少一个键 ZCode 就会把整份 provider_config.json 判为非法并降级成空配置——
 * 用户自己的 provider 也会跟着消失。所以这里永远是「全量写入 + 写前自检」。
 */
const FALLBACK_MAX_TOKENS = 8192

/** 读取某区的逐模型覆盖设置（contextBudgets / image / off）；结构不合法时按空对象处理。 */
export function modelOverridesFor(region) {
  const all = getSetting('modelOverrides')
  const regionOverrides = all && typeof all === 'object' && !Array.isArray(all) ? all[region] : undefined
  return regionOverrides && typeof regionOverrides === 'object' && !Array.isArray(regionOverrides) ? regionOverrides : {}
}

/** 某模型的最终生效标志（设置覆盖 > 引擎核验表）。 */
export function effectiveModelFlags(region, row) {
  const id = row?.id
  if (!id) return { supportsImage: false, allowOff: false, contextWindow: 128_000 }
  const overrides = modelOverridesFor(region)
  const rawContext = overrides?.contextBudgets && typeof overrides.contextBudgets === 'object' ? overrides.contextBudgets[id] : undefined
  const overrideContext = Number(rawContext)
  const baseContext = Number.isInteger(row.contextWindow) && row.contextWindow > 0 ? row.contextWindow : 128_000
  const contextWindow = Number.isInteger(overrideContext) && overrideContext > 0 ? overrideContext : baseContext
  const imageOverride = overrides?.image && typeof overrides.image === 'object' ? overrides.image[id] : undefined
  const supportsImage = typeof imageOverride === 'boolean' ? imageOverride : (typeof row.supportsImage === 'boolean' ? row.supportsImage : imageDefaultFor(row) === true)
  const offOverride = overrides?.off && typeof overrides.off === 'object' ? overrides.off[id] : undefined
  const baseAllowOff = typeof row.allowOff === 'boolean' ? row.allowOff : (offDefaultFor(row) && !offRefused(id))
  const allowOff = typeof offOverride === 'boolean' ? offOverride : baseAllowOff
  return { supportsImage, allowOff, contextWindow }
}

export function modelRuleFor(region, row) {
  const { providerId } = PROVIDERS[region] ?? PROVIDERS.cn
  if (!row?.id) return undefined

  const flags = effectiveModelFlags(region, row)
  const contextWindow = flags.contextWindow
  const maxTokens = Number.isInteger(row.maxTokens) && row.maxTokens > 0
    ? row.maxTokens
    : Math.min(FALLBACK_MAX_TOKENS, contextWindow)

  // 看图与否：设置覆盖 > 引擎核验表（native-modality），不信上游的平台声明。
  const supportsImage = flags.supportsImage

  const efforts = Array.isArray(row.reasoning?.supportedEfforts) ? row.reasoning.supportedEfforts.filter(Boolean) : []
  const values = []
  // 「可关闭思考」：设置覆盖 > 引擎复核名单（拒绝 off 的模型默认不提供这一档）。
  if (flags.allowOff === true) values.push('off')
  for (const effort of efforts) if (!values.includes(effort)) values.push(effort)

  return {
    providerId,
    modelId: row.id,
    config: {
      enabled: true,
      properties: {
        contextWindow,
        supportsJsonSchemaOutput: row.supportsToolCall === true,
        supportsNativeWebSearch: false,
        // 原版只在 CN 网关声明 mid-conversation system（国际网关未实测，见 adapter.ts 注释）。
        supportsMidConversationSystem: region === 'cn',
        inputFormat: { supportsImage, supportsVideo: false, supportsPdf: false },
      },
      optionSpecs: {
        // 没有任何档位信息时给一档占位、map 为空对象：不发 reasoning 字段，与内置规则同形。
        reasoningLevel: values.length > 0
          ? { values, map: REASONING_MAP }
          : { values: ['default'], map: '{}' },
        maxOutputTokens: { max: maxTokens },
      },
    },
  }
}

/** 写前自检：严格按 bU 的形状检查，任何一条不过就整批不写。返回错误列表（空数组 = 通过）。 */
export function validateModelRules(rules) {
  const errors = []
  const bools = ['supportsJsonSchemaOutput', 'supportsNativeWebSearch', 'supportsMidConversationSystem']
  rules.forEach((rule, index) => {
    const at = `manualProviderModelRules[${index}](${rule?.providerId}/${rule?.modelId})`
    if (typeof rule?.providerId !== 'string' || !rule.providerId) errors.push(`${at}: providerId 缺失`)
    if (typeof rule?.modelId !== 'string' || !rule.modelId) errors.push(`${at}: modelId 缺失`)
    if (typeof rule?.config?.enabled !== 'boolean') errors.push(`${at}: enabled 必须是布尔`)
    const p = rule?.config?.properties
    if (!p || typeof p !== 'object') { errors.push(`${at}: properties 缺失`); }
    else {
      if (!Number.isInteger(p.contextWindow) || p.contextWindow <= 0) errors.push(`${at}: contextWindow 非法`)
      for (const key of bools) if (typeof p[key] !== 'boolean') errors.push(`${at}: properties.${key} 必须是布尔`)
      const f = p.inputFormat
      for (const key of ['supportsImage', 'supportsVideo', 'supportsPdf']) {
        if (typeof f?.[key] !== 'boolean') errors.push(`${at}: inputFormat.${key} 必须是布尔`)
      }
    }
    const o = rule?.config?.optionSpecs
    if (!o?.reasoningLevel || !Array.isArray(o.reasoningLevel.values) || o.reasoningLevel.values.length === 0) {
      errors.push(`${at}: optionSpecs.reasoningLevel.values 不能为空`)
    } else if (typeof o.reasoningLevel.map !== 'string' || o.reasoningLevel.map.trim() === '') {
      errors.push(`${at}: optionSpecs.reasoningLevel.map 缺失`)
    } else if (new Set(o.reasoningLevel.values).size !== o.reasoningLevel.values.length) {
      errors.push(`${at}: reasoningLevel.values 重复`)
    }
    if (!Number.isInteger(o?.maxOutputTokens?.max) || o.maxOutputTokens.max <= 0) errors.push(`${at}: maxOutputTokens.max 非法`)
    // strict：多出来的键同样会让 ZCode 拒收。
    const extraP = p ? Object.keys(p).filter(k => !['contextWindow', 'supportsJsonSchemaOutput', 'supportsNativeWebSearch', 'supportsMidConversationSystem', 'inputFormat'].includes(k)) : []
    if (extraP.length > 0) errors.push(`${at}: properties 含未知键 ${extraP.join(',')}`)
    const extraC = rule?.config ? Object.keys(rule.config).filter(k => !['enabled', 'properties', 'optionSpecs'].includes(k)) : []
    if (extraC.length > 0) errors.push(`${at}: config 含未知键 ${extraC.join(',')}`)
  })
  return errors
}

function readJSON(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined }
}

/** 原子落盘：先写临时文件再 rename，避免进程中断时留下半截 JSON。 */
function writeJSONAtomic(path, value) {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  renameSync(tmp, path)
}

/**
 * 把一个区的模型规则整批写入：本 provider 旧规则全部替换，别的 provider 一律不动。
 * `keepModelIds` 里的模型若本次目录缺了元数据（残缺刷新），保留它上一次的规则，
 * 避免一次不完整的上游回答把已有模型规则删掉。
 * 返回 { changed, count, path }。
 */
export function syncModelRules({ region = 'cn', rows = [], keepModelIds = [], path = PROVIDER_CONFIG_PATH }) {
  const { providerId } = PROVIDERS[region] ?? PROVIDERS.cn
  const rules = rows.map(row => modelRuleFor(region, row)).filter(Boolean)

  // 写前自检：一条不合法就不能碰文件，否则 ZCode 会把整份配置判空。
  const errors = validateModelRules(rules)
  if (errors.length > 0) {
    throw new Error(`模型规则自检未通过，已拒绝写入：\n${errors.slice(0, 10).join('\n')}`)
  }

  const existing = readJSON(path)
  if (!existing?.config) return { changed: false, count: 0, path }

  const modelConfig = existing.config.modelConfigRules
    ?? (existing.config.modelConfigRules = { providerModelRules: [], manualProviderModelRules: [] })
  const manual = Array.isArray(modelConfig.manualProviderModelRules) ? modelConfig.manualProviderModelRules : []
  const others = manual.filter(rule => rule?.providerId !== providerId)
  const produced = new Set(rules.map(rule => rule.modelId))
  const keep = new Set(keepModelIds)
  const preserved = manual.filter(rule =>
    rule?.providerId === providerId
    && typeof rule?.modelId === 'string'
    && !produced.has(rule.modelId)
    && keep.has(rule.modelId))
  const merged = [...rules, ...preserved]
  const next = [...others, ...merged]

  const before = JSON.stringify(manual)
  const after = JSON.stringify(next)
  if (before === after) return { changed: false, count: merged.length, path }

  if (existsSync(path)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    copyFileSync(path, `${path}.bak-${stamp}`)
  }
  mkdirSync(dirname(path), { recursive: true })
  modelConfig.manualProviderModelRules = next
  writeJSONAtomic(path, existing)
  return { changed: true, count: merged.length, path }
}

/** 读回一个区当前的手动模型规则（只读）。 */
export function readManualModelRules({ region = 'cn', path = PROVIDER_CONFIG_PATH } = {}) {
  const { providerId } = PROVIDERS[region] ?? PROVIDERS.cn
  const existing = readJSON(path)
  const manual = existing?.config?.modelConfigRules?.manualProviderModelRules
  return Array.isArray(manual) ? manual.filter(rule => rule?.providerId === providerId) : []
}

/** 撤掉一个区的全部模型规则。 */
export function removeModelRules({ region = 'cn', path = PROVIDER_CONFIG_PATH } = {}) {
  const { providerId } = PROVIDERS[region] ?? PROVIDERS.cn
  const existing = readJSON(path)
  const manual = existing?.config?.modelConfigRules?.manualProviderModelRules
  if (!Array.isArray(manual)) return { changed: false }
  const next = manual.filter(rule => rule?.providerId !== providerId)
  if (next.length === manual.length) return { changed: false }
  existing.config.modelConfigRules.manualProviderModelRules = next
  writeJSONAtomic(path, existing)
  return { changed: true }
}
