<h1 align="center">workbuddy-zcode</h1>

<p align="center"><b>把本机登录的 WorkBuddy 模型（国内版与国际版）接入 ZCode：双供应商并行、推理档位与多模态规则、生图生视频、联网搜索、账号池运维与状态面板。</b></p>

> **改编声明**
>
> 本项目改编自 **[dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy)**（作者：**[dingminhua](https://github.com/dingminhua) / LaoDing**，MIT License）。
> 原项目面向 DeepSeek Harness (DSH)；本项目的 `engine/` 目录与 `lib/cli-bridge/` 取自该项目的引擎模块（按其 MIT 许可保留原始版权声明，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)），并重写了 ZCode 插件宿主接入层、MCP 服务、provider 登记、模型规则、状态面板与运维工具。
>
> 原项目地址：<https://github.com/dingminhua/dsh-connect-workbuddy> ｜ 原作者：**dingminhua（LaoDing）** ｜ 原项目许可证：MIT

<p align="center">
  <a href="https://github.com/suqi-zzz/zcode-connect-workbuddy/releases"><img src="https://img.shields.io/github/v/release/suqi-zzz/zcode-connect-workbuddy?style=flat-square&label=release&color=2f81f7" alt="GitHub release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/suqi-zzz/zcode-connect-workbuddy?style=flat-square" alt="MIT license"></a>
  <a href="README.en.md">English</a> ·
  <a href="#文档索引">文档索引</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="https://github.com/suqi-zzz/zcode-connect-workbuddy/issues">问题反馈</a>
</p>

## 简介

一个 ZCode 插件，把本机已登录的 WorkBuddy 账号接到 ZCode 的模型选择器，并提供一组生成、检索与账号运维工具。

国内版与国际版是两个并行供应商（`workbuddy-local` / `workbuddy-global`），哪一区登录了就登记哪一区，可同时使用、互不干扰。插件只使用你本机的 WorkBuddy 登录态，或在浏览器里登录一次；不提供账号、不共享凭据、不绕过计费，每次调用都消耗**你自己账号**的额度。

## 风险提示

> **WorkBuddy 仅提供官方客户端，本项目依赖其客户端接口（非官方开放 API）。上游一旦收紧限制，插件可能失效，且存在账号被限流或封禁的风险。请先阅读[免责声明](docs/README/15-免责声明.md)，自行评估账号风险；使用官方 WorkBuddy 客户端始终是最安全的选择。**

本项目与腾讯、WorkBuddy、DeepSeek、Z.ai 均无关联，未获其授权或认可。详见[风险提示](docs/README/01-风险提示.md)与[已知限制](docs/README/14-已知限制.md)。

## 快速开始

前置：已安装并登录 **WorkBuddy 桌面端**（国内版或国际版至少登录一区）；使用 **ZCode 桌面版**（插件宿主需支持 MCP、`ui.surfaces` 与 `userConfig`）。

### 通过 ZCode 插件市场安装

1. 打开 ZCode 的 **插件市场（Plugin Marketplace）** → **添加** → **添加插件市场**。
2. 粘贴仓库地址：`suqi-zzz/zcode-connect-workbuddy`（或 `https://github.com/suqi-zzz/zcode-connect-workbuddy`）。
3. 在市场列表打开 **个人 / Personal** → 找到 **WorkBuddy 接入** → 点击 **安装**。
4. 安装后**重启 ZCode**（或重新加载插件）让 provider 与模型规则写入生效。
5. 新建任务，在模型选择器里就能看到 `WorkBuddy 国内版（本机登录态）` / `WorkBuddy 国际版（本机登录态）`。

> 说明：插件首次加载时会启动两区常驻 shim 守护进程（本地回环端口），并把本机代理登记到 ZCode 实际使用的个人 provider 配置（默认为 `~/.zcode/v2/provider_config.json`，若改过数据目录则由 `dataBaseDir` 决定）。未登录的区域也会先登记兜底模型列表。若只想在浏览器登录而不依赖桌面端，可在状态面板或对话里使用 `workbuddy_oauth_start`。

### 安装后如何出现供应商（分两种情况）

**情况 A：ZCode 里已有任意可用模型**（已登录官方套餐，或手动配置过其他模型供应商）

