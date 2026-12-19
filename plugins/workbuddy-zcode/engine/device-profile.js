/**
 * 每账号的"虚拟设备"参数（设置里的「虚拟值」档）。
 *
 * ## 它解决什么
 *
 * P1 的设备对（`X-Machine-ID` / `X-Session-ID`）是从 `sha256(命名空间 + 本机盐 +
 * 用途 + uid)` 算出来的：稳定、按号隔离，但**不可调**。用户往往需要手上一台
 * "指定"的设备——排查某个账号为什么被判异常时，第一件事就是把它的设备标识换成
 * 一个已知值；或者反过来，怀疑两个账号被关联时，把其中一个改成明显不同的值。
 * 这个文件就是那些"指定值"的落点。
 *
 * ## 与盐的关系
 *
 * 盐是**派生输入**，这里是**覆盖结果**。两者不冲突：某个账号没有覆盖时照常派生，
 * 有覆盖时逐字段用覆盖值（只改 machine、session 仍派生是完全合法的操作）。
 * 盐不因为这里的存在而改变——覆盖只影响发出去的头。
 *
 * ## 「真实值（P3）」在这里只是被记住
 *
 * `mode` 会落盘、会被读出来、会决定界面上齿轮是否可用，但**不改变任何出站字节**：
 * 真 token 的取法与档位互斥规则都在 P3。写在这里而不是留一个前端 state，是因为
 * 一个只在浏览器内存里的切档，刷新一次就回到默认值——那不叫预留入口，那叫没做。
 *
 * @module dsh-connect-workbuddy/device-profile
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deriveDeviceId, isDeviceId } from "./device-id.js";
import { readDeviceSalt } from "./device-salt.js";
import { resolveDshHome, withFileLock, writeFileAtomic } from "./host-peers.js";
/** 本 build 能读的文件版本；读到别的版本按"没有设置"处理。 */
export const DEVICE_PROFILE_VERSION = 1;
/** 文件名，带前导点，与 `.workbuddy-device.json` 同一约定。 */
export const DEVICE_PROFILE_FILE_NAME = '.workbuddy-device-profiles.json';
/**
 * 文件不存在、不可读、版本不认识时的答案：虚拟档、无覆盖、回退开、无手填目录。
 *
 * 回退默认**开**，所以一个 5.16.0 时代写下的文件（没有这个字段）升级后立刻拿到
 * 作者希望的默认行为，不需要用户去点一次。
 */
function emptyDocument() {
    return {
        version: DEVICE_PROFILE_VERSION,
        mode: 'virtual',
        accounts: {},
        sdkDir: '',
        sdkFallbackToVirtual: true,
    };
}
/**
 * 读盘缓存：同一进程内的请求路径不该每条都去读 200 字节。
 *
 * **按路径索引**，不是一个全局槽：这个模块同时服务"真实 DSH home"与测试里
 * 那些临时目录，一个全局槽会让第二台机器（或第二个测试）读到第一份内容。
 */
