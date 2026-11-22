import { describe, expect, it } from "vitest";
import { isInactiveThread, parseInactiveAfterHours } from "./inactive";
import { sidebarThread as thread } from "./test-fixtures";

describe("inactive thread settings", () => {
  it("parses enabled whole-hour thresholds", () => {
    expect(parseInactiveAfterHours(true, "6")).toBe(6);
    expect(parseInactiveAfterHours(true, "24")).toBe(24);
  });

  it("disables classification for disabled or invalid settings", () => {
    expect(parseInactiveAfterHours(false, "6")).toBeNull();
    expect(parseInactiveAfterHours(true, "0")).toBeNull();
    expect(parseInactiveAfterHours(true, "1.5")).toBeNull();
    expect(parseInactiveAfterHours(true, "721")).toBeNull();
  });
});

describe("isInactiveThread", () => {
  const now = 10 * 60 * 60 * 1_000;
  const hours = (count: number) => count * 60 * 60 * 1_000;

  it("moves a thread at the configured inactivity boundary", () => {
    expect(isInactiveThread(thread({ latestAttentionAt: now - hours(6), updatedAt: now - hours(6) }), now, 6)).toBe(
      true,
    );
  });

  it("dates a root thread from its last finished turn, ignoring pin and mark-read bumps", () => {
    expect(isInactiveThread(thread({ latestAttentionAt: now - hours(8), updatedAt: now - hours(1) }), now, 6)).toBe(
      true,
    );
    expect(isInactiveThread(thread({ latestAttentionAt: now - hours(2), updatedAt: now - hours(8) }), now, 6)).toBe(
      false,
    );
  });

  it("keeps sub-threads on updatedAt because they get no attention stamp for a finished turn", () => {
    expect(
      isInactiveThread(thread({ parentThreadId: "parent", latestAttentionAt: 0, updatedAt: now - hours(2) }), now, 6),
    ).toBe(false);
  });

  it("never treats live work or a waiting question as inactive", () => {
    const old = { latestAttentionAt: 0, updatedAt: 0 };
    expect(isInactiveThread(thread({ ...old, indicator: "runtime" }), now, 6)).toBe(false);
    expect(isInactiveThread(thread({ ...old, hasPendingInteraction: true }), now, 6)).toBe(false);
  });
});
