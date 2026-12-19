import { readState, createEngine, createLogger, regionSpec, REGIONS } from './lib/workbuddy.mjs'
import { syncProvider, readProviderRule, PROVIDER_CONFIG_PATH } from './lib/provider-sync.mjs'

const region = REGIONS.includes(process.argv[2]) ? process.argv[2] : 'cn'
const spec = regionSpec(region)
const log = createLogger((l, m) => console.log(`[${l}] ${m}`))
const state = readState(spec.stateFile)
if (!state) { console.log(`${spec.label}：没有状态文件，先跑 test-daemon.mjs`); process.exit(1) }

const engine = await createEngine({ logger: log, region })
await engine.catalog.refresh(engine.client)
const modelIds = engine.catalog.current().map(r => r.id).filter(Boolean)

console.log('区域     =', region)
console.log('配置路径 =', PROVIDER_CONFIG_PATH)
console.log('模型数   =', modelIds.length)

const result = syncProvider({ region, port: state.port, secret: state.secret, modelIds })
console.log('写入结果 =', JSON.stringify(result))

const rule = readProviderRule({ region })
console.log('读回规则 =', JSON.stringify(rule, null, 2).replace(state.secret, state.secret.slice(0, 6) + '…'))
