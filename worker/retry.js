/* Retrying a D1 read that failed for a passing reason.

   On 15 Dec 2026 at 18:42-18:43 UTC the apps' booking queue and workshop list
   failed seven times with "D1_ERROR: Network connection lost." for about a
   minute. Cloudflare names that error, a storage reset and a code-update
   reset as passing, and says to retry the operation when it is safe to
   repeat (developers.cloudflare.com/d1/observability/debug-d1/). D1 retries
   plain SELECTs itself, but each of these calls first makes sure its tables
   exist (CREATE TABLE IF NOT EXISTS), which D1 does not count as a read, so
   nothing retried it.

   withRetry is for calls that only read, or only make tables if they are
   missing: repeating them changes nothing. It is never used for a call that
   books, moves, cancels or approves anything. */

const PASSING = [
  "Network connection lost",
  "storage caused object to be reset",
  "reset because its code was updated",
  "Cannot resolve D1 DB due to transient issue",
  "Replica disconnected from primary",
];

export const isPassingD1Error = (e) => {
  const m = String((e && e.message) || e || "");
  return PASSING.some((p) => m.includes(p));
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* Two more tries after the first, about 150 ms then 450 ms apart, with a
   little jitter. Anything that is not a passing D1 error is thrown at once. */
export async function withRetry(fn, { tries = 3, base = 150, sleep = wait } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      if (!isPassingD1Error(e) || i === tries - 1) throw e;
      await sleep(base * Math.pow(3, i) * (1 + Math.random() * 0.3));
    }
  }
  throw last;
}
