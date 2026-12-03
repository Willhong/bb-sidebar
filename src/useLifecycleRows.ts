import { STORAGE_KEYS } from "./lib/storage-keys";
import { useEffect, useMemo, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { bbSidebarRpcContract } from "./contract";
import { useSidebarRead } from "./bb-sdk";
import type { ThreadLifecycleRow } from "./lifecycle";
import { createCachedRpcState } from "./lib/cached-rpc-state";
import { lifecycleRowsCodec } from "./lib/lifecycle-cache-codec";

export interface LifecycleRows {
  rows: ReadonlyMap<string, ThreadLifecycleRow>;
  /**
   * Whether the rows came from the server or a complete saved copy. Work that
   * skips settled threads waits until the lifecycle is known for every thread.
   */
  loaded: boolean;
  failed: boolean;
  refreshAfterWrite(): Promise<void>;
}

const lifecycleCache = createCachedRpcState(STORAGE_KEYS.lifecycle.key, lifecycleRowsCodec);
const NO_ROWS: ReadonlyMap<string, ThreadLifecycleRow> = new Map();
// A cold start whose first read failed retries on this beat until one lands.
// bb's cache retries network failures only, and not an HTTP refusal from a
// backend that is still reloading.
const UNLOADED_RETRY_MS = 30_000;

/**
 * The plugin's lifecycle rows, read above everything that classifies threads.
 * The rate-limit provider needs them to skip settled threads, and the inbox
 * needs its limit rows to place snoozed ones, so neither can own this read.
 *
 * bb's query cache rereads them when the server invalidates the lifecycle tag
 * and after a reconnect. The saved copy stands in until the first answer.
 */
export function useLifecycleRows(): LifecycleRows {
  const rpc = useRpc<typeof bbSidebarRpcContract>();
  const [saved] = useState(() => lifecycleCache.read(rpc));
  const { data, error, refresh, refreshAfterWrite } = useSidebarRead("listLifecycle");
  const fresh = useMemo(() => (data ? new Map(data.rows.map((row) => [row.threadId, row] as const)) : null), [data]);
  useEffect(() => {
    if (fresh) lifecycleCache.write(rpc, { rows: fresh, truncated: false });
  }, [fresh, rpc]);
  const rows = fresh ?? saved?.rows ?? NO_ROWS;
  const loaded = fresh !== null || (saved !== null && !saved.truncated);
  const failed = fresh === null && error !== null;

  // Let the initial sidebar render and its reads finish before checking policy.
  useEffect(() => {
    let disposed = false;
    const timer = window.setTimeout(() => {
      void rpc
        .call("evaluateAutoSettle", { deferred: true })
        .then(({ changedThreadIds }) => {
          if (!disposed && changedThreadIds.length > 0) void refresh();
        })
        .catch(() => {
          // The scheduled evaluator will reconcile after a temporary failure.
        });
    }, 10_000);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [refresh, rpc]);

  useEffect(() => {
    if (loaded) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void refresh();
    }, UNLOADED_RETRY_MS);
    return () => window.clearInterval(timer);
  }, [refresh, loaded]);

  return useMemo(() => ({ rows, loaded, failed, refreshAfterWrite }), [rows, loaded, failed, refreshAfterWrite]);
}
