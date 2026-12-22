# Changelog

本项目遵循语义化版本。历史记录对应 ZCode 版 `workbuddy-zcode` 的迭代。

## 1.7.6 (2026-12-22)

### Fixes

- **修复自定义 ZCode 数据目录（dataBaseDir）时写错 provider_config 路径**：ZCode 的个人 provider 配置路径由 `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` 或 `ZCODE_DATA_BASE_DIR`（来自 `~/.zcode/v2/setting.json` 的 `dataBaseDir` 字段，默认 homedir）决定；此前插件固定写 `USERPROFILE.zcode2provider_config.json`，在改过数据目录的机器上写进了 ZCode 根本不读的旧文件，表现为文件里有 workbuddy 供应商但 ZCode provider registry 的 `providerCount=0`、模型设置为空。现按 ZCode 自身优先级解析路径：`ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` > `ZCODE_DATA_BASE_DIR` > setting.json 的 `dataBaseDir` > homedir。`validate-config.mjs` 同步使用同一路径。

## 1.7.5 (2026-12-22)

### Fixes

- **修复全新 ZCode 下 provider_config.json 被 ZCode 整份拒收**：`emptyConfig()` 曾给 `config.providerConfigRules` 写入 `templateRules: []`，而 ZCode 个人配置 schema 对个人 provider 配置是 strict 的，只允许 `providerRules`；多一个键会令 ZCode 解析整份个人配置失败并回退为空配置，所有个人供应商（含 WorkBuddy）在 ZCode 里都不可见。现在 `emptyConfig()` 与所有写入函数（`syncProvider` / `removeProvider` / `purgeLegacyProviders` / `syncModelRules` / `removeModelRules`）都只写 `providerRules` 与 `{providerModelRules, manualProviderModelRules}`，并在发现旧文件含多余键时自动清理重写；`register-provider.mjs` 引导后同样生成严格合法的个人配置。

## 1.7.4 (2026-12-22)

### Features

- 新增一次性引导脚本 `scripts/register-provider.mjs`（`npm run bootstrap`）：在“全新 ZCode 没有任何可用模型、无法创建任务”的机器上，ZCode 不会启动会话级 MCP 插件宿主（其日志不会出现 `create_record.mcp_config` / `plugin:workbuddy-zcode`），因此包括 provider 登记在内的插件代码都不会执行。该脚本直接启动两区守护进程并写入 provider_config（已登录区用实时目录，未登录区用静态兜底列表），完成后退出（守护进程常驻），重新打开 ZCode 即可看到供应商并创建任务。

## 1.7.3 (2026-12-22)

### Fixes

- **修复无系统 Node 的 Windows 上 1.7.1/1.7.2 插件宿主无法启动**：ZCode 的 node 回退（`~/.zcode/cli/node-fallback/v1/node.cmd`）是 Windows 批处理包装，直接以 `command: "node"` spawn 不会执行 `.cmd`（ChildProcess 报 ENOENT/EINVAL），因此没有安装系统 Node 的电脑升级后没有任何 `plugin:workbuddy-zcode` 连接记录、provider 不会更新。manifest 改为 `command: "cmd.exe"` + `args: ["/d", "/s", "/c", "node", "${ZCODE_PLUGIN_ROOT}\lib\index.mjs"]`，由 cmd 解析 PATH 中的 `node.cmd` 回退（有系统 Node 则走系统 Node），同时保留便携性、不依赖 ZCode 安装路径。

## 1.7.2 (2026-12-21)

### Fixes

- **未登录 WorkBuddy 的全新 ZCode 也会自动添加供应商**：此前某区未检测到 WorkBuddy 登录态时会跳过 provider 登记并清理旧登记，导致另一台电脑（WorkBuddy 未登录或尚未登录完成）安装后选择器里始终没有 WorkBuddy 供应商。现在即使未登录也会用静态兜底模型列表登记 provider（守护进程在未登录时同样启动并同步），登录/OAuth 后自动刷新为真实模型列表与推理规则，无需重启。

## 1.7.1 (2026-12-21)

### Fixes

- **修复换一台电脑安装后供应商不出现、插件面板「打开」按钮无法打开**：manifest 的 MCP 启动命令原先硬编码了 `D:\Program Files\ZCode\ZCode.exe` 与 `resources/glm/zcode.cjs`，ZCode 安装路径不同的机器上插件宿主根本启动不了（因此 provider 不会登记、MCP App 也连不上）。现改为第三方插件规范写法：`command: "node"`、`args: ["${ZCODE_PLUGIN_ROOT}/lib/index.mjs"]`（ZCode 自带 node 回退运行时，不依赖 ZCode 安装位置）。

## 1.7.0 (2026-12-21)

### Fixes

- **新装/无模型 ZCode 自动添加供应商**：provider_config 的读-改-写改为跨进程文件锁串行化，避免国内版/国际版初始化并发写时互相覆盖导致供应商或规则丢失；原子写增加 Windows EPERM/EBUSY 重试。启动时先完成 provider 登记，不再等待慢目录刷新。
- **修复使用时报 401「missing or invalid Authorization bearer」**：每区密钥持久化到 `secret.<region>`；daemon 重启/状态丢失时优先沿用 provider_config 里已有的 apiKey（ZCode 可能已缓存在内存），并检测密钥不一致时自动对齐重启。真实密钥不再因随机重置而失配。
- **国际版模型可选推理等级**：实时目录刷新成功后自动重新生成模型规则；兜底快照行缺元数据时保留已有实时规则（不再把推理档位冲成 `default`）；支持上游单数 `effort` 形态的档位归一化。

### Features

- **实时模型列表自动同步**：守护进程定时（默认 10 分钟，`modelRefreshMinutes` 可配）及收到 `/v1/models` 请求时按需刷新上游目录；成功后自动更新 provider 的 `personalModelIds` / `modelOrder` 与模型规则（新增模型自动加入、下线模型清理）。
- **目录本地缓存**：最近一次成功拉取的实时目录（含推理档位、倍率、多模态等元数据）缓存到 `catalog.<region>.json`，网络慢或失败时沿用缓存并继续重试（未拿到过实时目录时每分钟重试）。
- 新增设置 `modelRefreshMinutes`（默认 10 分钟），设置总数 60 项。

## 1.6.1 (2026-12-19)

### Fixes

- 修复流式推理被拆成逐字「思考」块的问题：上游流式帧每帧携带 `"tool_calls": []` 占位，ZCode 的 openai-compatible 解析器把它当成工具调用，导致每个推理增量都触发一次 reasoning 块结束/重新开始；兼容代理现在逐帧删除空洞占位字段再转发（保留正文、真实工具调用与 `[DONE]`）。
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
