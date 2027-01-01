/**
 * Node-free constants and types shared by the Host and browser halves.
 *
 * 参考：dingminhua/dsh-connect-trae（MIT，Copyright (c) 2026 LaoDing）
 *   — 「3 条同源只读路由（usage / models:refresh / accounts:refresh）+ 一份
 *     与浏览器共享的 node-free 类型定义」的 host↔client 桥梁形态来自该项目
 *     （其 `status-paths.ts` 亦如此，并注明沿用
 *     corrinehu/dsh-workbuddy-connect 的 status-route 模式）。
 * 改动：路由路径改用本插件 id；类型字段按 WorkBuddy 上游实际给出的能力
 *   （积分倍率、多模态、推理档位）调整，不保留 trae 的 1M 变体字段。
 *
 * @module dsh-connect-workbuddy/status-paths
 */
import { parseUpstreamResetAt, redactUpstreamText } from "./probe.js";
/** Plugin-owned usage endpoint consumed by its browser half. */
export const WORKBUDDY_USAGE_PATH = '/plugins/dsh-connect-workbuddy/usage';
export const SESSION_ACCOUNT_PATH = '/plugins/dsh-connect-workbuddy/session-account';
/**
 * Per-session, per-region selected credit balance.
 *
 * A protected POST carrying only the live session id. The Host resolves the
 * session's OWN choice (manual preference, automatic binding, or the global
 * account a following session would bill next) and reads credits for that ONE
 * account. It never enumerates account balances and never starts an extra
 * all-account poll; the per-account table stays behind the open panel route.
 */
export const SESSION_ACCOUNT_BALANCE_PATH = '/plugins/dsh-connect-workbuddy/session-account-balance';
/**
 * Private local account-alias endpoint (#541): POST + loopback + session
 * admission. Keys aliases by region + stable account id; never touches the
 * upstream account, credentials, pool order or what the model sees.
 */
export const ACCOUNT_ALIAS_PATH = '/plugins/dsh-connect-workbuddy/account-alias';
/**
 * Per-account credit balances for one region, read ONLY while the composer
 * panel is open.
 *
 * Separate from {@link WORKBUDDY_USAGE_PATH} because its cost is different in
 * kind: the usage document is one upstream read for the selected account, while
 * this is one read PER account in the region. Folding it into the usage route
 * would make every 5-minute refresh pay for a table nobody is looking at, so it
 * is fetched on demand instead — the same principle the pool applies to its
 * per-account figures.
 */
export const WORKBUDDY_ACCOUNT_CREDITS_PATH = '/plugins/dsh-connect-workbuddy/account-credits';
/**
 * The project's public repository.
 *
 * Lives here rather than beside one component because TWO sections link to it
 * now — the model section and the account pool — and a second copy of a URL is
 * a second thing to forget when it moves. Node-free and side-effect free, so it
 * costs nothing on the Host side either.
 */
export const WORKBUDDY_GITHUB_URL = 'https://github.com/dingminhua/dsh-connect-workbuddy';
/**
 * The page where a human claims a benefit: 「套餐与积分」.
 *
 * Named here rather than inline in the card because it is the page the benefit
 * line points at when the plugin itself declines to claim (an unknown campaign
 * kind). One constant keeps that pointer honest if the page moves.
 */
export const WORKBUDDY_PLAN_URL = 'https://www.workbuddy.cn/profile/plans-usage';
/**
 * Plugin-owned benefit claim endpoint: POST + loopback, ONE account per call.
 *
 * A credit grant is a write on a real account, so it carries the same guards as
 * check-in, plus `?accountId=` because the pool can hold accounts this plugin
 * did not pick. There is deliberately no batch action here — see
 * `claimBenefit` and the route handler.
 */
export const WORKBUDDY_BENEFIT_CLAIM_PATH = '/plugins/dsh-connect-workbuddy/benefit/claim';
/** Plugin-owned live model refresh endpoint. */
export const WORKBUDDY_MODELS_REFRESH_PATH = '/plugins/dsh-connect-workbuddy/models/refresh';
/**
 * Plugin-owned PRICE refresh endpoint: re-reads the upstream's multipliers and
 * promotion badges for the models the saved directory already has.
 *
 * A SEPARATE route from {@link WORKBUDDY_MODELS_REFRESH_PATH}, not a parameter on
 * it, because the two make DIFFERENT promises. That one answers "what does the
 * upstream offer now" and may therefore add and withdraw rows; this one answers
 * "what do my existing models cost now" and must never change availability. One
 * route answering both would leave the card unable to tell which of the two it
 * got, and a scheduled job pointed at the wrong one would rewrite the user's
 * roster on a timer.
 *
 * The scheduled runner calls the same Host function; this route exists for the
 * card's "refresh now" button and for a person testing the feature.
 */
export const WORKBUDDY_MULTIPLIERS_REFRESH_PATH = '/plugins/dsh-connect-workbuddy/models/multipliers';
/**
 * Plugin-owned MEDIA model list endpoint (image + video, read from the region's
 * `/v3/config`).
 *
 * Separate from {@link WORKBUDDY_MODELS_REFRESH_PATH} because it answers a
 * different question from a different document projection: the refresh route
 * returns the CHAT roster, from which `selectCliModels` drops every media
 * entry, while this one keeps the `text-to-image`/`image-to-image`/
 * `text-to-video`/`image-to-video` rows the card lists. Read-only and free —
 * it is the same GET the image tool already performs.
 */
export const WORKBUDDY_MEDIA_MODELS_PATH = '/plugins/dsh-connect-workbuddy/media-models';
/** Plugin-owned local account rescan endpoint. */
export const WORKBUDDY_ACCOUNTS_REFRESH_PATH = '/plugins/dsh-connect-workbuddy/accounts/refresh';
/** Plugin-owned daily check-in action endpoint. */
export const WORKBUDDY_CHECKIN_PATH = '/plugins/dsh-connect-workbuddy/checkin';
/**
 * Plugin-owned model probe endpoint.
 *
 * Sends one minimal chat request per named model so the card can answer "is
 * this model usable right now, and if it is limited, when can it be used
 * again?". Lives on the Host because the credential must never reach the
 * browser half.
 */
export const WORKBUDDY_PROBE_PATH = '/plugins/dsh-connect-workbuddy/probe';
/**
 * Plugin-owned OUTPUT-SPEED measurement endpoint (issue #92).
 *
 * Separate from {@link WORKBUDDY_PROBE_PATH} because the two ask opposite
 * questions and cost different amounts: the availability probe sends 25,000
 * input tokens and caps output at one (measured `credit 0.72`), while this one
 * sends ~35 input tokens and caps output at 256 (measured `credit 0.01`–`0.15`).
 * Sharing the route would mean sharing its one-model-per-request cap and its
 * cost wording, and the two would then be wrong for each other.
 */
