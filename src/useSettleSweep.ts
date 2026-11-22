import { useCallback, useEffect, useRef, useState } from "react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";

/** How long the settle sweep plays before the thread actually moves. */
const SETTLE_SWEEP_MS = 520;

const NONE: ReadonlySet<string> = new Set();

function shouldAnimateSettle(): boolean {
  return typeof window.matchMedia === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Plays the settle sweep, then sends the settle.
 *
 * The pending settle lives in the inbox, not in a card: a row that moves to
 * another list during the sweep remounts its card, and a card-owned timer
 * would silently drop the settle the user asked for. The sweep ends when the
 * request settles, by which point the lifecycle rows have been reloaded.
 */
export function useSettleSweep(settle: (thread: PluginSidebarThread) => Promise<unknown>) {
  const [settlingThreadIds, setSettlingThreadIds] = useState(NONE);
  const pending = useRef(new Map<string, { timer: number | null; send: () => void }>());
  const latestSettle = useRef(settle);
  latestSettle.current = settle;

  const finish = useCallback((threadId: string) => {
    pending.current.delete(threadId);
    setSettlingThreadIds((current) => {
      if (!current.has(threadId)) return current;
      const next = new Set(current);
      next.delete(threadId);
      return next;
    });
  }, []);

  const startSettleSweep = useCallback(
    (thread: PluginSidebarThread) => {
      if (pending.current.has(thread.id)) return;
      if (!shouldAnimateSettle()) {
        void latestSettle.current(thread);
        return;
      }
      const request = {
        timer: null as number | null,
        send: () => {
          request.timer = null;
          void latestSettle.current(thread).finally(() => finish(thread.id));
        },
      };
      request.timer = window.setTimeout(request.send, SETTLE_SWEEP_MS);
      pending.current.set(thread.id, request);
      setSettlingThreadIds((current) => new Set(current).add(thread.id));
    },
    [finish],
  );

  // A sweep the user started is still a settle they asked for.
  useEffect(
    () => () => {
      for (const { timer, send } of [...pending.current.values()]) {
        if (timer === null) continue;
        window.clearTimeout(timer);
        send();
      }
    },
    [],
  );

  return { settlingThreadIds, startSettleSweep };
}
