import { describe, expect, it } from "vitest";
import {
  isInactiveThread,
  lastActivityAt,
  parseInactiveAfterHours,
  type InactiveThread,
} from "./inactive";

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
  const HOUR = 60 * 60 * 1_000;
  const now = 10 * HOUR;
  const idle = (overrides: Partial<InactiveThread> = {}): InactiveThread => ({
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
      goals: 0,
    },
    createdAt: 0,
    hasPendingInteraction: false,
    indicator: "none",
    latestAttentionAt: 0,
    parentThreadId: null,
    updatedAt: 0,
    ...overrides,
  });

  it("moves a thread at the configured inactivity boundary", () => {
    expect(
      isInactiveThread(idle({ latestAttentionAt: now - 6 * HOUR }), now, 6),
    ).toBe(true);
    expect(
      isInactiveThread(idle({ latestAttentionAt: now - 5 * HOUR }), now, 6),
    ).toBe(false);
  });

  it("ignores an updatedAt bump from pin, unpin, or mark read", () => {
    expect(
      isInactiveThread(
        idle({ latestAttentionAt: now - 8 * HOUR, updatedAt: now }),
        now,
        6,
      ),
    ).toBe(true);
  });

  it("keeps a sub-thread's updatedAt, which is its only activity stamp", () => {
    expect(
      isInactiveThread(
        idle({ parentThreadId: "thr_parent", updatedAt: now - 2 * HOUR }),
        now,
        6,
      ),
    ).toBe(false);
  });

  it("never treats running work or a waiting question as inactive", () => {
    const old = { latestAttentionAt: now - 8 * HOUR };
    expect(
      isInactiveThread(idle({ ...old, indicator: "runtime" }), now, 6),
    ).toBe(false);
    expect(
      isInactiveThread(idle({ ...old, hasPendingInteraction: true }), now, 6),
    ).toBe(false);
    expect(
      isInactiveThread(idle({ ...old, indicator: "waiting-for-input" }), now, 6),
    ).toBe(false);
  });
});

describe("lastActivityAt", () => {
  it("counts live work as now", () => {
    expect(
      lastActivityAt(
        {
          activity: {
            workflows: 1,
            backgroundAgents: 0,
            backgroundCommands: 0,
            planMode: 0,
            goals: 0,
          },
          createdAt: 0,
          hasPendingInteraction: false,
          indicator: "none",
          latestAttentionAt: 5,
          parentThreadId: null,
          updatedAt: 9,
        },
        100,
      ),
    ).toBe(100);
  });
});
