import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { portScanContract, type PortRoot } from "./port-scan-contract";
import type { OpenPort, PortSnapshot } from "./contract";

const CACHE_MS = 30_000;
const STALE_CACHE_MS = 5 * 60_000;
const HOST_SCAN_TIMEOUT_MS = 4_000;
const COLD_WAIT_BUDGET_MS = 400;
// A host whose backoff ran out this long ago starts over at its first step.
const FAILURE_MEMORY_MS = 300_000;

async function forEachConcurrent<T>(items: T[], limit: number, visit: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await visit(items[next++]);
    }),
  );
}

// Hosts that scan are macOS or Linux, so environment paths use "/".
const isNestedUnder = (path: string, root: string) => path.startsWith(`${root.replace(/\/+$/, "")}/`);

/**
 * Open ports for the workspaces the app names. The app knows which threads
 * are live; bb has no notion of a settled thread, so the server no longer
 * lists threads to find workspaces. Results are fresh for 30s and can be
 * served for up to 5 minutes while a shared scan refreshes them.
 *
 * `ownerThreadId` is passed through as the host reported it. The app marks a
 * thread only when the owner is that thread and the port is in that thread's
 * own workspace, which is the check the thread listing used to make here.
 */
export function createPortDiscovery(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: portScanContract });
  const controller = new AbortController();
  bb.onDispose(() => controller.abort());
  const cache = new Map<string, { ports: OpenPort[]; at: number }>();
  const pending = new Map<string, Promise<OpenPort[]>>();
  let generation = 0;
  const failures = new Map<string, { attempts: number; retryAt: number }>();
  // Hosts whose platform has no port scan. That lasts, so unlike a failure it is not retried until a reload.
  const unsupportedHosts = new Set<string>();

  async function scan(environmentIds: readonly string[], report: (id: string, ports: OpenPort[]) => void) {
    const requested = new Set(environmentIds);
    // One bulk status read instead of one get per environment: thread rows keep a stale path during teardown.
    const ready = new Map<string, { path: string; hostId: string }>();
    for (let offset = 0; ; offset += 500) {
      const page = await bb.sdk.environments.list({ status: "ready", limit: 500, offset, signal: controller.signal });
      for (const env of page)
        if (env.status === "ready" && env.path) ready.set(env.id, { path: env.path, hostId: env.hostId });
      if (page.length < 500) break;
    }
    const byHost = new Map<string, PortRoot[]>();
    for (const environmentId of environmentIds) {
      const env = ready.get(environmentId);
      if (!env) {
        report(environmentId, []);
        continue;
      }
      byHost.set(env.hostId, [...(byHost.get(env.hostId) ?? []), { environmentId, path: env.path }]);
    }
    // A listener belongs to the deepest workspace that contains it. A ready
    // workspace nested inside a requested one keeps its own listeners even
    // when nobody asked for it, so they are not moved up to the parent. The
    // nesting is judged on bb's paths; the host compares resolved paths.
    for (const [environmentId, env] of ready) {
      const roots = byHost.get(env.hostId);
      if (requested.has(environmentId) || !roots?.some((root) => isNestedUnder(env.path, root.path))) continue;
      roots.push({ environmentId, path: env.path });
    }
    const now = Date.now();
    for (const [hostId, failure] of failures) if (failure.retryAt + FAILURE_MEMORY_MS < now) failures.delete(hostId);
    await forEachConcurrent([...byHost], 4, async ([hostId, roots]) => {
      controller.signal.throwIfAborted();
      const found = new Map<string, OpenPort[]>();
      for (const { environmentId } of roots) {
        if (requested.has(environmentId)) found.set(environmentId, []);
      }
      if (!unsupportedHosts.has(hostId) && Date.now() >= (failures.get(hostId)?.retryAt ?? 0)) {
        try {
          const result = await host.call(
            "scan",
            { roots },
            {
              hostId,
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(HOST_SCAN_TIMEOUT_MS)]),
            },
          );
          failures.delete(hostId);
          if (result.unsupported) unsupportedHosts.add(hostId);
          for (const { environmentId: owner, ...port } of result.ports) found.get(owner)?.push(port);
        } catch (error) {
          controller.signal.throwIfAborted();
          const attempts = Math.min((failures.get(hostId)?.attempts ?? 0) + 1, 5);
          failures.set(hostId, { attempts, retryAt: Date.now() + Math.min(30_000 * 2 ** (attempts - 1), 300_000) });
          bb.log.debug(`Port scan failed on ${hostId}: ${String(error)}`);
        }
      }
      for (const [id, ports] of found) report(id, ports);
    });
  }

  const discover = async ({ environmentIds }: { environmentIds: readonly string[] }): Promise<PortSnapshot> => {
    controller.signal.throwIfAborted();
    const now = Date.now();
    for (const [id, entry] of cache) if (now - entry.at >= STALE_CACHE_MS) cache.delete(id);
    const wanted = [...new Set(environmentIds)];
    const needsScan = wanted.filter((id) => {
      const entry = cache.get(id);
      return !pending.has(id) && (!entry || now - entry.at >= CACHE_MS);
    });
    if (needsScan.length) {
      const scanGeneration = generation;
      const runs = new Map(
        needsScan.map((id) => {
          let resolve!: (ports: OpenPort[]) => void;
          let reject!: (error: unknown) => void;
          const done = new Promise<OpenPort[]>((accept, fail) => {
            resolve = accept;
            reject = fail;
          });
          // Observe stale background failures while letting cold callers receive the same error.
          void done.catch(() => undefined);
          pending.set(id, done);
          return [id, { done, resolve, reject }] as const;
        }),
      );
      void scan(needsScan, (id, ports) => {
        const run = runs.get(id)!;
        if (pending.get(id) !== run.done) return;
        // Publish each host's results as it finishes so slow hosts cannot hide fast ones.
        if (scanGeneration === generation) cache.set(id, { ports, at: Date.now() });
        pending.delete(id);
        run.resolve(ports);
      }).catch((error: unknown) => {
        for (const [id, run] of runs) {
          if (pending.get(id) !== run.done) continue;
          pending.delete(id);
          run.reject(error);
        }
      });
    }
    const found = new Map<string, OpenPort[]>();
    const cold: Promise<void>[] = [];
    for (const id of wanted) {
      const entry = cache.get(id);
      if (entry) found.set(id, entry.ports);
      else {
        cold.push(
          pending.get(id)!.then((ports) => {
            found.set(id, ports);
          }),
        );
      }
    }
    if (cold.length) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const budget = new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, COLD_WAIT_BUDGET_MS);
      });
      try {
        await Promise.race([Promise.all(cold), budget]);
      } finally {
        clearTimeout(timeout);
      }
    }
    return {
      groups: wanted.flatMap((environmentId) => {
        const ports = found.get(environmentId);
        return ports?.length ? [{ environmentId, ports }] : [];
      }),
    };
  };
  return Object.assign(discover, {
    invalidate() {
      generation++;
      cache.clear();
    },
  });
}
