/**
 * On-disk memory for the two background growth capabilities (issue #286).
 *
 * Same discipline as `auto-checkin-store.ts`: one file per CAPABILITY + REGION
 * under `$DSH_HOME`, atomic + locked writes, `mode: 0o600`, no token and no
 * account name inside — only account ids and a short failure reason. Kept in a
 * separate file from auto-check-in so the three capabilities' `doneAccountIds`
 * can never overwrite each other: "checked in" ≠ "active" ≠ "redeemed".
 *
 * Reads and writes never throw. A corrupt file degrades to "nothing done
 * today", and a repeat run is idempotent by design.
 *
 * @module dsh-connect-workbuddy/growth-state-store
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveDshHome, withFileLock, writeFileAtomic } from "./host-peers.js";
const STORE_FORMAT_VERSION = 1;
/** Path for one capability + region. */
export function growthStatePath(capability, region) {
    return join(resolveDshHome(), `.workbuddy-${capability}.${region}.json`);
}
function isState(value) {
    if (typeof value !== 'object' || value === null)
        return false;
    const candidate = value;
    return typeof candidate['day'] === 'string'
        && Array.isArray(candidate['doneAccountIds'])
        && candidate['doneAccountIds'].every(id => typeof id === 'string')
        && typeof candidate['failures'] === 'number'
        && Number.isFinite(candidate['failures'])
        && (candidate['lastAttemptAtMs'] === undefined || typeof candidate['lastAttemptAtMs'] === 'number')
        && (candidate['lastError'] === undefined || typeof candidate['lastError'] === 'string');
}
/** Read one capability + region's state, or undefined when absent/corrupt. */
export async function readGrowthState(capability, region) {
    try {
        const raw = await readFile(growthStatePath(capability, region), 'utf8');
        const parsed = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null)
            return undefined;
        const document = parsed;
        if (document.version !== STORE_FORMAT_VERSION)
            return undefined;
        const regions = document.regions;
        if (typeof regions !== 'object' || regions === null)
            return undefined;
        const state = regions[region];
        return isState(state) ? state : undefined;
    }
    catch {
        return undefined;
    }
}
/** Write one capability + region's state, merging the sibling region. Never throws. */
export async function writeGrowthState(capability, region, state) {
    const path = growthStatePath(capability, region);
    try {
        await withFileLock(path, async () => {
            let existing = {};
            try {
                const raw = await readFile(path, 'utf8');
                const parsed = JSON.parse(raw);
                if (typeof parsed === 'object' && parsed !== null) {
                    const doc = parsed;
                    if (doc.version === STORE_FORMAT_VERSION && typeof doc.regions === 'object' && doc.regions !== null) {
                        const clean = {};
                        for (const [key, value] of Object.entries(doc.regions)) {
                            if (isState(value))
                                clean[key] = value;
                        }
                        existing = clean;
                    }
                }
            }
            catch { /* absent or corrupt — start fresh */ }
            const document = {
                version: STORE_FORMAT_VERSION,
                regions: { ...existing, [region]: state },
            };
            await writeFileAtomic(path, `${JSON.stringify(document, null, 2)}\n`, {
                mode: 0o600,
                dirMode: 0o700,
            });
        });
    }
    catch {
        // Swallowed by contract — a state write cannot break the plugin.
    }
}
