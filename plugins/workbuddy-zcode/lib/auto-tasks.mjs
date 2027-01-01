/**
 * 后台自动任务（在常驻 shim 守护进程里运行，跨会话生效）：
 *   - 凭据到期前续期（受 earlyRefresh 控制，覆盖本区全部账号）
 *   - 自动每日签到（仅国内版）
 *   - 自动兑换成长奖励 / 自动点亮今日活跃（两区，后两者默认关闭，会消耗少量积分）
 *
 * 规则与状态机全部复用 engine/ 里的实现（auto-checkin、growth-run、growth-state-store、
 * daily-done-store），这里只提供 ZCode 的时钟与账号枚举。
 */
import { checkinAllAccounts } from '../engine/account-pool-run.js'
import {
  redeemGrowthAll,
  activateGrowthAll,
  settledGrowthIds,
  growthPendingTargets,
  foldGrowthAttempt,
} from '../engine/growth-run.js'
import { activateGrowth } from '../engine/growth-acp.js'
import {
  emptyAutoCheckinState,
  foldAttempt,
  isDue,
  dayKeyFor,
  pendingTargets,
} from '../engine/auto-checkin.js'
import { readAutoCheckinState, writeAutoCheckinState } from '../engine/auto-checkin-store.js'
import { readGrowthState, writeGrowthState } from '../engine/growth-state-store.js'
import { markDoneToday } from '../engine/daily-done-store.js'
import { growthHostOf, isTravelNoBuddyError } from '../engine/upstream.js'
import { credentialOwnerOf, WorkBuddyReadOnlyCredentialError } from '../engine/auth.js'
import { isRenewableCredentialOwner } from '../engine/credential-owner.js'
import { runTravelAll } from '../engine/growth-travel.js'
import { isRouterModelId } from '../engine/native-modality.js'
import { getSetting, earlyRefreshFor } from './settings.mjs'
import { poolAccountRows } from './account-runtime.mjs'

const CREDENTIAL_REFRESH_INTERVAL_MS = 30 * 60_000

function regionStore(engine, region) {
  return engine?.store?.stores?.[region] ?? engine?.store
}

export function regionAccountTargets(rows) {
  return (Array.isArray(rows) ? rows : []).map(row => ({
    accountId: row.id,
    accountName: row.accountName || row.id,
    credentialOwner: row.credentialOwner ?? 'desktop',
    ...(row.enterprise === true ? { enterprise: true } : {}),
  }))
}

function isRenewableTarget(target) {
  return isRenewableCredentialOwner(target?.credentialOwner ?? 'desktop')
}

export async function listEngineAccounts(engine, region) {
  const store = regionStore(engine, region)
  if (!store) return []
  try {
    const rows = await store.accounts()
    return Array.isArray(rows) ? rows : []
  } catch {
    return []
  }
}

/** 对所有（或指定）账号执行一次签到批次；返回逐账号结果行。 */
export async function runCheckinBatch(engine, region, targets) {
  const store = regionStore(engine, region)
  const client = engine.client
  const list = targets ?? regionAccountTargets(await poolAccountRows(region, store))
  const rows = await checkinAllAccounts(list, {
    credentialFor: id => store.credentialForUse(id),
    fetchCheckinStatus: credential => client.fetchCheckinStatus(credential),
    claimDailyCheckin: credential => client.claimDailyCheckin(credential),
  })
  try {
    await markDoneToday('checkin', region, rows.filter(row => row.status === 'claimed' || row.status === 'already').map(row => row.accountId))
  } catch { /* 记账失败不影响已拿到的结果 */ }
  return rows
}

function growthModelFor(engine, region) {
  const rows = Array.isArray(engine?.catalog?.current?.()) ? engine.catalog.current() : []
  const picked = rows.find(row => typeof row?.id === 'string' && row.id !== '' && !isRouterModelId(row.id))
  return picked?.id ?? (region === 'cn' ? 'hy3' : 'deepseek-v4.1-flash')
}

