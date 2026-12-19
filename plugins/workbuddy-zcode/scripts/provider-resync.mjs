// 把「状态文件里的端口/密钥 + 真实模型目录」重新写进 provider_config.json（按区分）。
//
// 平时由插件宿主在会话启动时自动做；这个脚本用于改了 provider 规则格式后
// 手动补一次，不必去重启 ZCode。写之前会留 .bak-<时间戳> 备份。
//
// 用法：node scripts/provider-resync.mjs [cn|global]
import { readState, regionSpec, REGIONS } from '../lib/workbuddy.mjs'
import { syncProvider, readProviderRule, PROVIDER_CONFIG_PATH } from '../lib/provider-sync.mjs'

const region = process.argv[2] ?? 'cn'
if (!REGIONS.includes(region)) {
  console.error(`region 只能是 ${REGIONS.join(' / ')}`)
  process.exit(1)
}
const spec = regionSpec(region)
const state = readState(spec.stateFile)
if (!state) {
  console.error(`${spec.label}：没有 ${spec.stateFile}：shim 守护进程没起过，先跑一次插件或 scripts/mcp-smoke.mjs`)
  process.exit(1)
}

const res = await fetch(`${state.baseUrl}/v1/models`, {
  headers: { Authorization: `Bearer ${state.secret}` },
})
if (!res.ok) {
  console.error(`${spec.label}：取模型目录失败：HTTP ${res.status}`)
  process.exit(1)
}
const body = await res.json()
const modelIds = (body?.data ?? []).map(row => row.id).filter(Boolean)

const result = syncProvider({ region, port: state.port, secret: state.secret, modelIds })
const rule = readProviderRule({ region })
console.log(JSON.stringify({
  region,
  port: state.port,
  models: modelIds.length,
  changed: result.changed,
  backup: result.backupPath ?? null,
  configPath: PROVIDER_CONFIG_PATH,
  personalModelIds: rule?.config?.personalModelIds?.length ?? 0,
  modelOrder: rule?.config?.modelOrder?.length ?? 0,
}, null, 2))
