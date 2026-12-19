// 插件自检：直接拉起 lib/index.mjs 的 MCP stdio 服务，走一遍真协议。
//
// 覆盖：initialize → tools/list → resources/list → resources/read →
// tools/call workbuddy_status。任何一步不应答或形状不对就算失败。
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const entry = join(here, '..', 'lib', 'index.mjs')
const entryUrl = pathToFileURL(entry).href

const child = spawn(process.execPath, ['-e', `import(${JSON.stringify(entryUrl)}).then(m => m.main())`], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
})

const stderr = []
child.stderr.on('data', chunk => stderr.push(chunk.toString('utf8')))

const rl = createInterface({ input: child.stdout })
const waiters = new Map()
let seq = 0

rl.on('line', (line) => {
  const text = line.trim()
  if (text === '') return
  let message
  try { message = JSON.parse(text) } catch {
    console.error('NON-JSON LINE:', text.slice(0, 200))
    return
  }
  if (message.id !== undefined && waiters.has(message.id)) {
    const { resolve } = waiters.get(message.id)
    waiters.delete(message.id)
    resolve(message)
  }
})

function request(method, params, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => {
      waiters.delete(id)
      reject(new Error(`${method} 超时（${timeoutMs}ms）`))
    }, timeoutMs)
    waiters.set(id, {
      resolve: (message) => {
        clearTimeout(timer)
        if (message.error) reject(new Error(`${method} 返回错误：${JSON.stringify(message.error)}`))
        else resolve(message.result)
      },
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
}

const checks = []
function check(name, ok, detail) {
  checks.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

try {
  const init = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'mcp-smoke', version: '1' },
  })
  check('initialize', init?.serverInfo?.name === 'workbuddy-zcode', JSON.stringify(init?.serverInfo))
  check('capabilities.tools', init?.capabilities?.tools !== undefined)

  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')

  const list = await request('tools/list', {})
  const names = (list?.tools ?? []).map(tool => tool.name)
  check('tools/list', names.length >= 3, names.join(', '))
  check('有状态工具', names.includes('workbuddy_status'))
  check('有搜索工具', names.includes('workbuddy_web_search'))
  check('有测速工具', names.includes('workbuddy_model_tps'))
  check('有账号管理工具', names.includes('workbuddy_accounts') && names.includes('workbuddy_set_account'))
  check('有批量与成长工具', ['workbuddy_batch_checkin', 'workbuddy_batch_test', 'workbuddy_growth'].every(name => names.includes(name)))
  check('有设置与诊断工具', names.includes('workbuddy_settings') && names.includes('workbuddy_diagnostics'))
  check('有登录/导入导出/设备工具', ['workbuddy_oauth_start', 'workbuddy_oauth_poll', 'workbuddy_export_accounts', 'workbuddy_import_accounts', 'workbuddy_remove_account', 'workbuddy_logout', 'workbuddy_device'].every(name => names.includes(name)))

  const resources = await request('resources/list', {})
  const status = (resources?.resources ?? []).find(r => r.uri === 'ui://workbuddy/status')
  check('resources/list', status !== undefined, JSON.stringify(resources?.resources?.map(r => r.uri)))
  check('面板 mimeType', status?.mimeType === 'text/html;profile=mcp-app', status?.mimeType)

  const read = await request('resources/read', { uri: 'ui://workbuddy/status' })
  const html = read?.contents?.[0]?.text ?? ''
  check('resources/read 返回 HTML', html.startsWith('<!doctype html'), `${html.length} 字节`)
  check('HTML 含快照', html.includes('WorkBuddy 接入状态'))
  check('HTML 含握手', html.includes('ui/initialize'))

  const result = await request('tools/call', { name: 'workbuddy_status', arguments: {} }, 60000)
  const text = result?.content?.[0]?.text ?? ''
  let parsed
  try { parsed = JSON.parse(text) } catch { parsed = undefined }
  const cn = parsed?.regions?.cn
  const global = parsed?.regions?.global
  check('tools/call workbuddy_status', parsed !== undefined, parsed
    ? `cn loggedIn=${cn?.loggedIn} models=${cn?.models?.length} | global loggedIn=${global?.loggedIn} models=${global?.models?.length}`
    : text.slice(0, 120))
  check('状态含两区', cn !== undefined && global !== undefined, Object.keys(parsed?.regions ?? {}).join(','))
  check('国内版 shim 已起', cn?.shim?.running === true, String(cn?.shim?.port))
  check('国内版 provider 已登记', cn?.provider?.registered === true, String(cn?.provider?.baseUrl))
  check('国内版模型目录非空', (cn?.models?.length ?? 0) > 0, String(cn?.models?.length))
  // 国际版：登录了就该有 shim + provider + 目录；没登录则三项都应为空，不能出现半截状态。
  if (global?.loggedIn === true) {
    check('国际版 shim 已起', global.shim?.running === true, String(global.shim?.port))
    check('国际版 provider 已登记', global.provider?.registered === true, String(global.provider?.baseUrl))
    check('国际版模型目录非空', (global.models?.length ?? 0) > 0, String(global.models?.length))
  } else {
    check('国际版未登录时不登记 provider', global?.provider?.registered !== true, String(global?.provider?.registered))
  }
  // 两区的 provider 必须指向不同端口，否则就是抢了同一个守护。
  if (cn?.provider?.registered && global?.provider?.registered) {
    check('两区端口互不冲突', cn.provider.baseUrl !== global.provider.baseUrl, `${cn.provider.baseUrl} vs ${global.provider.baseUrl}`)

  const accountsCall = await request('tools/call', { name: 'workbuddy_accounts', arguments: { region: 'cn' } }, 30000)
  const accountsText = accountsCall?.content?.[0]?.text ?? ''
  let accountsParsed
  try { accountsParsed = JSON.parse(accountsText) } catch { accountsParsed = undefined }
  check('workbuddy_accounts', Array.isArray(accountsParsed?.cn?.accounts), accountsParsed ? `${accountsParsed.cn.accounts.length} 个账号` : accountsText.slice(0, 120))

  const settingsCall = await request('tools/call', { name: 'workbuddy_settings', arguments: {} }, 20000)
  const settingsText = settingsCall?.content?.[0]?.text ?? ''
  let settingsParsed
  try { settingsParsed = JSON.parse(settingsText) } catch { settingsParsed = undefined }
  check('workbuddy_settings', typeof settingsParsed?.values?.autoCheckin === 'boolean', settingsParsed ? Object.keys(settingsParsed.values).length + ' 项设置' : settingsText.slice(0, 120))
  const imageAuthorized = settingsParsed?.values?.imageToolCn === true || settingsParsed?.values?.imageToolGlobal === true
  const videoAuthorized = settingsParsed?.values?.videoToolCn === true || settingsParsed?.values?.videoToolGlobal === true
  check('生图工具按授权注册', names.includes('workbuddy_draw_image') === imageAuthorized, `authorized=${imageAuthorized}`)
  check('生视频工具按授权注册', names.includes('workbuddy_draw_video') === videoAuthorized, `authorized=${videoAuthorized}`)
  const cliEnabled = settingsParsed?.values?.cliBridgeEnabled === true
  check('CLI 工具按开关注册', names.includes('workbuddy_codebuddy_ask') === cliEnabled, `enabled=${cliEnabled}`)
  }
} catch (error) {
  check('协议交互', false, error.message)
} finally {
  child.stdin.end()
  setTimeout(() => { try { child.kill() } catch { /* ignore */ } }, 1500).unref?.()
}

const failed = checks.filter(c => !c.ok)
if (failed.length > 0) {
  console.error('\n--- server stderr ---')
  console.error(stderr.join('').slice(-4000))
}
console.log(`\n${checks.length - failed.length}/${checks.length} 通过`)
process.exitCode = failed.length === 0 ? 0 : 1