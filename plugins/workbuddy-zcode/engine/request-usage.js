import { conversationRequestIdForMessage } from "./upstream.js";
import { parseRequestUsageTime, requestUsageDayStamp } from "./request-usage-time.js";
export const REQUEST_USAGE_DEADLINE_MS = 8_000;
export const REQUEST_USAGE_MAX_ATTEMPTS = 4;
export const REQUEST_USAGE_CLAIM_LIMIT = 4_096;
const REQUEST_USAGE_ATTEMPT_OFFSETS_MS = [0, 1_000, 3_000, 7_000];
/** The conversation-request id carried by the official usage row, if known. */
export function requestUsageIdForMessage(responseId) {
    return responseId === undefined || responseId === '' ? undefined : conversationRequestIdForMessage(responseId);
}
/**
 * Bounded, process-local attribution shared by ordinary positive streams and
 * zero-credit billing lookups. A row can be claimed exactly once while its id
 * remains in the table; oldest entries are evicted at the configured limit.
 */
export class RequestUsageClaims {
    limit;
    ids = new Map();
    constructor(limit = REQUEST_USAGE_CLAIM_LIMIT) {
        this.limit = limit;
        if (!Number.isSafeInteger(limit) || limit <= 0)
            throw new Error('invalid request-usage claim limit');
    }
    has(id) {
        return this.ids.has(id);
    }
    /** Atomic check-and-claim for the synchronous exact-id match path. */
    claim(id) {
        if (this.ids.has(id))
            return false;
        this.ids.set(id, true);
        while (this.ids.size > this.limit) {
            const oldest = this.ids.keys().next().value;
            if (oldest === undefined)
                break;
            this.ids.delete(oldest);
        }
        return true;
    }
    get size() {
        return this.ids.size;
    }
}
/** Apply a late positive settlement to the card's running turn summary. */
export function addSettledTurnCredit(summary, credit) {
    if (!Number.isFinite(credit) || credit <= 0)
        return;
    summary.total += credit;
    summary.last = credit;
}
function abortReason(signal) {
    return signal.reason ?? new DOMException('request-usage lookup aborted', 'AbortError');
}
/** Resolve on abort even if a buggy/client adapter ignores the fetch signal. */
function withAbort(promise, signal) {
    if (signal.aborted)
        return Promise.reject(abortReason(signal));
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            signal.removeEventListener('abort', onAbort);
            reject(abortReason(signal));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(value => {
            signal.removeEventListener('abort', onAbort);
            resolve(value);
        }, error => {
            signal.removeEventListener('abort', onAbort);
            reject(error);
        });
    });
}
function waitForDelay(ms, signal) {
    if (ms <= 0 || signal.aborted)
        return Promise.resolve();
    return new Promise(resolve => {
        const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            resolve();
        };
        const timer = setTimeout(finish, ms);
        signal.addEventListener('abort', finish, { once: true });
    });
}
/**
 * Look up the real charge for an explicitly zero-credit international stream.
 *
 * Only the exact conversation-request id is eligible. There is deliberately no
 * model/time heuristic: a free or genuinely zero-credit request must never
 * inherit a nearby request's charge. The whole operation is bounded by one
 * deadline, at most four reads, and the caller's cancellation signal.
 */
export async function lookupRequestUsageCredit(options) {
    if (options.region !== 'global' || options.modelId === '' || options.signal?.aborted === true)
        return undefined;
    const recordId = requestUsageIdForMessage(options.responseId);
    if (recordId === undefined || options.claims.has(recordId))
        return undefined;
    const startedAt = Date.now();
    const deadlineAt = startedAt + REQUEST_USAGE_DEADLINE_MS;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new DOMException('request-usage deadline exceeded', 'AbortError')), REQUEST_USAGE_DEADLINE_MS);
    const signal = options.signal === undefined ? timeout.signal : AbortSignal.any([options.signal, timeout.signal]);
    try {
        for (const offset of REQUEST_USAGE_ATTEMPT_OFFSETS_MS) {
            if (signal.aborted)
                return undefined;
            const waitMs = offset - (Date.now() - startedAt);
            if (waitMs > 0)
                await waitForDelay(Math.min(waitMs, Math.max(0, deadlineAt - Date.now())), signal);
            if (signal.aborted || Date.now() >= deadlineAt)
                return undefined;
            try {
                const pending = options.client.fetchRequestUsage(options.credential, {
                    startTime: requestUsageDayStamp(options.startedAtMs - 300_000, false),
                    endTime: requestUsageDayStamp(Date.now() + 300_000, true),
                    pageNum: 1,
                    pageSize: 100,
                }, signal);
                const records = await withAbort(pending, signal);
                const exact = records.find(record => record.requestId === recordId);
                if (exact === undefined)
                    continue;
                return options.claims.claim(exact.requestId) ? exact.credit : undefined;
            }
            catch {
                if (signal.aborted)
                    return undefined;
            }
        }
        return undefined;
    }
    finally {
        clearTimeout(timer);
    }
}
/** Parse a usage-row timestamp with the same zone contract as the query. */
export { parseRequestUsageTime };
