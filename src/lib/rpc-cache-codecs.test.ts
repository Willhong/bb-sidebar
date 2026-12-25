import { describe, expect, it } from "vitest";
import type { ThreadLifecycleRow } from "../lifecycle";
import { DEFAULT_SIDEBAR_SETTINGS } from "../sidebar-settings-values";
import { decodeInboxOrder } from "./inbox-order-codec";
import { decodeLifecycleCache, lifecycleRowsCodec } from "./lifecycle-cache-codec";
import { decodeSettingsCache } from "./settings-cache-codec";

const oldSettings = {
  snoozePresets: "1h",
  inactiveThreadsEnabled: false,
  inactiveAfterHours: 12,
  showRunningChildrenWhenCollapsed: false,
  autoSettleInactive: false,
  autoSettleAfterDays: 7,
  autoSettleOnMerge: false,
};
// What a version from before these settings showed; its cache lacks them.
const beforeTheseSettings = {
  childSortField: "created",
  childSortDirection: "ascending",
  childIconStyle: "disc",
  dockShelves: false,
  projectColorsEnabled: false,
  projectColorDisplay: "all",
} as const;
const oldDecoded = { ...DEFAULT_SIDEBAR_SETTINGS, ...beforeTheseSettings, ...oldSettings };
const row = {
  threadId: "a",
  parkedAt: 10,
  settledAt: null,
  settledOverride: "active" as const,
  snoozedUntil: null,
  snoozedAt: null,
};

describe("settings cache codec", () => {
  it("round trips the current settings and drops unknown keys", () => {
    expect(decodeSettingsCache(DEFAULT_SIDEBAR_SETTINGS)).toEqual(DEFAULT_SIDEBAR_SETTINGS);
    expect(decodeSettingsCache({ ...DEFAULT_SIDEBAR_SETTINGS, archivedShelfEnabled: true })).toEqual(
      DEFAULT_SIDEBAR_SETTINGS,
    );
  });
  it("fills newer settings in the older accepted shape", () => {
    expect(decodeSettingsCache(oldSettings)).toEqual(oldDecoded);
  });
  it("decodes settings a cache predates to what its version showed, not today's defaults", () => {
    // The server still holds those values for an install that saved settings back then.
    expect(decodeSettingsCache(oldSettings)).toMatchObject(beforeTheseSettings);
    expect(decodeSettingsCache({ ...oldSettings, projectColorsEnabled: true })).toMatchObject({
      projectColorsEnabled: true,
      projectColorDisplay: "all",
    });
  });
  it("rejects missing and wrongly typed required fields", () => {
    for (const input of [null, undefined, {}, [], "settings"]) expect(decodeSettingsCache(input)).toBeNull();
    for (const key of Object.keys(oldSettings)) {
      expect(decodeSettingsCache({ ...oldSettings, [key]: null })).toBeNull();
      expect(decodeSettingsCache({ ...oldSettings, [key]: undefined })).toBeNull();
    }
  });
  it("retains permissive numeric checks and optional-setting fallbacks", () => {
    // The old reader accepted numbers without range or finite checks.
    expect(decodeSettingsCache({ ...oldSettings, inactiveAfterHours: -1, autoSettleAfterDays: Infinity })).toEqual({
      ...oldDecoded,
      inactiveAfterHours: -1,
      autoSettleAfterDays: Infinity,
    });
    expect(
      decodeSettingsCache({
        ...oldSettings,
        childSortField: "unknown",
        childIconStyle: 42,
        compactWorkingThreads: "true",
        compactProjectIconOnly: "true",
        workingShelf: 1,
        projectColorDisplay: "unknown",
      }),
      // Unreadable values take today's defaults; missing ones what the older version showed.
    ).toEqual({
      ...oldDecoded,
      childSortField: DEFAULT_SIDEBAR_SETTINGS.childSortField,
      childIconStyle: DEFAULT_SIDEBAR_SETTINGS.childIconStyle,
      projectColorDisplay: DEFAULT_SIDEBAR_SETTINGS.projectColorDisplay,
    });
  });
  it("keeps side chats as children on for a cache saved before the switch", () => {
    expect(decodeSettingsCache(oldSettings)?.showSideChatsAsChildren).toBe(true);
    expect(decodeSettingsCache({ ...oldSettings, showSideChatsAsChildren: "false" })?.showSideChatsAsChildren).toBe(
      true,
    );
    expect(decodeSettingsCache({ ...oldSettings, showSideChatsAsChildren: false })?.showSideChatsAsChildren).toBe(
      false,
    );
  });
  it("retains the icon-only project preference", () => {
    expect(decodeSettingsCache({ ...oldSettings, compactProjectIconOnly: true })).toEqual({
      ...oldDecoded,
      compactProjectIconOnly: true,
    });
  });
});

describe("settings cache thread display", () => {
  it("derives thread display from a cache saved before it existed", () => {
    expect(decodeSettingsCache({ ...oldSettings, compactWorkingThreads: true })).toMatchObject({
      threadDisplay: "compact-working",
      compactWorkingThreads: true,
    });
    expect(decodeSettingsCache({ ...oldSettings, threadDisplay: "full", compactWorkingThreads: true })).toMatchObject({
      threadDisplay: "full",
      compactWorkingThreads: false,
    });
  });
});

