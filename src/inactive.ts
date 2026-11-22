import type { PluginSidebarThread } from "@get-bb/plugin-sdk";
import { isThreadWorking } from "./lifecycle";
import { threadAgeTimestamp } from "./relative-time";

export const DEFAULT_INACTIVE_AFTER_HOURS = 6;
export const MIN_INACTIVE_AFTER_HOURS = 1;
export const MAX_INACTIVE_AFTER_HOURS = 720;

const HOUR_MS = 60 * 60 * 1_000;

export function isValidInactiveAfterHours(hours: number): boolean {
  return Number.isInteger(hours) && hours >= MIN_INACTIVE_AFTER_HOURS && hours <= MAX_INACTIVE_AFTER_HOURS;
}

/** Invalid settings keep threads in Active instead of hiding them. */
export function parseInactiveAfterHours(enabled: boolean, rawHours: string): number | null {
  if (!enabled) return null;
  const hours = Number(rawHours);
  return isValidInactiveAfterHours(hours) ? hours : null;
}

/**
 * When the thread last did something, for the Inactive shelf and the Recent
 * activity sort. Live work or a question waiting on the user counts as now;
 * otherwise the card's age, which ignores bb's pin, unpin, and mark-read bumps.
 */
export function lastActivityAt(thread: PluginSidebarThread, now: number): number {
  if (isThreadWorking(thread) || thread.hasPendingInteraction || thread.indicator === "waiting-for-input") return now;
  return threadAgeTimestamp(thread);
}

export function isInactiveThread(thread: PluginSidebarThread, now: number, afterHours: number | null): boolean {
  if (afterHours === null) return false;
  return lastActivityAt(thread, now) <= now - afterHours * HOUR_MS;
}
