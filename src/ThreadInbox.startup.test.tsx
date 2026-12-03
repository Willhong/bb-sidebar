import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { expect, it, vi } from "vitest";
import { lifecycleRowsCodec } from "./lib/lifecycle-cache-codec";
import { STORAGE_KEYS } from "./lib/storage-keys";
import {
  defaultSidebarSettings,
  deferred,
  inbox,
  listProps,
  loadInboxApp,
  rowLinks,
  startDrag,
  stubIntersectionObservers,
  thread,
} from "./test-inbox";
import { renderSlot } from "./test-slot";

await loadInboxApp();

const projects = [
  { id: "proj_1", name: "First", isPersonal: false, href: "", settingsHref: "" },
  { id: "proj_2", name: "Second", isPersonal: false, href: "", settingsHref: "" },
  { id: "proj_3", name: "Third", isPersonal: false, href: "", settingsHref: "" },
];
const lifecycleRows = Array.from({ length: 520 }, (_, i) => ({
  threadId: `settled-${i}`,
  settledAt: 200,
  snoozedUntil: null,
  snoozedAt: null,
}));

function workspace(id: string): NonNullable<PluginSidebarThread["environment"]> {
  return {
    id,
    branchName: id,
    name: id,
    path: `/repo/${id}`,
    isWorktree: true,
    providerId: "git-worktree",
    workspaceDisplayKind: "managed-worktree",
  };
}

function mountStartup(listLifecycle: () => Promise<{ rows: typeof lifecycleRows }>) {
  const threads = [
    ...lifecycleRows.map(({ threadId }) =>
      thread({ id: threadId, title: threadId, status: "error", environment: workspace("settled-tree") }),
    ),
    thread({ id: "live", title: "Live thread", status: "error", environment: workspace("live-tree") }),
  ];
  const getThreadLimits = vi.fn((_input: unknown) => ({}));
  const getOpenPorts = vi.fn((_input: unknown) => ({ groups: [] }));
  renderSlot(inbox, listProps, {
    sidebarThreads: { status: "ready", threads, projects },
    rpc: {
      listLifecycle,
      getThreadLimits,
      getOpenPorts,
      getSidebarSettings: () => ({ ...defaultSidebarSettings, inactiveThreadsEnabled: false }),
    },
  });
  return { getThreadLimits, getOpenPorts };
}

const shelf = (name: "Active" | "Inactive") => screen.getByRole("region", { name });
const rowIds = (name: "Active" | "Inactive") =>
  rowLinks(shelf(name)).map((link) => link.getAttribute("data-sidebar-thread-id"));

it.each(["cold", "legacy capped"])("waits for lifecycle at a large %s start", async (cache) => {
  if (cache === "legacy capped") {
    localStorage.setItem(STORAGE_KEYS.lifecycle.key, JSON.stringify(lifecycleRows.slice(0, 500)));
  }
  const pending = deferred<{ rows: typeof lifecycleRows }>();
  const { getThreadLimits, getOpenPorts } = mountStartup(() => pending.promise);
  expect(screen.queryByRole("region", { name: "Active" })).toBeNull();
  await screen.findByText("Loading threads…");
  expect(screen.queryByRole("link", { name: "settled-519" })).toBeNull();
  expect(getThreadLimits).not.toHaveBeenCalled();
  expect(getOpenPorts).not.toHaveBeenCalled();

  await act(async () => pending.resolve({ rows: lifecycleRows }));
  await within(await screen.findByRole("region", { name: "Active" })).findByRole("link", { name: "Live thread" });
  expect(rowIds("Active")).toEqual(["live"]);
  expect(screen.getByRole("region", { name: "Settled" })).toBeDefined();
  await waitFor(() => expect(getThreadLimits.mock.calls).toEqual([[{ keys: ["live"] }]]));
  await waitFor(() => expect(getOpenPorts.mock.calls).toEqual([[{ environmentIds: ["live-tree"] }]]));
  const saved = lifecycleRowsCodec.decode(localStorage.getItem(STORAGE_KEYS.lifecycle.key));
  expect(saved?.truncated).toBe(false);
  expect(saved?.rows.size).toBe(520);
});

it("renders immediately on a warm start with more than 500 complete saved rows", async () => {
  const rows = new Map(lifecycleRows.map((row) => [row.threadId, row]));
  localStorage.setItem(STORAGE_KEYS.lifecycle.key, lifecycleRowsCodec.encode({ rows, truncated: false }));
  const pending = deferred<{ rows: typeof lifecycleRows }>();
  const { getThreadLimits, getOpenPorts } = mountStartup(() => pending.promise);

  expect(rowIds("Active")).toEqual(["live"]);
  expect(screen.getByRole("region", { name: "Settled" })).toBeDefined();
  await waitFor(() => expect(getThreadLimits.mock.calls).toEqual([[{ keys: ["live"] }]]));
  await waitFor(() => expect(getOpenPorts.mock.calls).toEqual([[{ environmentIds: ["live-tree"] }]]));
});

it("shows only the initial card window after a first lifecycle read fails", async () => {
  const pending = deferred<{ rows: typeof lifecycleRows }>();
  const { getThreadLimits, getOpenPorts } = mountStartup(() => pending.promise);
  await screen.findByText("Loading threads…");
  await act(async () => pending.reject(new Error("backend reloading")));

  const active = await screen.findByRole("region", { name: "Active" });
  expect(rowLinks(active)).toHaveLength(60);
  expect(within(active).getByRole("button", { name: "Show more" })).toBeDefined();
  expect(getThreadLimits).not.toHaveBeenCalled();
  expect(getOpenPorts).not.toHaveBeenCalled();
});

