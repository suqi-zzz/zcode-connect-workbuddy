// 查看官方 zcode-site 服务端里 PANEL_URI / ui:// 资源的注册与返回结构，作为 MCP App 面板实现参照。
import { readFileSync } from 'node:fs'
const s = readFileSync(process.argv[2], 'utf8')

const show = (label, needle, before = 110, after = 230, max = 6) => {
  let idx = 0
  let n = 0
  console.log('=== ' + label + ' ===')
  while ((idx = s.indexOf(needle, idx)) >= 0 && n < max) {
    console.log('@' + idx + ': ' + JSON.stringify(s.slice(Math.max(0, idx - before), idx + after)))
    idx += needle.length
    n += 1
  }
}

show('PANEL_URI', 'PANEL_URI', 80, 200, 12)
show('resources/list handler', 'resources/list', 60, 260, 6)
show('resources/read handler', 'resources/read', 60, 260, 6)
show('outputTemplate', 'outputTemplate', 120, 200, 4)
show('openai/outputTemplate', 'openai/outputTemplate', 120, 240, 4)
show('_meta', '_meta:', 80, 160, 6)
