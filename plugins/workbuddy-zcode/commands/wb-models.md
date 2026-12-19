---
description: 按区分列 WorkBuddy 国内版 / 国际版的模型清单（倍率、推理档、看图、繁忙度），并说明如何在 ZCode 里增减模型或关闭某一区
---

调用 `workbuddy_models` 两次：`region: "cn"` 与 `region: "global"`（国内版那次带 `busy: true`）。然后按下面格式汇报：

1. 两区各一行汇总：`【国内版】N 个模型，已启用 M 个` / `【国际版】…`；
2. 两张列表：`模型 id（名称）· 倍率 · 推理档位 · 可看图 · 繁忙度`，已关闭的标「已关闭」；
3. 末尾用一两句说明：想增减模型用 `workbuddy_set_models`（重启 ZCode 生效），想整区关闭用 `workbuddy_set_region`。

哪一区返回「未登录」，就只写该区未登录、让用户在 WorkBuddy 客户端登录该区；提示「登录已过期且只读」时，让用户在 WorkBuddy 桌面端重新登录后再试；不要编造模型列表。
