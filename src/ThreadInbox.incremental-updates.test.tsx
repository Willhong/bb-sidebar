// @vitest-environment jsdom
import { useMemo, useSyncExternalStore } from "react";
import { act, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PluginSdkApp, PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { SideChatRow } from "./contract";
import { STORAGE_KEYS } from "./lib/storage-keys";
import { renderSlot } from "./test-slot";
import { defaultProviders, defaultSidebarSettings, inbox, listProps, loadInboxApp, thread } from "./test-inbox";

vi.mock("sonner", async () => (await import("./test-inbox")).sonnerMock());

/**
 * Rows are drawn again only when something they show changes. This feeds the
 * inbox a long seeded run of updates and checks after every one that the page
 * equals the page of an inbox that starts from the same data, so a row that
 * missed an update fails here whatever the update was.
 */

type Project = { id: string; name: string; isPersonal: boolean; href: string; settingsHref: string };
type Row = {
  threadId: string;
  parkedAt: number | null;
  settledAt: number | null;
  settledOverride: null;
  snoozedUntil: number | null;
  snoozedAt: number | null;
};
interface World {
  now: number;
  threads: PluginSidebarThread[];
  projects: Project[];
  rows: Row[];
  order: string[] | null;
  settings: Record<string, unknown>;
  sideChats: SideChatRow[];
  activeThreadId: string | null;
  searchQuery: string;
}

const runtime = (globalThis as typeof globalThis & { __bbPluginRuntime: { pluginSdkApp: PluginSdkApp } })
  .__bbPluginRuntime.pluginSdkApp;
const listeners = new Set<() => void>();
let snapshot: Pick<World, "threads" | "projects">;
// As bb does: every reader builds its own list, and unchanged threads keep their identity.
Object.assign(runtime, {
  experimental_useSidebarThreads: () => {
    const current = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => snapshot,
    );
    return useMemo(
      () => ({
        status: "ready",
        threads: [...current.threads],
        projects: current.projects.map((entry) => ({ ...entry })),
      }),
      [current],
    );
  },
});

await loadInboxApp();

const MINUTE = 60_000;
const START = Date.UTC(2030, 0, 7, 9);

/** A small seeded generator (mulberry32), so a failure can be run again. */
function seeded(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (size: number) => Math.floor(next() * size);
  return {
    int,
    pick: <T,>(list: readonly T[]): T => list[int(list.length)]!,
    chance: (share: number) => next() < share,
  };
}
type Random = ReturnType<typeof seeded>;

const project = (id: string, name: string): Project => ({ id, name, isPersonal: false, href: "", settingsHref: "" });
const emptyRow = (threadId: string): Row => ({
  threadId,
  parkedAt: null,
  settledAt: null,
  settledOverride: null,
  snoozedUntil: null,
  snoozedAt: null,
});

function startingWorld(random: Random): World {
  const threads = Array.from({ length: 26 }, (_, index) =>
    thread({
      id: `t${index}`,
      title: `Work ${index}`,
      projectId: `proj_${random.int(3)}`,
      parentThreadId: index > 12 ? `t${random.int(index)}` : null,
      createdAt: START - index * MINUTE,
      updatedAt: START - random.int(600) * MINUTE,
      isPinned: index < 3,
    }),
  );
  return {
    now: START,
    threads,
    projects: [project("proj_0", "bb"), project("proj_1", "Docs"), project("proj_2", "Tools")],
    rows: [
      ...[3, 4, 5].map((id) => ({ ...emptyRow(`t${id}`), settledAt: START - id * 10 * MINUTE })),
      { ...emptyRow("t6"), parkedAt: START - MINUTE },
      { ...emptyRow("t7"), snoozedAt: START - MINUTE, snoozedUntil: START + 90.5 * MINUTE },
    ],
    order: null,
    settings: { ...defaultSidebarSettings, snoozePresets: "1h" },
    sideChats: [],
    activeThreadId: null,
    searchQuery: "",
  };
}

const STATUSES: Partial<PluginSidebarThread>[] = [
  { status: "idle", runtimeStatus: "idle", indicator: "none", hasPendingInteraction: false, isUnread: false },
  { status: "active", runtimeStatus: "active", indicator: "runtime", hasPendingInteraction: false },
  { status: "idle", runtimeStatus: "idle", indicator: "unread-success", isUnread: true, hasPendingInteraction: false },
  { status: "error", runtimeStatus: "error", indicator: "unread-error", isUnread: true, hasPendingInteraction: false },
  { hasPendingInteraction: true },
];
const SETTINGS: Record<string, readonly unknown[]> = {
  activeSortMode: ["manual", "project", "updated", "created"],
  threadDisplay: ["full", "compact-working", "compact-all"],
  childSortField: ["created", "updated"],
  workingShelf: [true, false],
  inactiveThreadsEnabled: [true, false],
  showRunningChildrenWhenCollapsed: [true, false],
  compactProjectIconOnly: [true, false],
};

