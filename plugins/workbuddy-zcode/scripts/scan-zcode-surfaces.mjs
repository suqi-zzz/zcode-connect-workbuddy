// 只读扫描 zcode.cjs：查插件 ui.surfaces 如何被消费、面板资源如何加载、MCP Apps 桥的工具调用路径。
import { readFileSync } from 'node:fs'
const file = process.argv[2]
const s = readFileSync(file, 'utf8')
const show = (needle, before, after, max = 6) => {
  let idx = 0, n = 0
  console.log('\n===== ' + needle + ' =====')
  while ((idx = s.indexOf(needle, idx)) >= 0 && n < max) {
    console.log('@' + idx + ': ' + JSON.stringify(s.slice(Math.max(0, idx - before), idx + needle.length + after)))
    idx += needle.length
    n += 1
  }
  if (n === 0) console.log('(none)')
}
const mode = process.argv[3] ?? 'all'
if (mode === 'all' || mode === 'surfaces') show('surfaces', 200, 400, 8)
if (mode === 'all' || mode === 'ui-resource') show('ui/resourceUri', 200, 400, 6)
if (mode === 'all' || mode === 'readres') show('resources/read', 200, 400, 6)
