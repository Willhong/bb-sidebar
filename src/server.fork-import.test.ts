import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import plugin from "./server";
import { createFakePluginHost, disposers, projectThread, projectsWith, type LifecycleListResult } from "./test-server";
import hashes from "./fixtures/sha256.json";

const FIXTURE = "willhong-fork-8111198-migrations.json";
const fixturePath = new URL(`./fixtures/${FIXTURE}`, import.meta.url);

function forkStatements(): string[] {
  const bytes = readFileSync(fixturePath);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(hashes[FIXTURE]);
  return JSON.parse(bytes.toString("utf8")) as string[];
}

it("loads a Willhong fork database and carries its sort mode and working switch into the settings", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb-sidebar",
    sdk: { projects: { list: async () => projectsWith([projectThread({ id: "thr_kept" })]) } },
  });
  disposers.push(() => harness.lifecycle.dispose());
  const db = bb.storage.database();
  bb.storage.migrate(db, forkStatements());
  db.prepare(
    `INSERT INTO sidebar_settings
       (id, snooze_presets, inactive_threads_enabled, inactive_after_hours, auto_settle_inactive,
        auto_settle_after_days, auto_settle_on_merge, active_sort_mode, hide_working_threads)
     VALUES (1, '30m, 2h', 1, 12, 0, 5, 1, 'activity', 1)`,
  ).run();
  db.prepare(
    "INSERT INTO thread_lifecycle (thread_id, settled_at, settled_override) VALUES ('thr_kept', 1, 'settled')",
  ).run();

  await plugin(bb);

  await expect(harness.behavior.callRpc("getSidebarSettings", {})).resolves.toMatchObject({
    snoozePresets: "30m, 2h",
    inactiveAfterHours: 12,
    autoSettleInactive: false,
    autoSettleAfterDays: 5,
    activeSortMode: "activity",
    workingShelf: true,
  });
  const { rows } = (await harness.behavior.callRpc("listLifecycle", {})) as LifecycleListResult;
  expect(rows).toEqual([expect.objectContaining({ threadId: "thr_kept", settledOverride: "settled" })]);
  const db2 = bb.storage.database();
  expect(db2.prepare("SELECT 1 FROM sqlite_master WHERE name = 'fork_settings_import'").get()).toBeUndefined();
  const columns = (db2.prepare("PRAGMA table_info(sidebar_settings)").all() as { name: string }[]).map((c) => c.name);
  expect(columns).not.toContain("active_sort_mode");
  expect(columns).not.toContain("hide_working_threads");
});

it("leaves a fork database with the working switch off on the default shelves", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb-sidebar",
    sdk: { projects: { list: async () => projectsWith([]) } },
  });
  disposers.push(() => harness.lifecycle.dispose());
  const db = bb.storage.database();
  bb.storage.migrate(db, forkStatements());
  db.prepare(
    `INSERT INTO sidebar_settings
       (id, snooze_presets, inactive_threads_enabled, inactive_after_hours, auto_settle_inactive,
        auto_settle_after_days, auto_settle_on_merge, active_sort_mode, hide_working_threads)
     VALUES (1, '30m', 1, 6, 1, 3, 1, 'manual', 0)`,
  ).run();

  await plugin(bb);

  await expect(harness.behavior.callRpc("getSidebarSettings", {})).resolves.toMatchObject({
    activeSortMode: "manual",
    workingShelf: false,
  });
});
