# CLI 路线（CodeBuddy CLI）

把任务交给本机已安装的 **CodeBuddy CLI**，在独立的代理回合里执行，适合需要本地编码代理能力的场景。

## 启用

1. 安装并登录 CodeBuddy CLI（本机可执行的 `codebuddy` 或在 `cliBridgeBinary` 指定完整路径）。
2. 在设置中开启 `cliBridgeEnabled`（默认 `false`），重启 ZCode。
3. 启用后注册工具 `workbuddy_codebuddy_ask` 与斜杠命令 `/wb-codebuddy <任务描述>`。

## 工具参数

`workbuddy_codebuddy_ask` 支持：

| 参数 | 说明 |
| --- | --- |
| `message` | 任务描述（必填） |
| `cwd` | 工作目录（限制在允许的目录范围内） |
| `model` | 覆盖默认模型 |
| `permission_mode` | 权限模式 |
| `effort` | 推理强度 |
| `max_turns` | 最大轮数 |
| `timeout_secs` | 超时（秒） |
| `session_id` / `new_session` | 会话续接或新建会话 |

## 主要设置

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `cliBridgeEnabled` | `false` | 是否注册 CLI 工具（重启生效） |
| `cliBridgeBinary` | 空 | CodeBuddy CLI 入口路径（空时自动查找） |
| `cliBridgeModel` | 空 | 默认模型 |
| `cliBridgePermissionMode` | `dontAsk` | `default` / `acceptEdits` / `bypassPermissions` / `plan` / `dontAsk` / `auto` |
| `cliBridgeEffort` | 空 | 推理强度 |
| `cliBridgeMaxTurns` | `10` | 最大轮数 |
| `cliBridgeTimeoutSecs` | `900` | 超时（秒） |
| `cliBridgeWorkingDir` | 空 | 默认工作目录 |
| `cliBridgeAppendSystemPrompt` | 空 | 追加系统提示 |
| `cliBridgeMaxReplyChars` | `60000` | 回复截断字符数 |
| `cliBridgeSessionContinuity` | `auto` | `auto` / `off` 会话续接 |
| `cliBridgeAllowUnattended` | `false` | 允许无人值守目录 |
| `cliBridgeMaxTurnsPerSessionHour` | `6` | 每工作目录每小时上限 |
| `cliBridgeMaxTurnsPerHour` | `20` | 全局每小时上限 |

## 边界

- CLI 路线会消耗相应账号额度（与 CodeBuddy CLI 的计费规则一致）。
- 输出经过脱敏与长度截断；不会把原始凭据写入日志。
- 未安装 CodeBuddy CLI 或路径错误时，工具会返回可读的安装/配置提示。
- 本路线复用上游 `src/cli-bridge` 转译的 `lib/cli-bridge/{runner,redact,credentials}.js`。
