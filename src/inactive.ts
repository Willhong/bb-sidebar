import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { isThreadWorking } from "./lifecycle";
import { threadAgeTimestamp } from "./relative-time";

export const DEFAULT_INACTIVE_AFTER_HOURS = 6;
export const MIN_INACTIVE_AFTER_HOURS = 1;
export const MAX_INACTIVE_AFTER_HOURS = 720;

const HOUR_MS = 60 * 60 * 1_000;

export type InactiveThread = Pick<
  PluginSidebarThread,
  | "activity"
  | "createdAt"
  | "hasPendingInteraction"
  | "indicator"
  | "latestAttentionAt"
  | "parentThreadId"
  | "updatedAt"
>;

/** Invalid settings keep threads in Active instead of hiding them. */
export function parseInactiveAfterHours(
  enabled: boolean,
  rawHours: string,
): number | null {
  if (!enabled) return null;
  const hours = Number(rawHours);
  return Number.isInteger(hours) &&
    hours >= MIN_INACTIVE_AFTER_HOURS &&
    hours <= MAX_INACTIVE_AFTER_HOURS
    ? hours
    : null;
}

/**
 * When the thread last did something, for the Inactive shelf and the Recent
 * activity sort.
 *
 * Work in flight or a question waiting on the user counts as happening now:
 * the age stamp only moves when a turn ends, so a long run would otherwise
 * read as idle. Everything else uses the card's age, which ignores the
 * `updatedAt` bumps bb makes for pin, unpin, and mark read.
 */
export function lastActivityAt(thread: InactiveThread, now: number): number {
  if (
    isThreadWorking(thread) ||
    thread.hasPendingInteraction ||
    thread.indicator === "waiting-for-input"
  ) {
    return now;
  }
  return Math.max(thread.createdAt, threadAgeTimestamp(thread));
}

export function isInactiveThread(
  thread: InactiveThread,
  now: number,
  afterHours: number | null,
): boolean {
  if (afterHours === null) return false;
  return lastActivityAt(thread, now) <= now - afterHours * HOUR_MS;
}
