// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SIDEBAR_SETTINGS_TAG } from "./rpc-tags";
import { STORAGE_KEYS } from "./lib/storage-keys";
import { renderSlot } from "./test-slot";
import { defaultSidebarSettings, inbox, listProps, loadInboxApp, thread } from "./test-inbox";

vi.mock("sonner", async () => (await import("./test-inbox")).sonnerMock());

await loadInboxApp();

function setup(initial: typeof defaultSidebarSettings.activeSortMode) {
  let settings = { ...defaultSidebarSettings, activeSortMode: initial, inactiveThreadsEnabled: false };
  const rendered = renderSlot(inbox, listProps, {
    sidebarThreads: {
      status: "ready",
      threads: [thread({ id: "old", title: "Old work" }), thread({ id: "new", title: "New work" })],
      projects: [],
    },
    rpc: {
      getSidebarSettings: () => settings,
      updateSidebarSettings: (input) => {
        const { activeSortMode, activeSortModeIfUnset } = input as {
          activeSortMode?: typeof initial;
          activeSortModeIfUnset?: typeof initial;
        };
        settings = {
          ...settings,
          activeSortMode: activeSortMode ?? settings.activeSortMode ?? activeSortModeIfUnset ?? null,
        };
        return settings;
      },
      listLifecycle: () => ({ rows: [] }),
    },
  });
  return {
    ...rendered,
    updates: () => rendered.rpcCalls.filter((call) => call.method === "updateSidebarSettings"),
    async setRemoteMode(activeSortMode: typeof initial) {
      settings = { ...settings, activeSortMode };
      await rendered.experimental_invalidateRpc([SIDEBAR_SETTINGS_TAG]);
    },
  };
}

const findMode = (name: string) => screen.findByRole("button", { name: `Sort active threads: ${name}` });

describe("server-backed Active sort", () => {
  it("uses the server's mode over a device's previous choice and follows edits on another device", async () => {
    localStorage.setItem(STORAGE_KEYS.activeSort.key, "manual");
    const view = setup("created");
    await findMode("Date created");
    await view.setRemoteMode("waiting");
    await findMode("Waiting longest");
    await waitFor(() => expect(localStorage.getItem(STORAGE_KEYS.activeSort.key)).toBe("waiting"));
    expect(view.updates()).toEqual([]);
  });

  it("imports this device's previous choice only when the server has none", async () => {
    localStorage.setItem(STORAGE_KEYS.activeSort.key, "activity");
    const view = setup(null);
    await waitFor(() =>
      expect(view.updates()).toEqual([
        { method: "updateSidebarSettings", input: { activeSortModeIfUnset: "activity" } },
      ]),
    );
    await findMode("Recent activity");
  });

  it("does not save a default but persists an explicit Waiting longest pick", async () => {
    const view = setup(null);
    await waitFor(() => expect(view.rpcCalls.some((call) => call.method === "getSidebarSettings")).toBe(true));
    expect(view.updates()).toEqual([]);
    expect(localStorage.getItem(STORAGE_KEYS.activeSort.key)).toBeNull();
    fireEvent.keyDown(await findMode("Manual order"), { key: "Enter" });
    fireEvent.click(await screen.findByRole("radio", { name: "Waiting longest" }));
    await findMode("Waiting longest");
    await waitFor(() =>
      expect(view.updates()).toEqual([{ method: "updateSidebarSettings", input: { activeSortMode: "waiting" } }]),
    );
    await waitFor(() => expect(localStorage.getItem(STORAGE_KEYS.activeSort.key)).toBe("waiting"));
  });
});
