# Changelog

## 1.7.9 (2027-01-01)

### Features

- **同步上游引擎 v5.43.13**：合入 v5.43.11–v5.43.13 的可用更新，包括国际版付费模型兜底保留、国内版同名模型去重、企业自定义模型合并、国内生图迁移到 `/miora/v1` 动态能力目录（支持按模型能力适配尺寸与 `watermark` 参数）、reasoning-only 空回复交给宿主重试等。
- **积分统计支持全部账号汇总**：`workbuddy_ledger` 默认汇总本区全部账号本地账本（不同账号余额不混算），也可传 `scope="account"` 查看当前账号；面板「积分账本」展示全部账号汇总。
- **临期窗口可配置**：新增 `expiringSoonDaysCn` / `expiringSoonDaysGlobal`（0–365 天，默认 3；0 关闭临期优先），一次性积分包临期与个人月度重置风险共用同一窗口，账号池排序与积分提醒同步生效。
- **国内版每日功能按北京时间跨日**：自动签到、今日完成记录与成长任务按 Asia/Shanghai 计算“今天”，国际版保持宿主机本地日历日。

### Fixes

- **修正国际版模型目录模式**：引擎客户端启用 desktop 目录模式，真正使用 WorkBuddy AI 桌面客户端 roster 与付费兜底规则。
- 国内版生图工具说明与授权提示同步为 ZCode 实际方式（`imageToolCn` / `imageToolGlobal` 设置与 `watermark` 参数）。
- 自动任务与账号池读取新的临期窗口设置；移除账号等现有功能保持兼容。

## 1.7.8 (2026-12-28)

### Features

- **同步上游引擎 v5.43.10**：合入上游 v5.43.1–v5.43.10 的可用修复与新能力，包括只读凭据操作门禁、Windows 版本化安装的 SDK 自动发现、6004 连锁限流保护与跨会话冷却、国际版目录 roster 对齐、11158 模型套餐归类、ACP/正常断开日志降噪及诊断文案去重。
- **新增设置 `cascadeGuardCn`（默认开）**：开启多账号自动换号后，国内版确认遇到 6004 时按模型暂停并跨会话记录冷却，不再立刻向其他账号重放请求；单模型/批量测试也会跳过冷却中的模型并记录探测限流。
- **新增国内版猫猫旅行**：设置里开启 `growthTravelCn` 后每 30 分钟自动领取已完成旅行奖励并派出空闲猫咪（默认关闭）；面板「账号 → 更多操作 → 派猫旅行」或 `workbuddy_growth(action="travel")` 可手动推进。
- **新增账号本机别名**：账号列表支持设置/清除别名（面板「改名」或 `workbuddy_set_account_alias` 工具），别名只保存在本机，不修改上游账号或发送给模型。
- **只读凭据保护**：桌面端/导入的只读凭据不再用于模型探测、测速、批量测试、签到、福利领取、成长任务等会产生写入或聊天的操作，改为跳过或明确提示，避免顶掉 WorkBuddy 客户端登录；只读查询（状态/积分/模型列表/搜索摘要）仍可正常使用。

### Fixes

- 账号页与设置页交互细节同步：别名显示/清理、批量测试跳过与套餐不含模型状态展示、成长任务对只读账号给出明确跳过说明。
- 引擎同步中的稳定性和诊断修复：Windows 版本化 SDK 发现、Node 26 错误文案去重、流正常关闭不再误报中断、国际版目录身份对齐。

## 1.7.7 (2026-12-22)

### Features

