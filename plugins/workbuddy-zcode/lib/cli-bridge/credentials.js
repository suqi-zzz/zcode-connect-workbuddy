/** Environment variable that short-circuits the vault entirely. */
export const AUTH_TOKEN_ENV = 'CODEBUDDY_AUTH_TOKEN';
/**
 * Walk the vault in region order and return every usable token, best first.
 *
 * Expired tokens are kept, at the end of their region: `expiresAt` is a claim
 * the upstream does not maintain, and a token that "expired" yesterday is
 * routinely still accepted. Refusing it locally would turn a working sign-in
 * into "not signed in".
 *
 * @throws when nothing at all is available — the caller reports that as a turn
 *   that never started, not as a CLI failure.
 */
export async function resolveCredentials(regions, regionOrder, log) {
    const fromEnv = process.env[AUTH_TOKEN_ENV];
    if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
        return [{ token: fromEnv.trim(), source: AUTH_TOKEN_ENV, region: 'env', expired: false }];
    }
    const out = [];
    const ordered = [...regions].sort((left, right) => rank(regionOrder, left.region) - rank(regionOrder, right.region));
    for (const { region, store } of ordered) {
        let accounts;
        try {
            accounts = await store.accounts();
        }
        catch (error) {
            log(`reading the ${region} vault failed: ${error instanceof Error ? error.message : String(error)}`);
            continue;
        }
        const ranked = [...accounts].sort((left, right) => right.tokenExpiresAtMs - left.tokenExpiresAtMs);
        for (const account of ranked) {
            const credential = await store.credentialFor(account.id);
            if (credential === undefined || credential.accessToken === '')
                continue;
            out.push({
                token: credential.accessToken,
                source: `${region} 账号 ${account.id.slice(0, 6)}`,
                region,
                expired: credential.expiresAtMs > 0 && credential.expiresAtMs <= Date.now(),
            });
        }
    }
    if (out.length === 0) {
        throw new Error('没有可用的 WorkBuddy 登录凭据：插件配置里没读到你登录过的账号。' +
            `先在 WorkBuddy / CodeBuddy 里登录，或设置环境变量 ${AUTH_TOKEN_ENV}。`);
    }
    return out;
}
/** Position of a region in the preference list; unknown regions sort last. */
function rank(order, region) {
    const index = order.indexOf(region);
    return index === -1 ? order.length : index;
}