const CACHE_MS = 5_000;
const cache = new Map();
/** Drop the cache — every write calls this, so a save is visible immediately. */
function invalidate() {
    cache.clear();
}
/** `$DSH_HOME/.workbuddy-device-profiles.json`, or `dir` when one is pinned (tests). */
export function deviceProfilePath(dir) {
    const base = typeof dir === 'string' && dir !== '' ? dir : resolveDshHome();
    return join(base, DEVICE_PROFILE_FILE_NAME);
}
/** Whether an unknown value is a mode this build understands. */
export function isDeviceMode(value) {
    return value === 'virtual' || value === 'real';
}
/** Keep only the fields that are well-formed; a hand-edited file must not break a request. */
function sanitizeAccount(raw) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
        return undefined;
    const record = raw;
    const account = {};
    if (typeof record['uid'] === 'string' && record['uid'] !== '')
        account.uid = record['uid'];
    if (typeof record['machineId'] === 'string' && isDeviceId(record['machineId']))
        account.machineId = record['machineId'];
    if (typeof record['sessionId'] === 'string' && isDeviceId(record['sessionId']))
        account.sessionId = record['sessionId'];
    if (typeof record['updatedAt'] === 'string')
        account.updatedAt = record['updatedAt'];
    return account.uid === undefined && account.machineId === undefined && account.sessionId === undefined ? undefined : account;
}
/** Read the on-disk document, tolerating anything a hand edit can produce. */
async function readStored(dir, nowMs = Date.now(), fresh = false) {
    const path = deviceProfilePath(dir);
    const hit = cache.get(path);
    if (!fresh && hit !== undefined && nowMs - hit.at < CACHE_MS)
        return hit.document;
    const remember = (document) => {
        cache.set(path, { at: nowMs, document });
        return document;
    };
    let text;
    try {
        text = await readFile(path, 'utf8');
    }
    catch {
        return remember(emptyDocument());
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        // 坏文件按"没有设置"处理（不是"重新生成"）：覆盖值是用户手填的，丢了就是丢了，
        // 但设备身份不会因此改变——没有覆盖时一切照旧派生。
        return remember(emptyDocument());
    }
    const record = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? parsed
        : {};
    if (record['version'] !== DEVICE_PROFILE_VERSION)
        return remember(emptyDocument());
    const accounts = {};
    const rawAccounts = record['accounts'];
    if (typeof rawAccounts === 'object' && rawAccounts !== null && !Array.isArray(rawAccounts)) {
        for (const [id, value] of Object.entries(rawAccounts)) {
            const account = sanitizeAccount(value);
            if (account !== undefined)
                accounts[id] = account;
        }
    }
    const document = {
        version: DEVICE_PROFILE_VERSION,
        mode: isDeviceMode(record['mode']) ? record['mode'] : 'virtual',
        accounts,
        // 手填目录原样保留（只去首尾空白）：它是一条路径，不是身份，坏路径的代价是
        // 「探不到 SDK」，而 `probe` 本来就要为"探不到"给出 `missing`/`error` 两种答案。
        // 在这里把非法路径丢掉，会让用户填错之后看到"自动发现的结果"，从而以为保存失败了。
        sdkDir: typeof record['sdkDir'] === 'string' ? record['sdkDir'].trim() : '',
        // 只有显式 `false` 才关：缺字段意味着「这个文件是回退功能上线前写的」，那时
        // 的行为是无回退，但作者要求「默认开启」——所以缺字段取 true，不是取 false。
        sdkFallbackToVirtual: record['sdkFallbackToVirtual'] !== false,
    };
    return remember(document);
}
/** The browser-facing shape: no uids, no timestamps it cannot use. */
function toSettings(document) {
    const accounts = {};
    for (const [id, account] of Object.entries(document.accounts)) {
        const profile = {
            ...account.machineId === undefined ? {} : { machineId: account.machineId },
            ...account.sessionId === undefined ? {} : { sessionId: account.sessionId },
        };
        if (profile.machineId !== undefined || profile.sessionId !== undefined)
            accounts[id] = profile;
    }
    return {
        mode: document.mode,
        accounts,
        sdkDir: document.sdkDir,
        sdkFallbackToVirtual: document.sdkFallbackToVirtual,
    };
}
/** Read the settings the card renders. Never throws. */
export async function readDeviceSettings(options = {}) {
    return toSettings(await readStored(options.dir));
}
/**
 * 算出每个账号"留空时会发出"的那一对 id，供弹窗直接显示。
 *
 * 为什么需要它：弹窗里两个输入框为空时只写"留空 = 自动派生"，用户既看不到
 * 结果，也无法判断两个账号是否被算成了同一台设备。把派生值摆出来，"留空"就从
 * 一句承诺变成了一个可核对的事实。
 *
 * `uid` 由调用方（Host 的凭据库）提供——浏览器只知道 accountId，而**派生必须
 * 用 uid**，因为构头时 `deviceHeaders()` 手上只有 credential.uid。两边用同一种
 * 输入，界面显示的值才等于真正发出去的值。
 *
 * 盐不可用时返回 `undefined`（而不是空对象）：那一档一个设备头都不发，显示一个
 * "派生值"会是在说谎；而空对象表示"盐是好的，但这些账号没有一个算得出来"
 * （没有 uid），两者在界面上要说不同的话。
 */
export async function describeDerivedDevices(entries, options = {}) {
    let salt = options.salt;
    if (salt === undefined) {
        const readout = options.dir === undefined ? await readDeviceSalt() : await readDeviceSalt({ dir: options.dir });
        if (readout.state !== 'ok')
            return undefined;
        salt = readout.salt;
    }
    if (salt === '')
        return undefined;
    const derived = {};
    for (const entry of entries) {
        if (entry.accountId === '' || entry.uid === '')
            continue;
        derived[entry.accountId] = {
            machineId: deriveDeviceId(entry.uid, 'machine', salt),
            sessionId: deriveDeviceId(entry.uid, 'session', salt),
        };
    }
    return derived;
}
/**
 * Persist one document atomically.
 *
 * **The caller holds the lock.** Every write path takes `withFileLock` itself
 * (read-merge-write must be one step against another process), so this function
 * must not take it again — a second acquisition on the same path is how a save
 * turns into a hang.
 */