- **新增本地积分账本（默认关闭）**：开启 `creditLedgerCn` / `creditLedgerGlobal` 后，查看积分或刷新账号时会顺手记录当天余额与积分包快照（不额外请求上游），按账号哈希隔离保存、最多保留 60 天，不写昵称/uid/token；面板「账号 → 更多操作 → 积分账本」和 `workbuddy_ledger` 工具可查看每日获取、消耗、过期与余额统计。
- **设置页补齐与易用性改进**：新增 `searchEnabled`（联网搜索工具开关）、`cliBridgeRegionOrder`（CLI 凭据区域顺序）、`cliBridgeAllowedDirs`（CLI 额外允许目录）；带预设选项的设置（探测 token 数、面板刷新间隔、倍率刷新周期、权限模式、推理强度等）改为带中文说明的下拉框；支持筛选设置项。

### Fixes

- **修复面板内移除账号等确认动作点击无反应**：ZCode 的插件沙箱禁用了浏览器原生 `confirm`/`prompt`，现改为页面内自绘确认/输入弹窗；移除账号、批量签到、批量测试、点亮活跃、退出登录、执行导入均可正常操作。
- **面板交互与状态显示修复**：未保存的设置修改不再被自动/手动刷新覆盖；供应商关闭状态在总览与模型页正确显示；总览显示实际 provider 配置路径；诊断页正确识别凭据目录保护的正常状态；操作成功后的状态刷新失败不再误报为操作失败；OAuth 链接点击自动复制，适配沙箱不能弹新窗口的环境。
- **诊断工具在未登录/缺少桌面端凭据时不再丢失诊断报告**：doctor 在非健康场景退出码为 1，之前会把完整 JSON 报告当作失败丢掉；现在优先解析报告输出。
- **同步上游引擎 v5.43.0**：合入五处上游修复（边缘 401 后新凭据恢复、避免 Electron asar 句柄阻塞 WorkBuddy 更新、桌面端升级后 at-rest 密钥轮换恢复、6004 限流分类修正、账号池临时冷却与并发续期/刷新审计），并保留本项目 ZCode 补丁。

本项目遵循语义化版本。历史记录对应 ZCode 版 `workbuddy-zcode` 的迭代。

## 1.7.6 (2026-12-22)

### Fixes

- **支持自定义 ZCode 数据目录（`dataBaseDir`）**：ZCode 的个人 provider 配置路径由 `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` 或 `ZCODE_DATA_BASE_DIR`（来自 `~/.zcode/v2/setting.json` 的 `dataBaseDir` 字段，默认用户目录）决定。此前插件固定写 `%USERPROFILE%\.zcode\v2\provider_config.json`，在改过数据目录的机器上会写进 ZCode 不读取的旧文件，表现为配置里有 WorkBuddy 模型但 ZCode 模型选择器为空。现在插件按 ZCode 自身的优先级解析路径：`ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` > `ZCODE_DATA_BASE_DIR` > `setting.json` 的 `dataBaseDir` > 用户目录；`scripts/validate-config.mjs` 同步使用同一路径。

## 1.7.5 (2026-12-22)

### Fixes

- **修复个人 provider 配置因多余字段被 ZCode 整份拒收**：ZCode 的个人 provider 配置 schema 是严格校验，`config.providerConfigRules` 只允许 `providerRules`。此前空配置骨架会写入 `templateRules: []`，多出的键会让 ZCode 解析整份个人配置失败并回退为空配置，导致所有个人供应商（含 WorkBuddy）不可见。现在所有写入只生成严格合法的结构（`providerRules` 与 `{ providerModelRules, manualProviderModelRules }`），并会在发现旧文件含多余键时自动清理重写。

## 1.7.4 (2026-12-22)

### Features

- 新增一次性引导脚本 `scripts/register-provider.mjs`（`npm run bootstrap`）：用于「全新 ZCode 没有任何可用模型」的首次安装场景——此时 ZCode 无法打开会话/任务，不会启动会话级插件宿主，插件无法自行登记供应商。脚本会直接启动两区常驻 shim 守护进程并写入 provider 与模型规则（已登录区用实时目录，未登录区用静态兜底列表），完成后退出；重新打开 ZCode 即可看到 WorkBuddy 供应商并创建任务。之后日常使用与插件升级不再需要该脚本。

