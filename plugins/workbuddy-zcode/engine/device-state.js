/**
 * 设备身份的**只读取证视图**（审计报告 P0，P1 起同时是"派生档会发什么"的唯一答案）。
 *
 * 这一层不注入头、不写盘、不发请求，只回答两个问题：
 *
 *   1. **现在**有没有设备身份真的上了线？——答案不是写死的文案，而是把请求路径
 *      上同一批构造器跑出来的头名集合过滤一遍（{@link describeRequestHeaderNames}）。
 *      于是它随代码自动变化：P1 之前是空数组，P1 之后是 `X-Machine-ID` /
 *      `X-Session-ID`，而没有任何地方需要改两次。
 *   2. **派生档**会给这台机器的每个账号发什么？——同一个盐算出 machine/session
 *      一对 id，并统计"N 个账号 → 几个不同设备"。第二个数字是审计 §5.4 的核心
 *      问题：池子里的号是共用一台设备（易被聚成一群），还是各自一台（隔离）。
 *
 * ## 为什么盐由调用方传进来
 *
 * P0 时这个模块自己 `ensureDeviceSalt()`，因为那时它是唯一的调用者。P1 之后
 * `doctor` 还要把同一个盐交给 {@link describeRequestHeaderNames} 去渲染完整的
 * 头名清单——两处各自读一次盐，就可能各自读到不同的状态（一次读到 absent、
 * 一次读到 ok），于是报告会在同一屏里自相矛盾。盐是调用方的事实，这里只做算术。
 *
 * 两者都不含凭据、不含盐本身。
 *
 * @module dsh-connect-workbuddy/device-state
 */
import { deriveDeviceId } from "./device-id.js";
import { describeRequestHeaderNames } from "./upstream.js";
/**
 * 承载设备身份的**全部**头名。P2/P3 加 `X-Device-Token` 的读取时，这个常量不变
 * ——它描述的是"哪些头算设备身份"，不是"我们发了哪些"。
 */
export const WORKBUDDY_DEVICE_HEADER_NAMES = [
    'X-Device-Token',
    'X-Machine-ID',
    'X-Session-ID',
];
/**
 * 把已经读到的盐与本地账号，组合成 `doctor` 要的那份报告。
 *
 * `credentials` 只用来取 `uid`：报告里不出现账号名、账号 id 或任何令牌。重复的
 * uid 会被折叠（同一个号的两个历史凭据文件不该被算成两台设备）。
 *
 * 纯函数（无 IO、无时钟），所以测试不需要临时目录，也不会因为读写顺序不同而
 * 得到两种答案。
 */
export function describeDeviceState(credentials, saltReadout, tokenReadout, 
/**
 * 真实值档的读数（P3）。`tier` 单独传，不能由 `real` 在不在推断：真实值档在
 * SDK 不可用时是"一个设备头都不发"，虚拟值档在同样情况下发派生对——两种沉默
 * 的原因不同，不传 tier 就只能猜。
 */
real) {
    const tier = real?.tier ?? 'virtual';
    /**
     * 退回是否发生：真实值档 + 没有真 token + 开关开。
     *
     * 与 `upstream.ts` 的 `wireIdentity` 用**同一条判据**。两处各写一遍是这次改动
     * 里唯一无法消除的重复（那个函数在请求路径上，不能 import 这个纯函数模块的
     * 调用方；反过来会让 `device-state` 变成请求路径的依赖）。因此这条判据被写得
     * 尽量小，且两边各有一条用例钉住同一种组合。
     */
    const fellBack = tier === 'real' && real?.value === undefined && real?.fallbackToVirtual === true;
    const tierSent = fellBack ? 'virtual' : tier;
    const salt = {
        path: saltReadout.path,
        state: saltReadout.state,
        ...'reason' in saltReadout ? { reason: saltReadout.reason } : {},
    };
    const token = tokenReadout === undefined
        ? undefined
        : {
            path: tokenReadout.path,
            state: tokenReadout.state,
            ...tokenReadout.ageMs === undefined ? {} : { ageMs: tokenReadout.ageMs },
            ...'reason' in tokenReadout ? { reason: tokenReadout.reason } : {},
        };
    // 头名要与真实请求一致：档位、盐、token 都取刚刚那几份读数。少传一个，报告就会
    // 答成"那个头没发"，而实际上发了——那正是这个模块最不该犯的错。
    //
    // 退回时按 `virtual` 算：那一档实际发的就是派生对（`upstream.ts` 的
    // `deviceTier: 'virtual'`），所以这里也必须走那条分支，否则报告会说"发的是真
    // token"而线上发的是派生 id。
    const identity = tierSent === 'real'
        ? {
            deviceTier: 'real',
            ...real?.value === undefined ? {} : { deviceReal: real.value },
        }
        : {
            ...saltReadout.state === 'ok' ? { deviceSalt: saltReadout.salt } : {},
            ...tokenReadout?.state === 'ok' ? { deviceToken: tokenReadout.token } : {},
        };
    const probe = credentials[0];
    const onWire = probe === undefined
        ? []
        : describeRequestHeaderNames('chat', probe, identity)
            .filter(name => WORKBUDDY_DEVICE_HEADER_NAMES.includes(name));
    const sdk = real === undefined
        ? undefined
        : {
            state: real.sdk.state,
            bundle: real.sdk.bundle,
            path: real.sdk.path,
            ...real.sdk.reason === undefined ? {} : { reason: real.sdk.reason },
            token: {
                state: real.token.state,
                length: real.token.length,
                ...real.token.fetchedAtMs === undefined ? {} : { ageMs: Date.now() - real.token.fetchedAtMs },
                ...real.token.reason === undefined ? {} : { reason: real.token.reason },
            },
        };
    const uids = [...new Set(credentials.map(credential => credential.uid).filter(uid => uid !== ''))];
    const base = {
        tier,
        // 只有分岔时才出现：`tierSent === tier` 是常态，多一个恒等的字段只会让读者
        // 以为两者永远可能不同。
        ...fellBack ? { tierSent } : {},
        ...fellBack ? { fallbackToVirtual: true } : {},
        onWire,
        salt,
        ...token === undefined ? {} : { token },
        ...sdk === undefined ? {} : { sdk },
    };
    // 真实值档不派生：所有账号共用这一台真机，算出来的一对 id 既不会发出去，
    // 也不该在报告里出现——那只会让读者以为它跟请求有关。退回时**例外**：那一档
    // 实际发的是派生对，所以派生块必须出现，否则报告与 `onWire` 自相矛盾。
    if (tierSent === 'real')
        return base;
    if (uids.length === 0 || saltReadout.state !== 'ok')
        return base;
    const machineIds = uids.map(uid => deriveDeviceId(uid, 'machine', saltReadout.salt));
    return {
        ...base,
        derived: {
            accounts: uids.length,
            distinct: new Set(machineIds).size,
            sample: {
                machineId: machineIds[0],
                sessionId: deriveDeviceId(uids[0], 'session', saltReadout.salt),
            },
        },
    };
}
