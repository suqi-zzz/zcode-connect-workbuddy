/** Domestic pool only. This sidecar must never compete with writes to the measured pool facts. */
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { workbuddyPoolStorePath } from "./account-pool-store.js";
import { withFileLock, writeFileAtomic } from "./host-peers.js";
const MINUTE = 60_000;
const WINDOW = 30 * MINUTE;
const LEASE = 2 * MINUTE;
const STEPS = [5, 10, 20, 40, 60];
// Fixed opaque keys, including for arbitrary model ids. No messages or credentials on disk.
function key(id) {
    return createHash('sha256').update(id).digest('hex').slice(0, 24);
}
function validMap(map, valid) {
    return !!map && typeof map === 'object' && !Array.isArray(map)
        && Object.entries(map).every(([id, value]) => /^[a-f0-9]{24}$/.test(id) && valid(value));
}
async function load(path) {
    let raw;
    try {
        raw = await readFile(path, 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return {};
        throw error;
    }
    const doc = JSON.parse(raw);
    if (doc?.version !== 1 || !validMap(doc.models, gate => gate != null
        && Number.isSafeInteger(gate.until)
        && validMap(gate.hits, Number.isSafeInteger) && validMap(gate.resets, Number.isSafeInteger)
        && (gate.lease === undefined || (typeof gate.lease?.id === 'string' && Number.isSafeInteger(gate.lease.until))))) {
        throw new Error('Invalid cascade sidecar');
    }
    return doc.models;
}
function prune(models, at) {
    for (const [id, gate] of Object.entries(models)) {
        for (const [account, hit] of Object.entries(gate.hits))
            if (hit + WINDOW <= at)
                delete gate.hits[account];
        for (const [account, reset] of Object.entries(gate.resets))
            if (reset <= at)
                delete gate.resets[account];
        // A newer cooldown wins over a lease still on disk after a failed publish.
        if (gate.lease && (gate.lease.until <= at || gate.until > at))
            delete gate.lease;
        // Only success closes the gate. Several sessions can wake together hours after
        // the last chat hit when the upstream account resets outlast the dedup window.
        if (!gate.lease && !gate.until
            && !Object.keys(gate.hits).length && !Object.keys(gate.resets).length)
            delete models[id];
    }
}
// On recovery keep the stricter deadline. Never replace a peer's live lease with a local one.
function mergePending(models, pending) {
    for (const [id, local] of Object.entries(pending)) {
        const gate = models[id] ??= local;
        gate.until = Math.max(gate.until, local.until);
        if (local.lease) {
            gate.lease ??= local.lease;
            if (gate.lease.id === local.lease.id)
                gate.lease.until = Math.max(gate.lease.until, local.lease.until);
        }
        for (const field of ['hits', 'resets']) {
            for (const [account, stamp] of Object.entries(local[field])) {
                gate[field][account] = Math.max(gate[field][account] ?? 0, stamp);
            }
        }
    }
}
function blocked(gate, at, accountId) {
    const reset = accountId === undefined ? 0 : gate.resets[key(accountId)] ?? 0;
    const until = Math.max(gate.until, gate.lease?.until ?? 0, reset);
    return until > at ? until : undefined;
}
export function createCascadeGuard({ now = Date.now, warn } = {}) {
    let sidecar;
    let memory = {};
    let pending = false;
    let warned = false;
    let tail = Promise.resolve();
    // Serialize local callers even if the lock or the filesystem is unavailable. The lock
    // covers only read/decide/commit, never an upstream request. Checks are snapshot reads.
    function access(modelId, write, action) {
        const id = key(modelId);
        const task = tail.then(async () => {
            const path = sidecar ??= `${workbuddyPoolStorePath('cn')}.cascade`;
            let started = false;
            let applied;
            function apply() {
                const at = now();
                prune(memory, at);
                const gate = memory[id] ?? { until: 0, hits: {}, resets: {} };
                const value = action(gate, at);
                if (gate.until || Object.keys(gate.resets).length)
                    memory[id] = gate;
                applied = { value };
                return value;
            }
            async function run() {
                started = true;
                const disk = await load(path);
                const before = write ? JSON.stringify(disk) : undefined;
                if (pending)
                    mergePending(disk, memory);
                memory = disk;
                const value = apply();
                if (write) {
                    if (before !== JSON.stringify(memory)) {
                        await writeFileAtomic(path, JSON.stringify({ version: 1, models: memory }), { mode: 0o600, dirMode: 0o700 });
                    }
                    pending = false;
                }
                return value;
            }
            try {
                return await (write ? withFileLock(path, run) : run());
            }
            catch {
                // Do not replay a decision if publishing or unlocking failed after it was made.
                if (!started) {
                    // A lock timeout can still leave an authoritative atomic snapshot readable.
                    const disk = await load(path).catch(() => undefined);
                    if (disk) {
                        if (pending)
                            mergePending(disk, memory);
                        memory = disk;
                    }
                }
                if (write)
                    pending = true;
                if (!warned) {
                    warned = true;
                    try {
                        warn?.('WorkBuddy: cascade state unavailable; using local protection only.');
                    }
                    catch { /* optional diagnostic */ }
                }
                return applied ? applied.value : apply();
            }
        });
        tail = task.then(() => undefined, () => undefined);
        return task;
    }
    // A prefill can outlive the crash-recovery TTL. Renew only while this send is
    // in flight, never holding the file lock over the network or reviving a lost lease.
    function keepAlive(modelId, lease, signal) {
        let renewing = false;
        const timer = setInterval(() => {
            if (renewing)
                return;
            renewing = true;
            void access(modelId, true, (gate, at) => {
                if (signal.aborted || gate.lease?.id !== lease)
                    return false;
                gate.lease.until = at + LEASE;
                return true;
            }).then(active => {
                renewing = false;
                if (!active)
                    stop();
            }, stop);
        }, LEASE / 2);
        timer.unref();
        function stop() {
            clearInterval(timer);
            signal.removeEventListener('abort', stop);
        }
        signal.addEventListener('abort', stop, { once: true });
        return stop;
    }
    return {
        async check(modelId, accountId) {
            return access(modelId, false, (gate, at) => blocked(gate, at, accountId));
        },
        // A manual batch must not race or consume the first real recovery turn.
        async canProbe(modelId, accountId) {
            return access(modelId, false, (gate, at) => !gate.until && blocked(gate, at, accountId) === undefined);
        },
        async accountResets(modelId, accountIds) {
            return access(modelId, false, gate => {
                const resets = new Map();
                for (const id of accountIds) {
                    const reset = gate.resets[key(id)];
                    if (reset !== undefined)
                        resets.set(id, reset);
                }
                return resets;
            });
        },
        async enter(modelId, accountId) {
            return access(modelId, true, (gate, at) => {
                const until = blocked(gate, at, accountId);
                if (until !== undefined)
                    return { until };
                if (!gate.until)
                    return {};
                const lease = randomUUID();
                gate.lease = { id: lease, until: at + LEASE };
                return { lease, keepAlive: signal => keepAlive(modelId, lease, signal) };
            });
        },
        async limit(modelId, accountId, resetAtMs, source) {
            return access(modelId, true, (gate, at) => {
                const account = key(accountId);
                const reset = Math.ceil(resetAtMs);
                if (Number.isSafeInteger(reset) && reset > at) {
                    gate.resets[account] = Math.max(gate.resets[account] ?? 0, reset);
                }
                if (source === 'chat') {
                    const duplicate = gate.hits[account] !== undefined;
                    gate.hits[account] = at;
                    // Concurrent duplicates neither escalate nor extend the cooldown. A failed
                    // half-open retry must still reopen it, even for the same account.
                    if (!duplicate || gate.until <= at) {
                        const step = Math.min(Object.keys(gate.hits).length, STEPS.length) - 1;
                        gate.until = Math.max(gate.until, at + STEPS[step] * MINUTE);
                    }
                    delete gate.lease;
                }
                return gate.until > at ? gate.until : 0;
            });
        },
        async finish(modelId, lease, success) {
            return access(modelId, true, gate => {
                if (gate.lease?.id !== lease)
                    return;
                delete gate.lease;
                if (success)
                    gate.until = 0; // Keep both the sliding hit window and longer account resets.
            });
        },
    };
}
