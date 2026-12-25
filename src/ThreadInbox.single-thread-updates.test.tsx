// @vitest-environment jsdom
import { useMemo, useSyncExternalStore } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginSdkApp, PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { SideChatRow } from "./contract";
import { renderSlot } from "./test-slot";
import {
  defaultProviders,
  defaultSidebarSettings,
  inbox,
  listProps,
  loadInboxApp,
  rowLinks,
  startDrag,
  thread,
} from "./test-inbox";

vi.mock("sonner", async () => (await import("./test-inbox")).sonnerMock());

const runtime = (globalThis as typeof globalThis & { __bbPluginRuntime: { pluginSdkApp: PluginSdkApp } })
  .__bbPluginRuntime.pluginSdkApp;

type Project = { id: string; name: string; isPersonal: boolean; href: string; settingsHref: string };
const project = (id: string, name: string): Project => ({ id, name, isPersonal: false, href: "", settingsHref: "" });

/**
 * bb's own thread list hook: one new snapshot per change, and every component
 * that calls the hook builds the full list again, with a new project array.
 * Unchanged threads keep their identity.
 */
let snapshot: { threads: PluginSidebarThread[]; projects: Project[] };
const listeners = new Set<() => void>();
let listBuilds = 0;
const drawnRows: string[] = [];

type Hooks = Pick<PluginSdkApp, "experimental_useSidebarThreads" | "useSidebarThreadShortcut">;
const hooks: Hooks = {
  experimental_useSidebarThreads: (() => {
    const current = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => snapshot,
    );
    return useMemo(() => {
      listBuilds += 1;
      return {
        status: "ready",
        threads: [...current.threads],
        projects: current.projects.map((entry) => ({ ...entry })),
      };
    }, [current]);
  }) as unknown as Hooks["experimental_useSidebarThreads"],
  // Cards and one-line rows each ask for their own shortcut once per draw.
  useSidebarThreadShortcut: (threadId) => {
    drawnRows.push(threadId);
    return null;
  },
};
Object.assign(runtime, hooks);

await loadInboxApp();

beforeEach(() => {
  listeners.clear();
});

function show(
  threads: PluginSidebarThread[],
  options: { settings?: object; rows?: object[]; sideChats?: SideChatRow[] } = {},
) {
  snapshot = { threads, projects: [project("proj_1", "bb"), project("proj_2", "Docs")] };
  return renderSlot(inbox, listProps, {
    providers: { status: "ready", providers: defaultProviders },
    rpc: {
      listLifecycle: () => ({ rows: options.rows ?? [] }),
      listSideChats: () => ({ sideChats: options.sideChats ?? [] }),
      getSidebarSettings: () => ({ ...defaultSidebarSettings, inactiveThreadsEnabled: false, ...options.settings }),
    },
  });
}

/** Publishes one update as bb does and returns what it cost. */
async function publish(change: () => void) {
  listBuilds = 0;
  drawnRows.length = 0;
  await act(async () => {
    change();
    for (const listener of [...listeners]) listener();
  });
  return { listBuilds, drawnRows: [...drawnRows] };
}

const updateThread = (id: string, fields: Partial<PluginSidebarThread>) =>
  publish(() => {
    snapshot = {
      ...snapshot,
      threads: snapshot.threads.map((entry) => (entry.id === id ? { ...entry, ...fields } : entry)),
    };
  });

/** Six cards; "a" has two children and one grandchild, "b" one child from another project. */
const family = () => [
  ...["a", "b", "c", "d", "e", "f"].map((id, index) =>
    thread({ id, title: `Work ${id}`, createdAt: 100 - index, isPinned: id === "f" }),
  ),
  thread({ id: "a1", title: "Child a1", parentThreadId: "a", createdAt: 20, indicator: "runtime" }),
  thread({ id: "a2", title: "Child a2", parentThreadId: "a", createdAt: 10 }),
  thread({ id: "a1x", title: "Grandchild a1x", parentThreadId: "a1", createdAt: 5, indicator: "runtime" }),
  thread({ id: "b1", title: "Child b1", parentThreadId: "b", projectId: "proj_2", indicator: "runtime" }),
];

const card = (id: string) =>
  rowLinks()
    .find((link) => link.dataset.sidebarThreadId === id)!
    .closest("li")!;
