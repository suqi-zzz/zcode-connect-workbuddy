---
name: workbuddy-zcode
description: 用本机 WorkBuddy 登录态（国内版与国际版两个供应商）在 ZCode 里干活：workbuddy_draw_image / workbuddy_draw_video 生成图片或视频、workbuddy_web_search 联网搜索、workbuddy_models / workbuddy_set_models 管理模型列表、workbuddy_model_test 测模型可用性、workbuddy_credits / workbuddy_checkin / workbuddy_benefits 查积分签到领福利、workbuddy_status 查接入状态。需要生成图片视频、联网检索、查 WorkBuddy 积分或签到、调整 WorkBuddy 模型列表、或 WorkBuddy provider 连不上时使用。
---

# WorkBuddy（本机登录态）接入 ZCode

把本机已登录的 WorkBuddy 变成 ZCode 的两部分能力：

- **两个模型供应商**：`WorkBuddy 国内版（本机登录态）`（`workbuddy-local`）与 `WorkBuddy 国际版（本机登录态）`（`workbuddy-global`），哪一区登录了哪一区的模型才出现在选择器里，两区同时登录则同时可选。每个模型带 ZCode 原生的推理档位、上下文窗口、最大输出、能否看图。
- **一组工具**：生图、生视频、联网搜索，以及账号/模型运维工具（下面表格）。

凭据不出本机：读的是本机 WorkBuddy 登录态文件，调用上游时才用。

## 工具一览

| 分类 | 工具 | 作用 | 花积分？ |
| --- | --- | --- | --- |
| 生成 | `workbuddy_draw_image` | 文生图 / 图生图（给了 `image` 就是改图）；**默认关闭**，需在设置开启 `imageToolCn`/`imageToolGlobal` 并重启 ZCode 才注册 | 是 |
| 生成 | `workbuddy_draw_video` | 文生视频 / 图生视频，提交任务并轮询；**默认关闭**，需开启 `videoToolCn`/`videoToolGlobal` 并重启 | 是 |
| 检索 | `workbuddy_web_search` | 联网搜索，摘要 + 来源链接 | 否（综述模式可能计费） |
| 模型 | `workbuddy_models` | 列某区模型：倍率、推理档、看图、繁忙度 | 否 |
| 模型 | `workbuddy_set_models` | 决定选择器里显示哪些模型；`all=true` 恢复全部 | 否 |
| 模型 | `workbuddy_set_region` | 单独关闭 / 开启国内版或国际版供应商 | 否 |
| 模型 | `workbuddy_model_test` | 真实体积（约 25k token）探测可用性与恢复时间 | **是**（约 0.02） |
| 模型 | `workbuddy_model_tps` | 发 3 次小请求测模型输出速度（tok/s 中位数） | **是**（视倍率，单次约 0.01–0.15） |
| 账号 | `workbuddy_busy` | 国内版模型排队情况 | 否 |
| 账号 | `workbuddy_credits` | 积分余额与到期 | 否 |
| 账号 | `workbuddy_checkin` | 每日签到（当前账号） | 领取奖励 |
| 账号 | `workbuddy_benefits` | 福利活动列表；`claim=true` 领取一项 | 领取奖励 |
| 账号 | `workbuddy_accounts` | 列出本机账号（名称/来源/只读/到期/选中）；`withCredits=true` 顺带读积分 | 否 |
| 账号 | `workbuddy_set_account` | 切换某区当前账号（空串恢复自动选择） | 否 |
| 账号 | `workbuddy_batch_checkin` | 该区全部账号批量签到（仅国内版） | 领取奖励 |
| 账号 | `workbuddy_batch_test` | 该区每个账号发一次模型探测 | **是** |
| 账号 | `workbuddy_growth` | 手动成长任务：`redeem` 兑换 / `activity` 点亮今日活跃 / `travel` 国内版猫猫旅行 | activity 少量 |
| 账号 | `workbuddy_ledger` | 本地积分账本统计（需开启 `creditLedgerCn`/`creditLedgerGlobal`，最多 60 天） | 否 |
| 账号 | `workbuddy_set_account_alias` | 设置/清除账号的本机显示别名（仅本地保存） | 否 |
| 设置 | `workbuddy_settings` | 读取/修改设置（69 项：媒体授权、自动刷新、自动签到、成长任务、积分安全线、账号池、搜索/会话/CLI/设备选项等） | 否 |
| 账号 | `workbuddy_oauth_start` / `workbuddy_oauth_poll` | 浏览器 OAuth 登录某区（返回链接，轮询保存为可续期插件账号） | 否 |
| 账号 | `workbuddy_export_accounts` / `workbuddy_import_accounts` | 导出凭据到本地文件 / 预览或导入 transfer 文件（导入为只读） | 否 |
| 账号 | `workbuddy_remove_account` / `workbuddy_logout` | 移除账号 / 清除插件凭据副本（需 `confirm=true`，不动桌面端登录） | 否 |
| 设备 | `workbuddy_device` | 设备身份档位、真实 SDK 开关、SDK 目录/回退、单账号 machineId/sessionId 覆盖 | 否 |
| CLI | `workbuddy_codebuddy_ask` | CodeBuddy CLI 独立代理回合（默认关，需 `cliBridgeEnabled=true` 并重启） | **是** |
| 状态 | `workbuddy_diagnostics` | 本地 doctor 诊断 + 守护进程日志尾部 | 否 |
| 状态 | `workbuddy_status` | 两区登录态、shim、provider、模型目录、账号列表、最近消耗、设置快照 | 否 |