export const WORKBUDDY_TPS_PATH = '/plugins/dsh-connect-workbuddy/tps';
/**
 * Plugin-owned account-pool endpoint: one batch action per call.
 *
 * `?action=checkin` claims the daily reward for every account of a region;
 * `?action=test` probes every account against the region's target model. Both
 * are POST and loopback-only because both cost something real — check-in writes
 * to the user's account, a probe spends credits.
 *
 * Deliberately ONE endpoint rather than two: the two actions share every
 * guard (method, origin, region, pool-enabled) and differ only in the work, so
 * splitting them would duplicate the guards and invite them to drift apart.
 */
export const WORKBUDDY_POOL_PATH = '/plugins/dsh-connect-workbuddy/pool';
/**
 * Plugin-owned OAuth sign-in endpoint: one session step per call.
 *
 * `?action=start` asks the upstream for a login state and returns the URL to
 * open; `?action=poll` (+ `loginId` in the body) reports whether the user
 * finished, and on success persists the account into the vault. POST +
 * loopback-only like the card's other mutations: the poll carries the login
 * binding, and the Host-side session state must not be settable by another
 * origin.
 */
export const WORKBUDDY_OAUTH_PATH = '/plugins/dsh-connect-workbuddy/oauth';
/** Query parameter selecting which pool batch action a request means. */
export const WORKBUDDY_POOL_ACTION_PARAM = 'action';
/**
 * 设备头设置（「虚拟值 / 真实值」+ 每账号的覆盖参数）。
 *
 * 一条路由两种方法，因为读和写描述的是同一份文档：
 *   - `GET`  → `{ mode, accounts }`，卡片渲染切换项与每行的齿轮状态；
 *   - `POST` → 立即生效（不像账号池那样有草稿）：`{ kind: 'mode', mode }` 或
 *     `{ kind: 'account', accountId, machineId?, sessionId? }`。
 *
 * POST + loopback-only：写的是"这台机器对外声称自己是谁"，和凭据写入同级。
 * 之所以不挂在账号池的 `/pool` 下面：那份草稿是"点保存才生效"的偏好，而这里的
 * 两个动作都是即时生效，混在一条路由里会让"保存"按钮的语义变得说不清。
 */
export const WORKBUDDY_DEVICE_PROFILE_PATH = '/plugins/dsh-connect-workbuddy/device-profile';
/**
 * 真实设备参数（本机安装的桌面端 Turing Shield SDK）的状态与取值。
 *
 * - `GET` → `{ tier, sdk, token }`，`token` 只有掩码与长度；另带 `sdkEnabled`
 *   （总开关的当前值），供卡片画出那个勾选框。
 * - `POST ?action=refresh` → 强制重取一次，再返回同一形状。
 * - `POST ?action=reveal` → `{ token }`，完整值，**只在用户显式点击时**。
 * - `POST ?action=enable|disable` → 写总开关。
 *
 * 为什么把"完整值"单独做成一个动作：这是一枚能代表这台机器的凭据，卡片是
 * 一个会被截图、被贴进 issue 的界面。默认只给掩码，复制/查看各要一次显式动作。
 */
export const WORKBUDDY_DEVICE_SDK_PATH = '/plugins/dsh-connect-workbuddy/device-sdk';
/** Query parameter selecting the POST action. */
export const WORKBUDDY_DEVICE_SDK_ACTION_PARAM = 'action';
/** How long the card waits between polls while the user is scanning. */
export const OAUTH_POLL_INTERVAL_MS = 2_000;
/**
 * The refresh intervals the card offers, in milliseconds.
 *
 * SHARED between the Host (which validates the saved value) and the browser
 * (which renders the dropdown), so the control and its validation cannot drift:
 * a value the dropdown can produce is always a value the Host accepts, and the
 * Host's fallback is always a value the dropdown can show.
 *
 * A CLOSED SET rather than a free number because this interval decides the
 * plugin's upstream request volume — one credits read plus one check-in read per
 * pooled account, per refresh.
 */
export const WORKBUDDY_POLL_INTERVALS_MS = [
    60_000,
    5 * 60_000,
    10 * 60_000,
    30 * 60_000,
    60 * 60_000,
];
/**
 * The default refresh interval: 5 minutes.
 *
 * Moved off the old hard-coded 60 s. A 4-account pool at 60 s costs ~11,520
 * requests a day for figures that move slowly; 5 minutes is a fifth of that and
 * still five times finer than the 30-minute auto check-in heartbeat.
 */
export const WORKBUDDY_DEFAULT_POLL_INTERVAL_MS = 5 * 60_000;
/** Read the OAuth action off a request URL; unknown/absent means undefined. */
export function oauthActionOf(url) {
    const at = url.indexOf('?');
    if (at === -1)
        return undefined;
    const value = new URLSearchParams(url.slice(at + 1)).get(WORKBUDDY_POOL_ACTION_PARAM);
    return value === 'start' || value === 'poll' ? value : undefined;
}
/** Read the pool action off a request URL; unknown/absent means undefined. */
export function poolActionOf(url) {
    const at = url.indexOf('?');
    if (at === -1)
        return undefined;
    const value = new URLSearchParams(url.slice(at + 1)).get(WORKBUDDY_POOL_ACTION_PARAM);
    return value === 'checkin' || value === 'test' || value === 'remove'
        || value === 'growth-redeem' || value === 'growth-activity' || value === 'travel' ? value : undefined;
}
/** Query parameter naming ONE pool account a per-row request addresses. */
export const WORKBUDDY_POOL_ACCOUNT_PARAM = 'accountId';
/**
 * Plugin-owned account transfer endpoint: the batch export / import of
 * credentials between machines and between tools of the SAME format family.
 *
 * `?action=export` POSTs account ids, answers a JSON ARRAY of credential
 * records; `?action=preview` POSTs file text, answers a token-free listing;
 * `?action=import` POSTs file text plus selected indexes, merges into the
 * vault. POST + loopback-only like every other mutation: the file content is
 * arbitrary user data and export carries token material.
 */
export const WORKBUDDY_TRANSFER_PATH = '/plugins/dsh-connect-workbuddy/transfer';
/**
 * The CLI route's live turns, for the composer readout.
 *
 * A GET with no parameters and no region: a live turn is not scoped to a
 * credential region (it is one spawned process), and the chip polls this on an
 * interval, so it must stay cheap — the handler reads an in-memory board and
 * serializes it, touching no upstream and no disk.
 *
 * The document is `{ turns: LiveTurnView[], serverTime: number }`. `serverTime`
 * is the host's clock at serialization so the browser can derive an age from
 * `startedAt` without trusting the two clocks to agree.
 */
export const WORKBUDDY_CLI_LIVE_PATH = '/plugins/dsh-connect-workbuddy/cli-live';
/**
 * Plugin-owned read-only endpoint for the local credit ledger.
 *
 * The ledger is written by the Host itself whenever the usage document is read
 * (one snapshot per local day; see `src/ledger-store.ts`). This route never
 * touches the upstream and never writes — a panel poll must not cost a request
 * or grow the ledger.
 */
