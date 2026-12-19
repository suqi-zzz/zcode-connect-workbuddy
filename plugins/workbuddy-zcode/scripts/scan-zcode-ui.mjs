// 只读扫描：在 ZCode 运行时里查 ui:// 面板与 MCP App 相关协议字符串，确定面板资源与工具清单的契约。
import { readFileSync, statSync } from 'node:fs'
const file = process.argv[2]
const needles = process.argv.slice(3)
const s = readFileSync(file, 'utf8')
console.log('size', s.length)
for (const needle of needles) {
  let idx = 0, n = 0
  console.log('\n===== ' + needle + ' =====')
  while ((idx = s.indexOf(needle, idx)) >= 0 && n < 8) {
    console.log('@' + idx + ': ' + JSON.stringify(s.slice(Math.max(0, idx - 160), idx + needle.length + 220)))
    idx += needle.length
    n += 1
  }
  if (n === 0) console.log('(none)')
}
