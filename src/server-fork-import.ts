import type { ServerContext } from "./server-context";
import { activeSortModeOf } from "./sidebar-settings-values";

type Database = ServerContext["db"];

/**
 * Willhong's fork appended two migrations at indices 9 and 10 that upstream
 * later used for other statements, so the host refuses to load its database.
 * These are the hashes of the fork's statements.
 */
const FORK_MIGRATION_HASHES = new Map([
  [9, "7c49c78e4c2e3be0923c1b1f8084abdb5d238b3544f57c2e8f16fef06231e82f"],
  [10, "016ec3e24cb6a24dd29ec2c978f9f38debe84a6ef2e234c7dfbe76879376d51a"],
]);
const FORK_COLUMNS = ["active_sort_mode", "hide_working_threads"] as const;
const IMPORT_TABLE = "fork_settings_import";

function hasTable(db: Database, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

function isForkDatabase(db: Database): boolean {
  if (!hasTable(db, "_bb_migrations")) return false;
  const rows = db.prepare("SELECT id, statement_hash FROM _bb_migrations WHERE id >= 9 ORDER BY id").all() as {
    id: number;
    statement_hash: string | null;
  }[];
  return (
    rows.length === FORK_MIGRATION_HASHES.size &&
    rows.every((row) => FORK_MIGRATION_HASHES.get(row.id) === row.statement_hash)
  );
}

/**
 * Before migrations: rewind a fork database to the shared index 8 schema,
 * keeping the fork's two settings in a holding table for after migrations.
 */
export function rewindForkMigrations(db: Database): void {
  if (!isForkDatabase(db)) return;
  db.transaction(() => {
    const columns = new Set(
      (db.prepare("PRAGMA table_info(sidebar_settings)").all() as { name: string }[]).map((column) => column.name),
    );
    const row = db.prepare("SELECT active_sort_mode, hide_working_threads FROM sidebar_settings WHERE id = 1").get() as
      | { active_sort_mode: string; hide_working_threads: number }
      | undefined;
    db.exec(`CREATE TABLE IF NOT EXISTS ${IMPORT_TABLE} (active_sort_mode TEXT, hide_working_threads INTEGER)`);
    db.exec(`DELETE FROM ${IMPORT_TABLE}`);
    if (row) {
      db.prepare(`INSERT INTO ${IMPORT_TABLE} (active_sort_mode, hide_working_threads) VALUES (?, ?)`).run(
        row.active_sort_mode,
        row.hide_working_threads,
      );
    }
    for (const column of FORK_COLUMNS) {
      if (columns.has(column)) db.exec(`ALTER TABLE sidebar_settings DROP COLUMN ${column}`);
    }
    db.exec("DELETE FROM _bb_migrations WHERE id >= 9");
  })();
}

/**
 * After migrations: carry the fork's sort mode and its "hide threads while
 * working" switch into the settings JSON, as activeSortMode and workingShelf.
 */
export function finishForkImport(db: Database): void {
  if (!hasTable(db, IMPORT_TABLE)) return;
  db.transaction(() => {
    const held = db.prepare(`SELECT active_sort_mode, hide_working_threads FROM ${IMPORT_TABLE}`).get() as
      | { active_sort_mode: string | null; hide_working_threads: number | null }
      | undefined;
    const stored = db.prepare("SELECT settings_json FROM sidebar_settings WHERE id = 1").get() as
      | { settings_json: string | null }
      | undefined;
    if (held && stored?.settings_json != null) {
      const settings = JSON.parse(stored.settings_json) as Record<string, unknown>;
      const activeSortMode = activeSortModeOf(held.active_sort_mode);
      if (activeSortMode !== null) settings.activeSortMode = activeSortMode;
      if (held.hide_working_threads === 1) settings.workingShelf = true;
      db.prepare("UPDATE sidebar_settings SET settings_json = ? WHERE id = 1").run(JSON.stringify(settings));
    }
    db.exec(`DROP TABLE ${IMPORT_TABLE}`);
  })();
}