- 安装 / 更新插件后**重启 ZCode**（或重新加载插件），打开任意任务/会话即可。
- ZCode 此时会启动会话级插件宿主，插件自动登记 **WorkBuddy 国内版 / 国际版** 供应商：已登录 WorkBuddy 的区域显示真实模型目录；未登录的区域先用静态兜底模型列表占位，登录 WorkBuddy 桌面端或完成 OAuth 后会自动刷新为真实模型与推理等级。
- 这种情况**不需要任何终端命令**。

**情况 B：全新 ZCode，一个可用模型都没有**（首页提示「当前没有可用模型。请开通编程套餐或配置自定义模型。」，插件面板「打开」也打不开）

- 这是 ZCode 宿主限制：第三方插件的 MCP 宿主是**会话级**的；没有任何可用模型时 ZCode 无法打开任务/会话，也就不会启动插件宿主，插件代码无法自行登记供应商（会形成死锁）。
- 在安装好插件（1.7.6+）后，**一次性**运行插件自带的引导脚本即可打破死锁；之后升级插件/日常使用都不再需要它：

```powershell
# 取最新安装的插件版本目录
$plugin = Get-ChildItem "$env:USERPROFILE\.zcode\cli\plugins\cache\*\workbuddy-zcode\*" -Directory |
  Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
# 无系统 Node 时使用 ZCode 自带的 node 回退（路径按实际 ZCode 安装位置调整；有系统 node 时也可直接 node "<版本目录>\scripts\register-provider.mjs"）
$env:ZCODE_NODE_FALLBACK_EXEC_PATH = 'D:\Program Files\ZCode\ZCode.exe'
& "$env:USERPROFILE\.zcode\cli\node-fallback\v1\node.cmd" (Join-Path $plugin.FullName 'scripts\register-provider.mjs')
```

- 脚本会启动两区常驻 shim 守护进程并把 WorkBuddy 供应商写入 ZCode 实际使用的 provider 配置（自动识别 `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` / `ZCODE_DATA_BASE_DIR` / `setting.json` 的 `dataBaseDir`；已登录区用实时模型目录，未登录区用静态兜底列表），完成后退出。**重新打开 ZCode** 即可在模型选择器看到 WorkBuddy 供应商并正常新建任务。
- 只要 ZCode 里有了模型（引导后的 WorkBuddy 模型也算），之后换电脑只要新电脑的 ZCode 已有任意可用模型就属于情况 A；全新零模型电脑才需要再做一次引导。

### 验证

在任意会话里执行 `/wb-status`，或直接调用 `workbuddy_status` 工具：应看到对应区域 `loggedIn: true`、shim 运行中、provider 已登记及模型数量。也可在插件目录执行命令行诊断：

```sh
npm run status
npm run doctor
node scripts/mcp-smoke.mjs
```

## 功能一览

| 功能 | 说明 | 详细文档 |
| --- | --- | --- |
| 双供应商并行 | `workbuddy-local`（国内版）/ `workbuddy-global`（国际版），各自独立守护进程与端口；未登录也先用兜底模型列表占位 | [功能特性](docs/README/02-功能特性.md) |
| 实时模型同步 | 定时/打开模型选择器时刷新上游目录并自动更新 provider 模型列表与模型规则；实时目录成功后会本地缓存，网络失败时保留上次结果 | [功能特性](docs/README/02-功能特性.md) |
| 模型规则 | 每个模型带推理档位（含「关闭思考」）、上下文窗口、最大输出、图片输入（按核验表判定） | [功能特性](docs/README/02-功能特性.md) |
| 状态面板 | 会话内 MCP App 五标签控制台：总览 / 账号 / 模型 / 设置 / 诊断 | [功能特性](docs/README/02-功能特性.md) |
| 账号池 | 多账号选择、顺序与成员过滤、积分安全线、失败冷却与自动换号、批量签到/测试、持久化探测结果；可选本地积分账本 | [账号池](docs/README/05-账号池.md) |
| 登录与凭据 | 浏览器 OAuth 登录、transfer 文件导出/导入/预览、移除账号、退出登录；桌面端/导入凭据只读不自动续期 | [功能特性](docs/README/02-功能特性.md) |
| 生成工具 | `workbuddy_draw_image` / `workbuddy_draw_video`，**默认关闭**、逐区授权，会真实扣费 | [工具一览](docs/README/17-工具一览.md) |
| 联网搜索 | `workbuddy_web_search` 使用 WorkBuddy 登录态检索，输出摘要与来源链接 | [联网搜索](docs/README/03-联网搜索.md) |
| 后台任务 | 到期前自动续期、自动签到（国内版）、自动兑换成长奖励/点亮活跃、定时刷新模型目录 | [功能特性](docs/README/02-功能特性.md) |
| CLI 路线 | `workbuddy_codebuddy_ask` 工具 + `/wb-codebuddy` 命令，调用本机 CodeBuddy CLI，默认关闭 | [CLI 路线](docs/README/10-CLI路线.md) |
| 配置体系 | 65 项设置：面板「设置」页、`workbuddy_settings` 工具、`settings.json`、manifest `userConfig` 表单与环境变量 | [设置说明](docs/README/06-设置说明.md) |
| 命令行诊断 | `npm run doctor` / `status` / `logout`，协议自检与配置校验脚本 | [命令行](docs/README/11-命令行.md) |

