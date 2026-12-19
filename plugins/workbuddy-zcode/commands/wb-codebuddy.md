---
description: 用本机 CodeBuddy CLI（WorkBuddy 登录态）在独立代理回合里完成任务
argument-hint: "[任务描述]"
---

调用 `workbuddy_codebuddy_ask` 工具，把下面这段用户输入作为 `message` 交给本机 CodeBuddy CLI：

$ARGUMENTS

要求：

- 工具默认关闭：如果返回工具不存在或提示需要启用，告诉用户到插件设置 / `workbuddy_settings` 开启 `cliBridgeEnabled` 并重启 ZCode，并确认本机已安装 `@tencent-ai/codebuddy-code`；
- 这个工具会在独立代理进程里干活，不共享当前对话上下文，消耗 WorkBuddy 积分；调用前如用户未明确要求，先用一句话说明；
- 返回 JSON 中的 `text` 提炼给用户，`ok=false` 时把 `error` 要点如实转述。
