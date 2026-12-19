# 第三方开源声明（Third-Party Notices）

> 本文件记录 `workbuddy-zcode`（ZCode 版 WorkBuddy 接入插件）所依赖、移植或参考的开源项目及其许可证。
>
> 若发现遗漏或不准确之处，请指出以便更正。

## 一、本项目与上游的关系

`workbuddy-zcode` 把本机已登录的 WorkBuddy 接入 ZCode。它的 `engine/` 目录是
**dsh-connect-workbuddy**（DSH 版 WorkBuddy 接入插件）编译产物的移植版本——该项目的
业务逻辑（凭据读取与刷新、上游协议、回环 shim、生图/生视频/搜索工具、模型目录与核验表）
原样取自其引擎模块，本项目只负责把它装进 ZCode：补上宿主接入层、MCP 服务、provider
登记、双区并行、模型规则翻译与运维工具。

| 角色 | 项目 | 仓库 | 许可证 |
| --- | --- | --- | --- |
| 引擎来源 | `dsh-connect-workbuddy` | <https://github.com/dingminhua/dsh-connect-workbuddy> | **MIT**（Copyright (c) 2026 LaoDing） |

`engine/` 下 65 个模块与上游同名模块一一对应，各文件头部保留了原始的「参考 / 改动」
来源标注，指向下列进一步的上游来源：

另：`lib/cli-bridge/{runner,redact,credentials}.js` 由同一上游项目 `src/cli-bridge/` 的 TypeScript 源码转译而来（MIT，Copyright (c) 2026 LaoDing），用于 ZCode 版的 CodeBuddy CLI 路线。

### 与 WorkBuddy 接入直接相关

| 项目 | 仓库 | 参考内容 | 许可证 |
| --- | --- | --- | --- |
| `dsh-workbuddy-connect` | <https://github.com/corrinehu/dsh-workbuddy-connect> | WorkBuddy 接入的完整参照：凭据发现与刷新、上游协议、SSE 直通、loopback shim 加固、pi-ai provider 装配、状态 CLI | **MIT**（Copyright (c) 2026 Corrine Hu） |
| `workbuddy2api` | <https://github.com/Sliverkiss/workbuddy2api> | WorkBuddy 上游协议（`copilot.tencent.com` 的 wire behavior）的参照实现 | **MIT** |
| `workbuddy2api`（DSML 解析器） | <https://github.com/hawklithm/workbuddy2api> | **代码移植**：`src/codebuddy_proxy/dsml_parser.py` 的标签状态机、忽略区域判定、缺包裹修复、参数递归解析与流式缓冲，移植为 `engine/dsml-recovery.js` | **MIT**（Copyright (c) 2026 Mayer） |

### 与 DSH 插件结构 / 外观相关

| 项目 | 仓库 | 参考内容 | 许可证 |
| --- | --- | --- | --- |
| `dsh-connect-trae` | <https://github.com/dingminhua/dsh-connect-trae> | 插件卡片外观、模型管理与账号选择交互、路由与发布工程 | **MIT**（Copyright (c) 2026 LaoDing） |
| `dsh-subagent-default-model` | <https://github.com/dingminhua/dsh-subagent-default-model> | `dsm-*` 卡片 CSS、`row.*` 文案键约定、品牌图标 | **MIT**（Copyright (c) 2026 LaoDing） |
| `dsh-codex-connect` | <https://github.com/franksong2702/dsh-codex-connect> | DSH 插件结构与 pi-ai provider 注册的参照（经 `dsh-workbuddy-connect` 转引） | **Apache-2.0** |

### 与「失败后自动续跑」相关

| 项目 | 仓库 | 参考内容 | 许可证 |
| --- | --- | --- | --- |
| `dsh-client-auto-continue` | <https://github.com/HsiangNianian/dsh-auto-continue> | 「连续失败上限」语义（发出时自增、达到上限停止、成功清零、跳过子代理、`agent.followup` 投递） | **MIT** |
| `dsh-purge` | <https://github.com/YuJunZhiXue/dsh-purge> | `NO_CONTINUE_CODES`、`inboxBusy`、`source.kind` 区分真人介入与插件消息 | **MIT** |

> 以上两项为思路参照，相关代码未随本插件移植（原版 `channel-continue.ts` 依赖 DSH 会话服务，
> ZCode 侧没有对应能力）。

## 二、Apache-2.0 特别说明

`dsh-codex-connect` 采用 **Apache License 2.0**，其义务重于 MIT。本项目对它的参考是
**间接的**：经由 `dsh-workbuddy-connect` 转引其 DSH 插件结构与 provider 注册思路，未修改
其源码，相关模块为独立实现。本项目不主张该项目的任何专利许可或商标权利。

## 三、本项目的使用方式

- **移植**：`engine/` 目录的 65 个模块来自 `dsh-connect-workbuddy` 的编译产物（MIT），
  各文件头部保留了原始的参考项目与改动说明；按 MIT 条款，其版权与许可声明在此保留。
- **`engine/dsml-recovery.js`** 是 `hawklithm/workbuddy2api`（MIT，Copyright (c) 2026 Mayer）
  的 `dsml_parser.py` 的移植，按 MIT 条款保留其版权与许可声明。
- **独立实现**：`lib/` 下的 ZCode 宿主接入层（`index.mjs`、`workbuddy.mjs`、`shim-daemon.mjs`、
  `compat-proxy.mjs`、`provider-sync.mjs`、`model-rules.mjs`、`account-tools.mjs`、
  `panel.mjs`、`mcp-server.mjs`）与 `scripts/`、`commands/`、`skills/` 为本项目原创。
- **版本对应**：`engine/` 对应 `dsh-connect-workbuddy` v5.40.1 的引擎模块，并已补齐
  v5.40.1 的 `mirrorReasoningContentField`（历史思考镜像）与 body-report 去重两处修复。
- **免责**：本项目与腾讯、WorkBuddy、DeepSeek 均无关联，未获其授权或认可。使用第三方
  接口存在账号或功能受限、账号封禁等风险，由使用者自行承担。

## 四、随包分发

本文件与 `LICENSE` 位于插件根目录，随插件一同分发。
