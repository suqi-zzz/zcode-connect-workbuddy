/**
 * ZCode 版的「CodeBuddy CLI 路线」工具：把上游 src/cli-bridge 的 runner  transpile 进来，
 * 用本机 CodeBuddy CLI 在独立回合里干活（工具默认关闭，需在设置里开启 cliBridgeEnabled
 * 并重启 ZCode；命令等价物是工具调用，不再有 DSH 的 /codebuddy 注入）。
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve, sep } from 'node:path'

import { getSetting } from './settings.mjs'
import { REGIONS } from './workbuddy.mjs'
import { runAgent, resolveCliEntry } from './cli-bridge/runner.js'
import { resolveCredentials } from './cli-bridge/credentials.js'
import { redactCliText } from './cli-bridge/redact.js'

const PERMISSION_MODES = ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto']
const EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const MAX_TURNS_CAP = 100
const TIMEOUT_SECS_CAP = 1800

function clampInt(value, fallback, cap) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(1, Math.min(cap, Math.floor(n)))
}

function expandHome(value) {
  const raw = String(value ?? '').trim()
  if (raw === '~') return homedir()
  if (raw.slice(0, 2) === '~/' || (raw.length > 1 && raw.charCodeAt(1) === 92)) return resolve(homedir(), raw.slice(2))
  return raw
}

function parsePathList(raw) {
  if (Array.isArray(raw)) return raw.map(value => String(value).trim()).filter(Boolean)
  return String(raw ?? '').split(/[\r\n,，;；]+/u).map(value => value.trim()).filter(Boolean)
}

function isInsideRoot(root, dir) {
  const norm = value => {
    const resolved = resolve(value)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  const target = norm(dir)
  const base = norm(root)
  return target === base || target.startsWith(base + sep)
}

function regionStores(engines) {
  const regions = []
  for (const region of REGIONS) {
    const engine = engines?.[region]
    const store = engine?.store?.stores?.[region] ?? engine?.store
    if (store && typeof store.accounts === 'function' && typeof store.credentialFor === 'function') {
      regions.push({ region, store })
    }
  }
  return regions
}

/** 供 index 判断是否注册（cliBridgeEnabled 默认关，开启后需重启 ZCode）。 */
export function cliBridgeToolEnabled() {
  return getSetting('cliBridgeEnabled') === true
}

