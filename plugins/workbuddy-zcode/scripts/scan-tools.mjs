import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = process.argv[2]
const want = new RegExp(process.argv[3] ?? 'workbuddy_[a-z0-9_]+', 'g')

function walk(dir, out = []) {
  let entries = []
  try { entries = readdirSync(dir) } catch (e) { console.log('ERR', dir, e.message); return out }
  for (const name of entries) {
    if (name === 'node_modules' || name === '.git') continue
    const full = join(dir, name)
    let st
    try { st = statSync(full) } catch { continue }
    if (st.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx|js|mjs|md|json)$/.test(name) && st.size < 4_000_000) out.push(full)
  }
  return out
}

const files = walk(root)
console.log('files', files.length)
const seen = new Map()
for (const f of files) {
  let text = ''
  try { text = readFileSync(f, 'utf8') } catch { continue }
  const hits = [...new Set(text.match(want) ?? [])]
  if (hits.length === 0) continue
  const rel = relative(root, f).replaceAll('\\', '/')
  if (process.argv[4] === 'files') { console.log(rel, '=>', hits.join(', ')); continue }
  for (const h of hits) {
    if (!seen.has(h)) seen.set(h, [])
    seen.get(h).push(rel)
  }
}
if (process.argv[4] !== 'files') {
  for (const [h, where] of [...seen].sort()) console.log(h, '<=', where.slice(0, 5).join(' | '))
}