/** 执行一次成长批次（兑换或点亮活跃）；返回逐账号结果行。 */
export async function runGrowthBatch(engine, region, cap, targets) {
  const store = regionStore(engine, region)
  const client = engine.client
  const all = targets ?? regionAccountTargets(await poolAccountRows(region, store))
  const list = all.filter(isRenewableTarget)
  const readOnly = all.filter(target => !isRenewableTarget(target))
  const readOnlyMessage = 'desktop/import credential is read-only; run growth actions in the WorkBuddy app or use plugin OAuth'
  let rows
  if (cap === 'growth-redeem') {
    rows = await redeemGrowthAll(list, {
      credentialFor: async id => {
        const credential = await store.credentialForUse(id)
        if (credential !== undefined && !isRenewableCredentialOwner(credentialOwnerOf(credential))) {
          throw new WorkBuddyReadOnlyCredentialError(credentialOwnerOf(credential) === 'desktop' ? 'desktop' : 'import')
        }
        return credential
      },
      readStreak: credential => client.fetchGrowthStreak(credential),
      redeem: (credential, tier) => client.redeemGrowthTier(credential, tier),
    })
  } else {
    const model = growthModelFor(engine, region)
    rows = await activateGrowthAll(list, async (accountId) => {
      const credential = await store.credentialForUse(accountId)
      if (credential === undefined) return { status: 'failed', reason: 'no stored credential' }
      if (!isRenewableCredentialOwner(credentialOwnerOf(credential))) {
        return { status: 'failed', reason: 'desktop/import credential is read-only; activate in the WorkBuddy app' }
      }
      const host = growthHostOf(credential)
      return await activateGrowth({
        base: host,
        accessToken: credential.accessToken,
        origin: host,
        model,
        heatmap: async () => {
          const cell = await client.fetchGrowthToday(credential)
          return cell === undefined ? undefined : { isActive: cell.isActive, score: cell.score }
        },
      })
    })
  }
  try {
    await markDoneToday(cap, region, settledGrowthIds(rows, cap))
  } catch { /* ignore */ }
  // 手动批次里为只读账号补一条 skipped 行（不落今日完成集合）；自动化路径传入时只含可续期目标。
  const readOnlyRows = readOnly.map(target => ({
    accountId: target.accountId,
    accountName: target.accountName,
    status: 'skipped',
    message: readOnlyMessage,
    reason: 'read-only',
  }))
  return [...rows, ...readOnlyRows]
}

export async function runTravelBatch(engine, region, targets) {
  const store = regionStore(engine, region)
  const client = engine.client
  const all = targets ?? regionAccountTargets(await poolAccountRows(region, store))
  return runTravelAll(all, {
    credentialFor: id => store.credentialForUse(id),
    readStatus: credential => client.fetchTravelStatus(credential),
    readLocations: credential => client.fetchTravelConfig(credential),
    depart: (credential, locationId) => client.departTravel(credential, locationId),
    claim: (credential, recordId) => client.claimTravel(credential, recordId),
    isNoBuddy: isTravelNoBuddyError,
  })
}

