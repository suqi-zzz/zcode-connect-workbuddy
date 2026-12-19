---
description: 汇报 WorkBuddy 在 ZCode 里的接入状态（国内版 / 国际版两区的登录态、shim 端口、provider、模型目录）
---

调用 `workbuddy_status` 工具，然后把结果整理成一段中文汇报，国内版（`regions.cn`）与国际版（`regions.global`）分开写：

1. 每区：是否登录（区分「已登录 / 登录已过期（只读，需在桌面端重新登录）/ 未登录」）、登录域名；
2. 每区：shim 守护进程是否在跑、对外端口与 pid；
3. 每区：provider 是否已登记、baseUrl、登记了多少模型；
4. 挂上了哪些工具。

哪一项不健康，就给出对应的排查动作（例如某区 shim 未运行 → 重新打开一次会话让它拉起；某区未登录 → 让用户在 WorkBuddy 客户端登录该区）。不要臆测未返回的字段。
