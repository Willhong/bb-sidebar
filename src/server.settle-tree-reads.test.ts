import { describe, expect, it } from "vitest";
import { makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { threadTreeIds } from "./thread-tree";
import { loadPlugin, projectsWith, projectThread, type LifecycleListResult, type ProjectThread } from "./test-server";

type ListCall = [{ threadIds?: string[]; parentThreadId?: string; hasParent?: boolean }];

describe("settle reads only the thread's tree", () => {
  const unrelated = Array.from({ length: 1200 }, (_, i) => projectThread({ id: `other${i}` }));

  async function host(load: () => ProjectThread[]) {
    const harness = await loadPlugin();
    harness.inspection.sdk.stub("projects.list", async () => projectsWith(load()));
    harness.inspection.sdk.stub("threads.stop", async () => ({ ok: true }));
    harness.inspection.sdk.stub("terminals.list", async () => ({ sessions: [] }));
    const lists = () => (harness.inspection.sdk.callsTo("threads.list") as ListCall[]).map(([args]) => args);
    const rows = async () => ((await harness.behavior.callRpc("listLifecycle", {})) as LifecycleListResult).rows;
    return { harness, lists, rows };
  }

  it("settles, undoes and returns to Active without listing every thread", async () => {
    const threads = [
      ...unrelated,
      projectThread({ id: "top" }),
      projectThread({ id: "root", parentThreadId: "top" }),
      projectThread({ id: "child", parentThreadId: "root" }),
    ];
    const { harness, lists, rows } = await host(() => threads);
    const { undoToken } = (await harness.behavior.callRpc("settle", { threadId: "root" })) as { undoToken: string };
    // One read before the change and one to compare, then one per reclaimed thread.
    expect(lists().map((args) => args.threadIds ?? args.parentThreadId)).toEqual([
      ["root", "child"],
      ["root", "child"],
      "root",
      "child",
      ["root"],
      ["child"],
    ]);
    expect((await rows()).map((row) => row.threadId).sort()).toEqual(["child", "root"]);

    let before = lists().length;
    await harness.behavior.callRpc("unsettle", { threadId: "root", undoToken });
    expect(
      lists()
        .slice(before)
        .map((args) => args.threadIds),
    ).toEqual([["root", "child"]]);
    expect(await rows()).toEqual([]);

    await harness.behavior.callRpc("settle", { threadId: "top" });
    before = lists().length;
    await harness.behavior.callRpc("unsettle", { threadId: "root" });
    expect(
      lists()
        .slice(before)
        .map((args) => args.threadIds),
    ).toEqual([["root", "child", "top"]]);
    // The ancestor read with the tree wakes; nothing else changes.
    expect(await rows()).toEqual([expect.objectContaining({ threadId: "root", settledOverride: "active" })]);
  });

  it("covers the same threads as a walk over the full list", async () => {
    const threads = [
      projectThread({ id: "root", parentThreadId: "loop" }),
      projectThread({ id: "hidden", parentThreadId: "root", visibility: "hidden" }),
      projectThread({ id: "below-hidden", parentThreadId: "hidden", projectId: "other" }),
      projectThread({ id: "loop", parentThreadId: "below-hidden" }),
      projectThread({ id: "archived", parentThreadId: "root", archivedAt: 1 }),
      projectThread({ id: "below-archived", parentThreadId: "archived" }),
      projectThread({ id: "deleted", parentThreadId: "root", deletedAt: 1 }),
      projectThread({ id: "below-deleted", parentThreadId: "deleted" }),
      projectThread({ id: "unrelated" }),
    ];
    const { harness, rows } = await host(() => threads);
    const live = threads.filter((thread) => thread.archivedAt === null && thread.deletedAt === null);
    await harness.behavior.callRpc("settle", { threadId: "root" });
    const settled = (await rows()).map((row) => row.threadId).sort();
    expect(settled).toEqual(["below-hidden", "hidden", "loop", "root"]);
    expect(settled).toEqual(threadTreeIds(live, "root").sort());
    for (const threadId of ["archived", "deleted", "missing"]) {
      await expect(harness.behavior.callRpc("settle", { threadId })).rejects.toThrow("Thread is no longer available");
    }
  });

  it("does not wake ancestors above an archived one", async () => {
    const threads = [
      projectThread({ id: "top" }),
      projectThread({ id: "middle", parentThreadId: "top" }),
      projectThread({ id: "child", parentThreadId: "middle" }),
    ];
    const { harness, rows } = await host(() => threads);
    await harness.behavior.callRpc("settle", { threadId: "top" });
    threads[1]!.archivedAt = 1;
    await harness.behavior.callRpc("unsettle", { threadId: "child" });
    expect((await rows()).find((row) => row.threadId === "top")?.settledOverride).toBe("settled");
    expect((await rows()).find((row) => row.threadId === "child")?.settledOverride).toBe("active");
  });

  it("reads bb's pinned order only when the tree has a pin", async () => {
    const threads = [
      ...unrelated,
      projectThread({ id: "root", pinnedAt: 1, pinSortKey: "b" }),
      projectThread({ id: "child", parentThreadId: "root" }),
    ];
    const { harness, lists } = await host(() => threads);
    harness.inspection.sdk.stub("threads.unpin", async ({ threadId }) => {
      const thread = threads.find((thread) => thread.id === threadId)!;
      thread.pinnedAt = null;
      return makeThreadResponse({ id: threadId });
    });
    await harness.behavior.callRpc("settle", { threadId: "root" });
    const pages = lists().filter((args) => !args.threadIds);
    expect(pages).toHaveLength(3);
    expect(pages.every((args) => args.hasParent === false)).toBe(true);
  });

  it("falls back to the full list for a tree over bb's 200-ID limit", async () => {
    const children = Array.from({ length: 200 }, (_, i) => projectThread({ id: `child${i}`, parentThreadId: "root" }));
    const threads = [projectThread({ id: "root" }), ...children];
    const { harness, lists, rows } = await host(() => [...unrelated, ...threads]);
    await harness.behavior.callRpc("settle", { threadId: "root" });
    // 1,401 threads are three pages, read before the change and again to compare.
    expect(lists().filter((args) => !args.threadIds)).toHaveLength(6);
    expect(lists().every((args) => (args.threadIds?.length ?? 0) <= 200)).toBe(true);
    expect(await rows()).toHaveLength(201);

    // One thread fewer fits in a lookup.
    threads.pop();
    const before = lists().length;
    await harness.behavior.callRpc("settle", { threadId: "root" });
    expect(
      lists()
        .slice(before)
        .every((args) => args.threadIds),
    ).toBe(true);
  });

  // A tree over eight threads is compared with a second read of the whole tree.
  const largeTree = () => [
    projectThread({ id: "root" }),
    projectThread({ id: "child", parentThreadId: "root" }),
    projectThread({ id: "grandchild", parentThreadId: "child" }),
    projectThread({ id: "unrelated" }),
    ...Array.from({ length: 8 }, (_, i) => projectThread({ id: `sibling${i}`, parentThreadId: "root" })),
  ];
  const edit = (threads: ProjectThread[], id: string, change: Partial<ProjectThread>) =>
    Object.assign(threads.find((thread) => thread.id === id)!, change);

  it.each<[string, (threads: ProjectThread[]) => unknown]>([
    ["starts a turn", (threads) => edit(threads, "grandchild", { status: "active" })],
    ["has new activity", (threads) => edit(threads, "grandchild", { latestAttentionAt: 2 })],
    ["is archived", (threads) => edit(threads, "grandchild", { archivedAt: 1 })],
    ["is pinned", (threads) => edit(threads, "grandchild", { pinnedAt: 2 })],
    ["leaves the tree", (threads) => edit(threads, "grandchild", { parentThreadId: "unrelated" })],
    ["joins the tree", (threads) => edit(threads, "unrelated", { parentThreadId: "grandchild" })],
    ["is created", (threads) => threads.push(projectThread({ id: "new", parentThreadId: "grandchild" }))],
  ])("refuses to settle a large tree when a thread %s after the first read", async (_name, change) => {
    const threads = largeTree();
    const { harness, lists, rows } = await host(() => threads);
    let changed = false;
    harness.inspection.sdk.stub("projects.list", async () => {
      const snapshot = projectsWith(threads.map((thread) => ({ ...thread })));
      if (lists().length === 1 && !changed) {
        changed = true;
        change(threads);
      }
      return snapshot;
    });
    await expect(harness.behavior.callRpc("settle", { threadId: "root" })).rejects.toThrow("Thread tree changed");
    expect(await rows()).toEqual([]);
    expect(harness.inspection.sdk.callsTo("threads.stop")).toHaveLength(0);
  });
});
