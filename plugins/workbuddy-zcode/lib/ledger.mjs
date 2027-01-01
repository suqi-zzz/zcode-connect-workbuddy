/**
 * 本地积分账本（对齐上游 v5.42.0 `regions.<region>.creditLedger`）：
 *   - 默认关闭，按区显式开启；
 *   - 每次读到积分（查看积分 / 刷新账号与积分 / 账号池快照）顺手记录当天样本，
 *     不额外请求上游；
 *   - 文件由引擎 `ledger-store.js` 写入 `$DSH_HOME/.workbuddy-ledger.<region>.<hashedId>.json`，
 *     只存每日余额/积分包数字，不含昵称、uid、token；自动保留 60 天；
 *   - 统计行与汇总复用引擎 `ledger-stats.js` 的 `buildRows` / `summarize`。
 */
import { createHash } from 'node:crypto'

import { workbuddyAccountId } from '../engine/auth.js'
import { writeLedgerDay, localDay, readLedger, readRegionLedgers } from '../engine/ledger-store.js'
import { buildRows, summarize, aggregateLedgers } from '../engine/ledger-stats.js'
import { getSetting } from './settings.mjs'

function round2(value) {
  return Number.isFinite(value) ? Number(Number(value).toFixed(2)) : 0
}

export function creditLedgerEnabled(region) {
  return getSetting(region === 'global' ? 'creditLedgerGlobal' : 'creditLedgerCn') === true
}

export function ledgerAccountIdOf(credential) {
  try {
    if (credential === undefined || credential === null) return ''
    return workbuddyAccountId(credential)
  } catch {
    return ''
  }
}

/** 从一次积分读数（以及可选的签到读数）生成某本地日的账本快照。 */
export function snapshotOf(credits, checkin, day) {
  if (!credits || typeof credits !== 'object' || typeof credits.total !== 'number') return undefined
  const packages = Array.isArray(credits.packages) ? credits.packages : []
  const daily = packages.filter(p => p && p.monthly !== true && p.size === 100)
  const nonDaily = packages.filter(p => p && p.monthly !== true && p.size !== 100)
  const main = nonDaily.length > 0 ? nonDaily.reduce((best, p) => (p.size > best.size ? p : best)) : undefined
  const monthly = packages.filter(p => p && p.monthly === true)
  const freeRemain = monthly.length > 0 ? round2(monthly.reduce((sum, p) => sum + (Number(p.remain) || 0), 0)) : undefined
  const monthlyRows = monthly.map(p => ({
    ...(typeof p.packageName === 'string' && p.packageName !== ''
      ? { id: createHash('sha256').update(p.packageName).digest('hex').slice(0, 12) }
      : {}),
    // 引擎的 fetchCredits 输出 refreshAtMs；兼容上游 web 层旧名 cycleRefreshMs。
    cycleRefreshMs: typeof p.refreshAtMs === 'number' ? p.refreshAtMs : (typeof p.cycleRefreshMs === 'number' ? p.cycleRefreshMs : 0),
    remain: round2(Number(p.remain) || 0),
    size: round2(Number(p.size) || 0),
  }))
  const expiries = packages
    .filter(p => p && p.monthly !== true && typeof p.remain === 'number' && p.remain > 0 && typeof p.expiresAtMs === 'number')
    .map(p => ({
      remain: round2(p.remain),
      expiresAtMs: p.expiresAtMs,
      ...(typeof p.size === 'number' ? { size: round2(p.size) } : {}),
    }))
    .sort((a, b) => a.expiresAtMs - b.expiresAtMs)
  const now = Date.now()
  const nearestDays = expiries.length > 0
    ? Math.max(0, Math.ceil((expiries[0].expiresAtMs - now) / 86_400_000))
    : undefined
  const snapshot = {
    day,
    atMs: now,
    total: round2(credits.total),
    dailyPkgCount: daily.length,
    dailyPkgSum: round2(daily.reduce((sum, p) => sum + (Number(p.remain) || 0), 0)),
    ...(main === undefined ? {} : { mainRemain: round2(Number(main.remain) || 0) }),
    ...(freeRemain === undefined ? {} : { freeRemain }),
    ...(monthlyRows.length === 0 ? {} : { monthly: monthlyRows }),
    ...(checkin ? {
      ...(typeof checkin.streakDays === 'number' ? { streakDays: checkin.streakDays } : {}),
      ...(typeof checkin.todayCheckedIn === 'boolean' ? { checkedIn: checkin.todayCheckedIn } : {}),
    } : {}),
    ...(nearestDays === undefined ? {} : { nearestExpiryDays: nearestDays }),
    ...(expiries.length === 0 ? {} : { expiries }),
  }
  return snapshot
}

/**
 * 记一次积分快照（默认关；未开启/未登录/写入失败都静默跳过，不影响主操作）。
 * `accountId` 必须是 24 位十六进制账号 ID（引擎会拒绝非法 id）。
 */
export async function recordLedgerReading(region, accountId, credits, checkin) {
  try {
    if (!creditLedgerEnabled(region)) return false
    if (typeof accountId !== 'string' || accountId === '') return false
    const snapshot = snapshotOf(credits, checkin, localDay(Date.now()))
    if (snapshot === undefined) return false
    await writeLedgerDay(region, accountId, snapshot)
    return true
  } catch {
    return false
  }
}

/** 读取某账号或全区全部账号的账本统计（纯本地读，不请求上游、不写盘）。 */
export async function ledgerStatsFor(region, accountId, scope = 'account') {
  const enabled = creditLedgerEnabled(region)
  if (!enabled) {
    return { enabled, region, scope, accountId: accountId || '', accountCount: 0, days: [], rows: [], summary: summarize([]), expiries: [] }
  }
  if (scope === 'all') {
    const ledgers = await readRegionLedgers(region)
    const agg = aggregateLedgers(ledgers)
    return {
      enabled, region, scope: 'all', accountId: '', accountCount: ledgers.length,
      days: [], rows: agg.rows, summary: agg.summary, expiries: agg.expiries,
    }
  }
  if (typeof accountId !== 'string' || accountId === '') {
    return { enabled, region, scope: 'account', accountId: '', accountCount: 0, days: [], rows: [], summary: summarize([]), expiries: [] }
  }
  const days = await readLedger(region, accountId)
  const rows = buildRows(days)
  return { enabled, region, scope: 'account', accountId, accountCount: days.length > 0 ? 1 : 0, days, rows, summary: summarize(rows), expiries: [] }
}
