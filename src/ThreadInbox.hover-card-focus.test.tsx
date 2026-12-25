// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderSlot } from "./test-slot";
import { inbox, SETTLED_NOTHING, thread, listProps, loadInboxApp } from "./test-inbox";
import type { ThreadLifecycleRow } from "./lifecycle";

vi.mock("sonner", async () => (await import("./test-inbox")).sonnerMock());

await loadInboxApp();

beforeEach(() => {
  window.localStorage.setItem(
    "bb-sidebar:shelf-expansion:v1",
    JSON.stringify({
      pinned: true,
      active: true,
      working: true,
      inactive: true,
      snoozed: true,
      parked: true,
      settled: true,
    }),
  );
});

function mount() {
  let rows: ThreadLifecycleRow[] = [];
  const settle = (threadId: string) => {
    rows = [
      { threadId, settledAt: Date.now() + 60_000, settledOverride: "settled", snoozedUntil: null, snoozedAt: null },
    ];
  };
  const rendered = renderSlot(inbox, listProps, {
    sidebarThreads: {
      status: "ready",
      threads: [thread({ id: "one", title: "Row one" }), thread({ id: "two", title: "Row two" })],
      projects: [{ id: "proj_1", name: "bb", isPersonal: false, href: "", settingsHref: "" }],
    },
    realtimeConnectionState: "connected",
    rpc: {
      listLifecycle: () => ({ rows }),
      settle: (input) => {
        settle((input as { threadId: string }).threadId);
        return { ok: true, reclaim: SETTLED_NOTHING };
      },
    },
  });
  return { rendered, settle };
}

const link = (title: string) => screen.getByRole("link", { name: new RegExp(`${title}$`) });
const card = () => screen.queryByRole("dialog", { name: "Thread details" });

/** A mouse press as the browser delivers it: focus moves between down and up. */
function mousePress(target: HTMLElement, button = 0) {
  fireEvent.pointerDown(target, { button, pointerType: "mouse" });
  act(() => target.focus());
  fireEvent.pointerUp(target, { button, pointerType: "mouse" });
}

function mouseClick(target: HTMLElement) {
  mousePress(target);
  fireEvent.click(target, { detail: 1 });
}

/** Wait for the row's new link in Settled to take the focus its old one lost. */
async function settledLink(title: string) {
  const shelf = await screen.findByRole("region", { name: "Settled" });
  const moved = await within(shelf).findByRole("link", { name: new RegExp(`${title}$`) });
  await waitFor(() => expect(document.activeElement).toBe(moved));
  return moved;
}

describe("hover card when a settled row's focus follows it", () => {
  it("stays closed after the Settle button is clicked", async () => {
    mount();
    mouseClick((await screen.findAllByLabelText("Settle thread"))[0]!);
    await settledLink("Row one");
    expect(card()).toBeNull();
  });

  it("stays closed after Settle is clicked in the right-click menu", async () => {
    mount();
    const row = await screen.findByRole("link", { name: "Row one" });
    mousePress(row, 2);
    fireEvent.contextMenu(row);
    const item = await screen.findByRole("menuitem", { name: "Settle" });
    fireEvent.pointerDown(item, { button: 0, pointerType: "mouse" });
    fireEvent.click(item, { detail: 1 });
    await settledLink("Row one");
    expect(card()).toBeNull();
  });

  it("stays closed when another device settles the row last clicked here", async () => {
    const { rendered, settle } = mount();
    mouseClick(await screen.findByRole("link", { name: "Row one" }));
    await rendered.behavior.setRealtimeConnectionState("reconnecting");
    settle("one");
    await rendered.behavior.setRealtimeConnectionState("connected");
    await settledLink("Row one");
    expect(card()).toBeNull();
  });

  it("opens after a settle from the keyboard", async () => {
    mount();
    const button = (await screen.findAllByLabelText("Settle thread"))[0]!;
    act(() => button.focus());
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.click(button, { detail: 0 });
    await settledLink("Row one");
    expect(card()?.textContent).toContain("Row one");
  });

  it("opens for the next row reached by key or pointer after a click settled one", async () => {
    mount();
    mouseClick((await screen.findAllByLabelText("Settle thread"))[0]!);
    const moved = await settledLink("Row one");
    fireEvent.keyDown(moved, { key: "ArrowUp" });
    act(() => link("Row two").focus());
    expect(card()?.textContent).toContain("Row two");
    fireEvent.keyDown(link("Row two"), { key: "Escape" });
    await waitFor(() => expect(card()).toBeNull());
    fireEvent.pointerMove(moved, { pointerType: "mouse" });
    await waitFor(() => expect(card()?.textContent).toContain("Row one"));
  });
});
