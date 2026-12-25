import { useMemo, useRef } from "react";
import type { PluginSidebarProject } from "@get-bb/plugin-sdk/app";
import { reuseRecords } from "./reuse";

/** `next`, or the value of an earlier render when `reuse` finds they say the same. Pass a stable `reuse`. */
export function useReused<T>(next: T, reuse: (previous: T, next: T) => T): T {
  const latest = useRef(next);
  return useMemo(() => {
    latest.current = reuse(latest.current, next);
    return latest.current;
  }, [next, reuse]);
}

/** bb's projects, which arrive as a new array of new objects on every thread update. */
export function useReusedProjects(projects: readonly PluginSidebarProject[]) {
  return useReused(projects, reuseRecords);
}