async function writeStored(document, dir) {
    await writeFileAtomic(deviceProfilePath(dir), `${JSON.stringify(document, null, 2)}\n`, {
        mode: 0o600,
        dirMode: 0o700,
    });
    invalidate();
}
/**
 * Switch the device-head tier.
 *
 * 「真实值」目前只被记住，不改任何出站字节——P3 才接真 token 与互斥规则。
 * 界面上必须把这件事说清楚（`row.deviceModeRealNote`），否则用户会以为切过去
 * 就换成了真实设备。
 */
export async function setDeviceMode(mode, options = {}) {
    return withFileLock(deviceProfilePath(options.dir), async () => {
        // `fresh`: 锁内必须读盘，不能用 5 秒缓存——另一个进程刚写过的值会被这条
        // 缓存盖掉，而 read-merge-write 一旦基于旧文档就会把对方的改动抹平。
        const document = await readStored(options.dir, Date.now(), true);
        const next = { ...document, mode };
        await writeStored(next, options.dir);
        return toSettings(next);
    });
}
/**
 * Save the two SDK settings the card edits (作者意见 #1 与 #2).
 *
 * 两项都是**可选**参数，`undefined` 表示"不要动这一项"——与
 * {@link saveDeviceProfile} 同一条约定：卡片上有两个独立控件，其中一个的保存
 * 不该把另一个刚改的值写回旧值。
 *
 * `sdkDir` 只做去空白，不做存在性校验：一个路径填错的正确反馈是「探不到 SDK」
 * （`probe` 会答 `missing` 或 `error` 并带上那个路径），而不是在这里拒绝保存——
 * 后者会让用户面对一个"保存没反应"的输入框，而他刚刚明明看见文件在那儿。
 */
export async function saveDeviceSdkSettings(values, options = {}) {
    return withFileLock(deviceProfilePath(options.dir), async () => {
        const document = await readStored(options.dir, Date.now(), true);
        const next = {
            ...document,
            ...typeof values.sdkDir === 'string' ? { sdkDir: values.sdkDir.trim() } : {},
            ...typeof values.sdkFallbackToVirtual === 'boolean'
                ? { sdkFallbackToVirtual: values.sdkFallbackToVirtual }
                : {},
        };
        await writeStored(next, options.dir);
        return toSettings(next);
    });
}
/**
 * Save (or clear) one account's overrides.
 *
 * `machineId` / `sessionId` 为 `''` 表示"清掉这一项、回到派生值"；为 `undefined`
 * 表示"不要动这一项"。两种省略必须能分开：弹窗里只改机器 id 时，不能把用户之前
 * 设的 session id 顺手抹掉。
 *
 * @throws when a supplied value is not a 36-character lowercase hex id — the
 *   route turns that into a 400 rather than writing a value the upstream will reject.
 */
export async function saveDeviceProfile(accountId, values, options = {}) {
    for (const value of [values.machineId, values.sessionId]) {
        if (value !== undefined && value !== '' && !isDeviceId(value)) {
            throw new Error('device id must be 36 lowercase hex characters');
        }
    }
    return withFileLock(deviceProfilePath(options.dir), async () => {
        const document = await readStored(options.dir, Date.now(), true);
        const previous = document.accounts[accountId] ?? {};
        const next = { ...previous };
        if (values.uid !== undefined && values.uid !== '')
            next.uid = values.uid;
        for (const key of ['machineId', 'sessionId']) {
            const value = values[key];
            if (value === undefined)
                continue;
            if (value === '')
                delete next[key];
            else
                next[key] = value;
        }
        next.updatedAt = new Date().toISOString();
        const accounts = { ...document.accounts, [accountId]: next };
        // 一个覆盖值都没剩下就整条删掉，别在文件里留空壳。
        if (next.machineId === undefined && next.sessionId === undefined)
            delete accounts[accountId];
        const merged = { ...document, accounts };
        await writeStored(merged, options.dir);
        return toSettings(merged);
    });
}
/** Build the lookup; `ttlMs` exists so an externally edited file is still picked up. */
export function createDeviceProfileLookup(options = {}) {
    const byUid = (document) => {
        const map = new Map();
        for (const account of Object.values(document.accounts)) {
            if (account.uid === undefined)
                continue;
            const profile = {
                ...account.machineId === undefined ? {} : { machineId: account.machineId },
                ...account.sessionId === undefined ? {} : { sessionId: account.sessionId },
            };
            if (profile.machineId !== undefined || profile.sessionId !== undefined)
                map.set(account.uid, profile);
        }
        return map;
    };
    return {
        async forUid(uid) {
            if (uid === '')
                return undefined;
            return byUid(await readStored(options.dir)).get(uid);
        },
        async mode() {
            return (await readStored(options.dir)).mode;
        },
        async fallbackToVirtual() {
            return (await readStored(options.dir)).sdkFallbackToVirtual;
        },
        async sdkDir() {
            return (await readStored(options.dir)).sdkDir;
        },
    };
}