## 1.7.3 (2026-12-22)

### Fixes

- **修复未安装系统 Node 的 Windows 上插件宿主无法启动**：ZCode 的 node 回退是 `~/.zcode/cli/node-fallback/v1/node.cmd` 批处理包装，Windows 下直接以 `command: "node"` 启动进程不会执行 `.cmd`，导致没有系统 Node 的机器上插件宿主无法启动、供应商不会更新。manifest 改为 `command: "cmd.exe"` + `args: ["/d", "/s", "/c", "node", "${ZCODE_PLUGIN_ROOT}\\lib\\index.mjs"]`，由 `cmd.exe` 解析 PATH 中的 `node.cmd` 回退（有系统 Node 时同样走系统 Node），不依赖 ZCode 安装路径。

## 1.7.2 (2026-12-21)

### Fixes

- **未登录 WorkBuddy 的环境也会先登记供应商**：此前某区未检测到 WorkBuddy 登录态时会跳过 provider 登记并清理旧登记，导致 WorkBuddy 尚未登录的环境安装后模型选择器始终没有 WorkBuddy 供应商。现在即使未登录也会用静态兜底模型列表登记 provider（守护进程在未登录时同样启动并同步）；登录或完成 OAuth 后自动刷新为真实模型列表与推理规则，无需重启。

## 1.7.1 (2026-12-21)

### Fixes

- **修复非默认 ZCode 安装路径下插件宿主无法启动、面板「打开」无法打开**：manifest 的 MCP 启动命令原先硬编码了 `D:\Program Files\ZCode\ZCode.exe` 与 `resources/glm/zcode.cjs`；ZCode 只会为官方市场插件重写宿主路径，第三方插件在 ZCode 安装位置不同的机器上无法启动插件宿主。现改为便携命令，不依赖 ZCode 安装路径；入口文件同时支持被 `node` 直接运行自动调用 `main()`。

## 1.7.0 (2026-12-21)

### Fixes

- **修复并发写入配置导致供应商或规则丢失**：`provider_config.json` 的读-改-写改为跨进程文件锁串行化，避免国内版/国际版初始化并发写时互相覆盖；原子写增加 Windows EPERM/EBUSY 重试。启动时优先完成 provider 登记，不再等待慢目录刷新。
- **修复 401「missing or invalid Authorization bearer」**：每区密钥持久化到 `secret.<region>`；守护进程重启/状态丢失时优先沿用 `provider_config.json` 中已有的 apiKey，并检测密钥不一致时自动对齐重启。
- **国际版模型可选推理等级**：实时目录刷新成功后自动重新生成模型规则；兜底快照行缺元数据时保留已有实时规则（不再把推理档位冲成 `default`）；支持上游单数 `effort` 形态的档位归一化。

### Features

- **实时模型列表自动同步**：守护进程定时（默认 10 分钟，`modelRefreshMinutes` 可配）及收到 `/v1/models` 请求时按需刷新上游目录；成功后自动更新 provider 的 `personalModelIds` / `modelOrder` 与模型规则（新增模型自动加入、下线模型清理）。
- **目录本地缓存**：最近一次成功拉取的实时目录（含推理档位、倍率、多模态等元数据）缓存到 `catalog.<region>.json`，网络慢或失败时沿用缓存并继续重试（未拿到过实时目录时每分钟重试）。
- 新增设置 `modelRefreshMinutes`（默认 10 分钟），设置总数 60 项。

## 1.6.1 (2026-12-19)

### Fixes

- 修复流式推理被拆成逐字「思考」块的问题：上游流式帧每帧携带 `"tool_calls": []` 占位，ZCode 的 openai-compatible 解析器把它当成工具调用，导致每个推理增量都触发一次 reasoning 块结束/重新开始；兼容代理现在逐帧删除空占位字段再转发（保留正文、真实工具调用与 `[DONE]`）。
- 修复由此导致的会话界面卡顿：ZCode 将每个 reasoning 块持久化为独立 part，逐字拆块会使会话累积数万条 part、拖慢会话快照与渲染投影；修复后每个回合只写入一条 reasoning part。

