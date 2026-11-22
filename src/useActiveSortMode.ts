import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { bbSidebarRpcContract } from "./contract";
import type { ActiveSortMode } from "./inbox-layout";
import { activeSortCodec } from "./lib/inbox-preference-codecs";
import { readStoredValue, writeStoredValue } from "./lib/storage-codec";
import { STORAGE_KEYS } from "./lib/storage-keys";
import { errorDetail, toast } from "./lib/toast";
import type { useSidebarSettingsRead } from "./useSidebarSettings";

/** Keep the last confirmed sort for the first paint, with an immediate preview while saving. */
export function useActiveSortMode({
  settings,
  current,
  refreshAfterWrite,
}: ReturnType<typeof useSidebarSettingsRead>): [ActiveSortMode, Dispatch<SetStateAction<ActiveSortMode>>] {
  const rpc = useRpc<typeof bbSidebarRpcContract>();
  const key = STORAGE_KEYS.activeSort.key;
  const [deviceChoice, setDeviceChoice] = useState(() => readStoredValue(key, activeSortCodec));
  const [pending, setPending] = useState<ActiveSortMode | null>(null);
  const writes = useRef(Promise.resolve());
  const latestWrite = useRef(0);
  const triedImport = useRef(false);
  const mode = pending ?? settings?.activeSortMode ?? deviceChoice ?? "manual";

  const cacheChoice = useCallback(
    (choice: ActiveSortMode) => {
      setDeviceChoice(choice);
      writeStoredValue(key, activeSortCodec, choice);
    },
    [key],
  );

  const save = useCallback(
    (choice: ActiveSortMode, importOnly = false) => {
      const write = ++latestWrite.current;
      setPending(choice);
      // Preserve pick order when a previous click is still waiting on the server.
      writes.current = writes.current.then(async () => {
        try {
          const result = await rpc.call(
            "updateSidebarSettings",
            importOnly ? { activeSortModeIfUnset: choice } : { activeSortMode: choice },
          );
          if (write === latestWrite.current && result.activeSortMode != null) cacheChoice(result.activeSortMode);
          await refreshAfterWrite();
        } catch (error) {
          if (write === latestWrite.current)
            toast.error("Could not save the sort order", { description: errorDetail(error) });
        } finally {
          if (write === latestWrite.current) setPending(null);
        }
      });
    },
    [cacheChoice, refreshAfterWrite, rpc],
  );

  useEffect(() => {
    if (current === null) return;
    if (current.activeSortMode != null) {
      cacheChoice(current.activeSortMode);
    } else if (deviceChoice !== null && !triedImport.current && latestWrite.current === 0) {
      triedImport.current = true;
      save(deviceChoice, true);
    }
  }, [cacheChoice, current, deviceChoice, save]);

  const setMode = useCallback<Dispatch<SetStateAction<ActiveSortMode>>>(
    (action) => {
      const next = typeof action === "function" ? action(mode) : action;
      if (next !== mode) save(next);
    },
    [mode, save],
  );
  return [mode, setMode];
}