let created = 0;
/** Every kind of update the sidebar can receive, by name. Those that touch the page return what to do there. */
const UPDATES: Record<string, (world: World, random: Random) => void | ((page: Page) => void | Promise<void>)> = {
  title: (world, random) => edit(world, random, () => ({ title: `Renamed ${random.int(1000)}` })),
  status: (world, random) => edit(world, random, () => random.pick(STATUSES)),
  "read mark": (world, random) => edit(world, random, (entry) => ({ isUnread: !entry.isUnread })),
  activity: (world, random) => edit(world, random, () => ({ updatedAt: world.now, latestAttentionAt: world.now })),
  provider: (world, random) => edit(world, random, () => ({ providerId: random.pick(["codex", "claude-code"]) })),
  workspace: (world, random) =>
    edit(world, random, () => {
      const id = `env_${random.int(3)}`;
      return {
        environment: random.chance(0.3)
          ? null
          : ({
              id,
              name: id,
              branchName: `branch-${random.int(4)}`,
              path: `/w/${id}`,
              isWorktree: random.chance(0.5),
            } as never),
      };
    }),
  pin: (world, random) =>
    edit(world, random, (entry) =>
      entry.isPinned
        ? { isPinned: false, pinnedAt: null, pinSortKey: null }
        : { isPinned: true, pinnedAt: world.now, pinSortKey: `U${random.int(1e6)}U` },
    ),
  "pinned order": (world, random) =>
    edit(
      world,
      random,
      () => ({ pinSortKey: `U${random.int(1e6)}U` }),
      (entry) => entry.isPinned,
    ),
  archive: (world, random) =>
    edit(world, random, (entry) =>
      entry.isArchived ? { isArchived: false, archivedAt: null } : { isArchived: true, archivedAt: world.now },
    ),
  "project move": (world, random) => edit(world, random, () => ({ projectId: random.pick(world.projects).id })),
  "parent move": (world, random) =>
    edit(world, random, (entry) => {
      const below = new Set([entry.id]);
      for (const _ of world.threads)
        for (const other of world.threads) if (below.has(other.parentThreadId ?? "")) below.add(other.id);
      const parents = world.threads.filter((other) => !below.has(other.id));
      return { parentThreadId: random.chance(0.3) || parents.length === 0 ? null : random.pick(parents).id };
    }),
  "new thread": (world, random) => {
    const child = random.chance(0.6);
    world.threads = [
      ...world.threads,
      thread({
        id: `n${created++}`,
        title: `New ${created}`,
        projectId: random.pick(world.projects).id,
        parentThreadId: child ? random.pick(world.threads).id : null,
        createdAt: world.now,
        updatedAt: world.now,
      }),
    ];
  },
  "delete thread": (world, random) => {
    if (world.threads.length < 15) return;
    const { id } = random.pick(world.threads);
    world.threads = world.threads.filter((entry) => entry.id !== id && entry.parentThreadId !== id);
  },
  "list order": (world, random) => {
    world.threads = [...world.threads].sort(() => random.int(3) - 1);
  },
  "project name": (world, random) => {
    const { id } = random.pick(world.projects);
    world.projects = world.projects.map((entry) =>
      entry.id === id ? project(id, `Project ${random.int(50)}`) : entry,
    );
  },
  "project order": (world) => void (world.projects = [...world.projects].reverse()),
  // Not just now: an inbox that opens within a minute of a settle folds its children.
  settle: (world, random) => file(world, random, () => ({ settledAt: world.now - 2 * MINUTE })),
  "return to Active": (world, random) => file(world, random, () => ({})),
  park: (world, random) => file(world, random, () => ({ parkedAt: world.now })),
  snooze: (world, random) =>
    file(world, random, () => ({ snoozedAt: world.now, snoozedUntil: world.now + (1.5 + random.int(5)) * MINUTE })),
  "manual order": (world, random) => {
    world.order = world.threads.map((entry) => entry.id).sort(() => random.int(3) - 1);
  },
  settings: (world, random) => {
    const key = random.pick(Object.keys(SETTINGS));
    world.settings = { ...world.settings, [key]: random.pick(SETTINGS[key]!) };
  },
  "side chat": (world, random) => {
    if (world.sideChats.length > 2) {
      world.sideChats = world.sideChats.slice(1);
      return;
    }
    const source = random.pick(world.threads);
    world.sideChats = [
      ...world.sideChats,
      {
        id: `s${created++}`,
        projectId: source.projectId,
        sourceThreadId: source.id,
        providerId: "codex",
        title: `Side ${created}`,
        titleFallback: null,
        // Never working: a new inbox counts a side chat's working time from zero,
        // because side chats load after the thread list.
        status: "idle",
        runtimeStatus: "idle",
        createdAt: world.now,
        updatedAt: world.now,
        lastReadAt: world.now,
        latestAttentionAt: world.now,
      },
    ];
  },
  "open thread": (world, random) => {
    world.activeThreadId = random.chance(0.3) ? null : random.pick(world.threads).id;
  },
  "child order": (world) => {
    const childSortDirection = world.settings.childSortDirection === "ascending" ? "descending" : "ascending";
    world.settings = { ...world.settings, childSortDirection };
  },
  "search text": (world, random) => void (world.searchQuery = random.pick(["", "Work 1", "none"])),
  clock: (world, random) => {
    const minutes = random.pick([1, 3, 15]);
    world.now += minutes * MINUTE;
    // In short steps, so each timer's update is drawn before the next one is due.
    return async () => {
      for (let half = 0; half < minutes * 2; half++) await act(() => vi.advanceTimersByTimeAsync(MINUTE / 2));
    };
  },
  // Shelf headers, project groups and child badges. Grandchildren are left out: what they open is not saved.
  "fold or unfold": (_world, random) => (page) => {
    const toggles = [...page.root.querySelectorAll<HTMLElement>("button[aria-expanded]:not([aria-haspopup])")].filter(
      (button) => button.getAttribute("role") !== "combobox" && !button.closest("[data-child-thread-list]"),
    );
    if (toggles.length > 0) fireEvent.click(random.pick(toggles));
  },
  "move by keyboard": (_world, random) => (page) => {
    const rows = [...page.root.querySelectorAll<HTMLElement>("[aria-label=Active] a[data-sidebar-thread-id]")];
    if (rows.length > 0) {
      fireEvent.keyDown(random.pick(rows), { key: random.pick(["ArrowUp", "ArrowDown"]), altKey: true });
    }
  },
  "move by dragging": (_world, random) => (page) => {
    const rows = [...page.root.querySelectorAll<HTMLElement>("[aria-label=Active] a[data-sidebar-thread-id]")];
    if (rows.length < 2) return;
    const row = random.pick(rows);
    vi.mocked(document.elementFromPoint).mockReturnValue(random.pick(rows));
    const at = { clientX: 20, pointerId: 1 };
    fireEvent.pointerDown(row, { ...at, button: 0, clientY: 0 });
    fireEvent.pointerMove(row, { ...at, buttons: 1, clientY: random.pick([30, 60]) });
    fireEvent.pointerUp(row, { ...at, clientY: 30 });
  },
  "project filter": (world, random) => (page) => {
    fireEvent.keyDown(page.root.querySelector("button[aria-label^='Project scope:']")!, { key: "Enter" });
    const name = random.pick(world.projects).name;
    const row = [...document.querySelectorAll<HTMLElement>("[role=row]")].find((entry) => entry.textContent === name);
    if (row) fireEvent.click(row);
    fireEvent.click([...document.querySelectorAll("button")].find((button) => button.textContent === "Done")!);
  },
};

