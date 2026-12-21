/**
 * 面板：ZCode 侧「WorkBuddy 状态」的 MCP App 页面（多标签控制台）。
 *
 * ZCode 的 `ui.surfaces` 只能以会话内 MCP App 形式加载，所以四个标签页
 * （总览 / 账号 / 模型 / 设置 / 诊断）全部做在这一个 HTML 里：
 *   1. 服务端把状态与设置快照直接渲染进 HTML —— 宿主桥没连上也能看；
 *   2. 页面走 MCP App 的 `ui/initialize` 握手，通过 `tools/call` 调用插件
 *      自己的工具执行操作（账号切换、批量签到/测试、模型开关、设置保存、诊断）。
 */

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ESCAPES[ch])
}

/** 嵌进 <script> 的 JSON：`</script>` 与 U+2028/2029 都要处理，否则标签被截断。 */
function embed(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function badge(text, tone, field) {
  return `<span class="badge ${tone}"${field ? ` data-badge="${esc(field)}"` : ''}>${esc(text)}</span>`
}

function row(label, value, mono, field) {
  return `<div class="row"><span class="k">${esc(label)}</span>`
    + `<span class="v${mono ? ' mono' : ''}"${field ? ` data-field="${esc(field)}"` : ''}>${esc(value)}</span></div>`
}

const REGION_LABELS = { cn: { label: '国内版', providerId: 'workbuddy-local' }, global: { label: '国际版', providerId: 'workbuddy-global' } }

/** 一个区（国内版 / 国际版）一张卡：登录态、provider、守护进程、模型目录。 */
function regionCard(region, state) {
  const spec = REGION_LABELS[region] ?? { label: region, providerId: region }
  const loggedIn = state?.loggedIn === true
  const expired = state?.credentialExpired === true
  const shim = state?.shim ?? { running: false }
  const provider = state?.provider ?? { registered: false }
  const models = Array.isArray(state?.models) ? state.models : []
  const accounts = Array.isArray(state?.accounts) ? state.accounts : []

  const health = loggedIn
    ? badge('已登录', 'ok', 'health')
    : expired ? badge('登录已过期（只读）', 'warn', 'health') : badge('未登录', 'warn', 'health')
  const shimBadge = shim.running ? badge(`shim :${shim.port}`, 'ok', 'shim') : badge('shim 未运行', 'warn', 'shim')
  const providerBadge = provider.registered ? badge('provider 已登记', 'ok', 'provider') : badge('provider 未登记', 'warn', 'provider')

  const modelChips = models.length > 0
    ? models.map(id => `<span class="chip">${esc(id)}</span>`).join('')
    : '<span class="muted">目录为空</span>'

  return `<section class="card region" data-region="${esc(region)}">
    <h2>${esc(spec.label)} <span class="muted mono">${esc(spec.providerId)}</span></h2>
    <div class="badges">${health}${shimBadge}${providerBadge}</div>
    <div class="cols">
      <div>
        ${row('域名', state?.domain ?? '—', true, 'domain')}
        ${row('对外端口', shim.port ?? '—', true, 'port')}
        ${row('引擎端口', shim.upstreamPort ?? '—', true, 'upstreamPort')}
        ${row('pid', shim.pid ?? '—', true, 'pid')}
      </div>
      <div>
        ${row('baseUrl', provider.baseUrl ?? '—', true, 'baseUrl')}
        ${row('已登记模型', provider.registered ? String(provider.modelCount ?? 0) : '—', false, 'modelCount')}
        ${row('登录', loggedIn ? '是' : expired ? '已过期（只读，不能自动续期）' : '否', false, 'login')}
        ${row('本机账号', String(accounts.length), false, 'accountCount')}
        ${row('最近消耗', state?.lastTurn && typeof state.lastTurn.credit === 'number' ? `${state.lastTurn.credit} 积分` : '—', false, 'lastTurn')}
      </div>
    </div>
    <h3>模型目录（<span data-field="modelTotal">${models.length}</span>）</h3>
    <div class="chips" data-models="${esc(region)}">${modelChips}</div>
  </section>`
}

function settingField(key, meta, value) {
  const title = meta?.title ?? key
  const desc = meta?.description ?? ''
  const restart = meta?.restartOnly === true ? ' <span class="tag">重启生效</span>' : ''
  if (meta?.type === 'boolean') {
    return `<label class="setrow chk"><input type="checkbox" data-setting="${esc(key)}"${value === true ? ' checked' : ''}>`
      + `<span><b>${esc(title)}</b>${restart}<br><span class="muted small">${esc(desc)}</span></span></label>`
  }
  if (meta?.type === 'number') {
    return `<label class="setrow"><span><b>${esc(title)}</b>${restart}<br><span class="muted small">${esc(desc)}</span></span>`
      + `<input type="number" data-setting="${esc(key)}" value="${esc(value ?? 0)}" min="0"></label>`
  }
  if (meta?.type === 'json') {
    const text = JSON.stringify(value ?? {}, null, 2)
    return `<label class="setrow" style="display:block"><span><b>${esc(title)}</b>${restart}<br><span class="muted small">${esc(desc)}</span></span>`
      + `<textarea data-setting="${esc(key)}" rows="4" style="width:100%;margin-top:4px;font:11px ui-monospace,Consolas,monospace;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:6px">${esc(text)}</textarea></label>`
  }
  if (Array.isArray(meta?.choices)) {
    const opts = meta.choices.map(choice => `<option value="${esc(choice)}"${choice === value ? ' selected' : ''}>${esc(choice)}</option>`).join('')
    return `<label class="setrow"><span><b>${esc(title)}</b>${restart}<br><span class="muted small">${esc(desc)}</span></span>`
      + `<select data-setting="${esc(key)}">${opts}</select></label>`
  }
  return `<label class="setrow"><span><b>${esc(title)}</b>${restart}<br><span class="muted small">${esc(desc)}</span></span>`
    + `<input type="text" data-setting="${esc(key)}" value="${esc(value ?? '')}"></label>`
}

function settingsFormHtml(settings) {
  const values = settings?.values ?? {}
  const meta = settings?.meta ?? {}
  return Object.keys(meta).map(key => settingField(key, meta[key], values[key])).join('\n')
}

export function renderPanelHtml(state) {
  const regions = state?.regions && typeof state.regions === 'object' ? state.regions : {}
  const order = ['cn', 'global'].filter(r => regions[r]).concat(Object.keys(regions).filter(r => !['cn', 'global'].includes(r)))
  const tools = Array.isArray(state?.tools) ? state.tools : []
  const toolChips = tools.length > 0 ? tools.map(name => `<span class="chip">${esc(name)}</span>`).join('') : '<span class="muted">无</span>'
  const settings = state?.settings ?? { values: {}, meta: {}, sources: {}, selectedAccount: {} }
  const anyLoggedIn = order.some(r => regions[r]?.loggedIn === true)
  const anyExpired = order.some(r => regions[r]?.credentialExpired === true)

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>WorkBuddy 接入状态</title>
<style>
  :root {
    --bg: #ffffff; --fg: #1a1a1a; --muted: #6b7280; --line: #e5e7eb;
    --card: #f9fafb; --accent: #2563eb; --ok: #166534; --okbg: #dcfce7;
    --warn: #92400e; --warnbg: #fef3c7; --err: #991b1b; --errbg: #fee2e2;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #111827; --fg: #f3f4f6; --muted: #9ca3af; --line: #374151;
      --card: #1f2937; --accent: #60a5fa; --ok: #86efac; --okbg: #14532d;
      --warn: #fcd34d; --warnbg: #78350f; --err: #fca5a5; --errbg: #7f1d1d;
    }
  }
  * { box-sizing: border-box; }
  body { font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; margin: 0; padding: 12px; background: var(--bg); color: var(--fg); }
  h1 { font-size: 15px; margin: 0; }
  h2 { font-size: 13px; margin: 0 0 8px; }
  h3 { font-size: 12px; margin: 10px 0 6px; color: var(--muted); font-weight: 600; }
  header { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
  .muted { color: var(--muted); }
  .small { font-size: 11px; }
  .mono { font-family: ui-monospace, Consolas, monospace; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; margin-bottom: 8px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 8px; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .row { display: flex; justify-content: space-between; gap: 8px; padding: 2px 0; font-size: 12px; }
  .row .k { color: var(--muted); flex-shrink: 0; }
  .row .v { text-align: right; word-break: break-all; }
  .badges { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
  .badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; border: 1px solid transparent; }
  .badge.ok { color: var(--ok); background: var(--okbg); border-color: color-mix(in srgb, var(--ok) 30%, transparent); }
  .badge.warn { color: var(--warn); background: var(--warnbg); border-color: color-mix(in srgb, var(--warn) 30%, transparent); }
  .badge.err { color: var(--err); background: var(--errbg); border-color: color-mix(in srgb, var(--err) 30%, transparent); }
  .tag { font-size: 10px; color: var(--muted); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; }
  .chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .chip { font-family: ui-monospace, Consolas, monospace; font-size: 11px; padding: 2px 7px; border-radius: 6px; border: 1px solid var(--line); background: var(--bg); }
  .tabs { display: flex; gap: 4px; margin-bottom: 10px; flex-wrap: wrap; }
  .tab-btn { font: inherit; font-size: 12px; padding: 5px 12px; border-radius: 8px; cursor: pointer; border: 1px solid var(--line); background: var(--bg); color: var(--fg); }
  .tab-btn.active { border-color: var(--accent); color: var(--accent); font-weight: 600; }
  .panel { display: none; }
  .panel.active { display: block; }
  button.action { font: inherit; font-size: 12px; padding: 4px 10px; border-radius: 7px; cursor: pointer; border: 1px solid var(--line); background: var(--bg); color: var(--fg); margin: 0 6px 6px 0; }
  button.action:hover { border-color: var(--accent); color: var(--accent); }
  button.action:disabled { opacity: .5; cursor: default; }
  .acct-row { display: flex; align-items: center; gap: 8px; padding: 6px 0; border-top: 1px solid var(--line); flex-wrap: wrap; font-size: 12px; }
  .acct-row:first-child { border-top: 0; }
  .acct-name { font-weight: 600; }
  .out { white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, Consolas, monospace; font-size: 11px; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 8px; margin-top: 6px; max-height: 260px; overflow: auto; }
  .out:empty { display: none; }
  .setrow { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 0; border-top: 1px solid var(--line); font-size: 12px; }
  .setrow:first-child { border-top: 0; }
  .setrow.chk { justify-content: flex-start; }
  .setrow input[type="text"], .setrow input[type="number"], .setrow select { font: inherit; font-size: 12px; background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: 6px; padding: 3px 6px; min-width: 140px; }
  .setrow input[type="text"] { min-width: 220px; }
  footer { display: flex; align-items: center; gap: 10px; margin-top: 14px; flex-wrap: wrap; }
  button { font: inherit; font-size: 12px; padding: 5px 12px; border-radius: 8px; cursor: pointer; border: 1px solid var(--line); background: var(--bg); color: var(--fg); }
  button:hover { border-color: var(--accent); color: var(--accent); }
  #conn { font-size: 11px; color: var(--muted); }
  #updated { font-size: 11px; color: var(--muted); margin-left: auto; }
</style>
</head>
<body>
<header>
  <h1>WorkBuddy 接入状态</h1>
  ${anyLoggedIn ? badge('至少一区已登录', 'ok', 'summary') : anyExpired ? badge('登录已过期（只读）', 'warn', 'summary') : badge('两区均未登录', 'warn', 'summary')}
  <span class="muted mono">v${esc(state?.version ?? '—')}</span>
</header>

<nav class="tabs">
  <button class="tab-btn active" type="button" data-tab="overview">总览</button>
  <button class="tab-btn" type="button" data-tab="accounts">账号</button>
  <button class="tab-btn" type="button" data-tab="models">模型</button>
  <button class="tab-btn" type="button" data-tab="settings">设置</button>
  <button class="tab-btn" type="button" data-tab="diagnostics">诊断</button>
</nav>

<section class="panel active" data-panel="overview">
  <div class="grid" id="regions">
${order.map(region => regionCard(region, regions[region])).join('\n')}
  </div>
  <section class="card" style="margin-top:8px">
    <h2>挂上的工具</h2>
    <div class="chips" id="tools-block">${toolChips}</div>
  </section>
  <section class="card">
    <h2>路径</h2>
    ${row('provider 配置', '~/.zcode/v2/provider_config.json', true)}
    ${row('状态目录', state?.stateFile ?? '—', true)}
    ${row('设置文件', settings?.path ?? '—', true)}
    ${row('日志', state?.logFile ?? '—', true)}
  </section>
</section>

<section class="panel" data-panel="accounts">
  ${order.map(region => `<section class="card" data-accounts-card="${esc(region)}">
    <h2>${esc((REGION_LABELS[region] ?? { label: region }).label)} 账号</h2>
    <div class="muted small" data-selected-account="${esc(region)}">当前选择：自动</div>
    <div style="margin-top:6px">
      <button class="action" type="button" data-acct-action="refresh" data-region="${esc(region)}">刷新账号与积分</button>
      <button class="action" type="button" data-acct-action="reset" data-region="${esc(region)}">恢复自动选择</button>
      <button class="action" type="button" data-acct-action="checkin" data-region="${esc(region)}">单账号签到</button>
      <button class="action" type="button" data-acct-action="batch-checkin" data-region="${esc(region)}">批量签到</button>
      <button class="action" type="button" data-acct-action="batch-test" data-region="${esc(region)}">批量测试</button>
      <button class="action" type="button" data-acct-action="credits" data-region="${esc(region)}">查看积分</button>
      <button class="action" type="button" data-acct-action="growth-redeem" data-region="${esc(region)}">成长兑换</button>
      <button class="action" type="button" data-acct-action="growth-activity" data-region="${esc(region)}">点亮活跃</button>
      <button class="action" type="button" data-acct-action="oauth-start" data-region="${esc(region)}">网页登录</button>
      <button class="action" type="button" data-acct-action="oauth-poll" data-region="${esc(region)}">轮询登录结果</button>
      <button class="action" type="button" data-acct-action="export" data-region="${esc(region)}">导出凭据</button>
      <button class="action" type="button" data-acct-action="logout" data-region="${esc(region)}">退出登录</button>
    </div>
    <div data-accounts-list="${esc(region)}"><span class="muted small">加载中…</span></div>
    <textarea data-import-input="${esc(region)}" rows="2" style="width:100%;margin-top:6px;font:11px ui-monospace,Consolas,monospace;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:8px;padding:6px" placeholder="导入凭据：transfer 文件路径或 JSON 文本"></textarea>
    <div style="margin-top:6px">
      <button class="action" type="button" data-acct-action="import-preview" data-region="${esc(region)}">预览导入</button>
      <button class="action" type="button" data-acct-action="import" data-region="${esc(region)}">执行导入（只读）</button>
    </div>
    <pre class="out" data-accounts-out="${esc(region)}"></pre>
  </section>`).join('\n')}
</section>

<section class="panel" data-panel="models">
  ${order.map(region => `<section class="card" data-models-card="${esc(region)}">
    <h2>${esc((REGION_LABELS[region] ?? { label: region }).label)} 模型</h2>
    <div class="muted small">当前目录 ${esc((regions[region]?.models ?? []).length)} 个模型；修改后写入 provider_config.json，重启 ZCode 生效。</div>
    <div style="margin-top:6px">
      <button class="action" type="button" data-model-action="enable" data-region="${esc(region)}">开启供应商</button>
      <button class="action" type="button" data-model-action="disable" data-region="${esc(region)}">关闭供应商</button>
      <button class="action" type="button" data-model-action="all" data-region="${esc(region)}">启用全部模型</button>
      <button class="action" type="button" data-model-action="details" data-region="${esc(region)}">查看模型详情</button>
    </div>
    <textarea data-models-input="${esc(region)}" rows="2" style="width:100%;font:11px ui-monospace,Consolas,monospace;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:8px;padding:6px" placeholder="只启用以下模型（逗号或换行分隔）；保存后重启生效">${esc((regions[region]?.models ?? []).join(', '))}</textarea>
    <div style="margin-top:6px">
      <button class="action" type="button" data-model-action="subset" data-region="${esc(region)}">仅启用输入框中的模型</button>
    </div>
    <pre class="out" data-models-out="${esc(region)}"></pre>
  </section>`).join('\n')}
</section>

<section class="panel" data-panel="settings">
  <section class="card">
    <h2>插件设置</h2>
    <div class="muted small">设置保存在 <span class="mono">${esc(settings?.path ?? 'settings.json')}</span>；这里修改立即写入。也可在 ZCode 插件配置（userConfig）里设置默认值（这里显式值优先）。</div>
    <div id="settings-form" style="margin-top:6px">${settingsFormHtml(settings)}</div>
    <div style="margin-top:8px">
      <button class="action" type="button" id="settings-save">保存设置</button>
      <button class="action" type="button" id="settings-reload">重新读取</button>
    </div>
    <pre class="out" id="settings-out"></pre>
  </section>
</section>

<section class="panel" data-panel="diagnostics">
  <section class="card">
    <h2>诊断</h2>
    <div>
      <button class="action" type="button" id="diag-run">运行 doctor 诊断 + 日志</button>
      <button class="action" type="button" id="diag-status">查看状态 JSON</button>
    </div>
    <pre class="out" id="diag-out" style="max-height:420px"></pre>
  </section>
</section>

<footer>
  <button id="refresh" type="button">刷新</button>
  <span id="conn">宿主桥：未连接（当前为快照）</span>
  <span id="updated">快照时间 ${esc(state?.generatedAt ?? '—')}</span>
</footer>

<script>
(() => {
  const SNAPSHOT = ${embed(state ?? {})};
  let STATE = SNAPSHOT;
  const pending = new Map();
  let seq = 0;
  let connected = false;
  const connEl = document.getElementById('conn');

  function call(method, params, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error(method + ' timeout'));
      }, timeoutMs || 4000);
      pending.set(id, { resolve, reject, timer });
      parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
    });
  }

  function notify(method, params) {
    parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data !== 'object' || data.jsonrpc !== '2.0') return;
    if (data.id === undefined) return;
    const slot = pending.get(data.id);
    if (!slot) return;
    pending.delete(data.id);
    clearTimeout(slot.timer);
    if (data.error) slot.reject(new Error(data.error.message || 'host error'));
    else slot.resolve(data.result);
  });

  async function connect() {
    try {
      await call('ui/initialize', {
        appInfo: { name: 'workbuddy-status', version: '1.7.0' },
        appCapabilities: {},
        protocolVersion: '2025-06-18',
      }, 3000);
      notify('ui/notifications/initialized', {});
      connected = true;
      connEl.textContent = '宿主桥：已连接';
    } catch (error) {
      connected = false;
      connEl.textContent = '宿主桥：未连接（当前为快照）';
    }
  }

  async function callTool(name, args, timeoutMs) {
    if (!connected) await connect();
    if (!connected) throw new Error('宿主桥未连接，无法执行操作');
    const result = await call('tools/call', { name, arguments: args || {} }, timeoutMs || 30000);
    const text = result && result.content && Array.isArray(result.content)
      ? (result.content.find(p => p && p.type === 'text') || {}).text || ''
      : '';
    if (result && result.isError) throw new Error(text || (name + ' 失败'));
    return text;
  }

  function switchTab(name) {
    document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === name));
    document.querySelectorAll('.panel').forEach(panel => panel.classList.toggle('active', panel.dataset.panel === name));
  }
  document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));

  function ownerLabel(owner) {
    if (owner === 'desktop') return '桌面端（只读）';
    if (owner === 'plugin') return '插件';
    if (owner === 'import') return '导入（只读）';
    return '未知';
  }

  function fmtTime(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return '—';
    try { return new Date(ms).toLocaleString(); } catch (e) { return String(ms); }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function renderAccounts() {
    const regions = STATE.regions || {};
    Object.keys(regions).forEach(region => {
      const info = regions[region] || {};
      const box = document.querySelector('[data-accounts-list="' + region + '"]');
      const sel = document.querySelector('[data-selected-account="' + region + '"]');
      if (sel) {
        const saved = (STATE.settings && STATE.settings.selectedAccount && STATE.settings.selectedAccount[region]) || '';
        sel.textContent = saved ? ('当前选择：' + saved) : '当前选择：自动';
      }
      if (!box) return;
      box.innerHTML = '';
      const accounts = Array.isArray(info.accounts) ? info.accounts : [];
      if (accounts.length === 0) {
        box.appendChild(el('span', 'muted small', '没有本机账号'));
        return;
      }
      accounts.forEach(account => {
        const row = el('div', 'acct-row');
        row.appendChild(el('span', 'acct-name', account.name || '未命名账号'));
        row.appendChild(el('span', 'mono muted small', String(account.id || '').slice(0, 12) + '…'));
        row.appendChild(el('span', 'badge ' + (account.owner === 'desktop' || account.owner === 'import' ? 'warn' : 'ok'), ownerLabel(account.owner)));
        if (account.enterprise) row.appendChild(el('span', 'tag', '企业版'));
        if (account.expiredReadOnly) row.appendChild(el('span', 'badge err', '登录已过期只读'));
        if (typeof account.expiresAtMs === 'number') row.appendChild(el('span', 'muted small', '到期 ' + fmtTime(account.expiresAtMs)));
        if (typeof account.credits === 'number') row.appendChild(el('span', 'small', '积分 ' + Math.round(account.credits)));
        if (account.selected) row.appendChild(el('span', 'badge ok', '当前'));
        if (!account.selected) {
          const btn = el('button', 'action', '设为当前');
          btn.type = 'button';
          btn.addEventListener('click', async () => {
            const out = document.querySelector('[data-accounts-out="' + region + '"]');
            try {
              out.textContent = await callTool('workbuddy_set_account', { region: region, accountId: account.id }, 20000);
              await refreshAll();
            } catch (e) { out.textContent = '失败：' + e.message; }
          });
          row.appendChild(btn);
        }
        const removeBtn = el('button', 'action', '移除');
        removeBtn.type = 'button';
        removeBtn.addEventListener('click', async () => {
          const out = document.querySelector('[data-accounts-out="' + region + '"]');
          if (!confirm('从插件 vault 移除账号 ' + (account.name || account.id) + '？（桌面端登录不受影响）')) return;
          try {
            out.textContent = await callTool('workbuddy_remove_account', { region: region, accountId: account.id, confirm: true }, 20000);
            await refreshAll();
          } catch (e) { out.textContent = '失败：' + e.message; }
        });
        row.appendChild(removeBtn);
        box.appendChild(row);
      });
    });
  }

  function applyModels(region, list) {
    const box = document.querySelector('[data-models="' + region + '"]');
    if (!box) return;
    box.innerHTML = '';
    if (!Array.isArray(list) || list.length === 0) {
      box.innerHTML = '<span class="muted">目录为空</span>';
      return;
    }
    for (const id of list) box.appendChild(el('span', 'chip', id));
  }

  function setField(root, field, value) {
    const node = root.querySelector('[data-field="' + field + '"]');
    if (node) node.textContent = value === undefined || value === null || value === '' ? '—' : String(value);
  }

  function setBadge(root, field, text, tone) {
    const node = root.querySelector('[data-badge="' + field + '"]');
    if (!node) return;
    node.textContent = text;
    node.className = 'badge ' + tone;
  }

  function applyRegion(region, info) {
    const root = document.querySelector('section[data-region="' + region + '"]');
    if (!root) return;
    const loggedIn = info && info.loggedIn === true;
    const expired = info && info.credentialExpired === true;
    const shim = (info && info.shim) || { running: false };
    const provider = (info && info.provider) || { registered: false };
    setBadge(root, 'health', loggedIn ? '已登录' : expired ? '登录已过期（只读）' : '未登录', loggedIn ? 'ok' : 'warn');
    setBadge(root, 'shim', shim.running ? 'shim :' + shim.port : 'shim 未运行', shim.running ? 'ok' : 'warn');
    setBadge(root, 'provider', provider.registered ? 'provider 已登记' : 'provider 未登记', provider.registered ? 'ok' : 'warn');
    setField(root, 'domain', info && info.domain);
    setField(root, 'port', shim.port);
    setField(root, 'upstreamPort', shim.upstreamPort);
    setField(root, 'pid', shim.pid);
    setField(root, 'baseUrl', provider.baseUrl);
    setField(root, 'modelCount', provider.registered ? (provider.modelCount || 0) : '—');
    setField(root, 'login', loggedIn ? '是' : expired ? '已过期（只读，不能自动续期）' : '否');
    setField(root, 'accountCount', String(((info && info.accounts) || []).length));
    const lastTurn = info && info.lastTurn;
    setField(root, 'lastTurn', lastTurn && typeof lastTurn.credit === 'number' ? (lastTurn.credit + ' 积分') : '—');
    const models = (info && info.models) || [];
    setField(root, 'modelTotal', models.length);
    applyModels(region, models);
  }

  function renderSettingsForm(settings) {
    const form = document.getElementById('settings-form');
    if (!form || !settings || !settings.meta) return;
    form.innerHTML = '';
    const meta = settings.meta;
    const values = settings.values || {};
    Object.keys(meta).forEach(key => {
      const m = meta[key] || {};
      const label = el('label', 'setrow' + (m.type === 'boolean' ? ' chk' : ''));
      const left = el('span');
      const title = el('b', m.title || key);
      left.appendChild(title);
      if (m.restartOnly === true) left.appendChild(el('span', 'tag', ' 重启生效'));
      left.appendChild(el('br'));
      left.appendChild(el('span', 'muted small', m.description || ''));
      label.appendChild(left);
      let input;
      if (m.type === 'boolean') {
        input = el('input');
        input.type = 'checkbox';
        input.checked = values[key] === true;
      } else if (m.type === 'number') {
        input = el('input');
        input.type = 'number';
        input.value = values[key] === undefined ? '0' : String(values[key]);
        input.min = '0';
      } else if (Array.isArray(m.choices)) {
        input = el('select');
        m.choices.forEach(choice => {
          const opt = el('option', null, choice);
          opt.value = choice;
          if (choice === values[key]) opt.selected = true;
          input.appendChild(opt);
        });
      } else if (m.type === 'json') {
        input = el('textarea');
        input.rows = 4;
        input.style.width = '100%';
        input.style.marginTop = '4px';
        input.style.font = '11px ui-monospace,Consolas,monospace';
        input.value = JSON.stringify(values[key] === undefined ? {} : values[key], null, 2);
      } else {
        input = el('input');
        input.type = 'text';
        input.value = values[key] === undefined ? '' : String(values[key]);
      }
      input.dataset.setting = key;
      if (m.type === 'json') label.style.display = 'block';
      if (m.type === 'boolean') label.insertBefore(input, left); else label.appendChild(input);
      form.appendChild(label);
    });
  }

  function collectSettingsPatch(baseline) {
    const patch = {};
    const form = document.getElementById('settings-form');
    if (!form) return patch;
    form.querySelectorAll('[data-setting]').forEach(input => {
      const key = input.dataset.setting;
      const meta = (STATE.settings && STATE.settings.meta && STATE.settings.meta[key]) || {};
      let value;
      if (meta.type === 'boolean') value = input.checked === true;
      else if (meta.type === 'number') value = Number(input.value);
      else if (meta.type === 'json') {
        try { value = JSON.parse(input.value); } catch (e) { throw new Error(key + ' 不是合法 JSON：' + e.message); }
      } else value = input.value;
      // 只写用户实际改过的项：未改的项留给 env/userConfig 默认值，避免 settings.json 把它们冻结。
      if (!baseline) { patch[key] = value; return; }
      const changed = meta.type === 'json'
        ? JSON.stringify(value) !== JSON.stringify(baseline[key] === undefined ? {} : baseline[key])
        : value !== baseline[key];
      if (changed) patch[key] = value;
    });
    return patch;
  }

  async function refreshSettings() {
    const text = await callTool('workbuddy_settings', {}, 20000);
    STATE.settings = JSON.parse(text);
    renderSettingsForm(STATE.settings);
    renderAccounts();
  }

  async function refreshAll() {
    const statusText = await callTool('workbuddy_status', {}, 30000);
    STATE = JSON.parse(statusText);
    const next = STATE;
    const regions = next.regions || {};
    for (const region of Object.keys(regions)) applyRegion(region, regions[region]);
    const infos = Object.keys(regions).map(r => regions[r]);
    const summary = document.querySelector('[data-badge="summary"]');
    if (summary) {
      const logged = infos.some(info => info && info.loggedIn === true);
      const expired = infos.some(info => info && info.credentialExpired === true);
      summary.textContent = logged ? '至少一区已登录' : expired ? '登录已过期（只读）' : '两区均未登录';
      summary.className = 'badge ' + (logged ? 'ok' : 'warn');
    }
    if (next.settings) renderSettingsForm(next.settings);
    renderAccounts();
    const upd = document.getElementById('updated');
    if (upd) upd.textContent = '快照时间 ' + (next.generatedAt || '—');
  }

  async function refresh() {
    const btn = document.getElementById('refresh');
    btn.disabled = true;
    btn.textContent = '刷新中…';
    try {
      if (!connected) await connect();
      if (!connected) throw new Error('no bridge');
      await refreshAll();
    } catch (error) {
      connEl.textContent = '宿主桥不可用，尝试重载…';
      setTimeout(() => {
        try { notify('ui/notifications/size-changed', { width: window.innerWidth, height: document.body.scrollHeight }); } catch (e) {}
        location.reload();
      }, 400);
    } finally {
      btn.disabled = false;
      btn.textContent = '刷新';
    }
  }

  document.getElementById('refresh').addEventListener('click', refresh);

  const pendingOAuth = {};
  document.querySelectorAll('[data-acct-action]').forEach(btn => btn.addEventListener('click', async () => {
    const region = btn.dataset.region;
    const action = btn.dataset.acctAction;
    const out = document.querySelector('[data-accounts-out="' + region + '"]');
    const importInput = document.querySelector('[data-import-input="' + region + '"]');
    try {
      if (action === 'refresh') {
        const text = await callTool('workbuddy_accounts', { region: region, withCredits: true }, 120000);
        const parsed = JSON.parse(text);
        if (STATE.regions && STATE.regions[region] && parsed[region]) {
          STATE.regions[region].accounts = parsed[region].accounts || [];
          if (STATE.settings) STATE.settings.selectedAccount = Object.assign({}, STATE.settings.selectedAccount, { [region]: parsed[region].selectedAccount || '' });
        }
        renderAccounts();
        out.textContent = JSON.stringify(parsed[region], null, 2);
      } else if (action === 'reset') {
        out.textContent = await callTool('workbuddy_set_account', { region: region, accountId: '' }, 20000);
        await refreshAll();
      } else if (action === 'credits') {
        out.textContent = await callTool('workbuddy_credits', { region: region }, 30000);
      } else if (action === 'checkin') {
        out.textContent = await callTool('workbuddy_checkin', { region: region }, 30000);
      } else if (action === 'batch-checkin') {
        if (!confirm('为 ' + region + ' 全部本机账号执行每日签到？会真实领取奖励。')) return;
        out.textContent = await callTool('workbuddy_batch_checkin', { region: region }, 120000);
      } else if (action === 'batch-test') {
        const model = prompt('测试哪个模型？（留空使用该区目录第一个模型）', '');
        if (model === null) return;
        if (!confirm('批量测试会为每个账号发一次真实模型请求并消耗积分，继续？')) return;
        const args = { region: region };
        if (model.trim() !== '') args.model = model.trim();
        out.textContent = await callTool('workbuddy_batch_test', args, 300000);
      } else if (action === 'growth-redeem') {
        out.textContent = await callTool('workbuddy_growth', { region: region, action: 'redeem' }, 120000);
      } else if (action === 'growth-activity') {
        if (!confirm('点亮今日活跃会为每个账号发送一次 ACP 会话，消耗少量积分，继续？')) return;
        out.textContent = await callTool('workbuddy_growth', { region: region, action: 'activity' }, 300000);
      } else if (action === 'oauth-start') {
        const text = await callTool('workbuddy_oauth_start', { region: region }, 40000);
        const parsed = JSON.parse(text);
        pendingOAuth[region] = parsed.loginId;
        out.textContent = '请在浏览器打开以下链接完成登录：\\n' + parsed.verificationUri + '\\n\\n登录完成后点「轮询登录结果」。loginId=' + parsed.loginId + '（' + parsed.expiresIn + ' 秒内有效）';
      } else if (action === 'oauth-poll') {
        const loginId = pendingOAuth[region];
        if (!loginId) { out.textContent = '请先点「网页登录」获取链接'; return; }
        const text = await callTool('workbuddy_oauth_poll', { region: region, loginId: loginId }, 40000);
        const parsed = JSON.parse(text);
        if (parsed.done === true) {
          delete pendingOAuth[region];
          out.textContent = '登录成功：' + (parsed.accountName || '') + '（' + parsed.accountId + '）';
          await refreshAll();
        } else {
          out.textContent = '尚未完成登录，请在浏览器确认后再试。';
        }
      } else if (action === 'export') {
        out.textContent = await callTool('workbuddy_export_accounts', { region: region }, 60000);
      } else if (action === 'logout') {
        if (!confirm('清除插件自有的 ' + region + ' 凭据副本？（WorkBuddy 桌面端登录不受影响）')) return;
        out.textContent = await callTool('workbuddy_logout', { region: region, confirm: true }, 30000);
        await refreshAll();
      } else if (action === 'import-preview' || action === 'import') {
        const raw = String((importInput && importInput.value) || '').trim();
        if (raw === '') throw new Error('请填入 transfer 文件路径或 JSON 文本');
        const args = { region: region };
        if (raw.startsWith('{') || raw.startsWith('[')) args.text = raw; else args.path = raw;
        if (action === 'import-preview') {
          args.preview = true;
          out.textContent = await callTool('workbuddy_import_accounts', args, 30000);
        } else {
          if (!confirm('把凭据导入到 ' + region + ' vault？导入的账号为只读（不会自动续期）。')) return;
          out.textContent = await callTool('workbuddy_import_accounts', args, 60000);
          await refreshAll();
        }
      }
    } catch (e) {
      out.textContent = '失败：' + e.message;
    }
  }));

  document.querySelectorAll('[data-model-action]').forEach(btn => btn.addEventListener('click', async () => {
    const region = btn.dataset.region;
    const action = btn.dataset.modelAction;
    const out = document.querySelector('[data-models-out="' + region + '"]');
    try {
      if (action === 'enable' || action === 'disable') {
        out.textContent = await callTool('workbuddy_set_region', { region: region, enabled: action === 'enable' }, 20000);
      } else if (action === 'all') {
        out.textContent = await callTool('workbuddy_set_models', { region: region, all: true }, 30000);
      } else if (action === 'details') {
        out.textContent = await callTool('workbuddy_models', { region: region, busy: region === 'cn' }, 60000);
      } else if (action === 'subset') {
        const input = document.querySelector('[data-models-input="' + region + '"]');
        const ids = String((input && input.value) || '').split(/[\\s,，]+/).map(s => s.trim()).filter(Boolean);
        if (ids.length === 0) throw new Error('请输入至少一个模型 id');
        out.textContent = await callTool('workbuddy_set_models', { region: region, modelIds: ids }, 30000);
      }
    } catch (e) {
      out.textContent = '失败：' + e.message;
    }
  }));

  const saveBtn = document.getElementById('settings-save');
  if (saveBtn) saveBtn.addEventListener('click', async () => {
    const out = document.getElementById('settings-out');
    try {
      const before = (STATE.settings && STATE.settings.values) || {};
      const patch = collectSettingsPatch(before);
      if (Object.keys(patch).length === 0) {
        out.textContent = '没有需要保存的修改';
        return;
      }
      const restartKeys = Object.keys(patch).filter(key => patch[key] !== before[key] && STATE.settings && STATE.settings.meta && STATE.settings.meta[key] && STATE.settings.meta[key].restartOnly === true);
      const text = await callTool('workbuddy_settings', { set: patch }, 20000);
      STATE.settings = JSON.parse(text);
      renderSettingsForm(STATE.settings);
      out.textContent = '已保存到 ' + (STATE.settings.path || 'settings.json') + (restartKeys.length ? ('\\n需要重启 ZCode 生效的项：' + restartKeys.join('、')) : '');
    } catch (e) {
      out.textContent = '失败：' + e.message;
    }
  });

  const reloadBtn = document.getElementById('settings-reload');
  if (reloadBtn) reloadBtn.addEventListener('click', async () => {
    const out = document.getElementById('settings-out');
    try {
      await refreshSettings();
      out.textContent = '已重新读取设置';
    } catch (e) {
      out.textContent = '失败：' + e.message;
    }
  });

  const diagBtn = document.getElementById('diag-run');
  if (diagBtn) diagBtn.addEventListener('click', async () => {
    const out = document.getElementById('diag-out');
    out.textContent = '运行诊断中…';
    try {
      out.textContent = await callTool('workbuddy_diagnostics', { logLines: 120 }, 60000);
    } catch (e) {
      out.textContent = '失败：' + e.message;
    }
  });
  const diagStatusBtn = document.getElementById('diag-status');
  if (diagStatusBtn) diagStatusBtn.addEventListener('click', async () => {
    const out = document.getElementById('diag-out');
    try {
      out.textContent = await callTool('workbuddy_status', {}, 30000);
    } catch (e) {
      out.textContent = '失败：' + e.message;
    }
  });

  renderAccounts();
  let autoRefreshTimer;
  function armAutoRefresh() {
    if (autoRefreshTimer) clearTimeout(autoRefreshTimer);
    const ms = Number(STATE.settings && STATE.settings.values && STATE.settings.values.pollIntervalMs) || 300000;
    autoRefreshTimer = setTimeout(async () => {
      try {
        const active = document.activeElement;
        const editing = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT');
        if (connected && document.visibilityState === 'visible' && !editing) await refreshAll();
      } catch (e) { /* 自动刷新失败静默，保留当前界面 */ }
      armAutoRefresh();
    }, Math.max(60000, ms));
  }
  armAutoRefresh();
  // 宿主桥可能晚于页面就绪：失败时每隔 1 秒重试几次，连上后不必刷新也能用按钮。
  (async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await connect();
      if (connected) return;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  })();
})();
</script>
</body>
</html>`
}
