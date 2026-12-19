// 列出原插件对外暴露的工具名、命令与路由常量，用于核对 ZCode 侧覆盖度。
import { readFileSync } from 'node:fs'
const file = process.argv[2]
const t = readFileSync(file, 'utf8')

const names = new Set()
for (const m of t.matchAll(/name:\s*['"]([a-zA-Z][a-zA-Z0-9_]{2,60})['"]/g)) names.add(m[1])
console.log('=== name: values ===')
console.log([...names].join('\n'))

console.log('=== TOOL NAME consts ===')
for (const m of t.matchAll(/(?:const|export const)\s+([A-Z0-9_]*(?:TOOL|COMMAND|NAMESPACE|SLOT|ROUTE)[A-Z0-9_]*)\s*(?::[^=]+)?=\s*['"`]([^'"`]+)['"`]/g)) {
  console.log(m[1], '=', m[2])
}

console.log('=== WORKBUDDY paths ===')
for (const m of t.matchAll(/WORKBUDDY_([A-Z_]+_PATH|URL|ENDPOINT)\s*=\s*['"`]([^'"`]+)['"`]/g)) {
  console.log(m[1], '=', m[2])
}

console.log('=== registerTool-ish calls ===')
for (const m of t.matchAll(/\.register\(\s*([A-Za-z_$][\w$.]*)\s*,\s*['"]([^'"]+)['"]/g)) console.log(m[1], m[2])
for (const m of t.matchAll(/tools\.register\b|ctx\.tools\b/g)) {
  // count only
}
console.log('ctx.tools occurrences:', (t.match(/ctx\.tools/g) ?? []).length)
