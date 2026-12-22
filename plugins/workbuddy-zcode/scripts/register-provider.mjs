#!/usr/bin/env node
/**
 * 一次性引导脚本：在没有可用模型的 ZCode 里先把 WorkBuddy 供应商与守护进程准备好。
 *
 * 背景：第三方 ZCode 插件的 MCP 宿主是会话级的；全新 ZCode（没有任何模型、无法创建任务）
 * 不会启动会话，也就不会启动插件宿主，形成死锁。本脚本直接在本机完成插件宿主启动时做的
 * 关键工作：启动两区 shim 守护进程、把 provider 与模型规则写入 provider_config.json，
 * 然后退出（守护进程为 detached，会继续运行）。之后重新打开 ZCode 就能看到供应商并创建任务。
 *
 * 用法（Windows 无系统 Node 时通过 ZCode 自带 node 回退）：
 *   $env:ZCODE_NODE_FALLBACK_EXEC_PATH='D:\Program Files\ZCode\ZCode.exe'
 *   & "$env:USERPROFILE\.zcode\cli\node-fallback\v1\node.cmd" "<插件目录>\scripts\register-provider.mjs"
 */
import { createEngine, createLogger, ensureShimDaemon, regionSpec, REGIONS } from '../lib/workbuddy.mjs'
import { syncRegionArtifacts, resolveEnabledModelIds } from '../lib/region-sync.mjs'
import { fallbackModelsFor } from '../engine/catalog.js'

process.env.ELECTRON_RUN_AS_NODE = '1'
const log = createLogger((level, message) => {
  try { process.stderr.write(`[${level}] ${message}\n`) } catch { /* ignore */ }
})
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let failed = false
for (const region of REGIONS) {
  const spec = regionSpec(region)
  try {
    const engine = await createEngine({ logger: log, region })
    if (engine.loggedIn === true) {
      try {
        await Promise.race([engine.catalog.refresh(engine.client), sleep(8000)])
      } catch { /* 用缓存/兜底 */ }
    }
    const daemon = await ensureShimDaemon({ logger: log, region })
    if (!daemon) {
      failed = true
      console.error(`${spec.label}: shim 守护进程启动失败`)
      continue
    }
    let rows = engine.catalog.current()
    if (!Array.isArray(rows) || rows.length === 0) rows = fallbackModelsFor(region)
    const live = engine.loggedIn === true && engine.catalog.hasLiveRoster() === true
    const result = syncRegionArtifacts({
      region,
      port: daemon.port,
      secret: daemon.secret,
      rows,
      modelIds: resolveEnabledModelIds(region, rows),
      isLive: live,
      keepModelIds: rows.map(row => row?.id).filter(Boolean),
    })
    console.log(`${spec.label}: ${result.skipped ? `跳过（${result.skipped}）` : `${result.ids.length} 个模型已登记`}，守护进程端口 ${daemon.port}，登录态 ${engine.loggedIn ? '已登录' : '未登录（使用兜底模型）'}`)
  } catch (error) {
    failed = true
    console.error(`${spec.label}: 失败 ${error?.message ?? error}`)
  }
}
console.log(failed ? '部分区域失败，请查看 ~/.zcode/v2/workbuddy-zcode/shim-daemon.log' : '供应商登记与守护进程启动完成，请重新打开 ZCode')
process.exit(failed ? 1 : 0)