function numberedThreads(count: number) {
  return Array.from({ length: count }, (_, i) => thread({ id: `row-${i}`, title: `Thread ${i}` }));
}

function mountCards({
  threads,
  activeThreadId = null,
  grouped = false,
  inactive = false,
  listLifecycle = () => ({ rows: [] }),
}: {
  threads: PluginSidebarThread[];
  activeThreadId?: string | null;
  grouped?: boolean;
  inactive?: boolean;
  listLifecycle?: () => unknown;
}) {
  if (grouped) {
    localStorage.setItem(STORAGE_KEYS.activeSort.key, "project");
    localStorage.setItem(STORAGE_KEYS.environmentGrouping.key, "true");
  }
  if (inactive) localStorage.setItem(STORAGE_KEYS.shelfExpansion.key, JSON.stringify({ inactive: true }));
  return renderSlot(
    inbox,
    { ...listProps, activeThreadId },
    {
      sidebarThreads: { status: "ready", threads, projects },
      rpc: {
        listLifecycle,
        getSidebarSettings: () => ({
          ...defaultSidebarSettings,
          activeSortMode: grouped ? "project" : "manual",
          inactiveThreadsEnabled: inactive,
        }),
        listInboxOrder: () => ({ inboxThreadIds: threads.map(({ id }) => id) }),
        reorderInbox: (input: unknown) => input,
      },
    },
  );
}

it("renders 50 unarchived top-level threads immediately while lifecycle is pending", () => {
  const pending = deferred<{ rows: [] }>();
  mountCards({
    threads: [
      ...numberedThreads(50),
      thread({ id: "archived", isArchived: true }),
      thread({ id: "child", parentThreadId: "row-0" }),
    ],
    listLifecycle: () => pending.promise,
  });
  expect(rowIds("Active")).toHaveLength(50);
});

it("renders all 60 cards without adding a Show more control or sentinel", async () => {
  const { observers } = stubIntersectionObservers();
  mountCards({ threads: numberedThreads(60) });
  const active = await screen.findByRole("region", { name: "Active" });
  expect(rowLinks(active)).toHaveLength(60);
  expect(within(active).queryByRole("button", { name: "Show more" })).toBeNull();
  expect([...observers.keys()].every((element) => element.closest("li") !== null)).toBe(true);
});

it.each(["Active", "Inactive"] as const)("pages the flat %s list via its fallback button", async (name) => {
  vi.stubGlobal("IntersectionObserver", undefined);
  mountCards({ threads: numberedThreads(110), activeThreadId: "row-109", inactive: name === "Inactive" });
  const region = await screen.findByRole("region", { name });
  expect(rowIds(name)).toEqual([...numberedThreads(60).map(({ id }) => id), "row-109"]);

  const more = within(region).getByRole("button", { name: "Show more" });
  fireEvent.click(more);
  expect(rowIds(name)).toHaveLength(101);
  fireEvent.click(more);
  expect(rowIds(name)).toHaveLength(110);
  expect(within(region).queryByRole("button", { name: "Show more" })).toBeNull();
});

it("shares the card limit across projects and worktrees and pages on intersection", async () => {
  const { notify } = stubIntersectionObservers();
  const environment = workspace("first-worktree");
  const threads = numberedThreads(110).map((row, i) => ({
    ...row,
    projectId: i < 55 ? "proj_1" : i < 105 ? "proj_2" : "proj_3",
    environment: i < 55 ? environment : null,
  }));
  mountCards({ threads, activeThreadId: "row-109", grouped: true });
  const active = await screen.findByRole("region", { name: "Active" });
  expect(within(active).getByRole("button", { name: "first-worktree (55)" })).toBeDefined();
  expect(within(active).getByRole("button", { name: "Second (50)" })).toBeDefined();
  expect(within(active).getByRole("button", { name: "Third (5)" })).toBeDefined();
  expect(rowIds("Active")).toEqual([...threads.slice(0, 60).map(({ id }) => id), "row-109"]);

  const more = within(active).getByRole("button", { name: "Show more" });
  expect(more.closest("[data-list-motion-scroller]")).not.toBeNull();
  act(() => notify(more, false));
  expect(rowIds("Active")).toHaveLength(61);
  act(() => notify(more, true));
  expect(rowIds("Active")).toHaveLength(101);
  act(() => notify(more, true));
  expect(rowIds("Active")).toHaveLength(110);
  expect(within(active).queryByRole("button", { name: "Show more" })).toBeNull();
});

it("keeps the same dragged card mounted when the drag preview moves it past the prefix", async () => {
  mountCards({ threads: numberedThreads(70), activeThreadId: "row-69" });
  const active = await screen.findByRole("region", { name: "Active" });
  const moving = within(active).getByRole("link", { name: "Thread 59" });
  const target = within(active).getByRole("link", { name: "Thread 69" });

  const drag = startDrag(moving, target.closest("li")!);
  expect(within(active).getByRole("link", { name: "Thread 59" })).toBe(moving);
  expect(rowIds("Active").slice(-2)).toEqual(["row-69", "row-59"]);
  drag.drop();
});
