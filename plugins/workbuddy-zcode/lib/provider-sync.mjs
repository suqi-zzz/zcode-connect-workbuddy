/**
 * 把本机 shim 注册成 ZCode 的 provider——国内版与国际版各一条。
 *
 * ZCode 的 provider 清单在 `~/.zcode/v2/provider_config.json`，schema 已在
 * zcode.cjs 里核实过（`providerConfigRules.providerRules[]`，每项 providerId
 * 必填，config.api.type 取 `openai-chat-completions` 即映射到 `openai-compatible`）。
 *
 * 关键约束：`api.baseUrl` 必须是合法 URL 且**不能为空**，而 shim 的端口是运行时
 * 决定的。所以这里只写「状态文件里那个真实端口」，写之前必须确认 shim 活着，
 * 否则等于把一个必坏的地址写进配置。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** ZCode 个人 provider 配置路径。 */
export const PROVIDER_CONFIG_PATH = join(
  process.env.USERPROFILE ?? process.env.HOME ?? '',
  '.zcode', 'v2', 'provider_config.json',
)

/** 与原插件一致：国内版 / 国际版是两个并行供应商。 */
export const PROVIDERS = {
  cn: { providerId: 'workbuddy-local', providerName: 'WorkBuddy 国内版（本机登录态）' },
  global: { providerId: 'workbuddy-global', providerName: 'WorkBuddy 国际版（本机登录态）' },
}

/** 旧版单 provider 的 id，升级时顺带清掉，避免下拉里残留一个坏条目。 */
export const LEGACY_PROVIDER_IDS = ['workbuddy']

function providerOf(region) {
  return PROVIDERS[region] ?? PROVIDERS.cn
}

function readJSON(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined }
}

function backup(path) {
  if (!existsSync(path)) return undefined
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const target = `${path}.bak-${stamp}`
  copyFileSync(path, target)
  return target
}

/** 原子落盘：先写临时文件再 rename，避免进程中断时留下半截 JSON。 */
function writeJSONAtomic(path, value) {
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  renameSync(tmp, path)
}

/** 空骨架：首次写入时 ZCode 可能还没有这个文件。 */
function emptyConfig() {
  return {
    schemaVersion: 1,
    config: {
      providerOrder: [],
      providerConfigRules: { templateRules: [], providerRules: [] },
      modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
    },
  }
}

/**
 * 构造一个区的 provider 规则。
 *
 * 不写 logo：`{type:'builtin', key}` 的 key 是 ZCode 内置图标表里的键，编一个
 * 不存在的 key 不如省略——schema 允许 absence，写错则可能渲染成空白格。
 */
export function buildProviderRule({ region = 'cn', port, secret, modelIds, enabled = true }) {
  const { providerId, providerName } = providerOf(region)
  return {
    providerId,
    providerName,
    enabled: enabled !== false,
    config: {
      group: 'standard-personal',
      access: {
        type: 'api-key',
        apiKey: secret,
      },
      api: {
        type: 'openai-chat-completions',
        baseUrl: `http://127.0.0.1:${port}`,
      },
      // 关键：本 provider 没有 templateId，模型清单只能来自 personalModelIds。
      // 只写 modelOrder 时列表是空的——modelOrder 只负责排序，不负责「有哪些模型」。
      // 反证：built-in 的 deepseek 规则 personalModelIds 为空也能出模型，是因为它有
      // templateId，模型 id 由内置模板带出来；我们这条没有模板，必须自己列。
      ...(Array.isArray(modelIds) && modelIds.length > 0
        ? { personalModelIds: modelIds, modelOrder: modelIds }
        : {}),
    },
  }
}

/**
 * 写入 / 更新一个区的 provider 规则。返回 { path, backupPath, changed }。
 *
 * 已经一致时不动文件——ZCode 未必热加载，无谓的重写只会平白制造一次
 * 「配置变了」的假信号。
 */