`region` 参数一律是 `cn`（国内版）或 `global`（国际版）。

## 使用要点

1. **先看状态再干活**。`workbuddy_status` 里对应区 `loggedIn: false` 时，该区的模型和工具一定失败——直接让用户去 WorkBuddy 客户端登录该区，别反复重试。
2. **花钱的动作先问再做**：`workbuddy_model_test`、`workbuddy_model_tps`、`workbuddy_batch_test`、`workbuddy_checkin`、`workbuddy_batch_checkin`、`workbuddy_growth`、`workbuddy_benefits(claim=true)` 以及两个生成工具都会真实消耗积分或领取权益，调用前用一句话向用户确认。
3. **生成类工具耗时以十秒到分钟计**，不要自己加更短的超时；视频是「提交任务 + 轮询」，中途失败要区分「提交失败」和「轮询超时」。
4. **图片/视频路径原样交付**，不要复制、不要转码。
5. **`workbuddy_set_models` / `workbuddy_set_region` 改的是配置文件**，重启 ZCode 后才在选择器里生效，回复里要说清楚；标记「重启生效」的设置项同理。
6. **`workbuddy_draw_image` 的 `size` 必填**（没给尺寸按工具描述第 ⑧ 阶填 `1024x1024`）；生图/生视频默认关闭，只有开启对应区授权（`imageToolCn`/`imageToolGlobal`、`videoToolCn`/`videoToolGlobal`）且重启 ZCode 后工具才可用；两区都授权时优先国内版。
7. 搜索只认返回内容，不要用模型记忆补条目。

## 排障

- **全新 ZCode 没有任何可用模型时**：ZCode 不会启动会话级插件宿主（插件代码从未执行），供应商不会自动出现，插件面板也可能打不开。此时让用户运行插件目录下的 `scripts/register-provider.mjs`（无系统 Node 时通过 `node-fallback\v1\node.cmd` + `ZCODE_NODE_FALLBACK_EXEC_PATH` 运行）做一次性引导；脚本会启动两区守护进程并写入 provider_config，完成后重开 ZCode 即可。
- 某区 `shim 未运行`：provider 指向的是本机回环地址，守护进程挂了该区就全断。重开一次 ZCode 会话会重新拉起；仍不起来看 `~/.zcode/v2/workbuddy-zcode/shim-daemon.log`。
- 某区 `provider 未登记`：多半是该区没登录（插件有意不登记未登录的区），或 `provider_config.json` 被占用；写之前会留 `.bak-<时间戳>`。
- 国内版对外端口默认 `23219`、国际版 `23229`（引擎端口分别为 `23119`/`23129`），实际以 `state.json` / `state.global.json` 为准。
- 国际版模型一发就报错、国内版正常：核对请求是否选了国际版供应商下的模型；两区凭据互不通用。
- 命令行诊断（插件目录下）：`npm run doctor`、`npm run status`、`npm run logout`；配置校验 `npm run validate`；协议自检 `npm run smoke`。

## 边界

- ZCode 插件宿主没有常驻设置页/侧边栏：设置通过 `workbuddy_settings` 工具、面板「设置」标签或插件配置（userConfig）修改；账号/模型/诊断在状态面板的五个标签页里操作。账号池（成员/排序/多账号切换/批量签到测试/积分安全线/失败自动换号/持久化探测）、自动任务（自动签到、成长兑换/活跃、到期前续期、定时目录刷新）、OAuth 登录、导入导出、设备设置与 CodeBuddy CLI 路线（`workbuddy_codebuddy_ask` / `/wb-codebuddy`）均已在插件内实现，默认开关见设置。仍不能做的是宿主内嵌界面（侧边栏、模型名倍率、回复页脚、输入框积分胶囊、接管内置搜索、原生扫码/文件弹窗、上下文折叠救援与非嵌入的自动续发新回合）——详见交接文档。
- **桌面端/导入凭据只读，不自动续期**（上游 v5.41.1 起）：`workbuddy_status` 里 `credentialExpired: true` 表示登录已过期且只读，工具会返回「请在 WorkBuddy 桌面端重新登录」之类的提示，此时不要反复重试；需要用户去桌面端重新登录。
- **自动刷新即将过期的登录**默认开启（提前续期窗口 `min(5 天, 寿命×25%)`）；需要关闭时设环境变量 `WORKBUDDY_EARLY_REFRESH=0`（两区）或 `WORKBUDDY_EARLY_REFRESH_CN=0` / `WORKBUDDY_EARLY_REFRESH_GLOBAL=0`（单区）后重启 ZCode。
- 报 `NOT_LOGGED_IN` 之外，余额/签到/福利类工具若提示「登录已过期且只读」，同样去桌面端重新登录，不要当成普通未登录处理。