/** Every card shows, and the first answers from the server have been drawn. */
async function ready(cards = 6) {
  await waitFor(() => expect(rowLinks()).toHaveLength(cards));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
}

describe("one thread's update", () => {
  it("reads bb's list once however many rows show, and draws only that thread's row", async () => {
    show(family());
    await ready();
    expect(screen.getByRole("link", { name: /^Open grandchild thread: Grandchild a1x/ })).toBeDefined();
    const cost = await updateThread("c", { title: "Renamed c" });
    expect(cost).toEqual({ listBuilds: 1, drawnRows: ["c"] });
    expect(within(card("c")).getByText("Renamed c")).toBeDefined();
  });

  it("draws no row when the thread is not on screen", async () => {
    show([...family(), thread({ id: "gone", title: "Settled work" })], {
      rows: [
        {
          threadId: "gone",
          parkedAt: null,
          settledAt: 200,
          settledOverride: null,
          snoozedUntil: null,
          snoozedAt: null,
        },
      ],
    });
    await ready();
    expect(await updateThread("gone", { updatedAt: 500 })).toEqual({ listBuilds: 1, drawnRows: [] });
  });

  it.each([
    ["child", "a1", /^Open child thread: Renamed/],
    ["grandchild", "a1x", /^Open grandchild thread: Renamed/],
  ])("draws only the parent's card for a %s", async (_relation, id, name) => {
    show(family());
    await ready();
    expect(await updateThread(id, { title: "Renamed" })).toEqual({ listBuilds: 1, drawnRows: ["a"] });
    expect(within(card("a")).getByRole("link", { name })).toBeDefined();
  });

  it("leaves an open shelf alone until one of its own rows changes", async () => {
    const settled = ["s1", "s2", "s3"];
    show([...family(), ...settled.map((id) => thread({ id, title: `Settled ${id}` }))], {
      rows: settled.map((threadId, index) => ({
        threadId,
        parkedAt: null,
        settledAt: 200 + index,
        settledOverride: null,
        snoozedUntil: null,
        snoozedAt: null,
      })),
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Settled/ }));
    await waitFor(() => expect(rowLinks()).toHaveLength(9));
    expect((await updateThread("c", { updatedAt: 500 })).drawnRows).toEqual(["c"]);
    // One clock serves the shelf, so its rows are drawn together. The cards are not.
    const { drawnRows: drawn } = await updateThread("s2", { title: "Settled again" });
    expect(new Set(drawn)).toEqual(new Set(settled));
    expect(rowLinks().some((link) => link.getAttribute("aria-label")?.includes("Settled again"))).toBe(true);
  });

  it("leaves a card with a side chat alone when another thread changes", async () => {
    const sideChat: SideChatRow = {
      id: "side",
      projectId: "proj_1",
      sourceThreadId: "d",
      providerId: "codex",
      title: "Why",
      titleFallback: null,
      status: "active",
      runtimeStatus: "active",
      createdAt: 10,
      updatedAt: 20,
      lastReadAt: 20,
      latestAttentionAt: 20,
    };
    show(family(), { sideChats: [sideChat] });
    await screen.findByRole("link", { name: /^Open child thread: Side chat - Why/ });
    expect((await updateThread("c", { updatedAt: 500 })).drawnRows).toEqual(["c"]);
  });
});

