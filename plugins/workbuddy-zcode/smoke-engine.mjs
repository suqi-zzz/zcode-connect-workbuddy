import { createEngine, createLogger, readState, probeHealth, regionSpec, REGIONS } from './lib/workbuddy.mjs'

const region = REGIONS.includes(process.argv[2]) ? process.argv[2] : undefined
const log = createLogger((level, msg) => console.log(`[${level}] ${msg}`))

const engine = await createEngine({ logger: log, ...(region === undefined ? {} : { region }) })
console.log('loggedIn =', engine.loggedIn)
console.log('domain   =', engine.domain)
console.log('uid      =', engine.uid)
console.log('region   =', engine.store.getActiveRegion())

const models = engine.catalog.current()
console.log('models   =', models.length, models.slice(0, 5).map(m => m.id).join(', '))
console.log('live     =', engine.catalog.hasLiveRoster())

const accounts = await engine.store.accounts()
console.log('accounts =', accounts.length)
for (const a of accounts) console.log('   -', a.region, a.name ?? a.accountId ?? a.label ?? JSON.stringify(a).slice(0, 120))

console.log('imageTool =', engine.imageTool?.name)
console.log('videoTool =', engine.videoTool?.name)
console.log('search    =', engine.searchProvider?.id)

const refreshed = await engine.catalog.refresh(engine.client)
console.log('after refresh models =', refreshed.length, 'live =', engine.catalog.hasLiveRoster())
console.log('前 10 个:', refreshed.slice(0, 10).map(m => m.id).join(', '))

const state = readState(region === undefined ? undefined : regionSpec(region).stateFile)
console.log('state =', state === undefined ? '(none)' : JSON.stringify({ ...state, secret: '***' }))