export const WORKBUDDY_LEDGER_PATH = '/plugins/dsh-connect-workbuddy/ledger';
/**
 * Query parameter selecting which account ledgers the statistics route reads.
 *
 * Only `all` is recognized (`WORKBUDDY_LEDGER_SCOPE_ALL`): it aggregates every
 * local account ledger of the requested region. Any other or absent value keeps
 * the per-account behavior driven by `WORKBUDDY_POOL_ACCOUNT_PARAM`.
 */
export const WORKBUDDY_LEDGER_SCOPE_PARAM = 'scope';
/** The scope value that aggregates every local account ledger of a region. */
export const WORKBUDDY_LEDGER_SCOPE_ALL = 'all';
/** Read the transfer action off a request URL; unknown/absent means undefined. */
export function transferActionOf(url) {
    const at = url.indexOf('?');
    if (at === -1)
        return undefined;
    const value = new URLSearchParams(url.slice(at + 1)).get(WORKBUDDY_POOL_ACTION_PARAM);
    return value === 'export' || value === 'preview' || value === 'import' ? value : undefined;
}
/** Read the per-row account id off a request URL, when the action takes one. */
export function poolAccountIdOf(url) {
    const at = url.indexOf('?');
    if (at === -1)
        return undefined;
    const value = new URLSearchParams(url.slice(at + 1)).get(WORKBUDDY_POOL_ACCOUNT_PARAM);
    return value !== null && value !== '' ? value : undefined;
}
/** Address one region's pool endpoint with an action. */
export function withWorkBuddyRegionAndAction(path, region, action) {
    return `${withWorkBuddyRegion(path, region)}&${WORKBUDDY_POOL_ACTION_PARAM}=${action}`;
}
/**
 * Address one region's endpoint for ANY route that dispatches on `action`.
 *
 * The OAuth and transfer routes reject a request with no action (400), so
 * their callers must build the URL here rather than with
 * {@link withWorkBuddyRegion} — a request missing the parameter fails the same
 * way whether the omission was a mistake or not.
 */
export function withWorkBuddyRouteAction(path, region, action) {
    return `${withWorkBuddyRegion(path, region)}&${WORKBUDDY_POOL_ACTION_PARAM}=${action}`;
}
/** Query parameter naming the region a card request addresses. */
export const WORKBUDDY_REGION_PARAM = 'region';
/** Every region, in card tab order. */
export const WORKBUDDY_REGIONS = ['cn', 'global'];
/**
 * Address one region's status route. The two regions are separate provider
 * stacks; every card request carries the region whose tab the user is on.
 */
export function withWorkBuddyRegion(path, region) {
    return `${path}?${WORKBUDDY_REGION_PARAM}=${region}`;
}
/**
 * Query parameter selecting how much of a status document the Host assembles.
 *
 * The card's first paint only needs what local state already knows; live
 * figures (credit, check-in, per-account readings) arrive through the SAME
 * route once they have been measured. See {@link WORKBUDDY_DETAIL_FAST}.
 */
export const WORKBUDDY_DETAIL_PARAM = 'detail';
/**
 * The `detail` value asking for the first-paint document.
 *
 * Absent means the full document, which is what every earlier caller asks for
 * and what the route keeps answering — the parameter only ever ADDS a cheap
 * mode, it never changes an existing one.
 */
export const WORKBUDDY_DETAIL_FAST = 'fast';
/**
 * Address one region's status route for its first-paint document.
 *
 * The Host answers this from local state only (no upstream read, no token
 * refresh), so a slow billing endpoint cannot decide when the account list
 * appears. The card paints it first and then upgrades the same snapshot from
 * the full document.
 */
export function withWorkBuddyRegionFastDetail(path, region) {
    return `${withWorkBuddyRegion(path, region)}&${WORKBUDDY_DETAIL_PARAM}=${WORKBUDDY_DETAIL_FAST}`;
}
/**
 * Whether a status-route URL asks for the first-paint document.
 *
 * Only the exact `fast` value is recognized: an unknown or misspelled value
 * degrades to the full document, which is what every earlier caller already
 * gets. A typo must never produce an emptier panel than no parameter at all.
 */
export function fastDetailOf(url) {
    const at = url.indexOf('?');
    if (at === -1)
        return false;
    return new URLSearchParams(url.slice(at + 1)).get(WORKBUDDY_DETAIL_PARAM) === WORKBUDDY_DETAIL_FAST;
}
/**
 * Read the region parameter off a status-route URL. Absent means the domestic
 * tab (`cn`); a present-but-unknown value returns undefined so the route can
 * answer 400 instead of guessing.
 */
export function regionOfStatusUrl(url) {
    const at = url.indexOf('?');
    const value = at === -1 ? null : new URLSearchParams(url.slice(at + 1)).get(WORKBUDDY_REGION_PARAM);
    if (value === null || value === '')
        return 'cn';
    return WORKBUDDY_REGIONS.includes(value) ? value : undefined;
}
/**
 * Narrow a settings value to the `regions` map. Accepts EITHER the whole
 * settings section (the Host's resolved `Config`) OR the `regions` map itself,
 * and unwraps the former. This tolerance is deliberate: passing the whole
 * section where the map was expected was a real shipped bug in the sibling
 * project — the lookup then read `section['cn']` (absent), so the card's
 * checkbox reported `true` forever and clicking it appeared to do nothing even
 * though the write succeeded.
 *
 * The resolved section delivers `regions` as a `{get(): T}` LIVE reference, and
 * a live reference is `typeof === 'object'` and not an array — so it passes a
 * naive object check and gets returned as if it were the map. Every lookup on
 * it is then `undefined`: the enabled flag reads back as "on" forever (the very
 * symptom described above), and a merge that spreads this map silently drops
 * the region it was not editing. Unwrap before narrowing.
 *
 * THE HOP IS CONDITIONAL, and that is the whole point (a saved manual pool
 * order "disappearing"). "Has a `regions` key" is NOT sufficient evidence that
 * the caller passed the whole section: the `regions` MAP can legitimately carry
 * a `regions` key of its own, because an earlier build could write a sibling
 * field name into it — a live profile was found with `accounts`, `regions` and
 * `cliBridge` sitting beside `cn` / `global`. Hopping there means reading a
 * DIFFERENT, older copy of the same region: measured, the same document returned
 * `['c','a','b']` when read as a section and `[]` when read as a map. So a value
 * counts as the whole section only when it shows a key that is neither a region
 * id nor a known sibling — i.e. it looks like a settings document. A plain (or
 * dirty) `cn` / `global` map is returned as-is.
 *
 * THE RESULT IS HEALED, not merely narrowed — see {@link healedRegionsMap}.
 * Returning the map "as-is" is what let a corrupted document keep reading as
 * half-empty: the field held `cn` at level 0 and `global` only one level down,
 * so every `global` question answered "never configured" even though the file
 * still had the answer. Reads and writes both come through here, so healing
 * here fixes both halves at once (the Host's `regionStateOf`, the card's
 * `nextRegion*` write bases, and the catalog repair's write).
 */
