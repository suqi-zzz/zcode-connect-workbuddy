import { renderPanelHtml } from '../lib/panel.mjs'

const html = renderPanelHtml({
  regions: {
    cn: {
      label: '国内版',
      providerId: 'workbuddy-local',
      loggedIn: true,
      domain: 'www.workbuddy.cn',
      shim: { running: true, port: 23219, upstreamPort: 23119, pid: 123 },
      provider: { registered: true, baseUrl: 'http://127.0.0.1:23219', modelCount: 2 },
      models: ['deepseek-v4.1-flash', 'glm-5.4'],
      accounts: [{ id: 'acc-test-1', name: 'tester', domain: 'www.workbuddy.cn', source: 'dsh', owner: 'desktop', expiresAtMs: 1799747956000, selected: true, expiredReadOnly: false }],
    },
    global: {
      label: '国际版',
      providerId: 'workbuddy-global',
      loggedIn: false,
      domain: undefined,
      shim: { running: false },
      provider: { registered: false },
      models: [],
    },
  },
  tools: ['workbuddy_draw_image', 'workbuddy_status'],
  settings: {
    path: 'settings.json',
    values: { earlyRefresh: true, autoCheckin: false, creditFloor: 0, modelOverrides: { cn: { image: { m1: false } } } },
    sources: { earlyRefresh: 'default', autoCheckin: 'default', creditFloor: 'default' },
    selectedAccount: { cn: '', global: '' },
    meta: {
      earlyRefresh: { type: 'boolean', title: '自动刷新即将过期的登录', description: 'x' },
      autoCheckin: { type: 'boolean', title: '自动每日签到', description: 'x' },
      creditFloor: { type: 'number', title: '积分安全线', description: 'x' },
      modelOverrides: { type: 'json', title: '逐模型覆盖', description: 'x' },
    },
  },
  stateFile: 'state.json',
  logFile: 'shim-daemon.log',
  version: '1.7.7',
  generatedAt: '2026-12-15T09:00:00.000Z',
})

const start = html.indexOf('<script>')
const end = html.lastIndexOf('</script>')
const code = html.slice(start + 8, end)
try {
  new Function(code)
  console.log('script syntax OK,', code.length, 'chars')
} catch (error) {
  console.log('SYNTAX ERR:', error.message)
  process.exitCode = 1
}
console.log('html bytes', html.length)
console.log('snapshot embedded', html.includes('"loggedIn":true'))
console.log('has two regions', html.includes('data-region="cn"') && html.includes('data-region="global"'))
console.log('no raw </script> in snapshot', !html.slice(0, start).includes('</script>'))
console.log('has tabs', ['overview', 'accounts', 'models', 'settings', 'diagnostics'].every(tab => html.includes('data-tab="' + tab + '"')))
console.log('has settings form fields', html.includes('data-setting="earlyRefresh"') && html.includes('data-setting="creditFloor"') && html.includes('data-setting="modelOverrides"'))
console.log('appInfo 1.7.7', html.includes("version: '1.7.7'"))
console.log('in-page modal', html.includes('id="modal"') && code.includes('showDialog'))
console.log('no native dialogs', !/(^|[^.\w])(confirm|prompt|alert)\s*\(/.test(code))
