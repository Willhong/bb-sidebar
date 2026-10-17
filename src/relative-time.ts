const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * The compact age label on a card: "now", "5m", "2h", "3d", "2w".
 *
 * Deliberately coarse. The exact minute does not help you decide what to look
 * at next, and a precise label would change on every render.
 *
 * Callers pass a cached `now` (the card quantizes it to the minute), so a
 * timestamp sitting exactly on a bucket boundary can read one unit low for up
 * to a minute. That is the accepted cost of a clock that does not churn.
 */
export function relativeTimeLabel(timestamp: number, now: number): string {
  const elapsed = now - timestamp;
  if (elapsed < MINUTE) return "now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
  if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
  if (elapsed < 7 * DAY) return `${Math.floor(elapsed / DAY)}d`;
  return `${Math.floor(elapsed / (7 * DAY))}w`;
}

/**
 * The moment a card's age counts from.
 *
 * bb bumps `updatedAt` for bookkeeping too — pin, unpin, mark read — so a row
 * would read "now" the instant it was pinned. A root thread's
 * `latestAttentionAt` moves only when a turn ends or fails, which is the
 * activity the age is meant to show. Sub-threads never get an attention stamp
 * for a finished turn, so they keep `updatedAt`.
 */
export function threadAgeTimestamp(thread: {
  readonly parentThreadId: string | null;
  readonly latestAttentionAt: number;
  readonly updatedAt: number;
}): number {
  return thread.parentThreadId === null
    ? thread.latestAttentionAt
    : thread.updatedAt;
}
