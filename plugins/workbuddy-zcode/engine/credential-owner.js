export const WORKBUDDY_CREDENTIAL_OWNERS = [
    'plugin',
    'desktop',
    'import',
    'unknown',
];
export function isWorkBuddyCredentialOwner(value) {
    return typeof value === 'string'
        && WORKBUDDY_CREDENTIAL_OWNERS.includes(value);
}
/**
 * Whether the plugin may renew this owner's session.
 *
 * `plugin` sessions and legacy `unknown` records may be renewed. Desktop and
 * imported credentials are read-only: rotating their refresh token can
 * invalidate the source session (#439).
 */
export function isRenewableCredentialOwner(owner) {
    return owner === 'plugin' || owner === 'unknown';
}
/** Whether the owner is read-only for the plugin. */
export function isReadOnlyCredentialOwner(owner) {
    return owner === 'desktop' || owner === 'import';
}
/** Whether a read-only credential is actually expired (unknown expiry counts). */
export function isExpiredReadOnlyOwner(owner, expiresAtMs, nowMs = Date.now()) {
    if (!isReadOnlyCredentialOwner(owner))
        return false;
    return expiresAtMs === undefined || expiresAtMs <= 0 || nowMs >= expiresAtMs;
}
/**
 * Whether a scanned desktop credential must leave this stored session alone.
 *
 * Explicit plugin/import sessions are authoritative: a desktop file for the
 * same account may be newer, but replacing the vault entry would change who
 * owns it and expose the plugin session's refresh token to the shared path.
 */
export function isAuthoritativeVaultOwner(owner) {
    return owner === 'plugin' || owner === 'import';
}
