import type { ThreadLifecycleRow } from "../lifecycle";
import { MAX_CACHED_LIFECYCLE_ROWS, pruneLifecycleRows } from "./safe-storage";
import type { StorageCodec } from "./storage-codec";

const LEGACY_ROW_LIMIT = 500;

interface LifecycleCache {
  rows: ReadonlyMap<string, ThreadLifecycleRow>;
  truncated: boolean;
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function decodeRow(value: unknown): ThreadLifecycleRow | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Partial<ThreadLifecycleRow>;
  if (
    typeof row.threadId !== "string" ||
    (row.parkedAt !== undefined && !isNullableNumber(row.parkedAt)) ||
    !isNullableNumber(row.settledAt) ||
    !isNullableNumber(row.snoozedUntil) ||
    !isNullableNumber(row.snoozedAt) ||
    (row.settledOverride !== undefined &&
      row.settledOverride !== null &&
      row.settledOverride !== "active" &&
      row.settledOverride !== "settled")
  )
    return null;
  return {
    threadId: row.threadId,
    settledAt: row.settledAt,
    parkedAt: row.parkedAt ?? null,
    snoozedUntil: row.snoozedUntil,
    snoozedAt: row.snoozedAt,
    settledOverride: row.settledOverride ?? null,
  };
}

function decodeCompactRow(value: unknown): ThreadLifecycleRow | null {
  if (!Array.isArray(value) || value.length > 6) return null;
  const [threadId, settledAt = null, parkedAt = null, snoozedUntil = null, snoozedAt = null, settledOverride = null] =
    value;
  return decodeRow({ threadId, settledAt, parkedAt, snoozedUntil, snoozedAt, settledOverride });
}

function encodeCompactRow(row: ThreadLifecycleRow): (string | number | null)[] {
  const tuple = [
    row.threadId,
    row.settledAt,
    row.parkedAt ?? null,
    row.snoozedUntil,
    row.snoozedAt,
    row.settledOverride ?? null,
  ];
  while (tuple.at(-1) === null) tuple.pop();
  return tuple;
}

function decodeRows(values: unknown[], truncated: boolean, decode: typeof decodeRow): LifecycleCache | null {
  const rows = new Map<string, ThreadLifecycleRow>();
  for (const value of values) {
    const row = decode(value);
    if (!row) return null;
    rows.set(row.threadId, row);
  }
  if (rows.size <= MAX_CACHED_LIFECYCLE_ROWS) return { rows, truncated };
  const kept = pruneLifecycleRows([...rows.values()]);
  return { rows: new Map(kept.map((row) => [row.threadId, row])), truncated: true };
}

export function decodeLifecycleCache(input: unknown): LifecycleCache | null {
  if (Array.isArray(input)) {
    // Older versions never recorded whether they had dropped rows at the cap.
    return decodeRows(input, input.length >= LEGACY_ROW_LIMIT, decodeRow);
  }
  if (typeof input !== "object" || input === null) return null;
  const { v, truncated, rows } = input as { v?: unknown; truncated?: unknown; rows?: unknown };
  if (v !== 2 || typeof truncated !== "boolean" || !Array.isArray(rows)) return null;
  return decodeRows(rows, truncated, decodeCompactRow);
}

export function decodeLifecycleRows(input: unknown): ReadonlyMap<string, ThreadLifecycleRow> | null {
  return decodeLifecycleCache(input)?.rows ?? null;
}

export const lifecycleRowsCodec: StorageCodec<LifecycleCache> = {
  decode: (stored) => (stored ? decodeLifecycleCache(JSON.parse(stored)) : null),
  encode: ({ rows, truncated }) => {
    const kept = pruneLifecycleRows([...rows.values()]);
    return JSON.stringify({ v: 2, truncated: truncated || kept.length < rows.size, rows: kept.map(encodeCompactRow) });
  },
};
