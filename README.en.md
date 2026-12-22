# workbuddy-zcode

<p align="center"><b>Bring your locally signed-in WorkBuddy accounts (China &amp; Global editions) into ZCode: dual model providers, reasoning/image model rules, image &amp; video generation, web search, account-pool operations and a status panel.</b></p>

> **Adaptation notice**
>
> This project is adapted from **[dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy)** by **[dingminhua](https://github.com/dingminhua) / LaoDing** (MIT License).
> The upstream project targets DeepSeek Harness (DSH). This project reuses its engine modules (see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the preserved copyright notices) and adds a ZCode plugin host layer, MCP server, provider registration, model rules, status panel and operational tools.
>
> Upstream repository: <https://github.com/dingminhua/dsh-connect-workbuddy> · Upstream author: **dingminhua (LaoDing)** · Upstream license: MIT

<p align="center">
  <a href="https://github.com/suqi-zzz/zcode-connect-workbuddy/releases"><img src="https://img.shields.io/github/v/release/suqi-zzz/zcode-connect-workbuddy?style=flat-square&label=release&color=2f81f7" alt="GitHub release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/suqi-zzz/zcode-connect-workbuddy?style=flat-square" alt="MIT license"></a>
  <a href="README.md">中文</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="https://github.com/suqi-zzz/zcode-connect-workbuddy/issues">Issues</a>
</p>

## Overview

A ZCode plugin that connects your locally signed-in WorkBuddy accounts to ZCode's model picker and adds generation, search and account-management tools.

The China edition and the Global edition are registered as two independent providers (`workbuddy-local` / `workbuddy-global`). Only signed-in regions are registered; both can be used side by side. The plugin uses only your own local sign-in state (or a browser OAuth login you start yourself), never shares credentials, and never bypasses billing — every request consumes **your own account's** credits.

## Risk notice

> **WorkBuddy only provides an official desktop client. This plugin relies on its client-side protocol (not an official public API). If upstream tightens restrictions, the plugin may stop working, and there is a risk of rate limiting or account suspension. Read the disclaimer in [docs/README/15-免责声明.md](docs/README/15-免责声明.md) and evaluate the risk yourself; using the official WorkBuddy client is always the safest choice.**

This project is not affiliated with or endorsed by Tencent, WorkBuddy, DeepSeek or Z.ai.

## Quick start

Prerequisites: WorkBuddy desktop app installed and signed in (at least one region), and ZCode desktop with plugin support (MCP, `ui.surfaces`, `userConfig`).

1. Open ZCode **Plugin Marketplace → Add → Add Plugin Marketplace**.
2. Paste `suqi-zzz/zcode-connect-workbuddy` (or `https://github.com/suqi-zzz/zcode-connect-workbuddy`).
3. Open **Personal**, find **WorkBuddy 接入**, click **Install**.
4. **Restart ZCode** (or reload the plugin) so the provider config and model rules are written.
5. Start a new task — the model picker now lists `WorkBuddy 国内版（本机登录态）` / `WorkBuddy 国际版（本机登录态）`.

### Two installation scenarios

**Case A — ZCode already has any usable model** (official plan signed in, or another custom provider configured):

- After installing/updating the plugin, **restart ZCode** (or reload the plugin) and open any task/session. The plugin host starts with the session and automatically registers the WorkBuddy CN / Global providers (signed-in regions show the live catalog; unsigned regions use a static fallback catalog until you sign in or finish OAuth). No terminal command is needed.

**Case B — brand-new ZCode with zero usable models** (the home screen shows "no available models" and the plugin panel cannot open):

- ZCode starts third-party plugin MCP hosts per session. With no model, no session/task can be opened, so the plugin host never runs and cannot register the provider on its own. This is a ZCode host limitation.
- Run the bundled one-shot bootstrap script once after installing plugin **1.7.6+** (it starts both shim daemons and writes the WorkBuddy providers into the provider config path ZCode actually uses — detecting `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` / `ZCODE_DATA_BASE_DIR` / `setting.json` `dataBaseDir` — then exits):

```powershell
$plugin = Get-ChildItem "$env:USERPROFILE\.zcode\cli\plugins\cache\*\workbuddy-zcode\*" -Directory |
  Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
# Only needed when no system Node is installed (use ZCode's bundled Electron-node fallback; adjust the ZCode path)
$env:ZCODE_NODE_FALLBACK_EXEC_PATH = 'D:\Program Files\ZCode\ZCode.exe'
& "$env:USERPROFILE\.zcode\cli\node-fallback\v1\node.cmd" (Join-Path $plugin.FullName 'scripts\register-provider.mjs')
```

Reopen ZCode afterwards — the WorkBuddy providers and models will appear in the model picker. This bootstrap is only needed once for a zero-model ZCode; subsequent plugin updates and normal usage do not require it.

Verify with the `/wb-status` command or the `workbuddy_status` tool (each region should show `loggedIn: true`, a running shim, a registered provider and its model count). You can also run from the plugin directory:

```sh
npm run status
npm run doctor
node scripts/mcp-smoke.mjs
```

## Feature summary

| Feature | Description |
| --- | --- |
| Dual providers | `workbuddy-local` / `workbuddy-global`, each with its own shim daemon and ports; unsigned regions are pre-registered with a static fallback catalog |
| Model rules | Reasoning levels (incl. "off"), context window, max output and image input per model |
| Status panel | In-session MCP App console with five tabs: Overview / Accounts / Models / Settings / Diagnostics |
| Account pool | Multi-account selection, member filter & order, credit floor, cooldown/failover, batch check-in/test, persisted probes |
| Login & credentials | Browser OAuth, credential export/import/preview, remove account, logout; desktop/imported credentials are read-only and never auto-renewed |
| Generation tools | `workbuddy_draw_image` / `workbuddy_draw_video`, **disabled by default**, authorized per region, bill real credits |
| Web search | `workbuddy_web_search` returns a summary and source links using your WorkBuddy login |
| Background tasks | Pre-expiry credential refresh, auto daily check-in (CN), auto growth redeem/activity, scheduled catalog refresh |
| CLI bridge | `workbuddy_codebuddy_ask` tool + `/wb-codebuddy` command (disabled by default; requires local CodeBuddy CLI) |
| Settings | 65 settings via panel, `workbuddy_settings` tool, `settings.json`, manifest `userConfig` and env vars |
| Diagnostics | `npm run doctor` / `status` / `logout`, MCP smoke test and config validation scripts |

## Documentation

The full documentation is in Chinese under `docs/README/`:

- [风险提示](docs/README/01-风险提示.md) · [功能特性](docs/README/02-功能特性.md) · [联网搜索](docs/README/03-联网搜索.md)
- [工作原理](docs/README/04-工作原理.md) · [账号池](docs/README/05-账号池.md) · [设置说明](docs/README/06-设置说明.md)
- [安装](docs/README/07-安装.md) · [更新](docs/README/08-更新.md) · [平台支持](docs/README/09-平台支持.md)
- [CLI 路线](docs/README/10-CLI路线.md) · [命令行](docs/README/11-命令行.md) · [开发](docs/README/12-开发.md)
- [隐私与脱敏](docs/README/13-隐私与脱敏.md) · [已知限制](docs/README/14-已知限制.md) · [免责声明](docs/README/15-免责声明.md)
- [致谢](docs/README/16-致谢.md) · [工具一览](docs/README/17-工具一览.md)

## Platform support

**Windows desktop ZCode is the verified primary target.** The upstream engine supports Windows, macOS and Linux credential discovery; macOS/Linux are not verified by this project.

## Privacy

No telemetry is collected. Credentials are read only from your local WorkBuddy desktop sign-in or files you explicitly import, and requests are sent directly from a local process. Desktop-scanned and imported credentials are read-only and are never used to rotate refresh tokens.

## License & acknowledgements

[MIT](LICENSE) · Copyright (c) 2026 suqi-zzz

Engine modules are derived from [dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy) (MIT, Copyright (c) 2026 LaoDing). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [致谢](docs/README/16-致谢.md) for the full list.