export function regionsMapOf(value) {
    // FAST PATH, and it is load-bearing for latency: the Host's `regionStateOf`
    // comes through here on every request (pool switch, model selection, catalog,
    // credit gate), and the slow path DEEP-COPIES the whole field — including a
    // 28-model directory per region. Measured on that shape: 11 µs per call
    // against 0.05 µs for the bare lookup it replaced, i.e. a real regression on
    // an interactive path for a field that is clean in every profile this bug
    // never touched.
    //
    // A field is already healed when it has no nested `regions` copy and no
    // sibling-field names; then it can be returned as the object it is. This is
    // sound because only the FIELD is declared volatile — the slots inside it are
    // stored plain data, so there is no nested live reference for the deep copy to
    // peel (that is what the section-level `accounts` / `regions` references need,
    // and those are handled by the slow path).
    const peeled = peelLiveReference(value);
    if (typeof peeled === 'object' && peeled !== null && !Array.isArray(peeled)) {
        const candidate = peeled;
        if (!isRecord(candidate['regions']) && !carriesForeignKey(candidate))
            return candidate;
    }
    const unwrapped = unwrapVolatileDeep(value);
    if (typeof unwrapped !== 'object' || unwrapped === null || Array.isArray(unwrapped))
        return {};
    const record = unwrapped;
    const nested = record['regions'];
    if (typeof nested !== 'object' || nested === null || Array.isArray(nested)) {
        return healedRegionsMap(record);
    }
    // Both shapes are objects and both may carry `regions`. Decide by asking which
    // one IS a region map: a map's keys are region ids (possibly plus stray
    // sibling names left by an old writer). If the OUTER object has at least one
    // region id, it is the map — hopping would land on a different, older copy of
    // the same region (measured: `['c','a','b']` as a section, `[]` as a map).
    return healedRegionsMap(hasRegionKey(record) ? record : nested);
}
/** `value` with ONE `{get(): T}` live reference peeled, exactly like a read. */
function peelLiveReference(value) {
    if (value === null || typeof value !== 'object')
        return value;
    const get = value.get;
    return typeof get === 'function' ? get() : value;
}
/** Whether the object carries a sibling-field name where a region id belongs. */
function carriesForeignKey(record) {
    return Object.keys(record).some(key => REGION_MAP_FOREIGN_KEYS.has(key));
}
/**
 * Names that belong to the settings SECTION (`Config` in `src/index.ts`) or to
 * one region SLOT (`regionStateConfig`) — never to the `regions` map.
 *
 * They are the signature of a data-loss bug and the list that undoes it. From
 * 5.4.0 to 5.5.0 `mergeRegionCatalog` was handed the WHOLE settings section but
 * read it as the `regions` field, so every boot's directory repair wrote
 * `{ accounts, regions, cliBridge }` INTO the field — replacing the region map
 * and burying the real one under a `regions` key. A live profile ended up five
 * levels deep (one per startup) and 258 KB of duplicated slots.
 *
 * Neither a region id (`cn` / `global`) nor any future one can collide with
 * these names, so removing them from the map is safe, idempotent, and does not
 * discard a region that a newer build might add.
 */
const REGION_MAP_FOREIGN_KEYS = new Set([
    // The section's own fields.
    'authFile', 'accountId', 'accounts', 'regions', 'cliBridge',
    // One region slot's fields.
    'enabled', 'showCreditsInMainUi', 'compactComposer', 'creditPosition', 'lastCatalog',
    'enabledModelIds', 'imageModelIds', 'imageToolEnabled', 'preferredImageModel', 'offModelIds',
    'contextBudgets', 'defaultThinkingEfforts', 'pool',
]);
/** A non-null, non-array object: the only shape a slot or a level can have. */
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/** Whether a map carries at least one real region id. */
function hasRegionKey(map) {
    return Object.keys(map).some(key => WORKBUDDY_REGIONS.includes(key));
}
/**
 * How much USER CONFIG one candidate slot actually carries.
 *
 * Used only when the map lost a region and the copies left at different depths
 * disagree — and they do: the bug's own directory repair wrote a slot that held
 * nothing but `lastCatalog` (it started from a map where the region was already
 * missing), while the copy further down still holds the pool the user had
 * checked in. "Shallowest wins" would therefore resurrect the EMPTY one and
 * throw away the real configuration. Depth is not age in this wreckage; CONTENT
 * is the only usable signal.
 *
 * Deliberately counts only non-default, user-authored values: resolved slots
 * carry every schema default, so a slot's key count says nothing.
 */
function slotConfigWeight(slot) {
    let weight = 0;
    const pool = slot['pool'];
    if (isRecord(pool)) {
        if (pool['enabled'] === true)
            weight += 4;
        if (Array.isArray(pool['memberAccountIds']) && pool['memberAccountIds'].length > 0)
            weight += 4;
        if (Array.isArray(pool['orderAccountIds']) && pool['orderAccountIds'].length > 0)
            weight += 2;
        if (typeof pool['targetModelId'] === 'string' && pool['targetModelId'] !== '')
            weight += 2;
        if (typeof pool['probeInputTokens'] === 'number' && pool['probeInputTokens'] > 0)
            weight += 1;
    }
    for (const key of ['enabledModelIds', 'imageModelIds', 'offModelIds']) {
        const list = slot[key];
        if (Array.isArray(list) && list.length > 0)
            weight += 1;
    }
    const budgets = slot['contextBudgets'];
    if (isRecord(budgets) && Object.keys(budgets).length > 0)
        weight += 1;
    // Opt-outs are user decisions too, and the defaults are all `true` / `false`.
    if (slot['enabled'] === false)
        weight += 1;
    if (slot['showCreditsInMainUi'] === false)
        weight += 1;
    if (slot['compactComposer'] === true)
        weight += 1;
    if (slot['imageToolEnabled'] === true)
        weight += 1;
    if (typeof slot['preferredImageModel'] === 'string' && slot['preferredImageModel'] !== '')
        weight += 1;
    return weight;
}
/**
 * The `regions` map with a corrupted document's wreckage removed.
 *
 * Two repairs, both keyed on the bug's signature (a foreign key or a nested
 * `regions` copy) so a HEALTHY map passes through untouched:
 *
 *  1. DROP every key that names a section field or a slot field. Those are the
 *     copies the bug wrote; keeping them means the next save carries them
 *     forward forever.
 *  2. RECOVER a region this level does not have from the copies buried beneath
 *     it. A region that IS here is never replaced — the outer copy is the one
 *     the surviving writers have been updating, and re-reading a stale inner
 *     copy over it is exactly the defect the shape rule above was fixed for.
 *
 * Recovery exists because `global` in the measured profile lived ONLY one level
 * down: without it, the host reads that region as "never configured" and the
 * first write after the fix would delete the user's international pool outright.
 *
 * Among the buried copies of a MISSING region, the one carrying the most user
 * configuration wins rather than the shallowest — see {@link slotConfigWeight}:
 * the bug's own directory repair left `{ lastCatalog }` slots that look newer
 * but hold nothing, one level above the copy with the pool still in it.
 */
