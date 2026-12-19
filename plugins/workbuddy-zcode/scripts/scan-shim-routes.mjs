// 只读扫描：列出 engine/shim.js 里注册的 HTTP 路由与请求处理分支，供 ZCode 面板/工具复用。
import { readFileSync } from 'node:fs'
const file = process.argv[2]
const s = readFileSync(file, 'utf8')
const lines = s.split('\n')

const out = []
lines.forEach((line, i) => {
  const t = line.trim()
  if (/method\s*===\s*['"](GET|POST|PUT|DELETE)['"]/.test(t) ||
      /(match|route|pathname|url\.pathname)\s*(===|==|\.startsWith|\.match)/.test(t) && /['"`]\//.test(t)) {
    out.push(`${i + 1}: ${t.slice(0, 200)}`)
  }
})
console.log(out.slice(0, 120).join('\n'))
console.log('--- total', out.length)