export function cliTools(engines) {
  const sessionByDir = new Map()
  const dirTurnTimes = new Map()
  const globalTurnTimes = []
  const pruneTimes = (nowMs) => {
    while (globalTurnTimes.length > 0 && nowMs - globalTurnTimes[0] >= 60 * 60_000) globalTurnTimes.shift()
    for (const [key, times] of dirTurnTimes) {
      while (times.length > 0 && nowMs - times[0] >= 60 * 60_000) times.shift()
      if (times.length === 0) dirTurnTimes.delete(key)
    }
  }
  const chargeGate = (dir) => {
    const nowMs = Date.now()
    pruneTimes(nowMs)
    const perSession = Math.max(0, Number(getSetting('cliBridgeMaxTurnsPerSessionHour')) || 6)
    const perHour = Math.max(0, Number(getSetting('cliBridgeMaxTurnsPerHour')) || 20)
    const dirTimes = dirTurnTimes.get(dir) ?? []
    if (perSession > 0 && dirTimes.length >= perSession) {
      throw new Error(`CLI 路线该工作目录本小时已调用 ${dirTimes.length} 次（上限 ${perSession}）；请稍后再试或调高 cliBridgeMaxTurnsPerSessionHour`)
    }
    if (perHour > 0 && globalTurnTimes.length >= perHour) {
      throw new Error(`CLI 路线本小时已调用 ${globalTurnTimes.length} 次（上限 ${perHour}）；请稍后再试或调高 cliBridgeMaxTurnsPerHour`)
    }
    dirTimes.push(nowMs)
    dirTurnTimes.set(dir, dirTimes)
    globalTurnTimes.push(nowMs)
  }
  return [{
    name: 'workbuddy_codebuddy_ask',
    title: 'WorkBuddy CodeBuddy CLI 代理',
    description: '让本机已安装的 CodeBuddy CLI 使用 WorkBuddy 登录态在独立代理回合里完成任务（独立进程、不经过当前对话上下文；会消耗积分）。仅当启用了 cliBridgeEnabled 且本机装有 @tencent-ai/codebuddy-code 时可用。',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', minLength: 1, description: '交给 CodeBuddy CLI 的任务描述' },
        cwd: { type: 'string', description: '可选工作目录（默认 cliBridgeWorkingDir 或当前工作区）' },
        model: { type: 'string', description: '可选模型 id（默认 cliBridgeModel）' },
        permission_mode: { type: 'string', enum: PERMISSION_MODES, description: '可选权限模式' },
        effort: { type: 'string', enum: EFFORT_LEVELS, description: '可选推理强度' },
        max_turns: { type: 'integer', minimum: 1, maximum: MAX_TURNS_CAP, description: '可选 agent 轮数上限' },
        timeout_secs: { type: 'integer', minimum: 1, maximum: TIMEOUT_SECS_CAP, description: '可选墙钟超时（秒）' },
        session_id: { type: 'string', description: '可选：续接指定的 CLI session id' },
        new_session: { type: 'boolean', description: 'true = 不续接任何历史会话' },
      },
      required: ['message'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      const message = typeof args?.message === 'string' ? args.message : ''
      if (message.trim() === '') throw new Error('message 不能为空：说清楚这一轮让 CodeBuddy 做什么')
      const binary = getSetting('cliBridgeBinary')
      const entry = resolveCliEntry(binary)
      if (!entry.ok) throw new Error(entry.reason)
      const workingDir = getSetting('cliBridgeWorkingDir')
      const baseRoot = resolve(workingDir !== '' ? workingDir : process.cwd())
      const dir = resolve(typeof args?.cwd === 'string' && args.cwd.trim() !== '' ? args.cwd.trim() : baseRoot)
      if (!existsSync(dir)) throw new Error(`工作目录不存在：${dir}`)
      const extraRoots = parsePathList(getSetting('cliBridgeAllowedDirs')).map(entry => expandHome(entry)).filter(entry => entry !== '')
      const allowedRoots = [baseRoot, ...extraRoots]
      if (getSetting('cliBridgeAllowUnattended') !== true && !allowedRoots.some(root => isInsideRoot(root, dir))) {
        throw new Error('cwd 必须在工作区或 cliBridgeAllowedDirs 列出的目录内；如需在工作区外执行，请开启 cliBridgeAllowUnattended 或在设置里添加「CLI 额外允许目录」')
      }
      const permissionMode = typeof args?.permission_mode === 'string' ? args.permission_mode : getSetting('cliBridgePermissionMode')
      if (!PERMISSION_MODES.includes(permissionMode)) throw new Error(`permission_mode 非法：${permissionMode}`)
      const effort = typeof args?.effort === 'string' ? args.effort : getSetting('cliBridgeEffort')
      if (effort !== '' && !EFFORT_LEVELS.includes(effort)) throw new Error(`effort 非法：${effort}`)
      const maxTurns = clampInt(args?.max_turns ?? getSetting('cliBridgeMaxTurns'), 10, MAX_TURNS_CAP)
      const timeoutMs = clampInt(args?.timeout_secs ?? getSetting('cliBridgeTimeoutSecs'), 900, TIMEOUT_SECS_CAP) * 1000
      const stdinDirKey = dir
      let sessionId = typeof args?.session_id === 'string' && args.session_id.trim() !== '' ? args.session_id.trim() : undefined
      if (sessionId === undefined && args?.new_session !== true && getSetting('cliBridgeSessionContinuity') !== 'off') {
        sessionId = sessionByDir.get(stdinDirKey)
      }
      const log = () => {}
      chargeGate(dir)
      const orderRaw = String(getSetting('cliBridgeRegionOrder') || 'cn,global')
      const orderedRegions = orderRaw.split(',').map(part => part.trim()).filter(region => REGIONS.includes(region))
      const regionOrder = orderedRegions.length > 0 ? orderedRegions : [...REGIONS]
      const wantedRegions = new Set(regionOrder)
      const credentialStores = regionStores(engines).filter(item => wantedRegions.has(item.region))
      const credentials = await resolveCredentials(credentialStores, regionOrder, log)
      const outcome = await runAgent({
        prompt: message,
        cwd: dir,
        binary: entry.entry,
        model: typeof args?.model === 'string' && args.model.trim() !== '' ? args.model.trim() : getSetting('cliBridgeModel'),
        permissionMode,
        effort,
        maxTurns,
        timeoutMs,
        appendSystemPrompt: getSetting('cliBridgeAppendSystemPrompt'),
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(exec?.signal === undefined ? {} : { signal: exec.signal }),
      }, credentials, log)
      if (outcome.sessionId && getSetting('cliBridgeSessionContinuity') !== 'off') sessionByDir.set(stdinDirKey, outcome.sessionId)
      if (args?.new_session === true) sessionByDir.delete(stdinDirKey)
      const maxChars = Math.max(1, Number(getSetting('cliBridgeMaxReplyChars')) || 60000)
      const text = redactCliText(outcome.text ?? '').slice(0, maxChars)
      return JSON.stringify({
        ok: outcome.ok,
        text,
        ...(outcome.sessionId === undefined ? {} : { sessionId: outcome.sessionId }),
        ...(outcome.numTurns === undefined ? {} : { numTurns: outcome.numTurns }),
        ...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
        ...(outcome.toolCounts instanceof Map ? { toolCounts: Object.fromEntries(outcome.toolCounts) } : {}),
        ...(outcome.deniedTools?.length ? { deniedTools: outcome.deniedTools } : {}),
        credential: outcome.credential?.source,
        elapsedMs: outcome.elapsedMs,
        ...(outcome.error === undefined ? {} : { error: redactCliText(outcome.error) }),
      }, null, 2)
    },
  }]
}