function healedRegionsMap(map) {
    const healed = {};
    for (const [key, slot] of Object.entries(map)) {
        if (REGION_MAP_FOREIGN_KEYS.has(key))
            continue;
        healed[key] = slot;
    }
    const recovered = {};
    let deeper = map;
    // Bounded: the measured profile was five levels deep. A number rather than
    // `while (true)` because a self-referencing object is representable in a
    // settings document and this function must never hang a read.
    for (let depth = 0; depth < 8; depth += 1) {
        const nested = deeper['regions'];
        if (!isRecord(nested))
            break;
        for (const region of WORKBUDDY_REGIONS) {
            // PRESENT at this level — by key, not by shape: an emptied slot is stored
            // as `null` (schemastery simplifies `{}` to `null`), and that is an
            // explicit "nothing configured". Recovering over it would resurrect a pool
            // the user had cleared, so presence alone is what protects the outer copy.
            if (region in map)
                continue;
            const candidate = nested[region];
            if (!isRecord(candidate))
                continue;
            const weight = slotConfigWeight(candidate);
            const best = recovered[region];
            // `>` not `>=`: on equal weight the shallower copy stays, which makes the
            // choice stable and prefers the copy written most recently.
            if (best === undefined || weight > best.weight)
                recovered[region] = { slot: candidate, weight };
        }
        deeper = nested;
    }
    for (const [region, entry] of Object.entries(recovered))
        healed[region] = entry.slot;
    return healed;
}
/**
 * Whether the stored `regions` FIELD still carries the debris described at
 * {@link REGION_MAP_FOREIGN_KEYS}.
 *
 * Pass the field itself (`Config['regions']`), not the whole section: the
 * section legitimately has `accounts` / `cliBridge` beside `regions`, so asking
 * that question of a section would always answer "corrupt".
 *
 * The catalog repair uses it to write even when the model directory already
 * matches: without that, a profile whose directory is in agreement would never
 * be cleaned — the very shape that made the pool look unsaved would outlive the
 * fix that stops producing it.
 */
export function regionsFieldIsCorrupt(value) {
    const unwrapped = unwrapVolatileDeep(value);
    if (!isRecord(unwrapped))
        return false;
    return Object.keys(unwrapped).some(key => REGION_MAP_FOREIGN_KEYS.has(key));
}
/** One region's stored slot as a plain object; any other shape reads as empty. */
function regionSlotOf(value, region) {
    const slot = regionsMapOf(value)[region];
    return typeof slot === 'object' && slot !== null && !Array.isArray(slot)
        ? slot
        : {};
}
/**
 * Whether one region's provider is switched on. Opt-out semantics: only an
 * explicit `false` disables it, so a config written before this switch existed
 * (and the pre-region-split flat fields, which never carry `enabled`) keep both
 * providers running exactly as before. The Host reads the same rule through
 * `regionStateOf`, so card and Host can never disagree about a region's state.
 *
 * `value` may be the whole settings section or the `regions` map (see
 * {@link regionsMapOf}).
 */
export function regionEnabledOf(value, region) {
    return regionSlotOf(value, region)['enabled'] !== false;
}
/** Build the next `regions` settings value for a signed-in tab's save. */
export function nextRegionSlots(regions, region, slot) {
    const base = typeof regions === 'object' && regions !== null && !Array.isArray(regions)
        ? regions
        : {};
    return { ...base, [region]: slot };
}
/**
 * Build the next `regions` settings value for a provider on/off toggle. ONLY
 * the target region's `enabled` flag changes: every other field of that slot
 * (its directory, selection, image opt-ins, context budgets) and every other
 * region's slot are carried over verbatim, so switching a provider off never
 * discards the user's model picks and switching it back on restores them.
 *
 * This is deliberately separate from {@link nextRegionSlots}: that helper
 * writes a whole slot from a signed-in tab's draft, while this one must work
 * for a region that is signed OUT — which is precisely the region a user wants
 * to switch off (no international install, no international account).
 *
 * `value` may be the whole settings section or the `regions` map; the RETURN
 * value is always the `regions` map, i.e. exactly what `settingsScope.set(
 * 'regions', ...)` needs.
 */
/**
 * Build the next `regions` settings value for a MODEL-LIST save.
 *
 * The model save replaces a region slot wholesale, so the merge has to start
 * from the EXISTING slot rather than from a fresh object: the pool's
 * preferences live in that same slot, and a save that omitted them would delete
 * settings the user configured elsewhere in the card. Every writer that owns
 * only part of a slot goes through a helper like this one.
 */
export function nextRegionModels(value, region, models) {
    return nextRegionSlots(regionsMapOf(value), region, {
        ...regionSlotOf(value, region),
        ...models,
    });
}
/**
 * An older card replaces the pool without knowing these two CN switches.
 * Keep only omitted switches, not arbitrary nested keys: an explicit false
 * must win, and owners of maps must still be able to remove entries.
 */
export function preserveCascadeSwitches(previous, pool) {
    if (!isRecord(previous))
        return pool;
    const next = { ...pool };
    for (const key of ['cascadeGuard', 'autoWaitForReset']) {
        if (next[key] === undefined && typeof previous[key] === 'boolean')
            next[key] = previous[key];
    }
    return next;
}
/**
 * Build the next `regions` settings value for a POOL-PREFERENCES save.
 *
 * Same reasoning as {@link nextRegionModels}: the pool is one field of a slot
 * that also holds the model list, so the merge starts from the existing slot.
 */
export function nextRegionPool(value, region, pool) {
    const slot = regionSlotOf(value, region);
    return nextRegionSlots(regionsMapOf(value), region, {
        ...slot,
        pool: region === 'cn' ? preserveCascadeSwitches(slot.pool, pool) : pool,
    });
}
export function nextRegionEnabled(value, region, enabled) {
    return nextRegionSlots(regionsMapOf(value), region, { ...regionSlotOf(value, region), enabled });
}
/**
 * Build the next `regions` FIELD carrying one region's CN gateway override
 * (issue #220).
 *
 * Same whole-slot merge as every other helper here: only `cnBase` changes, so
 * setting a host cannot drop the model directory, the pool preferences or the
 * switches that share this slot. An empty string is written as-is rather than
 * deleting the key — it means "back to the built-in gateway", which must survive
 * a read-back, and `resolveCnGateway('')` already reads both the same way.
 */
export function nextRegionCnBase(value, region, cnBase) {
    return nextRegionSlots(regionsMapOf(value), region, { ...regionSlotOf(value, region), cnBase });
}
/**
 * Read one region's saved CN gateway override, or `''` when it has none.
 *
 * Deliberately tolerant of a non-string: the settings mirror can hold whatever a
 * previous version wrote, and throwing here would take out the whole capabilities
 * panel over one malformed field. A value that is not a string is treated as
 * "not configured", which is exactly how `resolveCnGateway` treats it.
 */
