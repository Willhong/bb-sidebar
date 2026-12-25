import { beforeEach, describe, expect, it, vi } from "vitest";
import plugin from "./server";
import {
  availablePullRequest,
  createFakePluginHost,
  disposers,
  projectThread,
  projectsWith,
  pullRequestStatus,
  settleQuietThreads,
  type ProjectThread,
} from "./test-server";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const start = Date.now();
const at = (time: number) => ({ createdAt: time, updatedAt: time, latestAttentionAt: time, status: "idle" as const });
// Quiet threads settle after three days by default.
const recent = at(start - DAY_MS);
const overdue = at(start - 4 * DAY_MS);

const absent = { outcome: "absent" as const };
const unavailable = { outcome: "unavailable" as const, message: "no git remotes found" };
type Row = typeof absent | typeof unavailable | ReturnType<typeof availablePullRequest>;

/** Runs passes at set minutes and returns the workspaces each one asked PR Status about. */
async function load(threads: ProjectThread[], row: (environmentId: string) => Row) {
  const batches: string[][] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb-sidebar",
    sdk: {
      projects: { list: async () => projectsWith(threads) },
      plugins: { callRpc: pullRequestStatus(row, batches), getSettings: settleQuietThreads },
    },
  });
  await plugin(bb);
  disposers.push(() => harness.lifecycle.dispose());
  const pass = async (minute: number) => {
    vi.mocked(Date.now).mockReturnValue(start + minute * MINUTE_MS);
    batches.length = 0;
    const { changedThreadIds } = (await harness.behavior.callRpc("evaluateAutoSettle", {})) as {
      changedThreadIds: string[];
    };
    return { asked: batches.flat(), changedThreadIds };
  };
  return { batches, harness, pass };
}

describe("automatic settle reuses recent PR answers", () => {
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(start);
  });

  it("asks only about workspaces whose answer can move a thread", async () => {
    // A quiet thread stays out of Settled, and in the lookup, while its child works.
    const blocked = (id: string) => [
      projectThread({ id, environmentId: `env_${id}`, ...overdue }),
      projectThread({ id: `${id}_child`, parentThreadId: id, ...recent, status: "active" }),
    ];
    const { pass } = await load(
      [
        projectThread({ id: "absent", environmentId: "env_absent", ...recent }),
        ...blocked("absent_overdue"),
        projectThread({ id: "no_remote", environmentId: "env_no_remote", ...overdue }),
        projectThread({ id: "open", environmentId: "env_open", ...recent }),
        projectThread({ id: "hidden_root", environmentId: "env_hidden_root", ...overdue, visibility: "hidden" }),
        projectThread({
          id: "hidden_child",
          parentThreadId: "open",
          environmentId: "env_hidden_child",
          ...recent,
          visibility: "hidden",
        }),
      ],
      (environmentId) => {
        if (environmentId === "env_open") return availablePullRequest("open");
        return environmentId === "env_no_remote" ? unavailable : absent;
      },
    );

    const everyPass = ["env_absent_overdue", "env_open"];
    const absentToo = ["env_absent", ...everyPass, "env_hidden_child"];
    expect((await pass(0)).asked).toEqual([
      "env_absent",
      "env_absent_overdue",
      "env_no_remote",
      "env_open",
      "env_hidden_child",
    ]);
    expect((await pass(5)).asked).toEqual(everyPass);
    expect((await pass(10)).asked).toEqual(everyPass);
    expect((await pass(15)).asked).toEqual(absentToo);
    expect((await pass(20)).asked).toEqual(everyPass);
    expect((await pass(25)).asked).toEqual(everyPass);
    expect(new Set((await pass(30)).asked)).toEqual(new Set([...absentToo, "env_no_remote"]));
  });

  it("asks again as soon as any thread in the workspace has new activity", async () => {
    const threads = [
      projectThread({ id: "thr_a", environmentId: "env_absent", ...recent }),
      projectThread({ id: "thr_b", environmentId: "env_absent", ...recent }),
      projectThread({ id: "thr_c", environmentId: "env_no_remote", ...recent }),
    ];
    const { pass } = await load(threads, (environmentId) => (environmentId === "env_absent" ? absent : unavailable));
    expect((await pass(0)).asked).toEqual(["env_absent", "env_no_remote"]);
    expect((await pass(5)).asked).toEqual([]);
    threads[1]!.updatedAt = start + 6 * MINUTE_MS;
    expect((await pass(10)).asked).toEqual(["env_absent"]);
    threads[2]!.latestAttentionAt = start + 11 * MINUTE_MS;
    expect((await pass(15)).asked).toEqual(["env_no_remote"]);
  });

  it("never settles a thread on a reused answer once it passes the inactivity limit", async () => {
    let row: Row = absent;
    // Three days quiet at minute 7, between two passes.
    const threads = [projectThread({ id: "thr", environmentId: "env_thr", ...at(start - 3 * DAY_MS + 7 * MINUTE_MS) })];
    const { pass } = await load(threads, () => row);
    expect(await pass(0)).toEqual({ asked: ["env_thr"], changedThreadIds: [] });
    expect(await pass(5)).toEqual({ asked: [], changedThreadIds: [] });
    row = availablePullRequest("open");
    expect(await pass(10)).toEqual({ asked: ["env_thr"], changedThreadIds: [] });
    row = absent;
    expect(await pass(15)).toEqual({ asked: ["env_thr"], changedThreadIds: ["thr"] });
  });

  it("settles a thread within 30 minutes of an unreadable answer clearing", async () => {
    let row: Row = unavailable;
    const { pass } = await load([projectThread({ id: "thr", environmentId: "env_thr", ...overdue })], () => row);
    expect(await pass(0)).toEqual({ asked: ["env_thr"], changedThreadIds: [] });
    row = absent;
    for (const minute of [5, 10, 15, 20, 25]) {
      expect(await pass(minute)).toEqual({ asked: [], changedThreadIds: [] });
    }
    expect(await pass(30)).toEqual({ asked: ["env_thr"], changedThreadIds: ["thr"] });
  });

  it.each([
    [
      "a failed call",
      () => {
        throw new Error("PR Status unavailable");
      },
    ],
    ["a malformed row", () => ({ outcome: "available", pullRequest: { state: "merged" } }) as never],
  ])("asks again on the next pass after %s", async (_, noAnswer) => {
    let row: () => Row = noAnswer;
    const { pass } = await load([projectThread({ id: "thr", environmentId: "env_thr", ...recent })], () => row());
    expect((await pass(0)).asked).toEqual(["env_thr"]);
    expect((await pass(5)).asked).toEqual(["env_thr"]);
    row = () => absent;
    expect((await pass(10)).asked).toEqual(["env_thr"]);
    expect((await pass(15)).asked).toEqual([]);
  });

  it("asks about every workspace again after a rule changes", async () => {
    const { batches, harness, pass } = await load(
      [
        projectThread({ id: "thr_a", environmentId: "env_absent", ...recent }),
        projectThread({ id: "thr_b", environmentId: "env_no_remote", ...recent }),
      ],
      (environmentId) => (environmentId === "env_absent" ? absent : unavailable),
    );
    await pass(0);
    expect((await pass(5)).asked).toEqual([]);
    await harness.behavior.callRpc("updateSidebarSettings", { autoSettleAfterDays: 5 });
    await vi.waitFor(() => expect(batches).toEqual([["env_absent", "env_no_remote"]]));
  });
});
