/**
 * 账号与设备扩展工具（ZCode 侧补齐原版卡片/设置页里的动作）：
 *   - OAuth 登录（浏览器链接 + 轮询保存到插件 vault，owner=plugin）
 *   - 凭据导入/导出（与同系列插件共享的 transfer 文件格式；导入为只读 owner=import）
 *   - 移除账号 / 退出登录（只动插件自有副本，桌面端登录不受影响）
 *   - 设备身份档位与 SDK/账号覆盖设置
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { REGIONS, regionSpec, configuredCnBase } from './workbuddy.mjs'
import { STATE_DIR, getSetting, updateSettings, setSelectedAccount } from './settings.mjs'
import { oauthStart, oauthPoll } from '../engine/oauth.js'
import { parseTransferFile, previewTransferFile, mergeTransferRecords, transferRecordOf } from '../engine/transfer.js'
import { knownRegionOf } from '../engine/upstream.js'
import { accountAliases, AccountAliasInputError } from '../engine/account-alias-store.js'
import {
  readDeviceSettings, saveDeviceSdkSettings, saveDeviceProfile, setDeviceMode,
} from '../engine/device-profile.js'

function regionOf(args) {
  const region = String(args?.region ?? 'cn').trim()
  if (!REGIONS.includes(region)) throw new Error(`region 只能是 ${REGIONS.join(' / ')}`)
  return region
}

function regionalStore(engines, region) {
  const engine = engines?.[region]
  const store = engine?.store?.stores?.[region]
  if (!engine || !store) throw new Error(`${regionSpec(region).label}引擎未装载`)
  return { engine, store }
}

function expandHome(path) {
  const value = String(path ?? '').trim()
  if (value === '~') return homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2))
  return value
}

export function extraAccountTools(engines, options = {}) {
  const rootEngine = options.rootEngine
  const tools = []

  function applySelectionCleared(region) {
    const targets = []
    const pushStore = (store) => {
      const regional = store?.stores?.[region]
      if (regional !== undefined && !targets.includes(regional)) targets.push(regional)
    }
    pushStore(rootEngine?.store)
    for (const engine of Object.values(engines)) pushStore(engine?.store)
    for (const store of targets) {
      try { store.selectAccount(undefined) } catch { /* ignore */ }
    }
  }

  tools.push({
    name: 'workbuddy_oauth_start',
    title: 'WorkBuddy 登录（第 1 步：获取授权链接）',
    description: '为某个区域启动一次 WorkBuddy 浏览器登录：返回 loginId 与 verificationUri；让用户在浏览器打开链接完成确认，然后调用 workbuddy_oauth_poll 轮询并保存账号。',
    inputSchema: {
      type: 'object',
      properties: { region: { type: 'string', enum: ['cn', 'global'] } },
      additionalProperties: false,
    },
    async execute(args) {
      const region = regionOf(args)
      const base = configuredCnBase()
      const answer = await oauthStart(region, base === '' ? undefined : { base })
      if (answer.error !== undefined) throw new Error(answer.error)
      return JSON.stringify({
        region,
        loginId: answer.loginId,
        verificationUri: answer.verificationUri,
        expiresIn: answer.expiresIn,
      }, null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_oauth_poll',
    title: 'WorkBuddy 登录（第 2 步：轮询结果并保存）',
    description: '轮询一次 OAuth 登录结果；完成后把账号保存到插件 vault（owner=plugin，可自动续期）并返回账号 ID/名称。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        loginId: { type: 'string', minLength: 1 },
      },
      required: ['region', 'loginId'],
      additionalProperties: false,
    },
    async execute(args) {
      const region = regionOf(args)
      const loginId = String(args?.loginId ?? '').trim()
      if (loginId === '') throw new Error('loginId 不能为空')
      const answer = await oauthPoll(loginId, region)
      if (answer.done !== true) return JSON.stringify({ done: false })
      if (answer.error !== undefined) throw new Error(answer.error)
      const { store } = regionalStore(engines, region)
      const acc = answer.account
      const accountId = await store.addOAuthAccount({
        accessToken: acc.accessToken,
        refreshToken: acc.refreshToken,
        expiresAtMs: acc.expiresAtMs,
        ...(acc.refreshExpiresAtMs === undefined ? {} : { refreshExpiresAtMs: acc.refreshExpiresAtMs }),
        domain: acc.domain,
        uid: acc.uid,
        ...(acc.nickname === undefined ? {} : { nickname: acc.nickname }),
        ...(acc.uin === undefined ? {} : { uin: acc.uin }),
        ...(acc.enterpriseId === undefined ? {} : { enterpriseId: acc.enterpriseId }),
      })
      const accounts = await store.accounts().catch(() => [])
      const saved = accounts.find(account => account.id === accountId)
      return JSON.stringify({
        done: true,
        accountId,
        accountName: saved?.accountName ?? acc.nickname ?? '',
      }, null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_export_accounts',
    title: 'WorkBuddy 账号导出',
    description: '把某区本机账号凭据导出为 transfer 文件格式并写入本地文件（仅当前用户可读），返回文件路径。文件含访问令牌，请妥善保管。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        accountIds: { type: 'array', items: { type: 'string' }, description: '要导出的账号 ID 列表；不传导出该区全部账号' },
      },
      additionalProperties: false,
    },
    async execute(args) {
      const region = regionOf(args)
      const { store } = regionalStore(engines, region)
      const accounts = await store.accounts().catch(() => [])
      const wanted = Array.isArray(args?.accountIds) && args.accountIds.length > 0 ? new Set(args.accountIds.map(String)) : undefined
      const records = []
      for (const account of accounts) {
        if (wanted !== undefined && !wanted.has(account.id)) continue
        const credential = await store.credentialForUse(account.id).catch(() => undefined)
        if (credential === undefined) continue
        records.push(transferRecordOf(credential, {
          auth: {
            accessToken: credential.accessToken,
            refreshToken: credential.refreshToken,
            expiresAt: credential.expiresAtMs > 0 ? Math.floor(credential.expiresAtMs / 1000) : 0,
            ...(credential.refreshExpiresAtMs === undefined ? {} : { refreshExpiresAt: Math.floor(credential.refreshExpiresAtMs / 1000) }),
            ...(credential.lastRefreshAtMs === undefined ? {} : { lastRefreshTime: Math.floor(credential.lastRefreshAtMs / 1000) }),
            domain: credential.domain,
          },
          account: {
            uid: credential.uid,
            ...(credential.enterpriseId === undefined ? {} : { enterpriseId: credential.enterpriseId }),
            ...(credential.nickname === undefined ? {} : { nickname: credential.nickname }),
            ...(credential.uin === undefined ? {} : { uin: credential.uin }),
          },
        }))
      }
      if (records.length === 0) throw new Error(`没有可导出的${regionSpec(region).label}账号`)
      const dir = join(STATE_DIR, 'exports')
      mkdirSync(dir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const path = join(dir, `workbuddy-${region}-${stamp}.json`)
      writeFileSync(path, `${JSON.stringify({ accounts: records }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      return JSON.stringify({ region, path, count: records.length }, null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_import_accounts',
    title: 'WorkBuddy 账号导入',
    description: '从 transfer 文件（路径或 JSON 文本）预览或导入账号到某区 vault；导入的凭据为只读 owner=import（不自动续期）。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        path: { type: 'string', description: 'transfer 文件路径（支持 ~ 开头）' },
        text: { type: 'string', description: 'transfer 文件 JSON 文本（与 path 二选一）' },
        preview: { type: 'boolean', description: 'true = 只预览，不写入' },
        indexes: { type: 'array', items: { type: 'integer' }, description: '要导入的记录下标；不传导入全部' },
      },
      required: ['region'],
      additionalProperties: false,
    },
    async execute(args) {
      const region = regionOf(args)
      let text = typeof args?.text === 'string' ? args.text : ''
      if (text.trim() === '') {
        const path = expandHome(args?.path)
        if (path === '' || !existsSync(path)) throw new Error('请提供存在的 transfer 文件路径或 JSON 文本')
        text = readFileSync(path, 'utf8')
      }
      if (args?.preview === true) return JSON.stringify(previewTransferFile(text), null, 2)
      const records = parseTransferFile(text)
      const indexes = Array.isArray(args?.indexes) && args.indexes.length > 0
        ? args.indexes.map(Number).filter(index => Number.isInteger(index) && index >= 0 && index < records.length)
        : records.map((_, index) => index)
      const { changes, imported, skipped } = mergeTransferRecords(records, indexes, region, domain => knownRegionOf(domain))
      const { store } = regionalStore(engines, region)
      for (const [id, credential] of changes) {
        await store.addOAuthAccount(credential, 'import').catch((error) => {
          throw new Error(`导入账号 ${id} 保存失败：${error?.message ?? error}`)
        })
      }
      return JSON.stringify({ region, imported, skipped, accountIds: [...changes.keys()] }, null, 2)
    },
  })

  tools.push({
    name: 'workbuddy_set_account_alias',
    title: 'WorkBuddy 账号别名',
    description: '设置或清除某个账号的本机显示别名（1–32 个可见字符；空字符串清除）。别名只保存在本机，不会修改上游账号、凭据或发送给模型。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        accountId: { type: 'string', minLength: 1 },
        alias: { type: 'string', description: '别名；空字符串清除' },
      },
      required: ['region', 'accountId', 'alias'],
      additionalProperties: false,
    },
    async execute(args) {
      const region = regionOf(args)
      const accountId = String(args?.accountId ?? '').trim()
      if (accountId === '') throw new Error('accountId 不能为空')
      const { store } = regionalStore(engines, region)
      const accounts = await store.accounts().catch(() => [])
      if (!accounts.some(account => account.id === accountId)) {
        throw new Error(`账号 ${accountId} 不在${regionSpec(region).label}本机登录列表中`)
      }
      try {
        const stored = await accountAliases().set(region, accountId, typeof args?.alias === 'string' ? args.alias : '')
        return JSON.stringify({ region, accountId, alias: stored }, null, 2)
      } catch (error) {
        if (error instanceof AccountAliasInputError) {
          const reasons = {
            invalid: '别名格式无效',
            'too-long': '别名不能超过 32 个字符',
            control: '别名不能包含控制字符或不可见字符',
            bidi: '别名不能包含双向控制字符',
          }
          throw new Error(reasons[error.reason] ?? `别名无效（${error.reason}）`)
        }
        throw error
      }
    },
  })

  tools.push({
    name: 'workbuddy_remove_account',
    title: 'WorkBuddy 移除账号',
    description: '从插件 vault 移除某个账号（仅插件自有副本；桌面端登录不受影响）。需要 confirm=true。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        accountId: { type: 'string', minLength: 1 },
        confirm: { type: 'boolean', description: '必须为 true 才执行' },
      },
      required: ['region', 'accountId'],
      additionalProperties: false,
    },
    async execute(args) {
      if (args?.confirm !== true) throw new Error('移除账号需要 confirm=true')
      const region = regionOf(args)
      const accountId = String(args?.accountId ?? '').trim()
      if (accountId === '') throw new Error('accountId 不能为空')
      const { store } = regionalStore(engines, region)
      const accounts = await store.accounts().catch(() => [])
      if (!accounts.some(account => account.id === accountId)) throw new Error(`账号 ${accountId} 不在${regionSpec(region).label}本机登录列表中`)
      await store.removeAccount(accountId)
      try { await accountAliases().remove(region, accountId) } catch { /* 别名清理失败不影响移除账号 */ }
      // 如果移除的是当前保存的选择，清掉显式选择并恢复自动。
      const { selectedAccountFor } = await import('./settings.mjs')
      if (selectedAccountFor(region) === accountId) {
        setSelectedAccount(region, '')
        applySelectionCleared(region)
      }
      return `${regionSpec(region).label}已移除账号 ${accountId}`
    },
  })

  tools.push({
    name: 'workbuddy_logout',
    title: 'WorkBuddy 退出登录（清除插件副本）',
    description: '清除插件自有的凭据副本（vault/旧自有副本），不会影响 WorkBuddy 桌面端登录。需要 confirm=true。',
    inputSchema: {
      type: 'object',
      properties: {
        region: { type: 'string', enum: ['cn', 'global'] },
        confirm: { type: 'boolean', description: '必须为 true 才执行' },
      },
      additionalProperties: false,
    },
    async execute(args) {
      if (args?.confirm !== true) throw new Error('退出登录需要 confirm=true')
      const regions = args?.region ? [regionOf(args)] : [...REGIONS]
      for (const region of regions) {
        const engine = engines?.[region]
        const store = engine?.store?.stores?.[region]
        if (!store || typeof store.logout !== 'function') continue
        await store.logout()
      }
      return `已清除插件自有凭据副本：${regions.map(r => regionSpec(r).label).join('、')}（桌面端登录不受影响）`
    },
  })

  tools.push({
    name: 'workbuddy_device',
    title: 'WorkBuddy 设备身份设置',
    description: '读取或修改设备身份档位（virtual/real）、真实设备 SDK 开关、SDK 目录/回退设置，以及单账号的 machineId/sessionId 覆盖。修改后部分项需重启 ZCode 生效。',
    inputSchema: {
      type: 'object',
      properties: {
        set: {
          type: 'object',
          description: '可修改项：mode("virtual"|"real"), sdkEnabled(boolean), sdkDir(string), sdkFallbackToVirtual(boolean), accountId+uid/machineId/sessionId',
          additionalProperties: true,
        },
      },
      additionalProperties: false,
    },
    async execute(args) {
      const patch = args?.set && typeof args.set === 'object' && !Array.isArray(args.set) ? args.set : undefined
      let restartNote = ''
      if (patch) {
        const settingsPatch = {}
        if (patch.mode === 'virtual' || patch.mode === 'real') {
          await setDeviceMode(patch.mode)
          settingsPatch.deviceMode = patch.mode
        }
        if (typeof patch.sdkEnabled === 'boolean') settingsPatch.deviceSdkEnabled = patch.sdkEnabled
        if (Object.keys(settingsPatch).length > 0) updateSettings(settingsPatch)
        const sdkPatch = {}
        if (typeof patch.sdkDir === 'string') sdkPatch.sdkDir = patch.sdkDir
        if (typeof patch.sdkFallbackToVirtual === 'boolean') sdkPatch.sdkFallbackToVirtual = patch.sdkFallbackToVirtual
        if (Object.keys(sdkPatch).length > 0) await saveDeviceSdkSettings(sdkPatch)
        if (typeof patch.accountId === 'string' && patch.accountId !== '') {
          const accountId = patch.accountId
          let uid = typeof patch.uid === 'string' ? patch.uid : ''
          if (uid === '') {
            for (const engine of Object.values(engines)) {
              const store = engine?.store?.stores
              if (!store) continue
              for (const regional of Object.values(store)) {
                const credential = await regional.credentialFor(accountId).catch(() => undefined)
                if (credential?.uid) { uid = credential.uid; break }
              }
              if (uid !== '') break
            }
          }
          const profilePatch = {}
          if (uid !== '') profilePatch.uid = uid
          if (typeof patch.machineId === 'string') profilePatch.machineId = patch.machineId
          if (typeof patch.sessionId === 'string') profilePatch.sessionId = patch.sessionId
          if (Object.keys(profilePatch).length > 0) await saveDeviceProfile(accountId, profilePatch)
        }
        if (Object.keys(settingsPatch).length > 0) restartNote = '（设备档位/SDK 开关改动需重启 ZCode 生效）'
      }
      const device = await readDeviceSettings()
      return JSON.stringify({
        mode: device.mode,
        sdkEnabled: getSetting('deviceSdkEnabled'),
        sdkDir: device.sdkDir,
        sdkFallbackToVirtual: device.sdkFallbackToVirtual,
        accounts: device.accounts,
        note: restartNote || undefined,
      }, null, 2)
    },
  })

  return tools
}