describe("lifecycle cache codec", () => {
  it("round trips valid rows and drops unknown fields", () => {
    expect(decodeLifecycleCache([row])?.rows).toEqual(new Map([["a", row]]));
    expect(decodeLifecycleCache([{ ...row, unknown: true }])?.rows).toEqual(new Map([["a", row]]));
    expect(decodeLifecycleCache([])?.rows).toEqual(new Map());
  });
  it("fills the optional fields absent in older rows", () => {
    expect(
      decodeLifecycleCache([{ threadId: "a", settledAt: null, snoozedUntil: null, snoozedAt: null }])?.rows,
    ).toEqual(new Map([["a", { ...row, parkedAt: null, settledOverride: null }]]));
  });
  it("rejects missing required fields and wrong types", () => {
    for (const input of [null, undefined, {}, "rows", [null]]) expect(decodeLifecycleCache(input)).toBeNull();
    for (const key of ["threadId", "settledAt", "snoozedUntil", "snoozedAt"]) {
      expect(decodeLifecycleCache([{ ...row, [key]: undefined }])).toBeNull();
    }
    for (const key of ["parkedAt", "settledAt", "snoozedUntil", "snoozedAt"]) {
      for (const value of ["1", Infinity, NaN]) expect(decodeLifecycleCache([{ ...row, [key]: value }])).toBeNull();
    }
    expect(decodeLifecycleCache([{ ...row, settledOverride: "parked" }])).toBeNull();
  });
  it("uses the last duplicate row", () => {
    expect(decodeLifecycleCache([row, { ...row, parkedAt: 20 }])?.rows.get("a")?.parkedAt).toBe(20);
  });
  it.each([499, 500, 501])("flags a %i-row legacy array when it may have reached the old cap", (length) => {
    const rows = Array.from({ length }, (_, i) => ({ ...row, threadId: String(i) }));
    const decoded = decodeLifecycleCache(rows)!;
    expect(decoded.rows.size).toBe(length);
    expect(decoded.truncated).toBe(length >= 500);
  });
  it("round trips compact tuples with omitted trailing nulls", () => {
    const rows = new Map<string, ThreadLifecycleRow>([
      ["a", row],
      ["b", { ...row, threadId: "b", parkedAt: null, settledAt: 20, settledOverride: null }],
      ["c", { ...row, threadId: "c", parkedAt: null, settledOverride: null, snoozedUntil: 40, snoozedAt: 30 }],
      ["d", { ...row, threadId: "d", parkedAt: null, settledOverride: null }],
    ]);
    const encoded = lifecycleRowsCodec.encode({ rows, truncated: false });
    expect(JSON.parse(encoded)).toEqual({
      v: 2,
      truncated: false,
      rows: [["a", null, 10, null, null, "active"], ["b", 20], ["c", null, null, 40, 30], ["d"]],
    });
    expect(lifecycleRowsCodec.decode(encoded)).toEqual({ rows, truncated: false });
    expect(decodeLifecycleCache(JSON.parse(encoded))?.rows).toEqual(rows);
  });
  it("keeps thousands of settled rows in a compact, complete cache", () => {
    const settled = Array.from({ length: 3_730 }, (_, i) => ({
      ...row,
      threadId: `thr_${String(i).padStart(8, "0")}`,
      parkedAt: null,
      settledAt: 1_790_000_000_000 + i,
      settledOverride: null,
    }));
    const rows = new Map(settled.map((entry) => [entry.threadId, entry]));
    const encoded = lifecycleRowsCodec.encode({ rows, truncated: false });
    expect(encoded.length).toBeLessThan(125_000);
    expect(encoded.length).toBeLessThan(JSON.stringify(settled).length / 4);
    expect(lifecycleRowsCodec.decode(encoded)).toEqual({ rows, truncated: false });
  });
  it("rejects malformed compact rows and version headers", () => {
    for (const rows of [[[]], [["a", "20"]], [["a", null, null, null, null, "parked"]], [["a", 0, 0, 0, 0, null, 0]]]) {
      expect(decodeLifecycleCache({ v: 2, truncated: false, rows })).toBeNull();
    }
    expect(decodeLifecycleCache({ v: 2, rows: [] })).toBeNull();
    expect(decodeLifecycleCache({ v: 3, truncated: false, rows: [] })).toBeNull();
  });
});

describe("inbox order codec", () => {
  it("accepts current and older arrays, deduplicating in insertion order", () => {
    expect(decodeInboxOrder(["b", "a"])).toEqual(["b", "a"]);
    expect(decodeInboxOrder(["b", "a", "b", ""])).toEqual(["b", "a", ""]);
    expect(decodeInboxOrder([])).toEqual([]);
  });
  it("rejects missing or wrong types without guessing IDs", () => {
    for (const input of [null, undefined, {}, "a", ["a", 1], [null]]) expect(decodeInboxOrder(input)).toBeNull();
  });
  it("drops non-index properties on arrays", () => {
    expect(decodeInboxOrder(Object.assign(["a"], { unknown: true }))).toEqual(["a"]);
  });
});