## 1.6.0 (2026-12-19)

### Features

- 生图/生视频默认关闭、按区域授权（`imageToolCn` / `imageToolGlobal` / `videoToolCn` / `videoToolGlobal`），未授权时不注册对应工具；新增媒体模型偏好设置。
- 模型级细粒度覆盖 `modelOverrides`：上下文预算、图片输入、可关闭思考可逐模型覆盖核验表。
- 账号池完整语义：成员过滤、优先顺序、测试模型、探测输入 token 数，复用引擎 `rankPool` 与持久化探测/余额/轮换记录。
- 新增 OAuth 登录（`workbuddy_oauth_start` / `workbuddy_oauth_poll`）、凭据导出/预览导入/移除与退出登录工具；面板账号页同步支持。
- 新增设备身份工具 `workbuddy_device` 与设备档位设置。
- CodeBuddy CLI 路线：`workbuddy_codebuddy_ask` 工具与 `/wb-codebuddy` 命令（默认关闭，需本机 CodeBuddy CLI）。
- 请求与展示补全：出站剥离历史思考块、最近一轮积分/token 消耗、定时刷新目录、面板自动刷新；设置项增至 59 项，`userConfig` 增至 23 项。

### Fixes

- 兼容代理同时匹配 `/v1/chat/completions` 与 `/chat/completions`，后台非流式请求（会话标题、项目记忆提取）返回标准 `chat.completion`。
- 本地代理与引擎 shim 的 HTTP `keepAliveTimeout` 提高到 120 秒，避免复用刚关闭的空闲连接导致偶发 `read ECONNRESET`。

## 1.5.0 (2026-12-19)

### Features

- 新增 7 个工具：`workbuddy_accounts`、`workbuddy_set_account`、`workbuddy_batch_checkin`、`workbuddy_batch_test`、`workbuddy_growth`、`workbuddy_settings`、`workbuddy_diagnostics`（工具总数 13 → 20）。
- 状态面板升级为五标签控制台：总览 / 账号 / 模型 / 设置 / 诊断。
- 新增 15 项 `userConfig` 官方配置表单与 `settings.json`，支持请求整形类开关；守护进程在配置变化时自动重启并复用端口与密钥。
- 多账号运行时：账号选择持久化、积分安全线、失败自动换号、批量签到/测试。
- 守护进程后台任务：到期前自动续期、自动签到（国内版）、自动兑换成长奖励/点亮活跃。

## 1.2.0 (2026-12-16)

### Features

- 双供应商并行（`workbuddy-local` / `workbuddy-global`），独立引擎与兼容代理端口、独立状态文件。
- 每区 provider 与模型规则同步写入 `provider_config.json`；支持逐模型启停、模型可用性测试、测速、繁忙度、积分、签到、福利、账号池等工具。
- MCP 两阶段启动：先本地装配并立即应答 `initialize`，网络/守护/provider 初始化放后台。
- 状态面板（`ui://workbuddy/status`）与 `/wb-status`、`/wb-models`、`/wb-image`、`/wb-search` 命令。
- 引擎同步上游 v5.41.1：仅续期插件自有凭据（桌面端/导入只读）、积分统计排除云服务资源点、边缘 401 降级、自动刷新开关等。
- 修复 `workbuddy_busy` / `workbuddy_benefits` / `workbuddy_models` 展示与计数；补齐 `mirrorReasoningContentField` 与请求体诊断去重。

## 1.0.0

- 首个可用版本：ZCode 插件宿主入口、MCP stdio 服务、引擎移植、兼容代理（SSE→JSON 聚合）与状态面板。