更多能力（模型可用性测试、测速、繁忙度、福利领取、设备身份、逐模型覆盖、CodeBuddy CLI 等）见[工具一览](docs/README/17-工具一览.md)与[功能特性](docs/README/02-功能特性.md)。

## 文档索引

各项能力的完整说明按章节放在 `docs/README/`，点击标题即可跳转：

**入门与安全**

- [风险提示](docs/README/01-风险提示.md) — 非官方接口风险与账号评估
- [安装](docs/README/07-安装.md) — 前置条件、插件市场安装步骤与首次验证
- [更新](docs/README/08-更新.md) — 市场刷新、版本确认与重启说明
- [平台支持](docs/README/09-平台支持.md) — Windows / macOS / Linux 差异与凭据位置
- [免责声明](docs/README/15-免责声明.md) — 账号风险与使用边界

**核心功能**

- [功能特性](docs/README/02-功能特性.md) — 全部能力的完整说明
- [工作原理](docs/README/04-工作原理.md) — 双区隔离、shim 守护进程、兼容代理与 provider 写入
- [账号池](docs/README/05-账号池.md) — 选号顺序、积分安全线、失败换号与批量动作
- [设置说明](docs/README/06-设置说明.md) — 65 项设置、userConfig 映射与优先级
- [工具一览](docs/README/17-工具一览.md) — 全部 MCP 工具的参数、用途与积分消耗
- [联网搜索](docs/README/03-联网搜索.md) — 搜索工具、综述模式与边界

**进阶与项目**

- [CLI 路线](docs/README/10-CLI路线.md) — CodeBuddy CLI 桥接的配置、权限与边界
- [命令行](docs/README/11-命令行.md) — 诊断命令与环境变量
- [开发](docs/README/12-开发.md) — 目录结构、引擎来源、测试与本地联调
- [隐私与脱敏](docs/README/13-隐私与脱敏.md) — 凭据处理、无遥测承诺与日志脱敏
- [已知限制](docs/README/14-已知限制.md) — ZCode 宿主能力限制与上游风险
- [致谢](docs/README/16-致谢.md) — 原项目与第三方开源项目

第三方依赖与溯源声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，许可证见下方。

## 平台支持

**Windows 桌面版 ZCode 是已验证的一等目标平台**：双区守护进程、provider 写入、凭据读取、MCP 工具与面板均已实测。`engine/` 移植自上游引擎，后者覆盖 Windows / macOS / Linux 的凭据位置与桌面端探测；本项目在 macOS / Linux 上未做真机验证。详见[平台支持](docs/README/09-平台支持.md)。

## 隐私

- 插件**不收集遥测**，不向作者或任何第三方上传数据。
- 凭据只从本机 WorkBuddy 桌面端登录态或你主动导入的 OAuth/transfer 文件读取；上游请求由本机进程发出。
- 桌面端扫描到的凭据与导入凭据标记为只读，过期时提示重新登录，不会拿它们的 refresh token 去轮换。
- 详细说明见[隐私与脱敏](docs/README/13-隐私与脱敏.md)。

## 免责声明

本项目**仅供个人学习与研究使用**，第三方接入存在账号或功能受限、**账号封禁**等风险；能够正常调用、正常扣费不代表获得官方授权。因使用本项目产生的后果由使用者自行承担，作者不对任何直接或间接损失负责。完整条款见[免责声明](docs/README/15-免责声明.md)。

## 许可证与致谢

[MIT](LICENSE) · Copyright (c) 2026 suqi-zzz

本项目的引擎逻辑来自 [dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy)（MIT，Copyright (c) 2026 LaoDing），并间接参考了 `dsh-workbuddy-connect`、`workbuddy2api` 等开源项目；完整列表与许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与[致谢](docs/README/16-致谢.md)。
