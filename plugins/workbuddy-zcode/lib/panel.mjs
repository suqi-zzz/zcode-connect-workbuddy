/**
 * 面板：ZCode 侧「WorkBuddy 状态」的 MCP App 页面（多标签控制台）。
 *
 * ZCode 的 `ui.surfaces` 只能以会话内 MCP App 形式加载，所以四个标签页
 * （总览 / 账号 / 模型 / 设置 / 诊断）全部做在这一个 HTML 里：
 *   1. 服务端把状态与设置快照直接渲染进 HTML —— 宿主桥没连上也能看；
 *   2. 页面走 MCP App 的 `ui/initialize` 握手，通过 `tools/call` 调用插件
 *      自己的工具执行操作（账号切换、批量签到/测试、模型开关、设置保存、诊断）。
 *
 * 注意：ZCode 的插件沙箱 iframe 只带 `allow-scripts allow-same-origin allow-forms`，
 * 没有 `allow-modals`——`window.confirm` / `prompt` / `alert` 会被静默拦截
 * （confirm 恒为 false、prompt 恒为 null）。所以所有确认与输入都必须使用页面内
 * 自绘弹窗，不能用浏览器原生弹窗。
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

function kv(label, value, mono, field) {
  return `<div class="kv"><span class="k">${esc(label)}</span>`
    + `<span class="v${mono ? ' mono' : ''}"${field ? ` data-field="${esc(field)}"` : ''}>${esc(value)}</span></div>`
}

function stampText(value) {
  if (typeof value !== 'string' || value === '') return '—'
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) return value
  return new Date(ms).toLocaleString('zh-CN', { hour12: false })
}

const REGION_LABELS = {
  cn: { label: '国内版', providerId: 'workbuddy-local' },
  global: { label: '国际版', providerId: 'workbuddy-global' },
}

function regionLabel(region) {
  return (REGION_LABELS[region] ?? { label: region }).label
}

function providerBadgeHtml(provider, field) {
  if (provider?.registered !== true) return badge('provider 未登记', 'warn', field)
  return provider.enabled === false ? badge('provider 已关闭', 'warn', field) : badge('provider 已登记', 'ok', field)
}

function providerStateBadgeHtml(provider) {
  if (provider?.registered !== true) return badge('provider 未登记', 'warn')
  return provider.enabled === false ? badge('provider 已关闭', 'warn') : badge('provider 已开启', 'ok')
}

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
  const providerBadge = providerBadgeHtml(provider, 'provider')

  const modelChips = models.length > 0
    ? models.map(id => `<span class="chip">${esc(id)}</span>`).join('')
    : '<span class="muted">目录为空</span>'
  const lastTurn = state?.lastTurn && typeof state.lastTurn.credit === 'number'
    ? `${state.lastTurn.credit} 积分`
    : '—'

  return `<section class="card region-card" data-region="${esc(region)}">
    <div class="card-head">
      <div class="card-title-wrap">
        <h2>${esc(spec.label)}</h2>
        <span class="chip-id mono">${esc(spec.providerId)}</span>
      </div>
      <div class="badges">${health}${shimBadge}${providerBadge}</div>
    </div>
    <div class="stats">
      <div class="stat"><span class="stat-k">登录状态</span><span class="stat-v" data-field="login">${loggedIn ? '是' : expired ? '已过期（只读）' : '否'}</span></div>
      <div class="stat"><span class="stat-k">已登记模型</span><span class="stat-v" data-field="modelCount">${provider.registered ? esc(String(provider.modelCount ?? 0)) : '—'}</span></div>
      <div class="stat"><span class="stat-k">本机账号</span><span class="stat-v" data-field="accountCount">${esc(String(accounts.length))}</span></div>
      <div class="stat"><span class="stat-k">最近消耗</span><span class="stat-v" data-field="lastTurn">${esc(lastTurn)}</span></div>
    </div>
    <details class="details-box">
      <summary>连接详情</summary>
      <div class="kv-grid">
        ${kv('域名', state?.domain ?? '—', true, 'domain')}
        ${kv('baseUrl', provider.baseUrl ?? '—', true, 'baseUrl')}
        ${kv('对外端口', shim.port ?? '—', true, 'port')}
        ${kv('引擎端口', shim.upstreamPort ?? '—', true, 'upstreamPort')}
        ${kv('pid', shim.pid ?? '—', true, 'pid')}
      </div>
    </details>
    <div class="section-block">
      <div class="section-title">模型目录 <span class="muted" data-field="modelTotal">${models.length}</span></div>
      <div class="chips" data-models="${esc(region)}">${modelChips}</div>
    </div>
  </section>`
}

function accountsCardSkeleton(region) {
  const label = regionLabel(region)
  const btn = (action, text, cls = '') =>
    `<button class="btn ${cls}" type="button" data-acct-action="${esc(action)}" data-region="${esc(region)}">${esc(text)}</button>`
  return `<section class="card accounts-card" data-accounts-card="${esc(region)}">
    <div class="card-head">
      <div>
        <h2>${esc(label)}账号</h2>
        <div class="sub" data-selected-account="${esc(region)}">当前选择：自动（跟随桌面端登录）</div>
      </div>
      <div class="badges" data-accounts-meta="${esc(region)}"></div>
    </div>
    <div class="toolbar">
      ${btn('refresh', '刷新账号与积分', 'primary')}
      ${btn('credits', '查看积分')}
      ${btn('batch-checkin', '批量签到')}
      ${btn('oauth-start', '网页登录')}
      ${btn('reset', '恢复自动选择', 'ghost')}
    </div>
    <div class="result-slot" data-result="accounts:${esc(region)}" hidden></div>
    <div class="accounts-list" data-accounts-list="${esc(region)}"><span class="muted small">加载中…</span></div>
    <details class="more">
      <summary>更多操作（签到 · 成长 · 测试 · 导入导出 · 退出）</summary>
      <div class="more-body">
        <div class="group-label">账号与任务</div>
        <div class="toolbar">
          ${btn('checkin', '单账号签到')}
          ${btn('batch-test', '批量测试')}
          ${btn('growth-redeem', '成长兑换')}
          ${btn('growth-activity', '点亮活跃')}
          ${region === 'cn' ? btn('growth-travel', '派猫旅行') : ''}
          ${btn('ledger', '积分账本')}
          ${btn('oauth-poll', '轮询登录结果')}
          ${btn('export', '导出凭据')}
          ${btn('logout', '退出登录', 'danger-ghost')}
        </div>
        <div class="group-label">导入凭据</div>
        <textarea class="input-area mono" data-import-input="${esc(region)}" rows="2" placeholder="transfer 文件路径或 JSON 文本"></textarea>
        <div class="toolbar" style="margin-top:6px">
          ${btn('import-preview', '预览导入')}
          ${btn('import', '执行导入（只读）')}
        </div>
      </div>
    </details>
  </section>`
}

function modelsCardSkeleton(region, state) {
  const label = regionLabel(region)
  const info = state?.regions?.[region] ?? {}
  const models = Array.isArray(info.models) ? info.models : []
  const modelChips = models.length > 0
    ? models.map(id => `<span class="chip">${esc(id)}</span>`).join('')
    : '<span class="muted">目录为空</span>'
  const btn = (action, text, cls = '') =>
    `<button class="btn ${cls}" type="button" data-model-action="${esc(action)}" data-region="${esc(region)}">${esc(text)}</button>`
  return `<section class="card models-card" data-models-card="${esc(region)}">
    <div class="card-head">
      <div>
        <h2>${esc(label)}模型</h2>
        <div class="sub" data-models-meta="${esc(region)}">当前目录 ${models.length} 个模型 · 改动保存后重启 ZCode 生效</div>
      </div>
      <div class="badges" data-models-status="${esc(region)}">${providerStateBadgeHtml(info.provider)}</div>
    </div>
    <div class="toolbar">
      ${btn('details', '查看模型详情', 'primary')}
      ${btn('all', '恢复全部模型')}
      ${btn('enable', '开启供应商', 'ghost')}
      ${btn('disable', '关闭供应商', 'ghost')}
    </div>
    <div class="result-slot" data-result="models:${esc(region)}" hidden></div>
    <div class="section-block">
      <div class="section-title">当前模型</div>
      <div class="chips" data-model-chips="${esc(region)}">${modelChips}</div>
    </div>
    <details class="more">
      <summary>只启用指定模型</summary>
      <div class="more-body">
        <textarea class="input-area mono" data-models-input="${esc(region)}" rows="2" placeholder="只启用以下模型（逗号或换行分隔）；保存后重启生效">${esc(models.join(', '))}</textarea>
        <div class="toolbar" style="margin-top:6px">
          ${btn('subset', '按输入保存')}
        </div>
      </div>
    </details>
  </section>`
}

function choiceLabelOf(meta, choice) {
  const labels = meta?.choiceLabels
  if (labels && typeof labels === 'object' && Object.prototype.hasOwnProperty.call(labels, String(choice))) return String(labels[String(choice)])
  return String(choice) === '' ? '（默认）' : String(choice)
}

function settingField(key, meta, value) {
  const m = meta ?? {}
  const title = m.title ?? key
  const desc = m.description ?? ''
  const restart = m.restartOnly === true ? '<span class="tag warn">重启生效</span>' : ''
  const search = esc([title, desc, key].join(' ').toLowerCase())
  const text = `<span class="set-text"><span class="set-title"><b>${esc(title)}</b>${restart}</span>`
    + (desc ? `<span class="set-desc">${esc(desc)}</span>` : '') + '</span>'
  if (m.type === 'boolean') {
    return `<label class="setrow chk" data-setting-key="${esc(key)}" data-search="${search}">${text}`
      + `<span class="switch"><input type="checkbox" data-setting="${esc(key)}"${value === true ? ' checked' : ''}><span class="slider"></span></span></label>`
  }
  if (m.type === 'json') {
    const textValue = JSON.stringify(value ?? {}, null, 2)
    return `<div class="setrow setblock" data-setting-key="${esc(key)}" data-search="${search}">${text}`
      + `<details class="json-details"><summary>编辑 JSON</summary><textarea class="input-area mono" data-setting="${esc(key)}" rows="4">${esc(textValue)}</textarea></details></div>`
  }
  if (Array.isArray(m.choices)) {
    const opts = m.choices.map(choice =>
      `<option value="${esc(choice)}"${String(choice) === String(value) ? ' selected' : ''}>${esc(choiceLabelOf(m, choice))}</option>`).join('')
    return `<label class="setrow" data-setting-key="${esc(key)}" data-search="${search}">${text}`
      + `<select class="ctl" data-setting="${esc(key)}">${opts}</select></label>`
  }
  if (m.type === 'number') {
    const minAttr = m.min === undefined ? '' : ` min="${esc(m.min)}"`
    const maxAttr = m.max === undefined ? '' : ` max="${esc(m.max)}"`
    return `<label class="setrow" data-setting-key="${esc(key)}" data-search="${search}">${text}`
      + `<input class="ctl" type="number" data-setting="${esc(key)}" value="${esc(value ?? 0)}"${minAttr || ' min="0"'}${maxAttr}></label>`
  }
  return `<label class="setrow" data-setting-key="${esc(key)}" data-search="${search}">${text}`
    + `<input class="ctl" type="text" data-setting="${esc(key)}" value="${esc(value ?? '')}"></label>`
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
  const version = state?.version ?? '1.7.9'

  const clientScript = String.raw`
(() => {
  const SNAPSHOT = ${embed(state ?? {})};
  let STATE = SNAPSHOT;
  let settingsDirty = false;
  const REGION_NAMES = { cn: '国内版', global: '国际版' };
  const pending = new Map();
  let seq = 0;
  let connected = false;
  const connEl = document.getElementById('conn');

  /* ── MCP App 宿主桥 ── */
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
  function setConnection(ok) {
    connected = ok;
    if (!connEl) return;
    connEl.textContent = ok ? '宿主桥：已连接' : '宿主桥：未连接（当前为快照）';
    connEl.className = 'conn' + (ok ? ' online' : '');
  }
  async function connect() {
    try {
      await call('ui/initialize', {
        appInfo: { name: 'workbuddy-status', version: '1.7.9' },
        appCapabilities: {},
        protocolVersion: '2025-06-18',
      }, 3000);
      notify('ui/notifications/initialized', {});
      setConnection(true);
    } catch (error) {
      setConnection(false);
    }
  }
  async function callTool(name, args, timeoutMs) {
    if (!connected) await connect();
    if (!connected) throw new Error('宿主桥未连接，无法执行操作');
    const result = await call('tools/call', { name: name, arguments: args || {} }, timeoutMs || 30000);
    const text = result && result.content && Array.isArray(result.content)
      ? ((result.content.find(p => p && p.type === 'text') || {}).text || '')
      : '';
    if (result && result.isError) throw new Error(text || (name + ' 失败'));
    return text;
  }

  /* ── 基础工具 ── */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function parseJson(text) {
    try { return JSON.parse(text); } catch (e) { return undefined; }
  }
  function textOf(value) {
    return value === undefined || value === null ? '' : String(value);
  }
  function visibleText(text, fallback) {
    const value = textOf(text).trim();
    return value === '' ? (fallback || '完成') : value;
  }
  function cleanMessage(text) {
    let s = textOf(text).trim();
    if (s.charAt(0) === '{' || s.charAt(0) === '[') {
      const parsed = parseJson(s);
      if (parsed && typeof parsed === 'object') {
        const msg = parsed.msg || parsed.message || parsed.error;
        if (typeof msg === 'string' && msg !== '') s = msg;
      }
    }
    s = s.replace(/^transport error:\s*/i, '');
    return s.length > 160 ? s.slice(0, 159) + '…' : s;
  }
  function friendlyError(message) {
    return textOf(message).trim()
      .replace(/^workbuddy_[a-z_]+\s*失败[：:]\s*/i, '')
      .replace(/^失败[：:]\s*/, '');
  }
  function fmtNum(value) {
    const n = Number(value);
    if (!isFinite(n)) return '—';
    const rounded = Math.round(n * 100) / 100;
    return rounded.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  }
  function fmtTime(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms <= 0) return '—';
    try {
      return new Date(ms).toLocaleString('zh-CN', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false,
      });
    } catch (e) { return String(ms); }
  }
  function fmtStamp(value) {
    if (typeof value !== 'string' || value === '') return '—';
    const ms = Date.parse(value);
    return isNaN(ms) ? value : fmtTime(ms);
  }
  function shortId(id) {
    const value = textOf(id);
    return value.length > 14 ? value.slice(0, 12) + '…' : value;
  }
  function badgeNode(text, tone) {
    return el('span', 'badge ' + (tone || 'neutral'), text);
  }
  function listRow(mainText, detailText, badges) {
    const row = el('div', 'list-row');
    const main = el('div', 'list-main');
    main.appendChild(el('div', 'list-name', mainText));
    if (detailText) main.appendChild(el('div', 'list-detail', detailText));
    row.appendChild(main);
    if (Array.isArray(badges) && badges.length > 0) {
      const wrap = el('div', 'list-badges');
      badges.forEach(item => {
        wrap.appendChild(typeof item === 'string' ? badgeNode(item, 'neutral') : item);
      });
      row.appendChild(wrap);
    }
    return row;
  }
  function linkEl(href, text) {
    const a = el('a', 'link', text || href);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }
  function pathBox(path) {
    const box = el('div', 'path-box');
    box.appendChild(el('span', 'path-text', path));
    const copy = el('button', 'btn sm', '复制路径');
    copy.type = 'button';
    copy.addEventListener('click', () => { copyText(path); });
    box.appendChild(copy);
    return box;
  }
  let toastTimer;
  function toast(message) {
    const box = document.getElementById('toast');
    if (!box) return;
    box.textContent = message;
    box.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { box.hidden = true; }, 2200);
  }
  async function copyText(text, message) {
    const doneMessage = message || '已复制到剪贴板';
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        toast(doneMessage);
        return;
      }
    } catch (e) { /* fallback below */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      toast(ok ? doneMessage : '复制失败，请手动选中复制');
    } catch (e) {
      toast('复制失败，请手动选中复制');
    }
  }

  /* ── 页面内确认 / 输入弹窗（沙箱 iframe 禁用了原生 confirm/prompt） ── */
  const modal = document.getElementById('modal');
  const modalTitle = document.getElementById('modal-title');
  const modalMessage = document.getElementById('modal-message');
  const modalInputWrap = document.getElementById('modal-input-wrap');
  const modalInput = document.getElementById('modal-input');
  const modalOk = document.getElementById('modal-ok');
  const modalCancel = document.getElementById('modal-cancel');
  let modalResolve = null;
  function showDialog(opts) {
    return new Promise(resolve => {
      modalResolve = resolve;
      modalTitle.textContent = opts.title || '请确认';
      modalMessage.textContent = opts.message || '';
      modalMessage.hidden = !opts.message;
      modalInputWrap.hidden = !opts.input;
      modalInput.value = opts.value || '';
      modalInput.placeholder = opts.placeholder || '';
      modalOk.textContent = opts.confirmText || '确定';
      modalCancel.textContent = opts.cancelText || '取消';
      modalOk.className = 'btn ' + (opts.danger ? 'danger' : 'primary');
      modal.hidden = false;
      setTimeout(() => {
        try {
          const card = modal.querySelector('.modal-card');
          if (card && typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'center', inline: 'center' });
          (opts.input ? modalInput : modalOk).focus();
        } catch (e) { /* ignore */ }
      }, 20);
    });
  }
  function settleDialog(confirmed) {
    const value = modalInput.value;
    modal.hidden = true;
    const resolve = modalResolve;
    modalResolve = null;
    if (resolve) resolve({ confirmed: confirmed === true, value: value });
  }
  if (modalCancel) modalCancel.addEventListener('click', () => settleDialog(false));
  if (modalOk) modalOk.addEventListener('click', () => settleDialog(true));
  if (modal) modal.addEventListener('click', (event) => {
    if (event.target === modal) settleDialog(false);
  });
  if (modal) modal.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); settleDialog(false); }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); settleDialog(true); }
  });
  function askConfirm(opts) {
    return showDialog(opts).then(result => result.confirmed);
  }
  function askInput(opts) {
    return showDialog(Object.assign({}, opts, { input: true })).then(result => result.confirmed ? result.value : null);
  }

  /* ── 结果展示 ── */
  function setLoading(slot, text) {
    if (!slot) return;
    slot.innerHTML = '';
    slot.hidden = false;
    const box = el('div', 'result info loading');
    box.appendChild(el('span', 'spinner'));
    box.appendChild(el('span', '', text || '处理中…'));
    slot.appendChild(box);
  }
  function showResult(slot, spec) {
    if (!slot) return;
    slot.innerHTML = '';
    slot.hidden = false;
    const tone = spec.tone || 'info';
    const card = el('div', 'result ' + tone);
    const head = el('div', 'result-head');
    const iconText = tone === 'ok' ? '✓' : (tone === 'err' || tone === 'warn') ? '!' : 'i';
    head.appendChild(el('span', 'result-icon', iconText));
    const titles = el('div', 'result-titles');
    titles.appendChild(el('div', 'result-title', spec.title || ''));
    if (spec.subtitle) titles.appendChild(el('div', 'result-sub', spec.subtitle));
    head.appendChild(titles);
    card.appendChild(head);
    if (spec.body) {
      const body = el('div', 'result-body');
      body.appendChild(spec.body);
      card.appendChild(body);
    }
    slot.appendChild(card);
  }
  function creditsOf(account) {
    if (!account || account.credits === undefined || account.credits === null) return undefined;
    if (typeof account.credits === 'number') return account.credits;
    if (typeof account.credits === 'object' && typeof account.credits.total === 'number') return account.credits.total;
    return undefined;
  }
  function creditsResultSpec(region, data, fallbackText) {
    if (!data || typeof data !== 'object' || typeof data.total !== 'number') {
      return { tone: 'err', title: '积分读取结果异常', subtitle: cleanMessage(fallbackText || '无法解析返回') };
    }
    const body = el('div', 'credits-body');
    const hero = el('div', 'credits-hero');
    hero.appendChild(el('div', 'credits-total', fmtNum(data.total)));
    hero.appendChild(el('div', 'credits-unit', '积分'));
    body.appendChild(hero);
    const meta = el('div', 'credits-meta');
    if (typeof data.expiringSoon === 'number' && data.expiringSoon > 0) {
      meta.appendChild(badgeNode('即将到期 ' + fmtNum(data.expiringSoon), 'warn'));
    }
    if (typeof data.nearestExpiryMs === 'number') meta.appendChild(badgeNode('最近到期 ' + fmtTime(data.nearestExpiryMs), 'neutral'));
    if (typeof data.nearestResetMs === 'number') meta.appendChild(badgeNode('最近重置 ' + fmtTime(data.nearestResetMs), 'neutral'));
    if (meta.childNodes.length > 0) body.appendChild(meta);
    const packages = Array.isArray(data.packages) ? data.packages : [];
    if (packages.length > 0) {
      const list = el('div', 'pkg-list');
      packages.forEach(pkg => {
        const row = el('div', 'pkg-row');
        const main = el('div', 'pkg-main');
        main.appendChild(el('span', 'pkg-name', pkg.packageName || '积分包'));
        const tags = el('span', 'pkg-tags');
        if (pkg.monthly === true) tags.appendChild(badgeNode('月度', 'info'));
        if (pkg.expiresAtMs) tags.appendChild(badgeNode('到期 ' + fmtTime(pkg.expiresAtMs), 'neutral'));
        if (pkg.refreshAtMs) tags.appendChild(badgeNode('重置 ' + fmtTime(pkg.refreshAtMs), 'neutral'));
        if (tags.childNodes.length > 0) main.appendChild(tags);
        row.appendChild(main);
        const remain = typeof pkg.remain === 'number' ? fmtNum(pkg.remain) : '—';
        const size = typeof pkg.size === 'number' && pkg.size > 0 ? ' / ' + fmtNum(pkg.size) : '';
        row.appendChild(el('span', 'pkg-val', remain + size));
        list.appendChild(row);
      });
      body.appendChild(list);
    }
    const info = (STATE.regions && STATE.regions[region]) || {};
    const accounts = Array.isArray(info.accounts) ? info.accounts : [];
    const selected = accounts.find(account => account.selected === true);
    const subtitleParts = [];
    if (selected && selected.name) subtitleParts.push(selected.name);
    subtitleParts.push(regionLabel(region) + '当前账号');
    return {
      tone: data.total > 0 ? 'ok' : 'warn',
      title: '积分余额',
      subtitle: subtitleParts.join(' · '),
      body: body,
    };
  }

  /* ── 账号列表与状态刷新 ── */
  function regionLabel(region) {
    return REGION_NAMES[region] || region;
  }
  function ownerLabel(owner) {
    if (owner === 'desktop') return '桌面端（只读）';
    if (owner === 'plugin') return '插件';
    if (owner === 'import') return '导入（只读）';
    return '来源未知';
  }
  function ownerTone(owner) {
    if (owner === 'plugin') return 'ok';
    if (owner === 'desktop' || owner === 'import') return 'warn';
    return 'neutral';
  }
  function avatarLetter(name, id) {
    const text = textOf(name).trim();
    if (text !== '') return text.slice(0, 1).toUpperCase();
    return textOf(id || '?').slice(0, 1).toUpperCase();
  }
  function selectedLabel(region, accounts) {
    const saved = (STATE.settings && STATE.settings.selectedAccount && STATE.settings.selectedAccount[region]) || '';
    if (!saved) return '当前选择：自动（跟随桌面端登录）';
    const found = accounts.find(account => account.id === saved);
    const name = found && found.name ? found.name : '';
    return '当前选择：' + (name ? name + ' · ' : '') + shortId(saved);
  }
  function renderAccounts() {
    const regions = (STATE && STATE.regions) || {};
    Object.keys(regions).forEach(region => {
      const info = regions[region] || {};
      const accounts = Array.isArray(info.accounts) ? info.accounts : [];
      const listBox = document.querySelector('[data-accounts-list="' + region + '"]');
      const sel = document.querySelector('[data-selected-account="' + region + '"]');
      const meta = document.querySelector('[data-accounts-meta="' + region + '"]');
      if (sel) sel.textContent = selectedLabel(region, accounts);
      if (meta) {
        meta.innerHTML = '';
        meta.appendChild(badgeNode(accounts.length + ' 个账号', 'neutral'));
        let total = 0;
        let haveCredits = false;
        accounts.forEach(account => {
          const c = creditsOf(account);
          if (c !== undefined) { total += c; haveCredits = true; }
        });
        if (haveCredits) meta.appendChild(badgeNode('合计 ' + fmtNum(total) + ' 积分', 'info'));
      }
      if (!listBox) return;
      listBox.innerHTML = '';
      if (accounts.length === 0) {
        listBox.appendChild(el('div', 'empty', '没有本机账号，可点击「网页登录」或导入凭据。'));
        return;
      }
      accounts.forEach(account => {
        const row = el('div', 'acct');
        row.appendChild(el('div', 'avatar', avatarLetter(account.name, account.id)));
        const main = el('div', 'acct-main');
        const top = el('div', 'acct-top');
        const displayName = account.alias ? (account.alias + (account.name ? ' · ' + account.name : '')) : (account.name || '未命名账号');
        const nameSpan = el('span', 'acct-name', displayName);
        if (account.alias && account.name) nameSpan.title = account.name;
        top.appendChild(nameSpan);
        if (account.selected === true) top.appendChild(badgeNode('当前', 'accent'));
        top.appendChild(badgeNode(ownerLabel(account.owner), ownerTone(account.owner)));
        if (account.enterprise === true) top.appendChild(badgeNode('企业版', 'neutral'));
        if (account.expiredReadOnly === true) top.appendChild(badgeNode('过期只读', 'err'));
        const accountCredits = creditsOf(account);
        if (accountCredits !== undefined) top.appendChild(badgeNode('积分 ' + fmtNum(accountCredits), 'info'));
        main.appendChild(top);
        const metaLine = el('div', 'acct-meta');
        const idSpan = el('span', 'sid mono', shortId(account.id));
        idSpan.title = textOf(account.id);
        metaLine.appendChild(idSpan);
        if (typeof account.expiresAtMs === 'number') {
          metaLine.appendChild(el('span', 'sep', '·'));
          metaLine.appendChild(el('span', '', '到期 ' + fmtTime(account.expiresAtMs)));
        }
        if (account.creditsError) {
          metaLine.appendChild(el('span', 'sep', '·'));
          metaLine.appendChild(el('span', 'err-text', '积分读取失败'));
        }
        main.appendChild(metaLine);
        row.appendChild(main);
        const actions = el('div', 'acct-actions');
        const aliasBtn = el('button', 'btn sm', '改名');
        aliasBtn.type = 'button';
        aliasBtn.addEventListener('click', () => {
          performAccountAction(region, 'edit-alias', { accountId: account.id, name: account.name, alias: account.alias || '' });
        });
        actions.appendChild(aliasBtn);
        if (account.selected !== true) {
          const setBtn = el('button', 'btn sm', '设为当前');
          setBtn.type = 'button';
          setBtn.addEventListener('click', () => {
            performAccountAction(region, 'set-account', { accountId: account.id, name: account.name });
          });
          actions.appendChild(setBtn);
        }
        const removeBtn = el('button', 'btn sm danger-ghost', '移除');
        removeBtn.type = 'button';
        removeBtn.addEventListener('click', () => {
          performAccountAction(region, 'remove', { accountId: account.id, name: account.name });
        });
        actions.appendChild(removeBtn);
        row.appendChild(actions);
        listBox.appendChild(row);
      });
    });
  }
  function fillChips(box, list) {
    if (!box) return;
    box.innerHTML = '';
    if (!Array.isArray(list) || list.length === 0) {
      box.appendChild(el('span', 'muted', '目录为空'));
      return;
    }
    list.forEach(id => box.appendChild(el('span', 'chip', id)));
  }
  function applyModels(region, list) {
    document.querySelectorAll('[data-models="' + region + '"], [data-model-chips="' + region + '"]').forEach(box => fillChips(box, list));
    const meta = document.querySelector('[data-models-meta="' + region + '"]');
    if (meta) meta.textContent = '当前目录 ' + (Array.isArray(list) ? list.length : 0) + ' 个模型 · 改动保存后重启 ZCode 生效';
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
  function providerBadgeSpec(provider) {
    if (!provider || provider.registered !== true) return { text: 'provider 未登记', tone: 'warn', short: 'provider 未登记' };
    if (provider.enabled === false) return { text: 'provider 已关闭', tone: 'warn', short: 'provider 已关闭' };
    return { text: 'provider 已登记', tone: 'ok', short: 'provider 已开启' };
  }
  function applyRegion(region, info) {
    const root = document.querySelector('section.region-card[data-region="' + region + '"]');
    if (!root) return;
    const loggedIn = info && info.loggedIn === true;
    const expired = info && info.credentialExpired === true;
    const shim = (info && info.shim) || { running: false };
    const provider = (info && info.provider) || { registered: false };
    setBadge(root, 'health', loggedIn ? '已登录' : expired ? '登录已过期（只读）' : '未登录', loggedIn ? 'ok' : 'warn');
    setBadge(root, 'shim', shim.running ? 'shim :' + shim.port : 'shim 未运行', shim.running ? 'ok' : 'warn');
    const providerSpec = providerBadgeSpec(provider);
    setBadge(root, 'provider', providerSpec.text, providerSpec.tone);
    const modelsStatus = document.querySelector('[data-models-status="' + region + '"]');
    if (modelsStatus) {
      modelsStatus.innerHTML = '';
      modelsStatus.appendChild(badgeNode(providerSpec.short, providerSpec.tone));
    }
    setField(root, 'domain', info && info.domain);
    setField(root, 'port', shim.port);
    setField(root, 'upstreamPort', shim.upstreamPort);
    setField(root, 'pid', shim.pid);
    setField(root, 'baseUrl', provider.baseUrl);
    setField(root, 'modelCount', provider.registered ? (provider.modelCount || 0) : '—');
    setField(root, 'login', loggedIn ? '是' : expired ? '已过期（只读）' : '否');
    setField(root, 'accountCount', String(((info && info.accounts) || []).length));
    const lastTurn = info && info.lastTurn;
    setField(root, 'lastTurn', lastTurn && typeof lastTurn.credit === 'number' ? (lastTurn.credit + ' 积分') : '—');
    const models = (info && info.models) || [];
    setField(root, 'modelTotal', models.length);
    applyModels(region, models);
  }

  /* ── 设置表单 ── */
  function choiceLabelOf(meta, choice) {
    const labels = meta && meta.choiceLabels;
    if (labels && typeof labels === 'object' && Object.prototype.hasOwnProperty.call(labels, String(choice))) return String(labels[String(choice)]);
    return String(choice) === '' ? '（默认）' : String(choice);
  }
  function buildSettingRow(key, meta, value) {
    const m = meta || {};
    const title = m.title || key;
    const desc = m.description || '';
    const text = el('span', 'set-text');
    const titleLine = el('span', 'set-title');
    titleLine.appendChild(el('b', '', title));
    if (m.restartOnly === true) titleLine.appendChild(el('span', 'tag warn', '重启生效'));
    text.appendChild(titleLine);
    if (desc) text.appendChild(el('span', 'set-desc', desc));
    const search = (title + ' ' + desc + ' ' + key).toLowerCase();
    if (m.type === 'json') {
      const row = el('div', 'setrow setblock');
      row.dataset.settingKey = key;
      row.dataset.search = search;
      row.appendChild(text);
      const details = el('details', 'json-details');
      details.appendChild(el('summary', '', '编辑 JSON'));
      const ta = el('textarea', 'input-area mono');
      ta.rows = 4;
      ta.dataset.setting = key;
      ta.value = JSON.stringify(value === undefined ? {} : value, null, 2);
      details.appendChild(ta);
      row.appendChild(details);
      return row;
    }
    const row = el('label', 'setrow' + (m.type === 'boolean' ? ' chk' : ''));
    row.dataset.settingKey = key;
    row.dataset.search = search;
    row.appendChild(text);
    if (m.type === 'boolean') {
      const sw = el('span', 'switch');
      const input = el('input');
      input.type = 'checkbox';
      input.checked = value === true;
      input.dataset.setting = key;
      sw.appendChild(input);
      sw.appendChild(el('span', 'slider'));
      row.appendChild(sw);
      return row;
    }
    if (Array.isArray(m.choices)) {
      const select = el('select', 'ctl');
      m.choices.forEach(choice => {
        const opt = el('option', '', choiceLabelOf(m, choice));
        opt.value = String(choice);
        if (String(choice) === String(value)) opt.selected = true;
        select.appendChild(opt);
      });
      select.dataset.setting = key;
      row.appendChild(select);
      return row;
    }
    if (m.type === 'number') {
      const input = el('input', 'ctl');
      input.type = 'number';
      input.min = m.min === undefined ? '0' : String(m.min);
      if (m.max !== undefined) input.max = String(m.max);
      input.value = value === undefined ? '0' : String(value);
      input.dataset.setting = key;
      row.appendChild(input);
      return row;
    }
    const input = el('input', 'ctl');
    input.type = 'text';
    input.value = value === undefined ? '' : String(value);
    input.dataset.setting = key;
    row.appendChild(input);
    return row;
  }
  function applySettingsFilter() {
    const filter = document.getElementById('settings-filter');
    const q = filter ? filter.value.trim().toLowerCase() : '';
    document.querySelectorAll('#settings-form [data-setting-key]').forEach(node => {
      node.style.display = !q || (node.dataset.search || '').indexOf(q) >= 0 ? '' : 'none';
    });
  }
  function renderSettingsForm(settings) {
    const form = document.getElementById('settings-form');
    if (!form || !settings || !settings.meta) return;
    form.innerHTML = '';
    const meta = settings.meta;
    const values = settings.values || {};
    Object.keys(meta).forEach(key => form.appendChild(buildSettingRow(key, meta[key] || {}, values[key])));
    settingsDirty = false;
    applySettingsFilter();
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
      if (!baseline) { patch[key] = value; return; }
      const before = baseline[key];
      const changed = meta.type === 'json'
        ? JSON.stringify(value) !== JSON.stringify(before === undefined ? {} : before)
        : value !== before;
      if (changed) patch[key] = value;
    });
    return patch;
  }
  async function refreshSettings() {
    const text = await callTool('workbuddy_settings', {}, 20000);
    const parsed = parseJson(text);
    if (!parsed) throw new Error('设置返回格式异常');
    STATE.settings = parsed;
    renderSettingsForm(STATE.settings);
    renderAccounts();
  }

  /* ── 账号操作 ── */
  const pendingOAuth = {};
  function savePendingOAuth(region, loginId) {
    pendingOAuth[region] = loginId;
    try { sessionStorage.setItem('wbOAuth:' + region, loginId); } catch (e) { /* ignore */ }
  }
  function loadPendingOAuth(region) {
    if (pendingOAuth[region]) return pendingOAuth[region];
    try { return sessionStorage.getItem('wbOAuth:' + region) || ''; } catch (e) { return ''; }
  }
  function clearPendingOAuth(region) {
    delete pendingOAuth[region];
    try { sessionStorage.removeItem('wbOAuth:' + region); } catch (e) { /* ignore */ }
  }
  function accountFailTitle(action) {
    switch (action) {
      case 'set-account': return '切换账号失败';
      case 'remove': return '移除账号失败';
      case 'refresh': return '刷新账号失败';
      case 'reset': return '恢复自动选择失败';
      case 'credits': return '查询积分失败';
      case 'checkin': return '签到失败';
      case 'batch-checkin': return '批量签到失败';
      case 'batch-test': return '批量测试失败';
      case 'growth-redeem': return '成长兑换失败';
      case 'growth-activity': return '点亮活跃失败';
      case 'growth-travel': return '猫猫旅行失败';
      case 'ledger': return '读取积分账本失败';
      case 'edit-alias': return '设置账号别名失败';
      case 'set-alias': return '设置账号别名失败';
      case 'oauth-start': return '发起登录失败';
      case 'oauth-poll': return '查询登录结果失败';
      case 'export': return '导出凭据失败';
      case 'logout': return '退出登录失败';
      case 'import-preview': return '预览导入失败';
      case 'import': return '导入失败';
      default: return '操作失败';
    }
  }
  function batchCheckinSpec(rows) {
    const counts = { claimed: 0, already: 0, skipped: 0, failed: 0 };
    const list = el('div', 'list');
    rows.forEach(row => {
      let label = '失败';
      let tone = 'err';
      let detail = '';
      if (row.status === 'claimed') {
        counts.claimed++;
        label = '已领取';
        tone = 'ok';
        const bits = [];
        if (typeof row.credit === 'number' && row.credit > 0) bits.push('+' + fmtNum(row.credit) + ' 积分');
        if (typeof row.streakDays === 'number' && row.streakDays > 0) bits.push('连续 ' + row.streakDays + ' 天');
        detail = bits.join(' · ');
      } else if (row.status === 'already') {
        counts.already++;
        label = '今日已签到';
        tone = 'neutral';
      } else if (row.status === 'skipped') {
        counts.skipped++;
        label = '已跳过';
        tone = 'warn';
        detail = row.message === 'enterprise accounts have no daily check-in' ? '企业账号无每日签到'
          : (String(row.message || '').includes('read-only') ? '桌面端/导入凭据只读，已跳过' : cleanMessage(row.message));
      } else {
        counts.failed++;
        detail = cleanMessage(row.message || '未知错误');
      }
      list.appendChild(listRow(row.accountName || shortId(row.accountId), detail, [badgeNode(label, tone)]));
    });
    const parts = [];
    if (counts.claimed) parts.push('领取 ' + counts.claimed);
    if (counts.already) parts.push('已签到 ' + counts.already);
    if (counts.skipped) parts.push('跳过 ' + counts.skipped);
    if (counts.failed) parts.push('失败 ' + counts.failed);
    return {
      tone: counts.failed > 0 ? (counts.claimed + counts.already > 0 ? 'warn' : 'err') : 'ok',
      title: rows.length > 0 ? '批量签到完成 · ' + (parts.length > 0 ? parts.join(' · ') : '无结果') : '没有可签到的账号',
      body: rows.length > 0 ? list : null,
    };
  }
  function growthSpec(rows, isActivity) {
    const counts = { done: 0, skipped: 0, failed: 0 };
    const list = el('div', 'list');
    rows.forEach(row => {
      let label = '失败';
      let tone = 'err';
      let detail = '';
      if (row.status === 'done') {
        counts.done++;
        label = isActivity ? '已点亮' : '已兑换';
        tone = 'ok';
        const bits = [];
        if (!isActivity) {
          const tierMatch = textOf(row.message).match(/redeemed\s+([^\s;]+)/);
          if (tierMatch) bits.push('档位 ' + tierMatch[1].replace(/,/g, '、'));
          if (typeof row.credit === 'number' && row.credit > 0) bits.push('+' + fmtNum(row.credit) + ' 积分');
        }
        detail = bits.join(' · ');
      } else if (row.status === 'skipped') {
        counts.skipped++;
        if (row.reason === 'read-only' || String(row.message || '').includes('read-only')) {
          label = '已跳过';
          tone = 'neutral';
          detail = '桌面端/导入凭据只读，请在客户端操作或使用插件 OAuth 账号';
        } else {
          label = isActivity ? '今日已点亮' : '暂无可兑';
          tone = 'neutral';
          if (!isActivity) detail = '暂无可兑换档位';
        }
      } else {
        counts.failed++;
        detail = cleanMessage(row.message || '未知错误');
      }
      list.appendChild(listRow(row.accountName || shortId(row.accountId), detail, [badgeNode(label, tone)]));
    });
    const parts = [];
    if (counts.done) parts.push((isActivity ? '点亮 ' : '兑换 ') + counts.done);
    if (counts.skipped) parts.push('跳过 ' + counts.skipped);
    if (counts.failed) parts.push('失败 ' + counts.failed);
    return {
      tone: counts.failed > 0 ? (counts.done > 0 ? 'warn' : 'err') : 'ok',
      title: (isActivity ? '点亮今日活跃' : '成长兑换') + (rows.length > 0 ? '完成 · ' + (parts.length > 0 ? parts.join(' · ') : '无结果') : '：没有可处理的账号'),
      body: rows.length > 0 ? list : null,
    };
  }
  function travelSpec(rows) {
    const counts = { acted: 0, traveling: 0, skipped: 0, failed: 0 };
    const list = el('div', 'list');
    rows.forEach(row => {
      let label = '失败';
      let tone = 'err';
      const bits = [];
      if (row.status === 'departed') {
        counts.acted++;
        label = '已出发'; tone = 'ok';
        if (row.location) bits.push(row.location);
      } else if (row.status === 'claimed') {
        counts.acted++;
        label = '已领取奖励'; tone = 'ok';
        if (typeof row.credit === 'number') bits.push('+' + fmtNum(row.credit) + ' 积分');
        if (row.location) bits.push('已派出：' + row.location);
      } else if (row.status === 'traveling') {
        counts.traveling++;
        label = '旅行中'; tone = 'info';
        if (row.location) bits.push(row.location);
        if (typeof row.remainingMs === 'number') bits.push('约 ' + Math.max(1, Math.ceil(row.remainingMs / 60000)) + ' 分钟后到达');
      } else if (row.status === 'skipped') {
        counts.skipped++;
        label = '已跳过'; tone = 'neutral';
        bits.push(row.reason === 'no-active-buddy' ? '尚未领养猫咪'
          : row.reason === 'daily-limit-reached' ? '今日旅行次数已用完'
          : cleanMessage(row.message || '跳过'));
      } else {
        counts.failed++;
        bits.push(cleanMessage(row.message || '未知错误'));
      }
      list.appendChild(listRow(row.accountName || shortId(row.accountId), bits.join(' · '), [badgeNode(label, tone)]));
    });
    const parts = [];
    if (counts.acted) parts.push('有动作 ' + counts.acted);
    if (counts.traveling) parts.push('旅行中 ' + counts.traveling);
    if (counts.skipped) parts.push('跳过 ' + counts.skipped);
    if (counts.failed) parts.push('失败 ' + counts.failed);
    return {
      tone: counts.failed > 0 ? (counts.acted + counts.traveling > 0 ? 'warn' : 'err') : 'ok',
      title: rows.length > 0 ? '猫猫旅行完成 · ' + (parts.length > 0 ? parts.join(' · ') : '无结果') : '没有可处理的账号',
      body: rows.length > 0 ? list : null,
    };
  }
  function ledgerResultSpec(region, data, fallbackText) {
    if (!data || typeof data !== 'object') {
      return { tone: 'err', title: '积分账本读取失败', subtitle: cleanMessage(fallbackText || '无法解析返回') };
    }
    if (data.enabled !== true) {
      return {
        tone: 'info',
        title: '积分账本未开启',
        subtitle: '在「设置」里开启' + regionLabel(region) + '积分账本后，查看积分或刷新账号时会自动记录当天快照。',
      };
    }
    const rows = Array.isArray(data.rows) ? data.rows : [];
    const summary = data.summary || {};
    const info = (STATE.regions && STATE.regions[region]) || {};
    const accounts = Array.isArray(info.accounts) ? info.accounts : [];
    const account = accounts.find(item => item.id === data.accountId);
    const isAll = data.scope === 'all';
    const accountName = isAll ? '全部账号' + (typeof data.accountCount === 'number' ? '（' + data.accountCount + ' 个）' : '')
      : (account && account.name ? account.name : (data.accountId ? shortId(data.accountId) : ''));
    if (rows.length === 0) {
      return {
        tone: 'info',
        title: '积分账本暂无记录',
        subtitle: (accountName ? accountName + ' · ' : '') + '开启后点击「查看积分」或「刷新账号与积分」即可记录当天快照。',
      };
    }
    const body = el('div', 'result-stack');
    const badges = el('div', 'credits-meta');
    badges.appendChild(badgeNode('记录 ' + (summary.days || rows.length) + ' 天', 'neutral'));
    badges.appendChild(badgeNode('累计获取 ' + fmtNum(summary.earnedTotal || 0), 'ok'));
    badges.appendChild(badgeNode('累计消耗 ' + fmtNum(summary.spentTotal || 0), 'info'));
    if (typeof summary.expiredTotal === 'number' && summary.expiredTotal > 0) {
      badges.appendChild(badgeNode('累计过期 ' + fmtNum(summary.expiredTotal), 'warn'));
    }
    badges.appendChild(badgeNode('当前余额 ' + fmtNum(summary.latestTotal || 0), 'accent'));
    body.appendChild(badges);
    const list = el('div', 'list');
    const recent = rows.slice(-14).reverse();
    recent.forEach(row => {
      const bits = ['余额 ' + fmtNum(row.total), '获取 +' + fmtNum(row.earned), '消耗 -' + fmtNum(row.spent)];
      if (row.expired) bits.push('过期 -' + fmtNum(row.expired));
      if (row.delta) bits.push('变化 ' + (row.delta > 0 ? '+' : '') + fmtNum(row.delta));
      list.appendChild(listRow(row.day, bits.join(' · ')));
    });
    body.appendChild(list);
    if (rows.length > 14) body.appendChild(el('div', 'hint small', '仅显示最近 14 天；账本文件保留最近 60 天。'));
    const subBits = [];
    if (accountName) subBits.push(accountName);
    subBits.push('共 ' + rows.length + ' 天 · 最多保留 60 天');
    return { tone: 'ok', title: '积分账本', subtitle: subBits.join(' · '), body: body };
  }
  function outcomeMeta(outcome) {
    switch (outcome) {
      case 'ok': return { label: '可用', tone: 'ok' };
      case 'skipped': return { label: '已跳过', tone: 'neutral' };
      case 'model-tier': return { label: '套餐不含该模型', tone: 'warn' };
      case 'rate-limited': return { label: '被限流', tone: 'warn' };
      case 'model-busy': return { label: '模型繁忙', tone: 'warn' };
      case 'out-of-credit': return { label: '积分耗尽', tone: 'err' };
      case 'credential-rejected': return { label: '凭据被拒', tone: 'err' };
      case 'policy-rejected': return { label: '内容策略拒绝', tone: 'warn' };
      case 'channel-rejected': return { label: '网关拒绝提示词', tone: 'warn' };
      case 'model-not-found': return { label: '模型已下线', tone: 'warn' };
      case 'not-found': return { label: '模型不存在', tone: 'warn' };
      case 'account-restricted': return { label: '账号受限', tone: 'err' };
      case 'unavailable': return { label: '连不上上游', tone: 'err' };
      default: return { label: '测试失败', tone: 'err' };
    }
  }
  function batchTestSpec(data) {
    const rows = Array.isArray(data.results) ? data.results : [];
    const list = el('div', 'list');
    let okCount = 0;
    rows.forEach(row => {
      const result = row.result || {};
      const meta = outcomeMeta(result.outcome);
      if (result.outcome === 'ok') okCount++;
      const bits = [];
      if (typeof result.elapsedMs === 'number') bits.push((result.elapsedMs / 1000).toFixed(1) + ' 秒');
      if (result.outcome === 'ok') {
        const m = textOf(result.message).match(/credit\s+([0-9.]+)/i);
        if (m) bits.push('消耗 ' + fmtNum(m[1]) + ' 积分');
      } else {
        if (result.retryAtMs) bits.push('恢复 ' + fmtTime(result.retryAtMs));
        if (typeof result.status === 'number' && result.status > 0) bits.push('HTTP ' + result.status);
        const reason = result.reason || result.message;
        if (reason && !/^credit\s/i.test(textOf(reason))) {
          if (result.outcome === 'skipped' && textOf(reason).includes('read-only')) bits.push('桌面端/导入凭据只读，已跳过');
          else {
            const cleaned = cleanMessage(reason);
            if (cleaned && cleaned !== meta.label) bits.push(cleaned);
          }
        }
      }
      list.appendChild(listRow(row.accountName || shortId(row.accountId), bits.join(' · '), [badgeNode(meta.label, meta.tone)]));
    });
    const subBits = [];
    if (data.model) subBits.push('测试模型 ' + data.model);
    if (typeof data.inputTokens === 'number') subBits.push('约 ' + fmtNum(data.inputTokens) + ' 输入 token');
    return {
      tone: rows.length > 0 && okCount === 0 ? 'warn' : 'ok',
      title: rows.length > 0 ? '批量测试完成 · ' + okCount + '/' + rows.length + ' 个账号可用' : '没有可测试的账号',
      subtitle: subBits.join(' · '),
      body: rows.length > 0 ? list : null,
    };
  }
  async function performAccountAction(region, action, opts) {
    const extra = opts || {};
    const slot = document.querySelector('[data-result="accounts:' + region + '"]');
    const importInput = document.querySelector('[data-import-input="' + region + '"]');
    try {
      if (action === 'edit-alias') {
        const alias = await askInput({
          title: '账号别名',
          message: '给「' + (extra.name || shortId(extra.accountId)) + '」设置本机显示别名（1–32 个字符；留空清除）。\n别名只保存在本机，不会修改上游账号或发送给模型。',
          placeholder: '留空清除别名',
          value: extra.alias || '',
          confirmText: '保存',
        });
        if (alias === null) return;
        setLoading(slot, '正在保存别名…');
        const text = await callTool('workbuddy_set_account_alias', { region: region, accountId: extra.accountId, alias: alias }, 20000);
        const data = parseJson(text);
        const refreshed = await safeRefreshAll();
        const stored = data && typeof data.alias === 'string' ? data.alias : String(alias).trim();
        showResult(slot, noteRefresh({
          tone: 'ok',
          title: stored ? '已设置别名：' + stored : '已清除别名',
          subtitle: '别名仅保存在本机',
        }, refreshed));
        return;
      }
      if (action === 'set-account') {
        setLoading(slot, '正在切换账号…');
        await callTool('workbuddy_set_account', { region: region, accountId: extra.accountId }, 20000);
        const refreshed = await safeRefreshAll();
        showResult(slot, noteRefresh({ tone: 'ok', title: '已切换到 ' + (extra.name || shortId(extra.accountId)), subtitle: '下一个请求生效' }, refreshed));
        return;
      }
      if (action === 'remove') {
        const ok = await askConfirm({
          title: '移除账号',
          message: '从插件 vault 移除「' + (extra.name || shortId(extra.accountId)) + '」？\n仅移除插件的凭据副本，WorkBuddy 桌面端登录不受影响。',
          confirmText: '移除',
          danger: true,
        });
        if (!ok) return;
        setLoading(slot, '正在移除账号…');
        await callTool('workbuddy_remove_account', { region: region, accountId: extra.accountId, confirm: true }, 20000);
        const refreshed = await safeRefreshAll();
        showResult(slot, noteRefresh({ tone: 'ok', title: '已移除账号 ' + (extra.name || shortId(extra.accountId)), subtitle: '仅移除插件的凭据副本，桌面端登录不受影响' }, refreshed));
        return;
      }
      if (action === 'refresh') {
        setLoading(slot, '正在刷新账号与积分…');
        const text = await callTool('workbuddy_accounts', { region: region, withCredits: true }, 120000);
        const parsed = parseJson(text);
        if (!parsed || !parsed[region]) throw new Error('返回格式异常');
        const data = parsed[region];
        if (STATE.regions && STATE.regions[region]) STATE.regions[region].accounts = data.accounts || [];
        if (STATE.settings) {
          STATE.settings.selectedAccount = Object.assign({}, STATE.settings.selectedAccount || {});
          STATE.settings.selectedAccount[region] = data.selectedAccount || '';
        }
        renderAccounts();
        const accounts = data.accounts || [];
        const list = el('div', 'list');
        let total = 0;
        let have = 0;
        let failed = 0;
        accounts.forEach(account => {
          const c = creditsOf(account);
          if (c !== undefined) { total += c; have++; }
          if (account.creditsError) failed++;
          const tags = [];
          if (account.selected === true) tags.push(badgeNode('当前', 'accent'));
          if (account.expiredReadOnly === true) tags.push(badgeNode('过期只读', 'err'));
          const detail = [];
          if (c !== undefined) detail.push(fmtNum(c) + ' 积分');
          else if (account.creditsError) detail.push('积分读取失败');
          if (account.expiresAtMs) detail.push('到期 ' + fmtTime(account.expiresAtMs));
          list.appendChild(listRow(account.name || shortId(account.id), detail.join(' · '), tags));
        });
        showResult(slot, {
          tone: failed > 0 && have === 0 ? 'warn' : 'ok',
          title: '已刷新 ' + accounts.length + ' 个账号' + (have > 0 ? ' · 共 ' + fmtNum(total) + ' 积分' : ''),
          subtitle: failed > 0 ? (failed + ' 个账号积分读取失败') : '',
          body: accounts.length > 0 ? list : null,
        });
        return;
      }
      if (action === 'reset') {
        setLoading(slot, '正在恢复自动选择…');
        await callTool('workbuddy_set_account', { region: region, accountId: '' }, 20000);
        const refreshed = await safeRefreshAll();
        showResult(slot, noteRefresh({ tone: 'ok', title: '已恢复自动选择', subtitle: '后续请求将自动跟随桌面端当前登录' }, refreshed));
        return;
      }
      if (action === 'credits') {
        setLoading(slot, '正在查询积分…');
        const text = await callTool('workbuddy_credits', { region: region }, 30000);
        showResult(slot, creditsResultSpec(region, parseJson(text), text));
        return;
      }
      if (action === 'checkin') {
        setLoading(slot, '正在签到…');
        const text = await callTool('workbuddy_checkin', { region: region }, 30000);
        const data = parseJson(text) || {};
        const credit = typeof data.credit === 'number' ? data.credit : undefined;
        const pieces = [];
        if (typeof data.streakDays === 'number' && data.streakDays > 0) pieces.push('连续签到 ' + data.streakDays + ' 天');
        if (data.isStreakDay === true) pieces.push('连续奖励日');
        showResult(slot, {
          tone: 'ok',
          title: credit !== undefined && credit > 0 ? '签到成功，获得 ' + fmtNum(credit) + ' 积分' : '签到请求已完成',
          subtitle: pieces.join(' · ') || (data && Object.keys(data).length === 0 ? visibleText(text) : ''),
        });
        return;
      }
      if (action === 'batch-checkin') {
        const ok = await askConfirm({
          title: '批量签到',
          message: '为' + regionLabel(region) + '全部本机账号执行每日签到？\n会真实领取奖励；已签到不会重复领取。',
          confirmText: '开始签到',
        });
        if (!ok) return;
        setLoading(slot, '正在批量签到…');
        const text = await callTool('workbuddy_batch_checkin', { region: region }, 120000);
        const data = parseJson(text);
        if (!data || !Array.isArray(data.rows)) {
          showResult(slot, { tone: 'info', title: '批量签到', subtitle: visibleText(text) });
          return;
        }
        showResult(slot, batchCheckinSpec(data.rows));
        return;
      }
      if (action === 'batch-test') {
        const model = await askInput({
          title: '批量账号测试',
          message: '为每个账号发一次真实模型请求（约 25k 输入 token），会消耗少量积分。\n留空使用该区默认测试模型。',
          placeholder: '模型 id（可留空）',
          value: '',
          confirmText: '开始测试',
        });
        if (model === null) return;
        setLoading(slot, '正在批量测试…');
        const args = { region: region };
        if (model.trim() !== '') args.model = model.trim();
        const text = await callTool('workbuddy_batch_test', args, 300000);
        const data = parseJson(text);
        if (!data || !Array.isArray(data.results)) {
          showResult(slot, { tone: 'info', title: '批量测试', subtitle: visibleText(text) });
          return;
        }
        showResult(slot, batchTestSpec(data));
        return;
      }
      if (action === 'growth-redeem' || action === 'growth-activity') {
        const isActivity = action === 'growth-activity';
        if (isActivity) {
          const ok = await askConfirm({
            title: '点亮今日活跃',
            message: '会为每个账号发送一次 ACP 会话点亮今日活跃，消耗少量积分。\n继续？',
            confirmText: '点亮',
          });
          if (!ok) return;
        }
        setLoading(slot, isActivity ? '正在点亮今日活跃…' : '正在兑换成长奖励…');
        const text = await callTool('workbuddy_growth', {
          region: region, action: isActivity ? 'activity' : 'redeem',
        }, isActivity ? 300000 : 120000);
        const data = parseJson(text);
        if (!data || !Array.isArray(data.rows)) {
          showResult(slot, { tone: 'info', title: isActivity ? '点亮今日活跃' : '成长兑换', subtitle: visibleText(text) });
          return;
        }
        showResult(slot, growthSpec(data.rows, isActivity));
        return;
      }
      if (action === 'growth-travel') {
        setLoading(slot, '正在推进猫猫旅行…');
        const text = await callTool('workbuddy_growth', { region: region, action: 'travel' }, 120000);
        const data = parseJson(text);
        if (!data || !Array.isArray(data.rows)) {
          showResult(slot, { tone: 'info', title: '猫猫旅行', subtitle: visibleText(text) });
          return;
        }
        showResult(slot, travelSpec(data.rows));
        return;
      }
      if (action === 'ledger') {
        setLoading(slot, '正在读取积分账本…');
        const text = await callTool('workbuddy_ledger', { region: region }, 20000);
        const data = parseJson(text);
        showResult(slot, ledgerResultSpec(region, data, text));
        return;
      }
      if (action === 'oauth-start') {
        setLoading(slot, '正在获取登录链接…');
        const text = await callTool('workbuddy_oauth_start', { region: region }, 40000);
        const data = parseJson(text);
        if (!data || !data.verificationUri) throw new Error('没有拿到登录链接');
        savePendingOAuth(region, data.loginId || '');
        const body = el('div', 'result-stack');
        body.appendChild(el('div', 'hint', '请复制以下链接到浏览器打开完成登录（点击链接会自动复制），完成后点击「轮询登录结果」。'));
        const box = el('div', 'link-box');
        const loginLink = linkEl(data.verificationUri, data.verificationUri);
        loginLink.addEventListener('click', (event) => {
          event.preventDefault();
          copyText(data.verificationUri, '登录链接已复制，请粘贴到浏览器打开');
        });
        box.appendChild(loginLink);
        const copyBtn = el('button', 'btn sm', '复制链接');
        copyBtn.type = 'button';
        copyBtn.addEventListener('click', () => copyText(data.verificationUri, '登录链接已复制，请粘贴到浏览器打开'));
        box.appendChild(copyBtn);
        body.appendChild(box);
        if (typeof data.expiresIn === 'number') body.appendChild(el('div', 'hint small', '链接约 ' + data.expiresIn + ' 秒内有效'));
        showResult(slot, { tone: 'info', title: '请完成浏览器登录', body: body });
        return;
      }
      if (action === 'oauth-poll') {
        const loginId = loadPendingOAuth(region);
        if (!loginId) {
          showResult(slot, { tone: 'warn', title: '请先点击「网页登录」', subtitle: '获取登录链接并完成浏览器确认后，再轮询结果。' });
          return;
        }
        setLoading(slot, '正在查询登录结果…');
        const text = await callTool('workbuddy_oauth_poll', { region: region, loginId: loginId }, 40000);
        const data = parseJson(text);
        if (data && data.done === true) {
          clearPendingOAuth(region);
          const refreshed = await safeRefreshAll();
          showResult(slot, noteRefresh({
            tone: 'ok',
            title: '登录成功',
            subtitle: data.accountName ? (data.accountName + ' 已保存到插件账号列表') : '账号已保存到插件账号列表',
          }, refreshed));
        } else {
          showResult(slot, { tone: 'info', title: '尚未完成登录', subtitle: '请在浏览器确认后再点一次「轮询登录结果」。' });
        }
        return;
      }
      if (action === 'export') {
        setLoading(slot, '正在导出凭据…');
        const text = await callTool('workbuddy_export_accounts', { region: region }, 60000);
        const data = parseJson(text);
        if (!data || !data.path) {
          showResult(slot, { tone: 'info', title: '导出凭据', subtitle: visibleText(text) });
          return;
        }
        const body = el('div', 'result-stack');
        body.appendChild(pathBox(data.path));
        body.appendChild(el('div', 'hint small', '文件包含令牌，仅当前用户可读，请妥善保管。'));
        showResult(slot, { tone: 'ok', title: '已导出 ' + (data.count || 0) + ' 个账号凭据', body: body });
        return;
      }
      if (action === 'logout') {
        const ok = await askConfirm({
          title: '退出插件登录',
          message: '清除插件自有的' + regionLabel(region) + '凭据副本？\nWorkBuddy 桌面端登录不受影响。',
          confirmText: '清除',
          danger: true,
        });
        if (!ok) return;
        setLoading(slot, '正在清除凭据副本…');
        await callTool('workbuddy_logout', { region: region, confirm: true }, 30000);
        const refreshed = await safeRefreshAll();
        showResult(slot, noteRefresh({ tone: 'ok', title: '已清除插件凭据副本', subtitle: 'WorkBuddy 桌面端登录不受影响' }, refreshed));
        return;
      }
      if (action === 'import-preview' || action === 'import') {
        const raw = String((importInput && importInput.value) || '').trim();
        if (raw === '') throw new Error('请填入 transfer 文件路径或 JSON 文本');
        const args = { region: region };
        if (raw.charAt(0) === '{' || raw.charAt(0) === '[') args.text = raw;
        else args.path = raw;
        if (action === 'import-preview') {
          setLoading(slot, '正在解析凭据文件…');
          const text = await callTool('workbuddy_import_accounts', Object.assign({}, args, { preview: true }), 30000);
          const data = parseJson(text);
          if (!data || !Array.isArray(data.accounts)) {
            showResult(slot, { tone: 'info', title: '导入预览', subtitle: visibleText(text) });
            return;
          }
          const list = el('div', 'list');
          data.accounts.forEach(item => {
            const name = item.nickname || item.email || item.uid || ('账号 ' + (item.index + 1));
            const detail = [];
            if (item.email) detail.push(item.email);
            if (item.uid) detail.push('uid ' + item.uid);
            list.appendChild(listRow(name, detail.join(' · '), [badgeNode(item.hasToken ? '含令牌' : '无令牌', item.hasToken ? 'ok' : 'warn')]));
          });
          showResult(slot, {
            tone: 'info',
            title: '解析到 ' + (data.total || data.accounts.length) + ' 条记录',
            subtitle: '这是预览，尚未写入账号列表。',
            body: data.accounts.length > 0 ? list : null,
          });
          return;
        }
        const ok = await askConfirm({
          title: '导入凭据',
          message: '把凭据导入到' + regionLabel(region) + ' vault？\n导入的账号为只读凭据（不会自动续期）。',
          confirmText: '导入',
        });
        if (!ok) return;
        setLoading(slot, '正在导入账号…');
        const text = await callTool('workbuddy_import_accounts', args, 60000);
        const data = parseJson(text);
        const refreshed = await safeRefreshAll();
        if (!data) {
          showResult(slot, noteRefresh({ tone: 'ok', title: '导入完成', subtitle: visibleText(text) }, refreshed));
          return;
        }
        let body = null;
        if (Array.isArray(data.accountIds) && data.accountIds.length > 0) {
          body = el('div', 'chips');
          data.accountIds.forEach(id => body.appendChild(el('span', 'chip mono', shortId(id))));
        }
        showResult(slot, noteRefresh({
          tone: 'ok',
          title: '已导入 ' + (data.imported || 0) + ' 个账号',
          subtitle: data.skipped ? ('跳过 ' + data.skipped + ' 个') : '账号已保存为只读凭据',
          body: body,
        }, refreshed));
        return;
      }
    } catch (e) {
      showResult(slot, {
        tone: 'err',
        title: accountFailTitle(action),
        subtitle: cleanMessage(friendlyError(e && e.message ? e.message : e)),
      });
    }
  }

  /* ── 模型操作 ── */
  function modelsTextSpec(region, text) {
    const source = textOf(text).trim();
    if (source === '') return { tone: 'info', title: '模型详情', subtitle: '没有内容' };
    const lines = source.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const header = lines[0] || '';
    const list = el('div', 'model-list');
    let count = 0;
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      const m = line.match(/^-\s+([^\s（]+)\s*(?:（([^）]*)）)?(?:\s{2,}(.+))?$/);
      if (!m) continue;
      count++;
      const row = el('div', 'model-row');
      const main = el('div', 'model-main');
      main.appendChild(el('span', 'model-id mono', m[1]));
      if (m[2]) main.appendChild(el('span', 'model-name', m[2]));
      row.appendChild(main);
      const tags = el('div', 'model-tags');
      textOf(m[3]).split(' · ').map(s => s.trim()).filter(Boolean).forEach(bit => {
        let tone = 'neutral';
        if (bit === '已关闭') tone = 'warn';
        else if (bit === '正常' || bit === '空闲') tone = 'ok';
        else if (bit.indexOf('繁忙') >= 0 || bit.indexOf('拥堵') >= 0) tone = 'warn';
        else if (bit.indexOf('可看图') >= 0 || bit.indexOf('折后') >= 0) tone = 'accent';
        else if (bit.indexOf('活动:') === 0) tone = 'accent';
        tags.appendChild(badgeNode(bit, tone));
      });
      row.appendChild(tags);
      list.appendChild(row);
    }
    if (count === 0) return { tone: 'info', title: '模型详情', subtitle: lines.join('  ') };
    let title = '模型详情';
    let subtitle = header;
    const hm = header.match(/^【([^】]+)】(.*)$/);
    if (hm) { title = hm[1] + '模型详情'; subtitle = hm[2].trim(); }
    else if (header) title = header;
    return { tone: 'info', title: title, subtitle: subtitle, body: list };
  }
  function setModelsSpec(text) {
    const lines = textOf(text).split(/\r?\n/);
    const title = (lines[0] || '模型清单已保存').trim();
    const rest = lines.slice(1).join(' ').trim();
    let body = null;
    if (rest !== '') {
      const ids = rest.split(/[\s,，]+/).filter(Boolean);
      if (ids.length > 0) {
        body = el('div', 'chips');
        ids.forEach(id => body.appendChild(el('span', 'chip mono', id)));
      }
    }
    return { tone: 'ok', title: title, body: body };
  }
  async function performModelAction(region, action) {
    const slot = document.querySelector('[data-result="models:' + region + '"]');
    try {
      if (action === 'details') {
        setLoading(slot, '正在读取模型详情…');
        const text = await callTool('workbuddy_models', { region: region, busy: region === 'cn' }, 60000);
        showResult(slot, modelsTextSpec(region, text));
        return;
      }
      if (action === 'enable' || action === 'disable') {
        setLoading(slot, action === 'enable' ? '正在开启供应商…' : '正在关闭供应商…');
        const text = await callTool('workbuddy_set_region', { region: region, enabled: action === 'enable' }, 20000);
        const refreshed = await safeRefreshAll();
        showResult(slot, noteRefresh({ tone: 'ok', title: visibleText(text, action === 'enable' ? '供应商已开启' : '供应商已关闭') }, refreshed));
        return;
      }
      if (action === 'all') {
        setLoading(slot, '正在恢复全部模型…');
        const text = await callTool('workbuddy_set_models', { region: region, all: true }, 30000);
        const refreshed = await safeRefreshAll();
        showResult(slot, noteRefresh(setModelsSpec(text), refreshed));
        return;
      }
      if (action === 'subset') {
        const input = document.querySelector('[data-models-input="' + region + '"]');
        const ids = String((input && input.value) || '').split(/[\s,，]+/).map(s => s.trim()).filter(Boolean);
        if (ids.length === 0) throw new Error('请输入至少一个模型 id');
        setLoading(slot, '正在保存模型清单…');
        const text = await callTool('workbuddy_set_models', { region: region, modelIds: ids }, 30000);
        const refreshed = await safeRefreshAll();
        showResult(slot, noteRefresh(setModelsSpec(text), refreshed));
        return;
      }
    } catch (e) {
      showResult(slot, {
        tone: 'err',
        title: '模型操作失败',
        subtitle: cleanMessage(friendlyError(e && e.message ? e.message : e)),
      });
    }
  }

  /* ── 诊断 ── */
  function diagnosticsSpec(text) {
    const parsed = parseJson(text);
    const logsWrap = document.getElementById('diag-logs-wrap');
    const logsEl = document.getElementById('diag-logs');
    let logLines = [];
    if (parsed) {
      if (Array.isArray(parsed.logTail)) logLines = parsed.logTail.map(String);
      else if (typeof parsed.logTail === 'string') logLines = parsed.logTail.split(/\r?\n/);
    }
    if (logsEl && logsWrap) {
      if (logLines.length > 0) {
        logsEl.textContent = logLines.join('\n');
        logsWrap.hidden = false;
      } else {
        logsEl.textContent = '';
        logsWrap.hidden = true;
      }
    }
    if (!parsed || !parsed.doctor || typeof parsed.doctor !== 'object') {
      return { tone: 'err', title: '诊断失败', subtitle: cleanMessage(text || '无法解析诊断结果') };
    }
    const doc = parsed.doctor;
    if (doc.error) return { tone: 'err', title: '诊断失败', subtitle: cleanMessage(doc.error) };
    const body = el('div', 'result-stack');
    const grid = el('div', 'diag-grid');
    function item(label, value, tone) {
      const box = el('div', 'diag-item');
      box.appendChild(el('div', 'diag-k', label));
      const valClass = 'diag-v' + (tone === 'warn' ? ' warn-text' : tone === 'err' ? ' err-text' : '');
      box.appendChild(el('div', valClass, value === undefined || value === null || value === '' ? '—' : String(value)));
      grid.appendChild(box);
    }
    item('版本', doc.version);
    item('Node', doc.node);
    if (doc.desktopAuthFile) item('桌面端凭据文件', doc.desktopAuthFile.present ? '已找到' : '未找到', doc.desktopAuthFile.present ? '' : 'warn');
    if (doc.atRestDecryption) item('凭据解密', doc.atRestDecryption.available ? '可用' : '不可用', doc.atRestDecryption.available ? '' : 'warn');
    if (doc.hostHeartbeat) item('宿主心跳', doc.hostHeartbeat.processAlive ? '运行中' : '未运行', doc.hostHeartbeat.processAlive ? '' : 'warn');
    if (doc.deviceIdentity) {
      let tier = doc.deviceIdentity.tier || '—';
      if (doc.deviceIdentity.tierSent && doc.deviceIdentity.tierSent !== tier) tier += '（发送 ' + doc.deviceIdentity.tierSent + '）';
      item('设备身份档位', tier);
    }
    const aclRegions = doc.credentialAcl && doc.credentialAcl.regions;
    if (aclRegions && typeof aclRegions === 'object') {
      Object.keys(aclRegions).forEach(region => {
        const acl = aclRegions[region] || {};
        const state = acl.state || 'unknown';
        const good = state === 'protected' || state === 'not-windows' || state === 'ok';
        const neutral = state === 'skipped';
        let value;
        if (state === 'protected' || state === 'ok') value = '已保护';
        else if (state === 'not-windows') value = '非 Windows（0600）';
        else if (state === 'skipped') value = '已跳过' + (acl.protectSkipped ? ' · ' + acl.protectSkipped : '');
        else if (state === 'exposed') {
          value = '权限过宽';
          if (Array.isArray(acl.unexpected) && acl.unexpected.length > 0) value += ' · ' + acl.unexpected.join(', ');
        }
        else if (state === 'unverified' || state === 'failed') value = (state === 'failed' ? '检查失败' : '无法验证') + (acl.reason ? ' · ' + acl.reason : '');
        else value = state;
        if (acl.protectError) value += ' · 修复失败：' + acl.protectError;
        item(regionLabel(region) + '凭据目录', value, good || neutral ? '' : 'warn');
      });
    }
    body.appendChild(grid);
    if (doc.regions && typeof doc.regions === 'object') {
      Object.keys(doc.regions).forEach(region => {
        const accounts = Array.isArray(doc.regions[region]) ? doc.regions[region] : [];
        if (accounts.length === 0) return;
        const section = el('div', 'diag-section');
        section.appendChild(el('div', 'diag-section-title', regionLabel(region) + '账号 · ' + accounts.length));
        const list = el('div', 'list');
        accounts.forEach(account => {
          const tags = [];
          if (account.selected === true) tags.push(badgeNode('当前', 'accent'));
          if (account.source) tags.push(badgeNode(String(account.source), 'neutral'));
          const detail = [];
          if (account.tokenExpiresAt) {
            const ms = Date.parse(account.tokenExpiresAt);
            detail.push('到期 ' + (isNaN(ms) ? account.tokenExpiresAt : fmtTime(ms)));
          }
          list.appendChild(listRow(account.accountName || shortId(account.id), detail.join(' · '), tags));
        });
        section.appendChild(list);
        body.appendChild(section);
      });
    }
    const hints = Array.isArray(doc.hints) ? doc.hints.filter(h => typeof h === 'string' && h.trim() !== '') : [];
    if (hints.length > 0) {
      const ul = el('ul', 'hint-list');
      hints.forEach(h => ul.appendChild(el('li', '', h)));
      body.appendChild(ul);
    }
    return {
      tone: hints.length > 0 ? 'warn' : 'ok',
      title: '诊断完成' + (hints.length > 0 ? ' · ' + hints.length + ' 条提示' : ''),
      subtitle: '已检查登录凭据、解密能力、设备身份与宿主心跳',
      body: body,
    };
  }

  /* ── 整体刷新 ── */
  function updateSummary(regions) {
    const infos = Object.keys(regions || {}).map(r => regions[r]).filter(Boolean);
    const logged = infos.some(info => info.loggedIn === true);
    const expired = infos.some(info => info.credentialExpired === true);
    const summary = document.querySelector('[data-badge="summary"]');
    if (!summary) return;
    summary.textContent = logged ? '至少一区已登录' : expired ? '登录已过期（只读）' : '两区均未登录';
    summary.className = 'badge ' + (logged ? 'ok' : 'warn');
  }
  async function refreshAll() {
    const statusText = await callTool('workbuddy_status', {}, 30000);
    const next = parseJson(statusText);
    if (!next) throw new Error('状态返回格式异常');
    const previousSettings = STATE && STATE.settings;
    STATE = next;
    const regions = next.regions || {};
    Object.keys(regions).forEach(region => applyRegion(region, regions[region]));
    updateSummary(regions);
    if (next.settings) {
      if (settingsDirty && previousSettings) {
        // 保留用户尚未保存的编辑；只同步「账号选择」这类被动状态。
        if (next.settings.selectedAccount) previousSettings.selectedAccount = next.settings.selectedAccount;
        STATE.settings = previousSettings;
      } else {
        renderSettingsForm(next.settings);
      }
    } else if (settingsDirty && previousSettings) {
      STATE.settings = previousSettings;
    }
    renderAccounts();
    const upd = document.getElementById('updated');
    if (upd) upd.textContent = '快照时间 ' + fmtStamp(next.generatedAt || '—');
  }
  async function safeRefreshAll() {
    try { await refreshAll(); return true; } catch (e) { return false; }
  }
  function noteRefresh(spec, ok) {
    if (!ok) spec.subtitle = (spec.subtitle ? spec.subtitle + ' · ' : '') + '界面状态刷新失败，请点底部「刷新状态」重试';
    return spec;
  }
  async function refresh() {
    const btn = document.getElementById('refresh');
    btn.disabled = true;
    btn.textContent = '刷新中…';
    try {
      if (!connected) await connect();
      if (!connected) throw new Error('宿主桥未连接');
      await refreshAll();
    } catch (error) {
      if (!connected) {
        if (connEl) connEl.textContent = '宿主桥不可用，尝试重载…';
        setTimeout(() => {
          try { notify('ui/notifications/size-changed', { width: window.innerWidth, height: document.body.scrollHeight }); } catch (e) { /* ignore */ }
          location.reload();
        }, 400);
      } else {
        toast('刷新失败：' + cleanMessage(friendlyError(error && error.message ? error.message : error)));
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '刷新状态';
    }
  }

  /* ── 事件绑定 ── */
  function switchTab(name) {
    document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === name));
    document.querySelectorAll('.panel').forEach(panel => panel.classList.toggle('active', panel.dataset.panel === name));
  }
  document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  document.getElementById('refresh').addEventListener('click', refresh);

  document.querySelectorAll('[data-acct-action]').forEach(btn => btn.addEventListener('click', () => {
    performAccountAction(btn.dataset.region, btn.dataset.acctAction);
  }));
  document.querySelectorAll('[data-model-action]').forEach(btn => btn.addEventListener('click', () => {
    performModelAction(btn.dataset.region, btn.dataset.modelAction);
  }));

  const filterInput = document.getElementById('settings-filter');
  if (filterInput) filterInput.addEventListener('input', applySettingsFilter);
  const settingsForm = document.getElementById('settings-form');
  if (settingsForm) {
    settingsForm.addEventListener('input', () => { settingsDirty = true; });
    settingsForm.addEventListener('change', () => { settingsDirty = true; });
  }

  const saveBtn = document.getElementById('settings-save');
  if (saveBtn) saveBtn.addEventListener('click', async () => {
    const result = document.getElementById('settings-result');
    try {
      const before = (STATE.settings && STATE.settings.values) || {};
      const patch = collectSettingsPatch(before);
      if (Object.keys(patch).length === 0) {
        showResult(result, { tone: 'info', title: '没有需要保存的修改' });
        return;
      }
      const restartKeys = Object.keys(patch).filter(key => {
        const meta = STATE.settings && STATE.settings.meta && STATE.settings.meta[key];
        if (!meta || meta.restartOnly !== true) return false;
        return JSON.stringify(patch[key]) !== JSON.stringify(before[key]);
      });
      const text = await callTool('workbuddy_settings', { set: patch }, 20000);
      const parsed = parseJson(text);
      if (parsed) STATE.settings = parsed;
      renderSettingsForm(STATE.settings);
      const path = (STATE.settings && STATE.settings.path) || 'settings.json';
      showResult(result, {
        tone: restartKeys.length > 0 ? 'warn' : 'ok',
        title: '设置已保存',
        subtitle: restartKeys.length > 0 ? ('需要重启 ZCode 生效：' + restartKeys.join('、')) : ('已写入 ' + path),
      });
    } catch (e) {
      showResult(result, {
        tone: 'err',
        title: '保存设置失败',
        subtitle: cleanMessage(friendlyError(e && e.message ? e.message : e)),
      });
    }
  });
  const reloadBtn = document.getElementById('settings-reload');
  if (reloadBtn) reloadBtn.addEventListener('click', async () => {
    const result = document.getElementById('settings-result');
    try {
      await refreshSettings();
      showResult(result, { tone: 'ok', title: '已重新读取设置' });
    } catch (e) {
      showResult(result, {
        tone: 'err',
        title: '读取设置失败',
        subtitle: cleanMessage(friendlyError(e && e.message ? e.message : e)),
      });
    }
  });

  const diagBtn = document.getElementById('diag-run');
  if (diagBtn) diagBtn.addEventListener('click', async () => {
    const result = document.getElementById('diag-result');
    setLoading(result, '正在运行诊断…');
    try {
      const text = await callTool('workbuddy_diagnostics', { logLines: 120 }, 60000);
      showResult(result, diagnosticsSpec(text));
    } catch (e) {
      showResult(result, {
        tone: 'err',
        title: '诊断失败',
        subtitle: cleanMessage(friendlyError(e && e.message ? e.message : e)),
      });
    }
  });

  /* ── 初始化 ── */
  renderAccounts();
  if (STATE.settings) renderSettingsForm(STATE.settings);
  const initialRegions = (STATE && STATE.regions) || {};
  Object.keys(initialRegions).forEach(region => applyRegion(region, initialRegions[region]));
  updateSummary(initialRegions);
  const updatedEl = document.getElementById('updated');
  if (updatedEl) updatedEl.textContent = '快照时间 ' + fmtStamp((STATE && STATE.generatedAt) || '—');

  let autoRefreshTimer;
  function armAutoRefresh() {
    if (autoRefreshTimer) clearTimeout(autoRefreshTimer);
    const ms = Number(STATE && STATE.settings && STATE.settings.values && STATE.settings.values.pollIntervalMs) || 300000;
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
  (async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await connect();
      if (connected) return;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  })();
})();
`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>WorkBuddy 接入状态</title>
<style>
  :root {
    --bg: #f4f7fb; --fg: #0f172a; --muted: #64748b;
    --card: #ffffff; --card2: #f8fafc; --line: #e2e8f0;
    --accent: #2563eb; --accent-soft: rgba(37, 99, 235, .12);
    --ok: #15803d; --okbg: #dcfce7;
    --warn: #b45309; --warnbg: #fef3c7;
    --err: #b91c1c; --errbg: #fee2e2;
    --shadow: 0 1px 2px rgba(15, 23, 42, .05), 0 6px 18px rgba(15, 23, 42, .04);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0b1220; --fg: #e6edf7; --muted: #8fa3bd;
      --card: #111b2e; --card2: #162238; --line: #243149;
      --accent: #5b9dff; --accent-soft: rgba(91, 157, 255, .16);
      --ok: #86efac; --okbg: rgba(22, 163, 74, .18);
      --warn: #fcd34d; --warnbg: rgba(217, 119, 6, .18);
      --err: #fca5a5; --errbg: rgba(220, 38, 38, .18);
      --shadow: 0 1px 2px rgba(0, 0, 0, .25), 0 8px 24px rgba(0, 0, 0, .18);
    }
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  html, body { margin: 0; }
  body {
    font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
    padding: 14px; background: var(--bg); color: var(--fg);
    max-width: 920px; margin: 0 auto;
    -webkit-font-smoothing: antialiased;
  }
  h1 { font-size: 15px; margin: 0; letter-spacing: -.1px; }
  h2 { font-size: 14px; margin: 0; }
  h3 { font-size: 12px; margin: 0; }
  .muted { color: var(--muted); }
  .small { font-size: 11px; }
  .mono { font-family: ui-monospace, Consolas, "SFMono-Regular", monospace; }
  .err-text { color: var(--err); }
  .warn-text { color: var(--warn); }

  header.topbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
  .brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .brand-mark {
    width: 34px; height: 34px; border-radius: 11px; flex-shrink: 0;
    display: flex; align-items: center; justify-content: center;
    background: linear-gradient(135deg, #5b9dff, #8b5cf6);
    color: #fff; font-weight: 800; font-size: 15px;
    box-shadow: 0 4px 14px rgba(91, 157, 255, .32);
  }
  .brand-sub { color: var(--muted); font-size: 11px; margin-top: 2px; }
  .top-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .ver { font-size: 11px; color: var(--muted); font-family: ui-monospace, Consolas, monospace; }

  .tabs {
    display: flex; gap: 4px; padding: 4px; margin-bottom: 12px;
    background: var(--card); border: 1px solid var(--line); border-radius: 12px;
    box-shadow: var(--shadow); position: sticky; top: 0; z-index: 5;
  }
  .tab-btn {
    flex: 1; border: 0; background: transparent; color: var(--muted);
    font: inherit; font-size: 12.5px; font-weight: 500; padding: 6px 4px;
    border-radius: 8px; cursor: pointer; transition: background .15s, color .15s;
  }
  .tab-btn:hover { color: var(--fg); }
  .tab-btn.active {
    background: var(--card2); color: var(--accent); font-weight: 600;
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 28%, transparent);
  }
  .panel { display: none; }
  .panel.active { display: block; }

  .card {
    background: var(--card); border: 1px solid var(--line);
    border-radius: 14px; padding: 14px; margin-bottom: 10px;
    box-shadow: var(--shadow);
  }
  .card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .card-title-wrap { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
  .chip-id {
    font-size: 10.5px; color: var(--muted); background: var(--card2);
    border: 1px solid var(--line); border-radius: 6px; padding: 1px 6px;
  }
  .sub { color: var(--muted); font-size: 11.5px; margin-top: 3px; line-height: 1.45; }
  .badges { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; }
  .badge {
    display: inline-flex; align-items: center; font-size: 11px; font-weight: 500;
    padding: 2px 8px; border-radius: 999px; border: 1px solid transparent;
    line-height: 1.5; white-space: nowrap;
  }
  .badge.ok { color: var(--ok); background: var(--okbg); border-color: color-mix(in srgb, var(--ok) 28%, transparent); }
  .badge.warn { color: var(--warn); background: var(--warnbg); border-color: color-mix(in srgb, var(--warn) 28%, transparent); }
  .badge.err { color: var(--err); background: var(--errbg); border-color: color-mix(in srgb, var(--err) 28%, transparent); }
  .badge.info { color: var(--accent); background: var(--accent-soft); border-color: color-mix(in srgb, var(--accent) 28%, transparent); }
  .badge.accent { color: var(--accent); background: var(--accent-soft); border-color: color-mix(in srgb, var(--accent) 35%, transparent); }
  .badge.neutral { color: var(--muted); background: var(--card2); border-color: var(--line); }
  .tag {
    display: inline-flex; align-items: center; font-size: 10px; color: var(--muted);
    border: 1px solid var(--line); border-radius: 5px; padding: 0 5px; line-height: 1.6;
  }
  .tag.warn { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 30%, transparent); background: var(--warnbg); }

  .chips { display: flex; flex-wrap: wrap; gap: 5px; }
  .chip {
    font-family: ui-monospace, Consolas, monospace; font-size: 11px;
    padding: 2px 7px; border-radius: 6px; border: 1px solid var(--line);
    background: var(--card2); color: var(--fg); max-width: 100%; overflow-wrap: anywhere;
  }

  .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; margin-top: 12px; }
  .stat { background: var(--card2); border: 1px solid var(--line); border-radius: 10px; padding: 8px 10px; }
  .stat-k { display: block; color: var(--muted); font-size: 10.5px; margin-bottom: 2px; }
  .stat-v { display: block; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
  .kv-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 4px 14px; padding-top: 8px; }
  .kv { display: flex; justify-content: space-between; gap: 10px; font-size: 12px; padding: 2px 0; min-width: 0; }
  .kv .k { color: var(--muted); flex-shrink: 0; }
  .kv .v { text-align: right; overflow-wrap: anywhere; min-width: 0; }

  details.details-box, details.more, details.json-details {
    border: 1px solid var(--line); border-radius: 10px; background: transparent;
  }
  details.details-box { margin-top: 10px; }
  details.more { margin-top: 10px; }
  details.details-box > summary, details.more > summary, details.json-details > summary {
    cursor: pointer; padding: 8px 10px; color: var(--muted); font-size: 12px;
    user-select: none; list-style-position: inside;
  }
  details.details-box[open] > summary, details.more[open] > summary { color: var(--fg); border-bottom: 1px solid var(--line); }
  .more-body { padding: 10px; }
  .group-label { color: var(--muted); font-size: 11px; margin: 2px 0 6px; }
  .more-body .group-label:not(:first-child) { margin-top: 12px; }

  .toolbar { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; align-items: center; }
  .btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    font: inherit; font-size: 12px; font-weight: 500; padding: 6px 12px;
    border-radius: 8px; border: 1px solid var(--line); background: var(--card2);
    color: var(--fg); cursor: pointer; transition: border-color .15s, color .15s, filter .15s;
    white-space: nowrap;
  }
  .btn:hover { border-color: var(--accent); color: var(--accent); }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  .btn.primary:hover { filter: brightness(1.08); color: #fff; }
  .btn.danger { background: var(--err); border-color: var(--err); color: #fff; }
  .btn.danger:hover { filter: brightness(1.08); color: #fff; }
  .btn.danger-ghost { background: transparent; color: var(--err); border-color: color-mix(in srgb, var(--err) 35%, var(--line)); }
  .btn.danger-ghost:hover { border-color: var(--err); color: var(--err); background: var(--errbg); }
  .btn.ghost { background: transparent; }
  .btn.sm { padding: 4px 9px; font-size: 11.5px; border-radius: 7px; }
  .btn:disabled { opacity: .55; cursor: default; }

  .result-slot { margin-top: 10px; }
  .result-slot:empty { display: none; }
  .result {
    border: 1px solid var(--line); background: var(--card2);
    border-radius: 12px; padding: 10px 12px;
    border-left: 3px solid var(--accent);
  }
  .result.ok { border-left-color: var(--ok); }
  .result.warn { border-left-color: var(--warn); }
  .result.err { border-left-color: var(--err); }
  .result.loading { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 12px; }
  .result-head { display: flex; gap: 8px; align-items: flex-start; }
  .result-icon {
    width: 18px; height: 18px; border-radius: 50%; flex-shrink: 0; margin-top: 1px;
    display: inline-flex; align-items: center; justify-content: center;
    font-size: 11px; font-weight: 700;
    background: var(--accent-soft); color: var(--accent);
  }
  .result.ok .result-icon { background: var(--okbg); color: var(--ok); }
  .result.warn .result-icon { background: var(--warnbg); color: var(--warn); }
  .result.err .result-icon { background: var(--errbg); color: var(--err); }
  .result-titles { min-width: 0; flex: 1; }
  .result-title { font-weight: 600; font-size: 13px; overflow-wrap: anywhere; }
  .result-sub { color: var(--muted); font-size: 11.5px; margin-top: 2px; overflow-wrap: anywhere; }
  .result-body { margin-top: 8px; }
  .result-stack { display: flex; flex-direction: column; gap: 6px; }
  .hint { color: var(--muted); font-size: 12px; line-height: 1.5; }
  .spinner {
    width: 14px; height: 14px; border-radius: 50%; display: inline-block; flex-shrink: 0;
    border: 2px solid color-mix(in srgb, var(--accent) 25%, transparent);
    border-top-color: var(--accent); animation: spin .8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }

  .list { display: flex; flex-direction: column; }
  .list-row { display: flex; align-items: center; gap: 8px; padding: 6px 0; border-top: 1px dashed color-mix(in srgb, var(--line) 75%, transparent); font-size: 12px; }
  .list-row:first-child { border-top: 0; padding-top: 0; }
  .list-row:last-child { padding-bottom: 0; }
  .list-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .list-name { font-weight: 500; overflow-wrap: anywhere; }
  .list-detail { color: var(--muted); font-size: 11px; overflow-wrap: anywhere; line-height: 1.45; }
  .list-badges { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; flex-shrink: 0; }

  .credits-hero { display: flex; align-items: baseline; gap: 6px; }
  .credits-total { font-size: 28px; font-weight: 700; letter-spacing: -.5px; line-height: 1.15; font-variant-numeric: tabular-nums; }
  .credits-unit { color: var(--muted); font-size: 12px; }
  .credits-meta { display: flex; gap: 5px; flex-wrap: wrap; margin-top: 6px; }
  .pkg-list { margin-top: 8px; border-top: 1px solid var(--line); padding-top: 4px; }
  .pkg-row { display: flex; justify-content: space-between; gap: 10px; align-items: center; padding: 5px 0; font-size: 12px; border-top: 1px dashed color-mix(in srgb, var(--line) 70%, transparent); }
  .pkg-row:first-child { border-top: 0; }
  .pkg-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .pkg-name { overflow-wrap: anywhere; }
  .pkg-tags { display: flex; gap: 4px; flex-wrap: wrap; }
  .pkg-val { font-variant-numeric: tabular-nums; font-weight: 600; white-space: nowrap; }

  .link-box, .path-box {
    display: flex; align-items: center; gap: 8px; background: var(--bg);
    border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px;
  }
  .link { color: var(--accent); font-size: 12px; word-break: break-all; text-decoration: none; flex: 1; min-width: 0; }
  .link:hover { text-decoration: underline; }
  .path-text { flex: 1; min-width: 0; font-family: ui-monospace, Consolas, monospace; font-size: 11px; word-break: break-all; }

  .accounts-list { margin-top: 10px; }
  .empty { color: var(--muted); font-size: 12px; padding: 10px; border: 1px dashed var(--line); border-radius: 10px; text-align: center; }
  .acct {
    display: flex; align-items: center; gap: 10px; padding: 10px;
    border: 1px solid var(--line); border-radius: 12px; background: var(--card2);
    margin-top: 8px;
  }
  .acct:first-child { margin-top: 0; }
  .avatar {
    width: 34px; height: 34px; border-radius: 10px; flex-shrink: 0;
    display: flex; align-items: center; justify-content: center;
    background: linear-gradient(135deg, #5b9dff, #8b5cf6);
    color: #fff; font-weight: 700; font-size: 13px;
  }
  .acct-main { flex: 1; min-width: 0; }
  .acct-top { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
  .acct-name { font-weight: 600; font-size: 13px; overflow-wrap: anywhere; }
  .acct-meta { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; color: var(--muted); font-size: 11px; margin-top: 3px; }
  .sid { font-size: 10.5px; color: var(--muted); }
  .sep { opacity: .6; }
  .acct-actions { display: flex; gap: 6px; flex-shrink: 0; flex-wrap: wrap; justify-content: flex-end; }

  .section-block { margin-top: 12px; }
  .section-title { font-size: 11.5px; font-weight: 600; color: var(--muted); margin-bottom: 6px; }
  .model-list { display: flex; flex-direction: column; }
  .model-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 0; border-top: 1px dashed color-mix(in srgb, var(--line) 75%, transparent); font-size: 12px; }
  .model-row:first-child { border-top: 0; padding-top: 0; }
  .model-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .model-id { font-size: 12px; font-weight: 600; overflow-wrap: anywhere; }
  .model-name { color: var(--muted); font-size: 11px; overflow-wrap: anywhere; }
  .model-tags { display: flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }

  #settings-form { margin-top: 6px; }
  .search-input {
    width: 100%; font: inherit; font-size: 12px; background: var(--bg); color: var(--fg);
    border: 1px solid var(--line); border-radius: 9px; padding: 8px 10px; margin-top: 10px;
  }
  .search-input::placeholder, .input-area::placeholder { color: var(--muted); opacity: .8; }
  .setrow { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid var(--line); font-size: 12px; }
  .setrow:first-child { border-top: 0; }
  .set-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .set-title { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .set-desc { color: var(--muted); font-size: 11px; line-height: 1.45; }
  .ctl {
    font: inherit; font-size: 12px; background: var(--bg); color: var(--fg);
    border: 1px solid var(--line); border-radius: 8px; padding: 5px 8px;
    min-width: 120px; max-width: 220px; flex-shrink: 0;
  }
  .switch { position: relative; display: inline-block; width: 38px; height: 22px; flex-shrink: 0; }
  .switch input { opacity: 0; width: 0; height: 0; }
  .slider { position: absolute; inset: 0; background: var(--line); border-radius: 999px; transition: .18s; cursor: pointer; }
  .slider:before {
    content: ''; position: absolute; width: 16px; height: 16px; left: 3px; top: 3px;
    background: #fff; border-radius: 50%; transition: .18s; box-shadow: 0 1px 2px rgba(0, 0, 0, .25);
  }
  .switch input:checked + .slider { background: var(--accent); }
  .switch input:checked + .slider:before { transform: translateX(16px); }
  .setblock { flex-direction: column; align-items: stretch; }
  .json-details { margin-top: 6px; }
  .json-details > summary { padding: 6px 10px; color: var(--accent); }
  .json-details[open] > summary { border-bottom: 1px solid var(--line); }
  .json-details textarea { margin: 8px 10px; width: calc(100% - 20px); }
  .input-area {
    width: 100%; font-family: ui-monospace, Consolas, monospace; font-size: 11px;
    background: var(--bg); color: var(--fg); border: 1px solid var(--line);
    border-radius: 8px; padding: 8px; resize: vertical; line-height: 1.5;
  }

  .diag-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 6px; }
  .diag-item { background: var(--bg); border: 1px solid var(--line); border-radius: 9px; padding: 6px 8px; min-width: 0; }
  .diag-k { color: var(--muted); font-size: 10.5px; }
  .diag-v { font-size: 12px; margin-top: 2px; overflow-wrap: anywhere; }
  .diag-section { margin-top: 10px; }
  .diag-section-title { color: var(--muted); font-size: 11px; font-weight: 600; margin-bottom: 4px; }
  .hint-list { margin: 10px 0 0; padding-left: 18px; color: var(--warn); font-size: 11.5px; line-height: 1.55; }
  .hint-list li { margin-top: 3px; overflow-wrap: anywhere; }
  .log-box {
    margin: 0; padding: 10px; border-top: 1px solid var(--line);
    max-height: 240px; overflow: auto; white-space: pre-wrap; word-break: break-word;
    font-family: ui-monospace, Consolas, monospace; font-size: 11px; line-height: 1.5; color: var(--muted);
  }

  .modal-backdrop {
    position: fixed; inset: 0; z-index: 100; display: flex;
    align-items: center; justify-content: center; padding: 16px;
    background: rgba(2, 6, 23, .58); backdrop-filter: blur(2px);
  }
  .modal-card {
    width: min(420px, 100%); max-height: calc(100vh - 32px); overflow: auto;
    background: var(--card); border: 1px solid var(--line);
    border-radius: 14px; padding: 16px; box-shadow: 0 18px 50px rgba(0, 0, 0, .35);
  }
  .modal-card h3 { margin: 0 0 6px; font-size: 14px; }
  .modal-message { margin: 0; color: var(--muted); font-size: 12.5px; white-space: pre-line; line-height: 1.55; }
  .modal-input {
    width: 100%; margin-top: 10px; font: inherit; font-size: 12px;
    background: var(--bg); color: var(--fg); border: 1px solid var(--line);
    border-radius: 8px; padding: 8px 10px;
  }
  .modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }

  .toast {
    position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%);
    z-index: 120; background: var(--fg); color: var(--bg);
    font-size: 12px; padding: 7px 14px; border-radius: 999px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, .3); max-width: calc(100% - 32px);
  }

  footer.footer { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--line); }
  .conn { font-size: 11px; color: var(--muted); display: inline-flex; align-items: center; gap: 5px; }
  .conn:before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--muted); display: inline-block; }
  .conn.online:before { background: var(--ok); }
  #updated { font-size: 11px; color: var(--muted); margin-left: auto; }

  @media (max-width: 560px) {
    body { padding: 12px; }
    .acct { flex-wrap: wrap; }
    .acct-actions { width: 100%; justify-content: flex-end; }
    .setrow { align-items: flex-start; }
    .ctl { min-width: 110px; max-width: 46%; }
  }
</style>
</head>
<body>
<header class="topbar">
  <div class="brand">
    <div class="brand-mark">W</div>
    <div>
      <h1>WorkBuddy 接入状态</h1>
      <div class="brand-sub">本机登录态 · 模型供应商 · 账号与积分</div>
    </div>
  </div>
  <div class="top-meta">
    ${anyLoggedIn ? badge('至少一区已登录', 'ok', 'summary') : anyExpired ? badge('登录已过期（只读）', 'warn', 'summary') : badge('两区均未登录', 'warn', 'summary')}
    <span class="ver">v${esc(version)}</span>
  </div>
</header>

<nav class="tabs" role="tablist">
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
  <section class="card" style="margin-top:10px">
    <div class="card-head"><h2>已挂载工具</h2></div>
    <div class="chips" id="tools-block" style="margin-top:8px">${toolChips}</div>
  </section>
  <section class="card">
    <details class="details-box" style="margin-top:0;border:0">
      <summary style="padding:0">文件路径</summary>
      <div class="kv-grid">
        ${kv('provider 配置', state?.providerConfigPath ?? '~/.zcode/v2/provider_config.json', true)}
        ${kv('状态目录', state?.stateFile ?? '—', true)}
        ${kv('设置文件', settings?.path ?? '—', true)}
        ${kv('日志', state?.logFile ?? '—', true)}
      </div>
    </details>
  </section>
</section>

<section class="panel" data-panel="accounts">
${order.map(region => accountsCardSkeleton(region)).join('\n')}
</section>

<section class="panel" data-panel="models">
${order.map(region => modelsCardSkeleton(region, state)).join('\n')}
</section>

<section class="panel" data-panel="settings">
  <section class="card">
    <div class="card-head">
      <div>
        <h2>插件设置</h2>
        <div class="sub">设置保存在 <span class="mono">${esc(settings?.path ?? 'settings.json')}</span>；这里修改后立即写入。也可在 ZCode 插件配置（userConfig）里设置默认值（这里显式值优先）。</div>
      </div>
    </div>
    <input class="search-input" id="settings-filter" type="search" placeholder="筛选设置项…">
    <div id="settings-form">${settingsFormHtml(settings)}</div>
    <div class="toolbar">
      <button class="btn primary" type="button" id="settings-save">保存设置</button>
      <button class="btn" type="button" id="settings-reload">重新读取</button>
    </div>
    <div class="result-slot" id="settings-result" hidden></div>
  </section>
</section>

<section class="panel" data-panel="diagnostics">
  <section class="card">
    <div class="card-head">
      <div>
        <h2>诊断</h2>
        <div class="sub">检查登录态、凭据文件、解密能力、设备身份与宿主心跳（只读）</div>
      </div>
    </div>
    <div class="toolbar">
      <button class="btn primary" type="button" id="diag-run">运行诊断</button>
    </div>
    <div class="result-slot" id="diag-result" hidden></div>
    <details class="more" id="diag-logs-wrap" hidden>
      <summary>守护进程日志（最近 120 行）</summary>
      <pre class="log-box" id="diag-logs"></pre>
    </details>
  </section>
</section>

<footer class="footer">
  <button class="btn" id="refresh" type="button">刷新状态</button>
  <span id="conn" class="conn">宿主桥：未连接（当前为快照）</span>
  <span id="updated">快照时间 ${esc(stampText(state?.generatedAt))}</span>
</footer>

<div class="modal-backdrop" id="modal" hidden>
  <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <h3 id="modal-title"></h3>
    <p class="modal-message" id="modal-message"></p>
    <div id="modal-input-wrap" hidden>
      <input class="modal-input" id="modal-input" type="text" autocomplete="off">
    </div>
    <div class="modal-actions">
      <button class="btn" id="modal-cancel" type="button">取消</button>
      <button class="btn primary" id="modal-ok" type="button">确定</button>
    </div>
  </div>
</div>
<div class="toast" id="toast" hidden></div>

<script>
${clientScript}
</script>
</body>
</html>`
}
