import { describe, expect, it } from "vitest";
import { relativeTimeLabel, threadAgeTimestamp } from "./relative-time";

const NOW = 1_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("relativeTimeLabel", () => {
  it("reads 'now' under a minute", () => {
    expect(relativeTimeLabel(NOW - 30_000, NOW)).toBe("now");
  });

  it("steps through minutes, hours, days, and weeks", () => {
    expect(relativeTimeLabel(NOW - 5 * MINUTE, NOW)).toBe("5m");
    expect(relativeTimeLabel(NOW - 3 * HOUR, NOW)).toBe("3h");
    expect(relativeTimeLabel(NOW - 2 * DAY, NOW)).toBe("2d");
    expect(relativeTimeLabel(NOW - 20 * DAY, NOW)).toBe("2w");
  });

  it("floors rather than rounds, so a label never overstates age", () => {
    expect(relativeTimeLabel(NOW - (59 * MINUTE + 59_000), NOW)).toBe("59m");
    expect(relativeTimeLabel(NOW - (23 * HOUR + 59 * MINUTE), NOW)).toBe("23h");
  });

  // Clocks disagree across machines, so a thread can carry a timestamp that
  // is slightly in the future. It must not read as a negative age.
  it("treats a future timestamp as 'now'", () => {
    expect(relativeTimeLabel(NOW + 5 * MINUTE, NOW)).toBe("now");
  });
});

describe("threadAgeTimestamp", () => {
  it("dates a root thread from its last attention stamp, not pin or mark-read bumps", () => {
    expect(threadAgeTimestamp({ parentThreadId: null, createdAt: 10, latestAttentionAt: 50, updatedAt: 900 })).toBe(50);
  });

  it("falls back to creation before a root thread's first finished turn", () => {
    expect(threadAgeTimestamp({ parentThreadId: null, createdAt: 10, latestAttentionAt: 0, updatedAt: 900 })).toBe(10);
  });

  it("keeps updatedAt for sub-threads", () => {
    expect(threadAgeTimestamp({ parentThreadId: "parent", createdAt: 10, latestAttentionAt: 0, updatedAt: 900 })).toBe(
      900,
    );
  });
});
