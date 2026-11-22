// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderSlot } from "./test-slot";
import { inbox, SETTLED_NOTHING, thread, listProps, loadInboxApp, deferred } from "./test-inbox";
import type { ThreadLifecycleRow } from "./lifecycle";

vi.mock("sonner", async () => (await import("./test-inbox")).sonnerMock());

await loadInboxApp();

const projects = [{ id: "web", name: "Web", isPersonal: false, href: "", settingsHref: "" }];

function settledRow(threadId: string): ThreadLifecycleRow {
  return { threadId, settledAt: Date.now() + 60_000, settledOverride: "settled", snoozedUntil: null, snoozedAt: null };
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function animateSettle() {
  window.matchMedia = ((media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
}

afterEach(() => {
  Reflect.deleteProperty(window, "matchMedia");
  vi.useRealTimers();
});

describe("settle delivery", () => {
  it("still sends a settle whose row moves to another list during the sweep", async () => {
    animateSettle();
    window.localStorage.setItem("bb-sidebar:active-sort:v1", "project");
    window.localStorage.setItem("bb-sidebar:single-thread-project-grouping:v1", "false");
    let rows: ThreadLifecycleRow[] = [];
    const settled: string[] = [];
    renderSlot(inbox, listProps, {
      sidebarThreads: {
        status: "ready",
        threads: [
          thread({ id: "alpha", projectId: "web", title: "Alpha" }),
          thread({ id: "beta", projectId: "web", title: "Beta" }),
        ],
        projects,
      },
      rpc: {
        listLifecycle: () => ({ rows }),
        settle: (input) => {
          const { threadId } = input as { threadId: string };
          settled.push(threadId);
          rows = [...rows, settledRow(threadId)];
          return { ok: true, reclaim: SETTLED_NOTHING };
        },
      },
    });
    await screen.findByRole("button", { name: "Web (2)" });
    const [alpha, beta] = screen.getAllByLabelText("Settle thread");
    expect(alpha?.closest("[data-parent-card]")?.textContent).toContain("Alpha");
    expect(beta?.closest("[data-parent-card]")?.textContent).toContain("Beta");
    vi.useFakeTimers();

    fireEvent.click(alpha!);
    await advance(200);
    fireEvent.click(beta!);
    // Alpha leaves while Beta's sweep plays, so Beta becomes a lone row.
    await advance(400);
    expect(settled).toEqual(["alpha"]);
    expect(screen.queryByRole("button", { name: "Web (2)" })).toBeNull();
    const remountedBeta = screen.getByLabelText("Settle thread");
    expect(remountedBeta).not.toBe(beta);
    expect(remountedBeta.closest("[data-parent-card]")?.hasAttribute("data-settling")).toBe(true);
    await advance(150);
    expect(settled).toEqual(["alpha", "beta"]);
    expect(screen.getByRole("region", { name: "Settled" })).toBeDefined();
    expect(screen.queryByLabelText("Settle thread")).toBeNull();
  });

  it("moves a settled row without waiting for the realtime signal", async () => {
    let rows: ThreadLifecycleRow[] = [];
    renderSlot(inbox, listProps, {
      sidebarThreads: { status: "ready", threads: [thread({ id: "quiet", title: "Quiet row" })], projects },
      rpc: {
        listLifecycle: () => ({ rows }),
        settle: () => {
          rows = [settledRow("quiet")];
          return { ok: true, reclaim: SETTLED_NOTHING };
        },
      },
    });

    fireEvent.click(await screen.findByLabelText("Settle thread"));

    await screen.findByRole("region", { name: "Settled" });
    expect(screen.queryByLabelText("Settle thread")).toBeNull();
  });

  it("rereads after an older first load that was still in flight when Settle succeeded", async () => {
    const firstRead = deferred<void>();
    let reads = 0;
    let rows: ThreadLifecycleRow[] = [];
    renderSlot(inbox, listProps, {
      sidebarThreads: { status: "ready", threads: [thread({ id: "cold", title: "Cold start" })], projects },
      rpc: {
        listLifecycle: async () => {
          const snapshot = rows;
          if (++reads === 1) await firstRead.promise;
          return { rows: snapshot };
        },
        settle: () => {
          rows = [settledRow("cold")];
          return { ok: true, reclaim: SETTLED_NOTHING };
        },
      },
    });
    await waitFor(() => expect(reads).toBe(1));
    fireEvent.click(await screen.findByLabelText("Settle thread"));
    await waitFor(() => expect(rows).toHaveLength(1));
    await act(async () => firstRead.resolve());

    await screen.findByRole("region", { name: "Settled" });
    expect(screen.queryByLabelText("Settle thread")).toBeNull();
    expect(reads).toBe(2);
  });

  it("reloads shelves after the realtime connection comes back", async () => {
    let rows: ThreadLifecycleRow[] = [];
    const rendered = renderSlot(inbox, listProps, {
      sidebarThreads: { status: "ready", threads: [thread({ id: "remote", title: "Remote row" })], projects },
      rpc: { listLifecycle: () => ({ rows }) },
      realtimeConnectionState: "connected",
    });
    await screen.findByLabelText("Settle thread");

    await rendered.behavior.setRealtimeConnectionState("reconnecting");
    // Another client settled it while this one could not hear the signal.
    rows = [settledRow("remote")];
    await rendered.behavior.setRealtimeConnectionState("connected");

    await screen.findByRole("region", { name: "Settled" });
    expect(screen.queryByLabelText("Settle thread")).toBeNull();
  });
});
