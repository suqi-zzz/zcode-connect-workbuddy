/**
 * 插件设置（ZCode 没有常驻设置页，这里提供面板/工具可读写的配置文件，
 * 同时兼容 ZCode manifest `userConfig` 注入的环境变量作为默认来源）。
 *
 * 文件：~/.zcode/v2/workbuddy-zcode/settings.json（原子写）。
 * 优先级：settings.json 显式值 > 环境变量（含 userConfig 映射）> 默认值。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const STATE_DIR = join(homedir(), '.zcode', 'v2', 'workbuddy-zcode')
export const SETTINGS_PATH = join(STATE_DIR, 'settings.json')
export const REGIONS = ['cn', 'global']

function parseFlagValue(raw, fallback) {
  if (typeof raw === 'boolean') return raw
  if (typeof raw !== 'string') return fallback
  const value = raw.trim().toLowerCase()
  if (value === '1' || value === 'true' || value === 'on' || value === 'yes') return true
  if (value === '0' || value === 'false' || value === 'off' || value === 'no') return false
  return fallback
}

function parseNumberValue(raw, fallback) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw)
    if (Number.isFinite(n)) return n
  }
  return fallback
}

function parseStringValue(raw, fallback) {
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : fallback
}

/**
 * 每个设置项的元信息。`restartOnly` 表示改了它需要重启 ZCode 宿主让新 MCP
 * 进程/守护进程读到（请求整形类选项在守护进程启动时固定）。
 */