export function regionCnBaseOf(value, region) {
    const slot = regionSlotOf(value, region);
    const raw = slot['cnBase'];
    return typeof raw === 'string' ? raw : '';
}
/**
 * The per-region account SELECTIONS map (`Config.accounts`), as plain data.
 *
 * `value` may be the whole settings SECTION or the `accounts` FIELD: `describe()`
 * hands back the section with volatile fields as live references, and a blind
 * spread of that leaks the `get()` function into a write payload — the settings
 * service then refuses the whole save with `found a function at $.ops[0].value.get`
 * (measured at the card's save endpoint, `src/web-status.ts`). Unwrapping first is
 * what makes the merge carry data and not behaviour.
 *
 * The map is recognised by its KEYS, not by its shape: only region ids can appear
 * in it, while a section always carries at least one non-region key (`authFile`,
 * `regions`, `cliBridge`). Same direction as {@link regionsMapOf} chose for the
 * reason documented there — a nested copy is a DIFFERENT, older value, so the
 * outer object's own keys decide what it is.
 */
export function accountsMapOf(value) {
    const unwrapped = unwrapVolatileDeep(value);
    if (!isRecord(unwrapped))
        return {};
    if (hasRegionKey(unwrapped))
        return unwrapped;
    const nested = unwrapVolatileDeep(unwrapped['accounts']);
    return isRecord(nested) ? nested : {};
}
/**
 * Build the next `accounts` FIELD for one region's selection.
 *
 * ONLY the target region's key changes; the sibling region is carried over
 * verbatim. `accounts` is a flat two-key map that BOTH regions write, so a
 * whole-field write that rebuilt it from one caller's view would drop the other
 * region's pin — the failure mode every other `next*` helper in this file exists
 * to prevent, in a field that is easier to clobber because it looks trivial.
 *
 * The value is written as given, including `''`. That distinction is load-bearing
 * and not a detail: `''` is the Clear sentinel ("this region follows the app's
 * current sign-in"), while an ABSENT key means "never configured" and still falls
 * back to the legacy flat `accountId` — see `selectAccountFor`. A helper that
 * deleted the key to "clear" a region would silently re-bind it to whichever
 * account the legacy field names.
 */
export function nextAccountsSelection(value, region, accountId) {
    return { ...accountsMapOf(value), [region]: accountId };
}
/**
 * Whether one region's selection is PERSISTENTLY bound to this account id.
 *
 * THE QUESTION {@link nextAccountsSelection} MUST ANSWER BEFORE WRITING. Two
 * persisted sources can pin an account, and clearing only the obvious one leaves
 * the other in place:
 *
 * 1. `accounts[region]` — the per-region slot, the current spelling.
 * 2. the deprecated flat `accountId`, which `selectAccountFor` falls back to for
 *    the ONE region the startup scan attributed it to (`legacyAccountRegion`) and
 *    only when that region's slot is ABSENT. A pre-split profile therefore pins
 *    its account through field 2 while field 1 holds nothing at all — and that
 *    is precisely a profile whose user can remove an account and inherit an
 *    orphaned pin.
 *
 * `accounts[region] === ''` answers `false` even when the id matches nothing: the
 * sentinel means "this region follows the app's current sign-in", which already
 * cannot point at a dead account, so there is nothing to clear and a write would
 * be noise (and a needless settings round trip).
 *
 * @param value the resolved settings section, or the `accounts` field.
 * @param region the region whose pin is being questioned.
 * @param accountId the account about to be removed.
 * @param legacyAccountId the deprecated flat `accountId`, read as persisted.
 * @param legacyRegion which region the startup scan attributed that flat id to.
 */
export function regionPinsAccount(value, region, accountId, legacyAccountId, legacyRegion) {
    const configured = accountsMapOf(value)[region];
    if (configured !== undefined)
        return configured === accountId;
    return legacyAccountId !== undefined
        && legacyAccountId === accountId
        && legacyRegion === region;
}
/**
 * Whether one region's sidebar credit line is shown. Opt-out: only an explicit
 * `false` hides it, so a config written before this switch existed keeps the
 * line visible exactly as a fresh install does.
 *
 * Per-REGION by construction (it reads one region's slot), which is the point:
 * WB CN and WB AI are separate accounts on separate gateways, so "show credits"
 * is not one decision. `value` may be the whole settings section or the
 * `regions` map itself.
 */
export function regionCreditsShownOf(value, region) {
    return regionSlotOf(value, region)['showCreditsInMainUi'] !== false;
}
/**
 * Whether this region uses the host's original compact composer (issue #577).
 *
 * OPT-IN, unlike {@link regionCreditsShownOf}: only an explicit `true` hides
 * the plugin's composer decorations. An older profile, an absent region, or a
 * malformed value therefore keeps the enhanced UI exactly as it was.
 */
export function regionCompactComposerOf(value, region) {
    return regionSlotOf(value, region)['compactComposer'] === true;
}
/**
 * Whether the model may call the image-generation tool in one region.
 *
 * OPT-IN, unlike every other switch in this file: absent reads as `false`. The
 * asymmetry is deliberate. The credit line and the provider switch are things
 * whose absence should behave like a fresh install (on), because a hidden line
 * or a withdrawn provider is recoverable by clicking. This one authorizes the
 * MODEL to spend credits on its own — about 5.71 per image, with no per-call
 * approval available in the host — so an upgrade or an unreadable setting must
 * leave it OFF rather than silently grant it.
 */
export function regionImageToolEnabledOf(value, region) {
    return regionSlotOf(value, region)['imageToolEnabled'] === true;
}
export function regionVideoToolEnabledOf(value, region) {
    return regionSlotOf(value, region)['videoToolEnabled'] === true;
}
/**
 * Whether the Host records the optional credit ledger for one region.
 *
 * OPT-IN like `imageToolEnabled`: absent/false reads as OFF, because recording
 * writes a journal to disk — an older config must not silently start one.
 */
export function regionCreditLedgerOf(value, region) {
    return regionSlotOf(value, region)['creditLedger'] === true;
}
/**
 * The video model pinned per tag in one region, or an empty record.
 *
 * A PIN, not an authorisation: reading it grants nothing, and an absent entry
 * merely means the tool takes that tag group's first model. Values are model ids
 * from the same region's catalog. A stale id is tolerated on purpose — a catalog
 * can drop a model the user had pinned, and that must not turn into a failed
 * generation (the tool falls back to the group's first model).
 */
export function regionPreferredVideoModelsOf(value, region) {
    const raw = regionSlotOf(value, region)['preferredVideoModels'];
    if (typeof raw !== 'object' || raw === null)
        return {};
    const out = {};
    for (const [tag, id] of Object.entries(raw)) {
        if (typeof id === 'string' && id !== '')
            out[tag] = id;
    }
    return out;
}
/**
 * The text-to-image model this region generates with (issue #241), or `''`.
 *
 * Empty means "no choice" — the tool then takes the catalog's first model for the
 * tag, which is the exact behaviour a config written before this field existed
 * had. Deliberately NOT defaulted to the watermark-free model here: that model
 * costs roughly twice as much per image and caps the size at ~1 MP, so choosing
 * it is a spending decision the user makes in the card, not one a schema
 * default can make on their behalf.
 *
 * A stale id is tolerated the same way `regionPreferredVideoModelsOf` tolerates
 * one: the catalog can change, and the tool falls back to the group's first
 * model rather than failing a generation over a remembered choice.
 */
