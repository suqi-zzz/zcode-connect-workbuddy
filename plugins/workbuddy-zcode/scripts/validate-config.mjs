// 校验 ~/.zcode/v2/provider_config.json 是否能被 ZCode 接受。
//
// 背景：ZCode 对这份文件做 strict 校验，任何一条规则不合法就整份降级为空配置
// （用户自己的 provider 也会消失）。这里的检查项镜像 zcode.cjs 里的 schema：
//   providerRules[]        { providerId, enabled, config.api.baseUrl?, config.access.apiKey? }
//   manualProviderModelRules[]  见 lib/model-rules.mjs 的 validateModelRules
//   providerModelRules 与 manualProviderModelRules 不得出现同一 providerId/modelId
// 用法：node scripts/validate-config.mjs   → 退出码 0 = 通过
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { dirname } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const { validateModelRules } = await import(pathToFileURL(join(here, '..', 'lib', 'model-rules.mjs')).href)
const { PROVIDER_CONFIG_PATH } = await import(pathToFileURL(join(here, '..', 'lib', 'provider-sync.mjs')).href)

const path = process.argv[2] ?? PROVIDER_CONFIG_PATH
const errors = []

let doc
try { doc = JSON.parse(readFileSync(path, 'utf8')) } catch (e) { console.error(`JSON 解析失败：${e.message}`); process.exit(1) }

if (doc.schemaVersion !== 1) errors.push(`schemaVersion 应为 1，实际 ${doc.schemaVersion}`)
const config = doc.config ?? {}
const rules = config.providerConfigRules?.providerRules
if (!Array.isArray(rules)) errors.push('providerConfigRules.providerRules 不是数组')
else rules.forEach((r, i) => {
  const at = `providerRules[${i}]`
  if (typeof r?.providerId !== 'string' || !r.providerId) errors.push(`${at}: providerId 缺失`)
  if (r?.enabled !== undefined && typeof r.enabled !== 'boolean') errors.push(`${at}: enabled 若存在必须是布尔`)
  const url = r?.config?.api?.baseUrl
  if (url !== undefined && (typeof url !== 'string' || !/^https?:\/\//.test(url))) errors.push(`${at}: api.baseUrl 不是合法 URL（${url}）`)
  const key = r?.config?.access?.apiKey
  if (key !== undefined && typeof key !== 'string') errors.push(`${at}: access.apiKey 必须是字符串`)
})

const mcr = config.modelConfigRules ?? {}
const manual = mcr.manualProviderModelRules ?? []
const builtin = mcr.providerModelRules ?? []
for (const e of validateModelRules(manual)) errors.push(e)

const builtinKeys = new Set(builtin.map(r => JSON.stringify([r?.providerId, r?.modelId])))
manual.forEach((r, i) => {
  if (builtinKeys.has(JSON.stringify([r?.providerId, r?.modelId]))) errors.push(`manualProviderModelRules[${i}]: 与 providerModelRules 重复 (${r?.providerId}/${r?.modelId})`)
})

const order = config.providerOrder
if (order !== undefined && !Array.isArray(order)) errors.push('providerOrder 不是数组')
else if (Array.isArray(order)) {
  const known = new Set(rules.map(r => r?.providerId))
  for (const id of order) if (!known.has(id) && !String(id).startsWith('account:')) errors.push(`providerOrder 引用了未登记的 provider: ${id}`)
}

if (errors.length > 0) {
  console.error(`配置校验失败（${errors.length} 项），ZCode 会把这份配置降级为空：`)
  for (const e of errors.slice(0, 40)) console.error('  - ' + e)
  process.exit(2)
}
console.log(`配置校验通过：provider ${rules.length} 条，手动模型规则 ${manual.length} 条，内置模型规则 ${builtin.length} 条`)