describe("what a row shows after an update", () => {
  it("keeps an open hover card and its subthreads current", async () => {
    show(family());
    await ready();
    act(() =>
      rowLinks()
        .find((link) => link.dataset.sidebarThreadId === "a")!
        .focus(),
    );
    const details = await screen.findByRole("dialog", { name: "Thread details" });
    fireEvent.click(within(details).getByRole("button", { name: "Subthreads (2)" }));
    await updateThread("a", { title: "Renamed a", hasPendingInteraction: true });
    expect(within(details).getByText("Renamed a")).toBeDefined();
    expect(within(details).getByText("Status: Needs you")).toBeDefined();
    await updateThread("a2", { title: "Renamed a2" });
    expect(within(details).getByRole("link", { name: "Open subthread: Renamed a2" })).toBeDefined();
    await publish(() => {
      snapshot = {
        projects: [project("proj_1", "bb renamed"), project("proj_2", "Docs")],
        threads: [...snapshot.threads, thread({ id: "a3", title: "Child a3", parentThreadId: "a" })],
      };
    });
    expect(within(details).getByRole("button", { name: "Subthreads (3)" })).toBeDefined();
    expect(within(details).getByText("bb renamed")).toBeDefined();
  });

  it("reads bb's list for a hover card only while it is open", async () => {
    show(family());
    await ready();
    const link = rowLinks().find((entry) => entry.dataset.sidebarThreadId === "a")!;
    act(() => link.focus());
    await screen.findByRole("dialog", { name: "Thread details" });
    expect((await updateThread("c", { updatedAt: 500 })).listBuilds).toBe(2);
    fireEvent.keyDown(link, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Thread details" })).toBeNull());
    expect((await updateThread("c", { updatedAt: 501 })).listBuilds).toBe(1);
  });

  it("stops reading bb's list for a row's menu once the menu closes", async () => {
    show(family());
    await ready();
    const link = rowLinks().find((entry) => entry.dataset.sidebarThreadId === "a")!;
    fireEvent.contextMenu(link);
    const menu = await screen.findByRole("menu", { name: "Thread actions" });
    expect((await updateThread("c", { updatedAt: 500 })).listBuilds).toBeGreaterThan(1);
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu", { name: "Thread actions" })).toBeNull());
    fireEvent.keyDown(link, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Thread details" })).toBeNull());
    expect(await updateThread("c", { updatedAt: 501 })).toEqual({ listBuilds: 1, drawnRows: ["c"] });
  });

  it("keeps an opened menu's project and delete dialog current", async () => {
    show(family());
    await ready();
    fireEvent.contextMenu(rowLinks().find((entry) => entry.dataset.sidebarThreadId === "a")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete thread?" });
    expect(within(dialog).getByText("bb")).toBeDefined();
    await publish(() => {
      snapshot = {
        projects: [project("proj_1", "bb renamed"), project("proj_2", "Docs")],
        threads: snapshot.threads.map((entry) => (entry.id === "a" ? { ...entry, title: "Renamed a" } : entry)),
      };
    });
    expect(within(dialog).getByText("bb renamed")).toBeDefined();
    expect(within(dialog).getByText("Renamed a")).toBeDefined();
  });

  it("follows project renames on cards and on children from another project", async () => {
    show(family());
    await ready();
    expect(screen.getByRole("link", { name: /^Open child thread: Child b1, in project Docs/ })).toBeDefined();
    await publish(() => {
      snapshot = { ...snapshot, projects: [project("proj_1", "bb"), project("proj_2", "Manual")] };
    });
    expect(screen.getByRole("link", { name: /^Open child thread: Child b1, in project Manual/ })).toBeDefined();
    await publish(() => {
      snapshot = { ...snapshot, projects: [project("proj_1", "Core"), project("proj_2", "Manual")] };
    });
    expect(within(card("c")).getByText("Core")).toBeDefined();
  });

  it("follows a child that is added, moved, reordered, asks, or is archived", async () => {
    show(family());
    await ready();
    fireEvent.click(within(card("a")).getByRole("button", { name: /^2 child threads/ }));
    const children = (id: string) =>
      [...card(id).querySelectorAll<HTMLElement>("[data-child-thread-id]")].map((row) => row.dataset.childThreadId);
    expect(children("a")).toEqual(["a1", "a1x", "a2"]);

    await updateThread("a2", { createdAt: 30 });
    expect(children("a")).toEqual(["a2", "a1", "a1x"]);

    // The whole branch goes along to its new parent, and both cards follow.
    const moved = await updateThread("a1", { parentThreadId: "b" });
    expect(new Set(moved.drawnRows)).toEqual(new Set(["a", "b"]));
    expect(children("a")).toEqual(["a2"]);
    expect(children("b")).toEqual(expect.arrayContaining(["b1", "a1", "a1x"]));

    await updateThread("a1x", { indicator: "none", runtimeStatus: "idle", hasPendingInteraction: true });
    expect(within(card("b")).getByRole("button", { name: /^2 child threads, 1 need you/ })).toBeDefined();

    await updateThread("a2", { isArchived: true, archivedAt: 900 });
    expect(within(card("a")).queryByRole("button", { name: /child thread/ })).toBeNull();
  });

  it("starts and stops the working label, and the clock still moves idle cards", async () => {
    const now = Date.now();
    vi.useFakeTimers({ now, toFake: ["Date", "setInterval", "clearInterval"] });
    show(family().map((entry) => ({ ...entry, updatedAt: now, latestAttentionAt: now })));
    await ready();
    await updateThread("c", { indicator: "runtime", status: "active", runtimeStatus: "active" });
    expect(within(card("c")).getByText("Working")).toBeDefined();
    act(() => void vi.advanceTimersByTime(5 * 60_000));
    expect(within(card("c")).getByText(/^Working · [45]m$/)).toBeDefined();
    expect(within(card("d")).getByText(/^[45]m$/)).toBeDefined();
    await updateThread("c", {
      indicator: "none",
      status: "idle",
      runtimeStatus: "idle",
      latestAttentionAt: Date.now(),
    });
    expect(within(card("c")).queryByText(/^Working/)).toBeNull();
  });

  it("shows a provider limit that arrives after the thread fails", async () => {
    snapshot = { threads: family(), projects: [project("proj_1", "bb"), project("proj_2", "Docs")] };
    renderSlot(inbox, listProps, {
      providers: { status: "ready", providers: defaultProviders },
      rpc: {
        listLifecycle: () => ({ rows: [] }),
        listSideChats: () => ({ sideChats: [] }),
        getThreadLimits: () => ({
          c: { message: "Usage limit reached", resetsAt: null, timeZone: null, scheduled: null, retry: null },
        }),
      },
    });
    await ready();
    await updateThread("c", { status: "error", runtimeStatus: "error", indicator: "unread-error", isUnread: true });
    await waitFor(() => expect(within(card("c")).getByText("Limit reached")).toBeDefined());
  });

  it("keeps a rename open while other threads change", async () => {
    show(family());
    await ready();
    fireEvent.doubleClick(rowLinks().find((link) => link.dataset.sidebarThreadId === "c")!);
    const input = await within(card("c")).findByRole("textbox");
    fireEvent.change(input, { target: { value: "Half typed" } });
    await updateThread("d", { title: "Elsewhere" });
    await updateThread("c", { updatedAt: 500 });
    expect((within(card("c")).getByRole("textbox") as HTMLInputElement).value).toBe("Half typed");
  });
});

describe("reordering after updates that drew no card", () => {
  const showOrdered = async () => {
    const orders: unknown[] = [];
    snapshot = { threads: family(), projects: [project("proj_1", "bb"), project("proj_2", "Docs")] };
    renderSlot(inbox, listProps, {
      providers: { status: "ready", providers: defaultProviders },
      rpc: {
        listLifecycle: () => ({ rows: [] }),
        listSideChats: () => ({ sideChats: [] }),
        reorderInbox: (input: unknown) => {
          orders.push(input);
          return input;
        },
      },
    });
    await ready();
    // "b" leaves the shelf and "new" joins it; the cards of c, d and e are not drawn again.
    const { drawnRows: drawn } = await publish(() => {
      snapshot = {
        ...snapshot,
        threads: [
          thread({ id: "new", title: "Work new", createdAt: 200 }),
          ...snapshot.threads.filter((entry) => entry.id !== "b" && entry.id !== "b1"),
        ],
      };
    });
    expect(new Set(drawn)).toEqual(new Set(["new"]));
    return orders;
  };

  it("moves a row by keyboard within the current order", async () => {
    const orders = await showOrdered();
    fireEvent.keyDown(rowLinks().find((link) => link.dataset.sidebarThreadId === "c")!, {
      key: "ArrowUp",
      altKey: true,
    });
    await waitFor(() => expect(orders).toHaveLength(1));
    const { inboxThreadIds } = orders[0] as { inboxThreadIds: string[] };
    expect(inboxThreadIds.filter((id) => ["new", "a", "c", "d", "e"].includes(id))).toEqual([
      "new",
      "c",
      "a",
      "d",
      "e",
    ]);
    expect(inboxThreadIds).not.toContain("b");
  });

  it("starts a drag from a card that was not drawn again", async () => {
    await showOrdered();
    const link = (id: string) => rowLinks().find((entry) => entry.dataset.sidebarThreadId === id)!;
    const drag = startDrag(link("d"), link("c"));
    expect(card("d").className).toContain("z-20");
    drag.drop();
    await waitFor(() => expect(card("d").className).not.toContain("z-20"));
  });
});