export function regionPreferredImageModelOf(value, region) {
    const raw = regionSlotOf(value, region)['preferredImageModel'];
    return typeof raw === 'string' ? raw : '';
}
/**
 * Build the next `regions` settings value for this region's image model choice.
 *
 * `modelId` of `undefined` or `''` CLEARS the choice, which is why this is a
 * three-state write rather than a boolean: the card's picker has a "follow the
 * catalog" row, and an empty string is what makes that row mean "no opinion"
 * again.
 */
export function nextRegionPreferredImageModel(value, region, modelId) {
    return nextRegionSlots(regionsMapOf(value), region, {
        ...regionSlotOf(value, region),
        preferredImageModel: modelId === undefined ? '' : modelId,
    });
}
/**
 * Build the next `regions` settings value for one pinned video model.
 *
 * `modelId` of `undefined` or `''` CLEARS that tag's pin, which is why this is
 * a three-state write rather than a boolean: the card's picker has a "no pin"
 * row, and deleting the key is what makes the absence mean "nothing pinned"
 * again (an empty string would be a value the tool would have to special-case).
 *
 * Same merge rule as the switches above: only this region's field changes.
 */
export function nextRegionPreferredVideoModels(value, region, tag, modelId) {
    const pinned = { ...regionPreferredVideoModelsOf(value, region) };
    if (modelId === undefined || modelId === '')
        delete pinned[tag];
    else
        pinned[tag] = modelId;
    return nextRegionSlots(regionsMapOf(value), region, {
        ...regionSlotOf(value, region),
        preferredVideoModels: pinned,
    });
}
/** The seat a region's readout uses, defaulting to the composer row. */
export function regionCreditPositionOf(value, region) {
    return regionSlotOf(value, region)['creditPosition'] === 'stats' ? 'stats' : 'composer';
}
/**
 * Build the next `regions` settings value for one region's credit seat.
 *
 * Same merge rule as {@link nextRegionCreditsShown}: only the target region's
 * field changes, so every other field of that slot and every other region's slot
 * survive the write.
 */
export function nextRegionCreditPosition(value, region, position) {
    return nextRegionSlots(regionsMapOf(value), region, {
        ...regionSlotOf(value, region),
        creditPosition: position,
    });
}
/**
 * Build the next `regions` settings value for the sidebar-credit on/off toggle.
 *
 * Same merge rule as {@link nextRegionEnabled}: ONLY the target region's flag
 * changes, so every other field of that slot (directory, selection, pool
 * preferences) and every other region's slot survive the write.
 */
export function nextRegionCreditsShown(value, region, shown) {
    return nextRegionSlots(regionsMapOf(value), region, {
        ...regionSlotOf(value, region),
        showCreditsInMainUi: shown,
    });
}
/** Build the next region map for the original-composer preference. */
export function nextRegionCompactComposer(value, region, compact) {
    return nextRegionSlots(regionsMapOf(value), region, {
        ...regionSlotOf(value, region),
        compactComposer: compact,
    });
}
/**
 * Build the next `regions` settings value for the new-model-segment opt-in.
 *
 * Same merge rule as everything else here: ONLY the target region's flag
 * changes, so the directory, the model selection, the credit switches and the
 * sibling region all survive the write.
 */
export function nextRegionNewModelsShown(value, region, shown) {
    return nextRegionSlots(regionsMapOf(value), region, {
        ...regionSlotOf(value, region),
        showNewModelsInMainUi: shown,
    });
}
/**
 * Read the new-model-segment opt-in: ON only when explicitly `true`.
 *
 * The mirror image of {@link regionCreditsShownOf}, and deliberately so. That
 * one is opt-OUT (`!== false`), this one is opt-IN (`=== true`), because
 * announcing "N new models" on a fresh install announces the entire roster.
 */
export function regionNewModelsShownOf(value, region) {
    return regionSlotOf(value, region)['showNewModelsInMainUi'] === true;
}
/**
 * Build the next `regions` settings value for the scheduled price refresh.
 *
 * Same merge rule as everything else here: ONLY the target region's two fields
 * change, so the directory, the model selection, the credit switches and the
 * sibling region all survive the write.
 *
 * `undefined` means "leave this field alone" rather than "write absent", because
 * the two controls are separate clicks: toggling the switch must not also
 * rewrite the interval, and vice versa.
 */
export function nextRegionMultiplierRefresh(value, region, patch) {
    return nextRegionSlots(regionsMapOf(value), region, {
        ...regionSlotOf(value, region),
        ...patch.autoRefreshMultipliers === undefined
            ? {}
            : { autoRefreshMultipliers: patch.autoRefreshMultipliers },
        ...patch.multiplierRefreshHours === undefined
            ? {}
            : { multiplierRefreshHours: patch.multiplierRefreshHours },
    });
}
/**
 * Whether this region runs the scheduled price refresh: OFF only when the user
 * explicitly turned it off.
 *
 * OPT-OUT (`!== false`), matching the schema's `default(true)`, and matching
 * `regionCreditsShownOf`. The asymmetry with the spending switches next to it is
 * deliberate: this feature reads a public price list with a GET that costs
 * nothing, and its whole value is that it runs before the user notices a stale
 * number. Defaulting it off would mean nobody who never opened the card ever got
 * it, which is the population that most needs the prices kept current.
 */
export function regionMultiplierRefreshOf(value, region) {
    return regionSlotOf(value, region)['autoRefreshMultipliers'] !== false;
}
/**
 * Read the stored interval in hours, or `undefined` when nothing is stored.
 *
 * `undefined` rather than a default on purpose: the caller knows what the
 * offered set is (`WORKBUDDY_MULTIPLIER_REFRESH_HOURS`), and this module is
 * the node-free bridge — it must not own a policy value the Host also declares.
 * A non-numeric stored value is treated as "nothing stored" for the same
 * reason: it is a hand edit, not a choice.
 */
export function regionMultiplierRefreshHoursOf(value, region) {
    const raw = regionSlotOf(value, region)['multiplierRefreshHours'];
    return typeof raw === 'number' ? raw : undefined;
}
/**
 * Build the next `regions` settings value for the image-tool opt-in.
 *
 * Same merge rule: ONLY the target region's flag changes, so the directory,
 * the model selection and the sibling region survive the write.
 */