export const SETTING_META = {
  earlyRefresh: {
    type: 'boolean', env: 'WORKBUDDY_EARLY_REFRESH', default: true,
    title: '自动刷新即将过期的登录',
    description: '开启时提前续期 min(5 天, 寿命×25%) 窗口内可续期的凭据（桌面端/导入凭据只读，不续期）。',
  },
  autoCheckin: {
    type: 'boolean', env: 'WORKBUDDY_AUTO_CHECKIN', default: false,
    title: '自动每日签到',
    description: '每天为国内版全部账号自动签到一次（已签到不会重复领取）；仅国内版。',
  },
  growthRedeem: {
    type: 'boolean', env: 'WORKBUDDY_GROWTH_REDEEM', default: false,
    title: '自动兑换成长奖励',
    description: '每天自动兑换成长可领取档位（两区）；只兑换网关标记为 available 的档位。',
  },
  growthActivity: {
    type: 'boolean', env: 'WORKBUDDY_GROWTH_ACTIVITY', default: false,
    title: '自动点亮今日活跃',
    description: '每天每账号一次 ACP 会话点亮「今日活跃」（两区，消耗少量积分）。',
  },
  growthTravelCn: {
    type: 'boolean', env: 'WORKBUDDY_GROWTH_TRAVEL_CN', default: false,
    title: '国内版猫猫旅行',
    description: '自动推进国内版账号的猫猫旅行：领取已完成旅行的奖励并派出空闲猫咪（每 30 分钟检查一次；默认关；仅国内版）。',
  },
  creditLedgerCn: {
    type: 'boolean', env: 'WORKBUDDY_CREDIT_LEDGER_CN', default: false,
    title: '国内版积分账本',
    description: '开启后在本地记录每日积分快照（仅余额与积分包数字，保留 60 天，默认关）；只写本地文件，不额外请求上游。',
  },
  creditLedgerGlobal: {
    type: 'boolean', env: 'WORKBUDDY_CREDIT_LEDGER_GLOBAL', default: false,
    title: '国际版积分账本',
    description: '开启后在本地记录每日积分快照（仅余额与积分包数字，保留 60 天，默认关）；只写本地文件，不额外请求上游。',
  },
  creditFloor: {
    type: 'number', env: 'WORKBUDDY_CREDIT_FLOOR', default: 0, min: 0,
    title: '积分安全线',
    description: '多账号选号/换号时跳过余额低于此值的账号；0 = 关闭。读不到余额的账号不排除。',
  },
  accountPool: {
    type: 'boolean', env: 'WORKBUDDY_ACCOUNT_POOL', default: false,
    title: '多账号自动换号',
    description: '开启后聊天请求在额度耗尽/限流/繁忙等失败时自动切换到下一个可用账号，并按积分安全线选号。',
  },
  expiringSoonDaysCn: {
    type: 'number', env: 'WORKBUDDY_EXPIRING_SOON_DAYS_CN', default: 3, min: 0, max: 365,
    title: '国内版临期窗口（天）',
    description: '一次性积分包临期与个人月度重置风险共用此窗口（0–365 天；0 = 关闭临期优先；默认 3 天）。',
  },
  expiringSoonDaysGlobal: {
    type: 'number', env: 'WORKBUDDY_EXPIRING_SOON_DAYS_GLOBAL', default: 3, min: 0, max: 365,
    title: '国际版临期窗口（天）',
    description: '一次性积分包临期与个人月度重置风险共用此窗口（0–365 天；0 = 关闭临期优先；默认 3 天）。',
  },
  cascadeGuardCn: {
    type: 'boolean', env: 'WORKBUDDY_CASCADE_GUARD_CN', default: true,
    title: '国内版 6004 连锁限流保护',
    description: '开启多账号自动换号时，国内版确认遇到 6004 后按模型暂停并跨会话记录冷却，不再立刻向其他账号重放请求（默认开）。',
  },
  searchEnabled: {
    type: 'boolean', env: 'WORKBUDDY_SEARCH_ENABLED', default: true,
    title: '启用联网搜索工具',
    description: '开启时注册 workbuddy_web_search 工具（默认开）；关闭后重启 ZCode 不再注册该工具。', restartOnly: true,
  },
  searchAgentic: {
    type: 'boolean', env: 'WORKBUDDY_SEARCH_AGENTIC', default: false,
    title: '联网搜索综述模式',
    description: '开启后搜索走 agentic 综述模式（可能计费）；关闭时只返回摘要与来源。', restartOnly: true,
  },
  searchMaxChars: {
    type: 'number', env: 'WORKBUDDY_SEARCH_MAX_CHARS', default: 30000, min: 1000,
    title: '搜索正文最大字符数',
    description: '单条搜索正文截断上限。', restartOnly: true,
  },
  keepPromptLast: {
    type: 'boolean', env: 'WORKBUDDY_KEEP_PROMPT_LAST', default: false,
    title: '把当前用户消息移到最后',
    description: '上一轮用户消息后还有注入内容时，把最后一条用户消息重新排到末尾。', restartOnly: true,
  },
  sessionTitle: {
    type: 'boolean', env: 'WORKBUDDY_SESSION_TITLE', default: false,
    title: '会话标题走 WorkBuddy',
    description: '把宿主的会话标题请求改写到 WorkBuddy 会话标题模型。', restartOnly: true,
  },
  stableConversationId: {
    type: 'boolean', env: 'WORKBUDDY_STABLE_CONVERSATION_ID', default: true,
    title: '稳定会话 ID（前缀缓存）',
    description: '按请求前缀派生 X-Conversation-ID 以复用上游前缀缓存。', restartOnly: true,
  },
  channelPerturbation: {
    type: 'string', env: 'WORKBUDDY_CHANNEL_PERTURBATION', default: 'failure', choices: ['off', 'failure', 'always'],
    choiceLabels: { off: '关闭', failure: '仅在失败后（默认）', always: '始终扰动' },
    title: '频道指纹扰动',
    description: 'off / failure / always：频道校验失败时的扰动策略。', restartOnly: true,
  },
  wireProfile: {
    type: 'string', env: 'WORKBUDDY_WIRE_PROFILE', default: 'balanced', choices: ['balanced', 'conservative'],
    choiceLabels: { balanced: 'balanced（默认）', conservative: 'conservative（逐字节还原 5.16.0）' },
    title: '请求身份档位',
    description: 'balanced 或 conservative。', restartOnly: true,
  },
  cnBase: {
    type: 'string', env: 'WORKBUDDY_CN_BASE', default: '',
    title: '国内版网关地址覆盖',
    description: '可选。只接受已知腾讯 WorkBuddy 域名的 https 绝对 URL。', restartOnly: true,
  },
  deviceTokenFile: {
    type: 'string', env: 'WORKBUDDY_DEVICE_TOKEN_FILE', default: '',
    title: '设备 token 文件',
    description: '可选。用于真实设备令牌来源的文件路径。', restartOnly: true,
  },

  imageToolCn: {
    type: 'boolean', env: 'WORKBUDDY_IMAGE_TOOL_CN', default: false, restartOnly: true,
    title: '国内版生图授权',
    description: '允许模型调用 workbuddy_draw_image 使用国内版账号（默认关；修改后需重启 ZCode 生效）。',
  },
  imageToolGlobal: {
    type: 'boolean', env: 'WORKBUDDY_IMAGE_TOOL_GLOBAL', default: false, restartOnly: true,
    title: '国际版生图授权',
    description: '允许模型调用 workbuddy_draw_image 使用国际版账号（默认关；修改后需重启 ZCode 生效）。',
  },
  videoToolCn: {
    type: 'boolean', env: 'WORKBUDDY_VIDEO_TOOL_CN', default: false, restartOnly: true,
    title: '国内版生视频授权',
    description: '允许模型调用 workbuddy_draw_video 使用国内版账号（默认关；修改后需重启 ZCode 生效）。',
  },
  videoToolGlobal: {
    type: 'boolean', env: 'WORKBUDDY_VIDEO_TOOL_GLOBAL', default: false, restartOnly: true,
    title: '国际版生视频授权',
    description: '允许模型调用 workbuddy_draw_video 使用国际版账号（默认关；修改后需重启 ZCode 生效）。',
  },
  preferredImageModelCn: {
    type: 'string', env: 'WORKBUDDY_PREFERRED_IMAGE_MODEL_CN', default: '',
    title: '国内版文生图模型', description: '留空=目录第一个模型；填 hunyuan-image-v3.0 = 无水印（更贵、尺寸上限更小）。',
  },
  preferredImageModelGlobal: {
    type: 'string', env: 'WORKBUDDY_PREFERRED_IMAGE_MODEL_GLOBAL', default: '',
    title: '国际版文生图模型', description: '留空=目录第一个模型。',
  },
  preferredVideoTextCn: {
    type: 'string', env: 'WORKBUDDY_PREFERRED_VIDEO_TEXT_CN', default: '',
    title: '国内版文生视频模型', description: '留空=该区目录第一个 text-to-video 模型。',
  },
  preferredVideoImageCn: {
    type: 'string', env: 'WORKBUDDY_PREFERRED_VIDEO_IMAGE_CN', default: '',
    title: '国内版图生视频模型', description: '留空=该区目录第一个 image-to-video 模型。',
  },
  preferredVideoTextGlobal: {
    type: 'string', env: 'WORKBUDDY_PREFERRED_VIDEO_TEXT_GLOBAL', default: '',
    title: '国际版文生视频模型', description: '留空=该区目录第一个 text-to-video 模型。',
  },
  preferredVideoImageGlobal: {
    type: 'string', env: 'WORKBUDDY_PREFERRED_VIDEO_IMAGE_GLOBAL', default: '',
    title: '国际版图生视频模型', description: '留空=该区目录第一个 image-to-video 模型。',
  },
  modelOverrides: {
    type: 'json', env: 'WORKBUDDY_MODEL_OVERRIDES', default: {},
    title: '逐模型覆盖（JSON）',
    description: 'JSON 对象：{"cn":{"contextBudgets":{"模型id":200000},"image":{"模型id":true},"off":{"模型id":false}},"global":{...}}；修改后需重写模型规则并重启 ZCode 生效。',
  },
  poolMembersCn: {
    type: 'string', env: 'WORKBUDDY_POOL_MEMBERS_CN', default: '',
    title: '国内版账号池成员', description: '参与批量签到/测试/换号/自动任务的账号 ID（逗号分隔）；留空 = 本机全部账号。',
  },
  poolMembersGlobal: {
    type: 'string', env: 'WORKBUDDY_POOL_MEMBERS_GLOBAL', default: '',
    title: '国际版账号池成员', description: '参与批量测试/换号/自动任务的账号 ID（逗号分隔）；留空 = 本机全部账号。',
  },
  poolOrderCn: {
    type: 'string', env: 'WORKBUDDY_POOL_ORDER_CN', default: '',
    title: '国内版账号池优先顺序', description: '手工优先级（账号 ID，逗号分隔）；列出的账号优先于未列出的。',
  },
  poolOrderGlobal: {
    type: 'string', env: 'WORKBUDDY_POOL_ORDER_GLOBAL', default: '',
    title: '国际版账号池优先顺序', description: '手工优先级（账号 ID，逗号分隔）。',
  },
  probeModelCn: {
    type: 'string', env: 'WORKBUDDY_PROBE_MODEL_CN', default: '',
    title: '国内版测试模型', description: '模型可用性测试/批量测试用；留空 = 跟随最近聊天模型，否则目录第一个模型。',
  },
  probeModelGlobal: {
    type: 'string', env: 'WORKBUDDY_PROBE_MODEL_GLOBAL', default: '',
    title: '国际版测试模型', description: '留空 = 跟随最近聊天模型，否则目录第一个模型。',
  },
  probeInputTokens: {
    type: 'number', env: 'WORKBUDDY_PROBE_INPUT_TOKENS', default: 0, choices: [0, 10000, 20000, 30000, 50000, 100000],
    choiceLabels: { 0: '默认（25,000）', 10000: '10,000 tokens', 20000: '20,000 tokens', 30000: '30,000 tokens', 50000: '50,000 tokens', 100000: '100,000 tokens' },
    title: '模型探测输入 token 数', description: '10000/20000/30000/50000/100000；0 = 默认 25000。',
  },
  pollIntervalMs: {
    type: 'number', env: 'WORKBUDDY_POLL_INTERVAL_MS', default: 300000, choices: [60000, 300000, 600000, 1800000, 3600000],
    choiceLabels: { 60000: '1 分钟', 300000: '5 分钟（默认）', 600000: '10 分钟', 1800000: '30 分钟', 3600000: '1 小时' },
    title: '面板自动刷新间隔（毫秒）', description: '60000/300000/600000/1800000/3600000；面板打开时按此间隔刷新状态与积分。',
  },
  authFile: {
    type: 'string', env: 'WORKBUDDY_AUTH_FILE', default: '', restartOnly: true,
    title: '桌面端凭据文件路径', description: '可选；覆盖桌面端 WorkBuddy 登录凭据文件路径（重启生效）。',
  },
  deviceSdkEnabled: {
    type: 'boolean', env: 'WORKBUDDY_DEVICE_SDK_ENABLED', default: false, restartOnly: true,
    title: '启用真实设备 SDK', description: '开启后尝试通过已安装的 WorkBuddy 桌面端 SDK 获取真实设备 token（默认关，重启生效）。',
  },
  deviceMode: {
    type: 'string', env: 'WORKBUDDY_DEVICE_MODE', default: 'virtual', choices: ['virtual', 'real'], choiceLabels: { virtual: 'virtual（虚拟值，默认）', real: 'real（真实值）' }, restartOnly: true,
    title: '设备身份档位', description: 'virtual（默认）或 real；重启生效。',
  },
  dropAllThinking: {
    type: 'boolean', env: 'WORKBUDDY_DROP_ALL_THINKING', default: false,
    title: '剥离历史思考块', description: '出站请求移除历史 reasoning_content / reasoning / reasoning_text 字段（即时生效）。',
  },

  cliBridgeEnabled: {
    type: 'boolean', env: 'WORKBUDDY_CLI_BRIDGE', default: false, restartOnly: true,
    title: '启用 CodeBuddy CLI 路线', description: '开启后注册 workbuddy_codebuddy_ask 工具（由本机 CodeBuddy CLI 在独立代理回合里干活）；默认关，需重启 ZCode 生效。',
  },
  cliBridgeBinary: {
    type: 'string', env: 'WORKBUDDY_CLI_BRIDGE_BINARY', default: '',
    title: 'CodeBuddy CLI 入口路径', description: '可选；指向 @tencent-ai/codebuddy-code 包内的 bin/codebuddy（不要填 .cmd/.bat 包装）。留空自动探测全局安装。',
  },
  cliBridgeModel: {
    type: 'string', env: 'WORKBUDDY_CLI_BRIDGE_MODEL', default: '',
    title: 'CLI 路线默认模型', description: '可选；传给 CodeBuddy CLI 的 --model。',
  },
  cliBridgePermissionMode: {
    type: 'string', env: 'WORKBUDDY_CLI_BRIDGE_PERMISSION_MODE', default: 'dontAsk', choices: ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto'],
    choiceLabels: { default: 'default', acceptEdits: 'acceptEdits（可改文件）', bypassPermissions: 'bypassPermissions（全部允许）', plan: 'plan（只规划）', dontAsk: 'dontAsk（默认：拒绝写入不阻塞）', auto: 'auto' },
    title: 'CLI 权限模式', description: '传给 CodeBuddy CLI 的权限模式；默认 dontAsk。',
  },
  cliBridgeEffort: {
    type: 'string', env: 'WORKBUDDY_CLI_BRIDGE_EFFORT', default: '', choices: ['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    choiceLabels: { '': 'CLI 默认', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
    title: 'CLI 推理强度', description: '可选；留空用 CLI 默认。',
  },
  cliBridgeMaxTurns: {
    type: 'number', env: 'WORKBUDDY_CLI_BRIDGE_MAX_TURNS', default: 10, min: 1,
    title: 'CLI 最大轮数', description: '单次调用的 agent 轮数上限（默认 10）。',
  },
  cliBridgeTimeoutSecs: {
    type: 'number', env: 'WORKBUDDY_CLI_BRIDGE_TIMEOUT_SECS', default: 900, min: 1,
    title: 'CLI 超时（秒）', description: '单次调用的墙钟超时（默认 900 秒）。',
  },
  cliBridgeWorkingDir: {
    type: 'string', env: 'WORKBUDDY_CLI_BRIDGE_WORKING_DIR', default: '',
    title: 'CLI 默认工作目录', description: '可选；调用未指定 cwd 时使用；留空用当前工作区。',
  },
  cliBridgeAppendSystemPrompt: {
    type: 'string', env: 'WORKBUDDY_CLI_BRIDGE_APPEND_SYSTEM_PROMPT', default: '',
    title: 'CLI 追加系统提示', description: '可选；传给 CodeBuddy CLI 的 --append-system-prompt。',
  },
  cliBridgeMaxReplyChars: {
    type: 'number', env: 'WORKBUDDY_CLI_BRIDGE_MAX_REPLY_CHARS', default: 60000, min: 1,
    title: 'CLI 回复截断字符数', description: '返回文本的最大字符数，超出截断（默认 60000）。',
  },
  cliBridgeSessionContinuity: {
    type: 'string', env: 'WORKBUDDY_CLI_BRIDGE_SESSION_CONTINUITY', default: 'auto', choices: ['auto', 'off'],
    choiceLabels: { auto: 'auto（自动续接）', off: 'off（每次新开）' },
    title: 'CLI 会话续接', description: 'auto：同一进程内同一工作目录的连续调用续接上次 CLI session；off：每次新开。',
  },
  cliBridgeAllowUnattended: {
    type: 'boolean', env: 'WORKBUDDY_CLI_BRIDGE_ALLOW_UNATTENDED', default: false,
    title: 'CLI 允许工作区外任意目录', description: '开启时调用可跳过工作区限制指定任意已存在的 cwd；默认关（更推荐用「CLI 额外允许目录」精确放行）。',
  },
  cliBridgeAllowedDirs: {
    type: 'string', env: 'WORKBUDDY_CLI_BRIDGE_ALLOWED_DIRS', default: '',
    title: 'CLI 额外允许目录', description: '除工作区/默认工作目录外，再允许 bridged 调用使用的绝对路径根（逗号或换行分隔）。',
  },
  cliBridgeRegionOrder: {
    type: 'string', env: 'WORKBUDDY_CLI_BRIDGE_REGION_ORDER', default: 'cn,global', choices: ['cn,global', 'global,cn', 'cn', 'global'],
    choiceLabels: { 'cn,global': '国内优先（默认）', 'global,cn': '国际优先', cn: '仅国内', global: '仅国际' },
    title: 'CLI 凭据区域顺序', description: 'CodeBuddy CLI 按此顺序尝试 WorkBuddy 凭据区域，直到登录成功；默认 cn,global。',
  },

  usageIdentity: {
    type: 'boolean', env: 'WORKBUDDY_USAGE_IDENTITY', default: false, restartOnly: true,
    title: '官方客户端身份格式', description: '按官方客户端 32 位十六进制 UUIDv7 形状发送会话 id 并补 X-Request-ID；重启生效。',
  },
  sessionConversationId: {
    type: 'boolean', env: 'WORKBUDDY_SESSION_CONVERSATION_ID', default: false,
    title: '路由 B：按宿主会话派生会话 ID', description: '从宿主 session id（经回环亲和头）派生 X-Conversation-ID；默认关，即时生效。',
  },
  sessionTitleModel: {
    type: 'string', env: 'WORKBUDDY_SESSION_TITLE_MODEL', default: 'wb-lite',
    title: '会话标题模型', description: '开启 sessionTitle 后标题请求改写到的模型（默认 wb-lite）。',
  },
  extraInjectedPrefixes: {
    type: 'string', env: 'WORKBUDDY_EXTRA_INJECTED_PREFIXES', default: '',
    title: '额外注入块前缀', description: 'keepPromptLast 开启时额外识别的注入块前缀（逗号或换行分隔）。',
  },
  autoRefreshMultipliers: {
    type: 'boolean', env: 'WORKBUDDY_AUTO_REFRESH_MULTIPLIERS', default: true,
    title: '定时刷新倍率/目录', description: '守护进程定时只读刷新模型目录与倍率数据（默认开，不花积分）。',
  },
  multiplierRefreshHours: {
    type: 'number', env: 'WORKBUDDY_MULTIPLIER_REFRESH_HOURS', default: 6, choices: [1, 3, 6, 12, 24],
    choiceLabels: { 1: '1 小时', 3: '3 小时', 6: '6 小时（默认）', 12: '12 小时', 24: '24 小时' },
    title: '倍率刷新周期（小时）', description: '1/3/6/12/24 小时；默认 6 小时。',
  },
  modelRefreshMinutes: {
    type: 'number', env: 'WORKBUDDY_MODEL_REFRESH_MINUTES', default: 10, min: 1,
    title: '模型目录刷新周期（分钟）', description: '定时从上游拉取最新模型列表并更新供应商模型与规则；默认 10 分钟（打开模型选择器时也会按需刷新）。',
  },

  deviceTokenTtlMs: {
    type: 'number', env: 'WORKBUDDY_DEVICE_TOKEN_TTL_MS', default: 300000, min: 1000,
    title: '设备 token 重读周期（毫秒）', description: 'deviceTokenFile 的重读间隔，默认 300000（5 分钟）；token 约 10 分钟过期。',
  },
  cliBridgeMaxTurnsPerSessionHour: {
    type: 'number', env: 'WORKBUDDY_CLI_BRIDGE_MAX_TURNS_SESSION', default: 6, min: 0,
    title: 'CLI 每工作目录每小时上限', description: '同一工作目录每小时最多调用次数；0 = 不限。',
  },
  cliBridgeMaxTurnsPerHour: {
    type: 'number', env: 'WORKBUDDY_CLI_BRIDGE_MAX_TURNS_HOUR', default: 20, min: 0,
    title: 'CLI 全局每小时上限', description: '本进程每小时最多调用次数；0 = 不限。',
  },
}

function coerceValue(meta, raw) {
  if (meta.type === 'boolean') return typeof raw === 'boolean' ? raw : parseFlagValue(String(raw), undefined)
  if (meta.type === 'number') {
    const n = parseNumberValue(raw, undefined)
    if (n === undefined) return undefined
    if (meta.choices && !meta.choices.includes(n)) return undefined
    let value = n
    if (meta.min !== undefined && value < meta.min) value = meta.min
    if (meta.max !== undefined && value > meta.max) value = meta.max
    return value
  }
  if (meta.type === 'string') {
    const s = typeof raw === 'string' ? raw.trim() : String(raw ?? '').trim()
    if (meta.choices && !meta.choices.includes(s)) return undefined
    return s
  }
  if (meta.type === 'json') {
    let value = raw
    if (typeof raw === 'string') {
      if (raw.trim() === '') return undefined
      try { value = JSON.parse(raw) } catch { return undefined }
    }
    if (value === null || typeof value !== 'object') return undefined
    return Array.isArray(value) ? value : { ...value }
  }
  return undefined
}

function normalizeStored(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [key, meta] of Object.entries(SETTING_META)) {
    if (raw[key] === undefined) continue
    const value = coerceValue(meta, raw[key])
    if (value !== undefined) out[key] = value
  }
  const selected = raw.selectedAccount
  if (selected && typeof selected === 'object' && !Array.isArray(selected)) {
    out.selectedAccount = {}
    for (const region of REGIONS) {
      if (typeof selected[region] === 'string' && selected[region].trim() !== '') {
        out.selectedAccount[region] = selected[region].trim()
      }
    }
  }
  return out
}