function edit(
  world: World,
  random: Random,
  change: (entry: PluginSidebarThread) => Partial<PluginSidebarThread>,
  among: (entry: PluginSidebarThread) => boolean = () => true,
) {
  const eligible = world.threads.filter(among);
  if (eligible.length === 0) return;
  const target = random.pick(eligible);
  const fields = change(target);
  world.threads = world.threads.map((entry) => (entry === target ? { ...entry, ...fields } : entry));
}

function file(world: World, random: Random, fields: () => Partial<Row>) {
  const threadId = random.pick(world.threads).id;
  world.rows = [...world.rows.filter((row) => row.threadId !== threadId), { ...emptyRow(threadId), ...fields() }];
}

const settle = () => act(() => vi.advanceTimersByTimeAsync(0));

/** An inbox showing `world`, whose server also takes the writes the page makes. */
async function openPage(world: World) {
  snapshot = { threads: world.threads, projects: world.projects };
  const rendered = renderSlot(inbox, propsFor(world), {
    providers: { status: "ready", providers: defaultProviders },
    rpc: {
      listLifecycle: () => ({ rows: world.rows }),
      listSideChats: () => ({ sideChats: world.sideChats }),
      getSidebarSettings: () => world.settings,
      updateSidebarSettings: (input) => (world.settings = { ...world.settings, ...(input as object) }),
      listInboxOrder: () => ({ inboxThreadIds: world.order }),
      reorderInbox: (input) => {
        world.order = (input as { inboxThreadIds: string[] }).inboxThreadIds;
        return input;
      },
      evaluateAutoSettle: () => ({ changedThreadIds: [] }),
      getThreadLimits: () => ({}),
      getOpenPorts: () => ({ groups: [] }),
      listProjects: () => ({ projects: [] }),
      getProjectColors: () => ({ colors: {} }),
      listProjectIconPresence: () => ({ projects: {} }),
    },
  });
  for (let round = 0; round < 3; round++) await settle();
  return {
    root: rendered.container,
    close: () => rendered.lifecycle.unmount(),
    async show() {
      const Inbox = inbox.component;
      await act(async () => {
        rendered.lifecycle.rerender(<Inbox {...propsFor(world)} />);
        snapshot = { threads: world.threads, projects: world.projects };
        for (const listener of [...listeners]) listener();
      });
      await rendered.behavior.experimental_invalidateRpc(null);
      for (let round = 0; round < 3; round++) await settle();
    },
  };
}
type Page = Awaited<ReturnType<typeof openPage>>;