export function nextRegionImageToolEnabled(value, region, enabled) {
    return nextRegionSlots(regionsMapOf(value), region, {
        ...regionSlotOf(value, region),
        imageToolEnabled: enabled,
    });
}
export function nextRegionVideoToolEnabled(value, region, enabled) {
    return nextRegionSlots(regionsMapOf(value), region, {
        ...regionSlotOf(value, region),
        videoToolEnabled: enabled,
    });
}
/** Build the next `regions` value for the credit-ledger opt-in (same merge rule). */
export function nextRegionCreditLedger(value, region, enabled) {
    return nextRegionSlots(regionsMapOf(value), region, {
        ...regionSlotOf(value, region),
        creditLedger: enabled,
    });
}
/**
 * Project one card row into its persisted `lastCatalog` shape: the native
 * context window becomes the stored `contextWindow`, and the card-only
 * presentation fields (`nativeContextWindow`, `multimodal`) are removed BY
 * KEY. They must never be set to `undefined`: explicit `undefined` values
 * survive `structuredClone` and are rejected by the settings write path's
 * strict JSON codec (`client api: settings/mutate rejected "ops"`), which
 * fails the whole save.
 */
export function toPersistedWorkBuddyModel(model) {
    const { nativeContextWindow, multimodal: _cardOnly, ...rest } = model;
    return { ...rest, contextWindow: nativeContextWindow };
}
/**
 * Project the Host's degradation onto the wire shape.
 *
 * The upstream's body is REDACTED before it crosses to the browser, for the
 * same reason the pool redacts it before it touches the disk: this is a raw
 * upstream string, and a failure body that happens to carry a token-shaped
 * fragment must not be shown on screen (see `redactUpstreamText`).
 *
 * The recovery time is PARSED from that body rather than carried by the
 * upstream layer, so the parser that reads the upstream's two spellings
 * (Chinese and English) stays the one this codebase already uses for the pool's
 * cooldowns — a second copy of it would be a second chance to loosen it.
 */
export function toWebCatalogDegradation(degradation) {
    const reason = redactUpstreamText(degradation.body.trim());
    const resetAtMs = parseUpstreamResetAt(degradation.body);
    return {
        missing: degradation.missing,
        used: degradation.used,
        reason,
        ...resetAtMs === undefined ? {} : { resetAtMs },
    };
}
/**
 * Deep copy of a settings value with every `{get(): T}` live reference replaced
 * by the value it resolves to.
 *
 * `regions` and `accounts` are declared `asVolatile(...)`, and schemastery
 * resolves a volatile field to a live reference. That resolution happens in
 * schemastery itself, driven by the schema's `meta.volatile`, so it is
 * independent of the DSH line — the resolved section looks like this to the
 * browser half on BOTH 0.1.5 and 0.1.7.
 *
 * A live reference is still `typeof === 'object'`, so `{ ...reference }` does
 * NOT read the field: it produces `{ get: <function> }`. Any caller that
 * spreads the resolved field to preserve its siblings — the card's
 * "write one region, keep the other" merge — would otherwise DROP every
 * sibling and leak a function into the document. Both halves therefore unwrap
 * before touching a resolved field.
 *
 * Lives here, not in the Host entry, because the browser half needs it too and
 * this module is the node-free bridge between the two.
 *
 * Non-reference values are recursed into so a nested volatile field is caught
 * too — arrays and objects are rebuilt rather than mutated, so the caller's
 * value is never touched.
 */
export function unwrapVolatileDeep(value) {
    if (value === null || typeof value !== 'object')
        return value;
    if (typeof value.get === 'function') {
        return unwrapVolatileDeep(value.get());
    }
    if (Array.isArray(value))
        return value.map(entry => unwrapVolatileDeep(entry));
    const source = value;
    const out = {};
    for (const key of Object.keys(source)) {
        out[key] = unwrapVolatileDeep(source[key]);
    }
    return out;
}
/**
 * The plugin's DECLARED settings namespace — the fallback name, not the value
 * the host necessarily serves.
 *
 * On 0.1.7 the settings service keys every form by the plugin's Loader entry id
 * (`describe()` returns `ns: entry.options.id`), and the harness resolves a
 * provider's namespace by EXACT match. The entry id is chosen by the profile
 * patch, so a plugin cannot know it in advance — the live Desktop host mounts
 * this one as `include:dsh-connect-workbuddy`.
 *
 * Lives here, not in the Host entry, because the browser half needs the same
 * fallback and must not import Node-only host code.
 */
export const WORKBUDDY_SETTINGS_NS = 'workbuddy';
/**
 * Every namespace spelling the browser half follows when looking for the
 * settings form the Host actually serves, in preference order.
 *
 * `describe()` keys a form by its Loader entry id, and the profile patch picks
 * that id — so the plugin must ASK rather than assume. The observed spellings
 * are the bare package name, the `include:`-wrapped id the live Desktop host
 * uses, and the declared name as the last resort. `configForms.whileServed`
 * follows all of them and re-runs when the mirror arrives, which is what keeps
 * the binding correct on a host whose mirror populates after `apply` (the
 * 4.3.0 readout defect, issue #46).
 */
export const WORKBUDDY_SETTINGS_NAMESPACE_CANDIDATES = [
    'dsh-connect-workbuddy',
    'include:dsh-connect-workbuddy',
    WORKBUDDY_SETTINGS_NS,
];
/**
 * The `id` of this plugin's page in the Settings panel's left-hand navigation.
 *
 * ## Why the configuration moved here (5.19.0)
 *
 * It used to live ONLY in the Plugins page's `plugins.bundle.config` /
 * `plugins.row.config` keyed slots, looked up by `<package name>`. That is a
 * KEYED slot: the page renders it with `entryKey: pkg.name` and gates the whole
 * section on `ledger.bundles.has(pkg.name)`, an EXACT string comparison against
 * the plugin-manager inventory's package name while a deployment is free to
 * mount the same code under a different Loader entry id. Two spellings had to
 * be registered to cover it (issue #55), and a spelling nobody predicted
 * rendered nothing at all — no section, no placeholder, no error.
 *
 * `settings.section` is a LIST slot keyed by an id **this plugin owns**. There
 * is no inventory name to match, so the whole class of mismatch disappears,
 * and the user finds the configuration where every other preference lives.
 *
 * ## The id is also the icon's address
 *
 * The shell renders `settings.section.icon` with `{ only: row.id }`, so the
 * glyph must register under this same string. Both registrations come from one
 * `inject` callback so the pairing is structural rather than a convention.
 *
 * Deliberately the bare, unnamespaced plugin name and NOT one of
 * {@link WORKBUDDY_SETTINGS_NAMESPACE_CANDIDATES}: those are Loader entry ids
 * the Host happens to serve, while this id is ours and must be stable across
 * deployments.
 */
export const WORKBUDDY_SETTINGS_SECTION_ID = 'dsh-connect-workbuddy';
/**
 * Nav position of this section.
 *
 * The shipped sections are account -10, general 0, models 10, plugins 15,
 * agent-presets 20; other third-party pages observed on the live profile sit at
 * 20 (opencode-go), 30 (subagent-default-model), 40 (market), 45
 * (archive-manager) and 100 (better-sidebar). 35 places WorkBuddy after the
 * other connector-ish pages and before the market, without colliding with a
 * built-in or another installed plugin.
 */
export const WORKBUDDY_SETTINGS_SECTION_ORDER = 35;