export function readStoredSettings() {
  try {
    if (!existsSync(SETTINGS_PATH)) return {}
    return normalizeStored(JSON.parse(readFileSync(SETTINGS_PATH, 'utf8')))
  } catch {
    return {}
  }
}

export function writeStoredSettings(next) {
  mkdirSync(dirname(SETTINGS_PATH), { recursive: true })
  const tmp = `${SETTINGS_PATH}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  renameSync(tmp, SETTINGS_PATH)
}

/** 解析单个设置项：显式存储值 > 环境变量 > 默认值。 */
export function getSetting(key) {
  const meta = SETTING_META[key]
  if (meta === undefined) return undefined
  const stored = readStoredSettings()
  if (stored[key] !== undefined) return stored[key]
  const envRaw = process.env[meta.env]
  if (meta.type === 'boolean') return parseFlagValue(envRaw, meta.default)
  if (meta.type === 'number') {
    const n = parseNumberValue(envRaw, meta.default)
    if (meta.choices && !meta.choices.includes(n)) return meta.default
    let value = n
    if (meta.min !== undefined && value < meta.min) value = meta.min
    if (meta.max !== undefined && value > meta.max) value = meta.max
    return value
  }
  if (meta.type === 'json') return meta.default
  const s = parseStringValue(envRaw, meta.default)
  if (meta.choices && !meta.choices.includes(s)) return meta.default
  return s
}

export function getSettingSource(key) {
  const stored = readStoredSettings()
  if (stored[key] !== undefined) return 'settings.json'
  const meta = SETTING_META[key]
  const envRaw = process.env[meta.env]
  if (typeof envRaw === 'string' && envRaw.trim() !== '') return `env:${meta.env}`
  return 'default'
}

export function selectedAccountFor(region) {
  const stored = readStoredSettings()
  const id = stored.selectedAccount?.[region]
  return typeof id === 'string' && id !== '' ? id : ''
}

export function setSelectedAccount(region, accountId) {
  const stored = readStoredSettings()
  const selected = { ...(stored.selectedAccount ?? {}) }
  if (typeof accountId === 'string' && accountId.trim() !== '') selected[region] = accountId.trim()
  else delete selected[region]
  writeStoredSettings({ ...stored, selectedAccount: selected })
  return selected
}

/** 每区早期续期开关：settings.earlyRefresh，支持每区环境变量覆盖（仅在未显式写 settings 时）。 */
export function earlyRefreshFor(region) {
  const stored = readStoredSettings()
  if (stored.earlyRefresh !== undefined) return stored.earlyRefresh
  const regionEnv = process.env[`WORKBUDDY_EARLY_REFRESH_${String(region).toUpperCase()}`]
  if (typeof regionEnv === 'string' && regionEnv.trim() !== '') {
    return parseFlagValue(regionEnv, true)
  }
  return getSetting('earlyRefresh')
}

export function creditFloorFor() {
  return getSetting('creditFloor')
}

export function accountPoolFor() {
  return getSetting('accountPool')
}

/** 把逗号/空白分隔的账号 ID 列表设置解析为数组。 */
export function parseIdListSetting(value) {
  if (Array.isArray(value)) return value.map(v => String(v).trim()).filter(Boolean)
  if (typeof value !== 'string') return []
  return value.split(/[\s,，]+/u).map(v => v.trim()).filter(Boolean)
}

/** 某区生图/生视频工具是否授权开启。 */
export function mediaToolAuthorized(kind, region) {
  const key = kind === 'image'
    ? (region === 'global' ? 'imageToolGlobal' : 'imageToolCn')
    : (region === 'global' ? 'videoToolGlobal' : 'videoToolCn')
  return getSetting(key) === true
}

export function anyMediaToolAuthorized(kind) {
  return mediaToolAuthorized(kind, 'cn') || mediaToolAuthorized(kind, 'global')
}

/** 当前所有设置的有效值与来源（面板/工具展示用）。 */
export function describeSettings() {
  const stored = readStoredSettings()
  const values = {}
  const sources = {}
  for (const key of Object.keys(SETTING_META)) {
    values[key] = getSetting(key)
    sources[key] = getSettingSource(key)
  }
  const selectedAccount = {}
  for (const region of REGIONS) selectedAccount[region] = stored.selectedAccount?.[region] ?? ''
  return {
    path: SETTINGS_PATH,
    values,
    sources,
    selectedAccount,
    meta: Object.fromEntries(Object.entries(SETTING_META).map(([key, meta]) => [key, {
      type: meta.type,
      default: meta.default,
      title: meta.title,
      description: meta.description,
      ...(meta.choices === undefined ? {} : { choices: meta.choices }),
      ...(meta.choiceLabels === undefined ? {} : { choiceLabels: meta.choiceLabels }),
      ...(meta.min === undefined ? {} : { min: meta.min }),
      ...(meta.max === undefined ? {} : { max: meta.max }),
      ...(meta.restartOnly === true ? { restartOnly: true } : {}),
    }])),
  }
}

/** 更新设置：仅接受已知键；未知键忽略；返回更新后的快照。 */
export function updateSettings(patch) {
  const stored = readStoredSettings()
  const next = { ...stored }
  if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
    for (const [key, raw] of Object.entries(patch)) {
      if (key === 'selectedAccount') continue
      const meta = SETTING_META[key]
      if (meta === undefined || raw === undefined) continue
      const value = coerceValue(meta, raw)
      if (value === undefined) continue
      next[key] = value
    }
  }
  writeStoredSettings(next)
  return describeSettings()
}