/** 一次后台 tick（导出供测试/手动触发；永不抛出）。 */
export async function runAutoTick(engine, region, state, logger, options = {}) {
  const store = regionStore(engine, region)
  if (!store) return
  const now = Date.now()
  const today = dayKeyFor(region, now)

  // 1) 凭据到期前续期：受每区 earlyRefresh 开关控制，覆盖本区全部账号。
  if (earlyRefreshFor(region) && now - state.lastCredentialAt >= CREDENTIAL_REFRESH_INTERVAL_MS) {
    state.lastCredentialAt = now
    const rows = await poolAccountRows(region, store)
    for (const row of rows) {
      if (typeof row?.id !== 'string' || row.id === '') continue
      try { await store.credentialForUse(row.id) } catch { /* 只读过期等错误在具体使用时反馈 */ }
    }
  }

  // 2) 自动每日签到（仅国内版）。
  if (region === 'cn' && getSetting('autoCheckin') === true) {
    const rows = await poolAccountRows(region, store)
    const targets = regionAccountTargets(rows)
    if (targets.length > 0) {
      const stored = await readAutoCheckinState(region)
      const current = stored === undefined || stored.day !== today ? emptyAutoCheckinState(today) : stored
      const pending = pendingTargets(targets, current)
      if (isDue(current, pending.length, now)) {
        const results = await runCheckinBatch(engine, region, pending)
        const folded = foldAttempt(current, results, now, targets.length + current.doneAccountIds.length)
        await writeAutoCheckinState(region, folded)
        logger?.info?.(`workbuddy: 自动签到（${region}）完成 ${results.filter(r => r.status === 'claimed' || r.status === 'already').length}/${pending.length}`)
      }
    }
  }

  // 2.5) 定时只读刷新模型目录/倍率（不花积分，不增删账号）。
  // 默认每 modelRefreshMinutes（10 分钟）同步一次最新模型列表；尚未拿到过实时目录时
  // 每分钟重试一次，避免冷启动时一次网络失败后长期停留在静态兜底目录。
  if (getSetting('autoRefreshMultipliers') === true && typeof engine?.catalog?.refresh === 'function') {
    const hours = Number(getSetting('multiplierRefreshHours')) || 6
    const multiplierMs = Math.max(1, hours) * 60 * 60_000
    const minutes = Math.max(1, Number(getSetting('modelRefreshMinutes')) || 10)
    const modelMs = minutes * 60_000
    let intervalMs = Math.min(multiplierMs, modelMs)
    let hasLive = false
    try { hasLive = engine?.catalog?.hasLiveRoster?.() === true } catch { hasLive = false }
    if (!hasLive) intervalMs = Math.min(intervalMs, 60_000)
    if (now - (state.lastCatalogRefreshAt ?? 0) >= intervalMs) {
      state.lastCatalogRefreshAt = now
      try {
        if (typeof options.refreshCatalog === 'function') await options.refreshCatalog()
        else await engine.catalog.refresh(engine.client)
        logger?.info?.(`workbuddy: 定时刷新模型目录完成（${region}）`)
        try { await options.onCatalogRefreshed?.() } catch (error) {
          logger?.warn?.(`workbuddy: 同步模型目录到 provider 失败（${region}）${error?.message ?? error}`)
        }
      } catch (error) {
        logger?.warn?.(`workbuddy: 定时刷新模型目录失败（${region}）${error?.message ?? error}`)
      }
    }
  }

  // 2.8) 国内版猫猫旅行（5.43.4）：默认关闭，每 30 分钟检查一次。
  if (region === 'cn' && getSetting('growthTravelCn') === true && state.travelRunning !== true) {
    const TRAVEL_IDLE_MS = 30 * 60_000
    if (now - (state.lastTravelAt ?? 0) >= TRAVEL_IDLE_MS) {
      state.lastTravelAt = now
      state.travelRunning = true
      try {
        const rows = await poolAccountRows(region, store)
        const targets = regionAccountTargets(rows)
        if (targets.length > 0) {
          const results = await runTravelBatch(engine, region, targets)
          const acted = results.filter(row => row.status === 'departed' || row.status === 'claimed').length
          logger?.info?.(`workbuddy: 猫猫旅行（${region}）完成 ${results.length} 个账号，${acted} 个有动作`)
        }
      } catch (error) {
        logger?.warn?.(`workbuddy: 猫猫旅行 tick 失败（${region}）${error?.message ?? error}`)
      } finally {
        state.travelRunning = false
      }
    }
  }

  // 3) 成长任务：兑换成长奖励 / 点亮今日活跃（两区，各自开关）。
  const growthCaps = [
    ['growth-redeem', 'growthRedeem'],
    ['growth-activity', 'growthActivity'],
  ]
  for (const [cap, settingKey] of growthCaps) {
    if (getSetting(settingKey) !== true) continue
    const rows = await poolAccountRows(region, store)
    const targets = regionAccountTargets(rows).filter(isRenewableTarget)
    if (targets.length === 0) continue
    const stored = await readGrowthState(cap, region)
    const current = stored === undefined || stored.day !== today ? emptyAutoCheckinState(today) : stored
    const pending = growthPendingTargets(targets, current)
    if (pending.length === 0) continue
    const results = await runGrowthBatch(engine, region, cap, pending)
    const settled = settledGrowthIds(results, cap)
    const folded = foldGrowthAttempt(current, settled, targets.length, now)
    await writeGrowthState(cap, region, folded)
    logger?.info?.(`workbuddy: 自动${cap === 'growth-redeem' ? '兑换成长奖励' : '点亮今日活跃'}（${region}）结算 ${settled.length}/${pending.length}`)
  }
}

/** 在 shim 守护进程里启动后台自动任务；返回停止函数。 */
export function startAutoTasks({ engine, region, logger, refreshCatalog, onCatalogRefreshed } = {}) {
  const state = { lastCredentialAt: 0, lastCatalogRefreshAt: Date.now(), running: false }
  let stopped = false
  const tick = async () => {
    if (stopped || state.running) return
    state.running = true
    try {
      await runAutoTick(engine, region, state, logger, { refreshCatalog, onCatalogRefreshed })
    } catch (error) {
      logger?.warn?.(`workbuddy: 自动任务 tick 失败（${region}）${error?.message ?? error}`)
    } finally {
      state.running = false
    }
  }
  const initial = setTimeout(() => { void tick() }, 5_000)
  initial.unref?.()
  const timer = setInterval(() => { void tick() }, 60_000)
  timer.unref?.()
  return () => {
    stopped = true
    clearTimeout(initial)
    clearInterval(timer)
  }
}