const propsFor = (world: World) => ({
  ...listProps,
  activeThreadId: world.activeThreadId,
  searchQuery: world.searchQuery,
});

/**
 * The page's markup, with React's generated ids numbered by where they first
 * appear and attributes sorted: React adds a later one at the end of its tag.
 */
function markup(root: HTMLElement) {
  const copy = root.cloneNode(true) as HTMLElement;
  // What was announced for the last keyboard move. A new inbox has moved nothing.
  copy.querySelector("p[role=status][aria-live]")!.textContent = "";
  for (const element of copy.querySelectorAll("*")) {
    const attributes = [...element.attributes].sort((left, right) => (left.name < right.name ? -1 : 1));
    for (const { name } of attributes) element.removeAttribute(name);
    for (const { name, value } of attributes) element.setAttribute(name, value);
  }
  const ids = new Map<string, string>();
  return copy.innerHTML
    .replace(/(?:radix-)?(?:«r[0-9a-z]+»|:r[0-9a-z]+:|_r_[0-9a-z]+_)/g, (id) => {
      if (!ids.has(id)) ids.set(id, `id${ids.size}`);
      return ids.get(id)!;
    })
    .replaceAll("><", ">\n<");
}

const storage = () => [localStorage, sessionStorage].map((area) => Object.entries({ ...area }) as [string, string][]);
function restore(saved: ReturnType<typeof storage>) {
  [localStorage, sessionStorage].forEach((area, index) => {
    area.clear();
    for (const [key, value] of saved[index]!) area.setItem(key, value);
  });
}

// For a longer run: INBOX_STEPS=150 INBOX_SEEDS=11,12,13 npx vitest run src/ThreadInbox.incremental-updates.test.tsx
// It can stop at one known difference: a new inbox forgets that a card was open when all
// its children are side chats, which load after the thread list.
const STEPS = Number(process.env.INBOX_STEPS ?? 60);
const SEEDS = (process.env.INBOX_SEEDS ?? "1,2,3,4").split(",").map(Number);

describe("a long run of updates", () => {
  it.each(SEEDS)(
    "shows after each what a new inbox shows (seed %i)",
    async (seed) => {
      vi.useFakeTimers({
        now: START,
        toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      });
      created = 0;
      const random = seeded(seed);
      const world = startingWorld(random);
      // Everything open, so that nothing changes out of sight.
      const shelves = ["pinned", "active", "working", "inactive", "snoozed", "parked", "settled"];
      localStorage.setItem(
        STORAGE_KEYS.shelfExpansion.key,
        JSON.stringify(Object.fromEntries(shelves.map((name) => [name, true]))),
      );
      localStorage.setItem(STORAGE_KEYS.childExpansion.key, JSON.stringify(world.threads.map((entry) => entry.id)));
      const page = await openPage(world);
      const steps: { name: string; html: string; world: World; saved: ReturnType<typeof storage> }[] = [];
      for (let step = 0; step < STEPS; step++) {
        const name = random.pick(Object.keys(UPDATES));
        const act = UPDATES[name]!(world, random);
        if (act) await act(page);
        await page.show();
        // A copy, so nothing kept by object identity carries over to the new inbox.
        steps.push({ name, html: markup(page.root), world: structuredClone(world), saved: storage() });
      }
      page.close();

      for (const [index, step] of steps.entries()) {
        vi.setSystemTime(step.world.now);
        restore(step.saved);
        const fresh = await openPage(step.world);
        const html = markup(fresh.root);
        fresh.close();
        if (html !== step.html) {
          const trail = steps.slice(Math.max(0, index - 3), index + 1).map((entry) => entry.name);
          expect(step.html, `after step ${index}: ${trail.join(" → ")}`).toBe(html);
        }
      }
    },
    120_000,
  );
});