export function syncProvider({ region = 'cn', port, secret, modelIds, enabled = true, path = PROVIDER_CONFIG_PATH }) {
  if (!Number.isInteger(port) || port <= 0) throw new Error(`无效端口 ${port}`)
  if (typeof secret !== 'string' || secret.length < 16) throw new Error('无效密钥')

  const { providerId } = providerOf(region)
  const rule = buildProviderRule({ region, port, secret, modelIds, enabled })
  const existing = readJSON(path) ?? emptyConfig()

  const config = existing.config ?? emptyConfig().config
  const rules = config.providerConfigRules ?? { templateRules: [], providerRules: [] }
  const list = Array.isArray(rules.providerRules) ? rules.providerRules : []

  const index = list.findIndex(row => row?.providerId === providerId)
  const before = index === -1 ? undefined : JSON.stringify(list[index])
  const after = JSON.stringify(rule)

  if (before === after) {
    return { path, backupPath: undefined, changed: false }
  }

  const next = [...list]
  if (index === -1) next.push(rule)
  else next[index] = rule
  rules.providerRules = next
  config.providerConfigRules = rules

  const providerOrder = Array.isArray(config.providerOrder) ? [...config.providerOrder] : []
  if (!providerOrder.includes(providerId)) providerOrder.push(providerId)
  config.providerOrder = providerOrder

  const backupPath = backup(path)
  mkdirSync(dirname(path), { recursive: true })
  writeJSONAtomic(path, { ...existing, config })

  return { path, backupPath, changed: true }
}

/**
 * 清掉历史遗留的 provider 条目（旧版单 provider id `workbuddy`）。
 * 只删 LEGACY_PROVIDER_IDS 里的，不碰用户自己的东西。
 */
export function purgeLegacyProviders({ path = PROVIDER_CONFIG_PATH } = {}) {
  const existing = readJSON(path)
  const rules = existing?.config?.providerConfigRules
  const list = rules?.providerRules
  if (!Array.isArray(list)) return { changed: false }
  const next = list.filter(row => !LEGACY_PROVIDER_IDS.includes(row?.providerId))
  if (next.length === list.length) return { changed: false }
  const backupPath = backup(path)
  rules.providerRules = next
  existing.config.providerOrder = (existing.config.providerOrder ?? [])
    .filter(id => !LEGACY_PROVIDER_IDS.includes(id))
  writeJSONAtomic(path, existing)
  return { changed: true, backupPath }
}

/** 从配置里撤掉一个区的 provider，用于卸载或排障回滚。 */
export function removeProvider({ region = 'cn', path = PROVIDER_CONFIG_PATH } = {}) {
  const { providerId } = providerOf(region)
  const existing = readJSON(path)
  if (!existing?.config) return { changed: false }
  const rules = existing.config.providerConfigRules
  const list = rules?.providerRules
  if (!Array.isArray(list)) return { changed: false }

  const next = list.filter(row => row?.providerId !== providerId)
  if (next.length === list.length) return { changed: false }

  const backupPath = backup(path)
  rules.providerRules = next
  existing.config.providerOrder = (existing.config.providerOrder ?? [])
    .filter(id => id !== providerId)
  writeJSONAtomic(path, existing)
  return { changed: true, backupPath }
}

/** 读回一个区当前登记的规则，供面板显示。 */
export function readProviderRule({ region = 'cn', path = PROVIDER_CONFIG_PATH } = {}) {
  const { providerId } = providerOf(region)
  const existing = readJSON(path)
  const list = existing?.config?.providerConfigRules?.providerRules
  if (!Array.isArray(list)) return undefined
  return list.find(row => row?.providerId === providerId)
}

/**
 * 用户通过 workbuddy_set_models 显式勾选的模型子集（存在才代表是「手动选择」）。
 * 不要用 provider 规则里的 personalModelIds 判断——那是每次启动都会写全量/交集的结果，
 * 区分不出「用户勾了子集」和「上游新增了模型」。
 */
export const SELECTION_PATH = join(
  process.env.USERPROFILE ?? process.env.HOME ?? '',
  '.zcode', 'v2', 'workbuddy-zcode', 'selection.json',
)

function readSelectionDoc(path) {
  return readJSON(path) ?? {}
}

export function readSelection({ region = 'cn', path = SELECTION_PATH } = {}) {
  const doc = readSelectionDoc(path)
  const ids = doc?.[region]
  return Array.isArray(ids) ? ids.filter(id => typeof id === 'string' && id !== '') : undefined
}

export function writeSelection({ region = 'cn', ids, path = SELECTION_PATH } = {}) {
  const doc = readSelectionDoc(path)
  doc[region] = Array.isArray(ids) ? [...ids] : []
  mkdirSync(dirname(path), { recursive: true })
  writeJSONAtomic(path, doc)
}

export function clearSelection({ region = 'cn', path = SELECTION_PATH } = {}) {
  const doc = readSelectionDoc(path)
  if (doc[region] === undefined) return
  delete doc[region]
  mkdirSync(dirname(path), { recursive: true })
  writeJSONAtomic(path, doc)
}
