import { createHash } from "node:crypto";
import type { ServerContext, ServerHandlers } from "./server-context";
import { resizeProjectIcon } from "./server-icon-resize";
import {
  PROJECT_ICON_CANDIDATES,
  extractProjectIconHref,
  iconPathsForHref,
  normalizeProjectIconPath,
} from "./project-icons";
import {
  manifestProjectIconPath,
  PROJECT_ICON_SEARCH_QUERIES,
  rankDiscoveredProjectIcons,
} from "./project-icon-discovery";
import { PROJECT_ICONS_CHANNEL } from "./contract";
import { PROJECT_ICONS_TAG } from "./rpc-tags";

interface StoredProjectIconRow {
  project_id: string;
  path: string;
  updated_at: number;
}

interface StoredProjectIconUploadRow {
  project_id: string;
  filename: string;
  mime_type: string;
  content_base64: string;
  size_bytes: number;
  updated_at: number;
}

interface ResolvedProjectIcon {
  content: string;
  contentEncoding: "base64" | "utf8";
  mimeType: string;
  path: string;
  sizeBytes: number;
}

const PROJECT_ICON_SOURCE_FILES = [
  "index.html",
  "public/index.html",
  "app/routes/__root.tsx",
  "src/routes/__root.tsx",
  "app/root.tsx",
  "src/root.tsx",
  "src/index.html",
] as const;

const PROJECT_ICON_MAX_BYTES = 1_000_000;

const PROJECT_ICON_CACHE_MS = 30 * 60_000;
const PROJECT_ICON_MISS_CACHE_MS = 15 * 60_000;
const PROJECT_ICON_UNAVAILABLE_CACHE_MS = 60_000;
const PROJECT_ICON_BATCH_SIZE = 6;
const LIST_PRESENCE_COLD_BUDGET_MS = 250;

type ProjectIconPresence = string | false | null;

class ProjectIconUnavailableError extends Error {}

async function optionalProjectFile<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw new ProjectIconUnavailableError("Project icon files could not be read", { cause: error });
  }
}

// Only a file that does not exist is a real miss. Any other read failure, such
// as a host that is still connecting, must not be cached as "no icon".
function isMissingFileError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { status, code, message } = error as {
    status?: unknown;
    code?: unknown;
    message?: unknown;
  };
  return (
    status === 404 ||
    code === "ENOENT" ||
    (typeof message === "string" && /ENOENT|not found|does not exist/i.test(message))
  );
}

function iconMimeType(path: string, reported: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".ico")) return "image/x-icon";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".avif")) return "image/avif";
  if (lower.endsWith(".webp")) return "image/webp";
  return reported;
}

export function createServerProjectIcons(ctx: ServerContext) {
  const projectIconCache = new Map<
    string,
    { expiresAt: number; icon: ResolvedProjectIcon | null; unavailable?: boolean }
  >();
  const lastKnownPresence = new Map<string, ProjectIconPresence>();
  const pendingProjectIconResolutions = new Map<
    string,
    { promise: Promise<ResolvedProjectIcon | null>; notifyOnPresenceChange: boolean }
  >();

  const iconCacheKey = (projectId: string, environmentId: string | null) => `${projectId}\0${environmentId ?? ""}`;

  const publishProjectIconChange = (projectId: string) => {
    ctx.bb.rpc.experimental_invalidate([PROJECT_ICONS_TAG]);
    ctx.bb.realtime.publish(PROJECT_ICONS_CHANNEL, { projectId });
  };

  const projectIconGenerations = new Map<string, number>();

  const defaultProjectHostIds = new Map<string, Promise<string | null>>();

  const readProjectIconOverride = (projectId: string): string | null =>
    (
      ctx.db
        .prepare(
          `SELECT project_id, path, updated_at
             FROM project_icons
            WHERE project_id = ?`,
        )
        .get(projectId) as StoredProjectIconRow | undefined
    )?.path ?? null;

  const readProjectIconUpload = (projectId: string): StoredProjectIconUploadRow | null =>
    (ctx.db
      .prepare(
        `SELECT project_id, filename, mime_type, content_base64,
                size_bytes, updated_at
           FROM project_icon_uploads
          WHERE project_id = ?`,
      )
      .get(projectId) as StoredProjectIconUploadRow | undefined) ?? null;

  const clearProjectIconCache = (projectId: string): void => {
    lastKnownPresence.delete(projectId);
    projectIconGenerations.set(projectId, (projectIconGenerations.get(projectId) ?? 0) + 1);
    for (const key of projectIconCache.keys()) {
      if (key.startsWith(`${projectId}\0`)) projectIconCache.delete(key);
    }
    for (const key of pendingProjectIconResolutions.keys()) {
      if (key.startsWith(`${projectId}\0`)) {
        pendingProjectIconResolutions.delete(key);
      }
    }
  };

  const projectIconGeneration = (projectId: string): number => projectIconGenerations.get(projectId) ?? 0;

  const defaultProjectHostId = async (projectId: string): Promise<string | null> => {
    let pending = defaultProjectHostIds.get(projectId);
    if (!pending) {
      pending = ctx.bb.sdk.projects
        .get({ projectId })
        .then(
          (project) => project.sources.find((source) => source.isDefault)?.hostId ?? project.sources[0]?.hostId ?? null,
        );
      defaultProjectHostIds.set(projectId, pending);
      void pending.catch(() => defaultProjectHostIds.delete(projectId));
    }
    return pending;
  };

  const readProjectFile = async (projectId: string, environmentId: string | null, path: string) => {
    if (environmentId) {
      return ctx.bb.sdk.projects.fileContent({ projectId, environmentId, path });
    }
    const hostId = await defaultProjectHostId(projectId);
    return hostId
      ? ctx.bb.sdk.projects.fileContent({ projectId, hostId, path })
      : ctx.bb.sdk.projects.fileContent({ projectId, path });
  };

  const listProjectFiles = async (projectId: string, environmentId: string | null, query: string) => {
    const request = { projectId, query, limit: "100" };
    if (environmentId) return ctx.bb.sdk.projects.files({ ...request, environmentId });
    const hostId = await defaultProjectHostId(projectId);
    return hostId ? ctx.bb.sdk.projects.files({ ...request, hostId }) : ctx.bb.sdk.projects.files(request);
  };

  const searchProjectIcons = async (projectId: string, environmentId: string | null): Promise<string[]> => {
    const results = await Promise.all(
      PROJECT_ICON_SEARCH_QUERIES.map((query) =>
        optionalProjectFile(listProjectFiles(projectId, environmentId, query)),
      ),
    );
    return rankDiscoveredProjectIcons(results.flatMap((result) => result?.files.map((file) => file.path) ?? []));
  };

  const tryProjectIcon = async (
    projectId: string,
    environmentId: string | null,
    path: string,
  ): Promise<ResolvedProjectIcon | null> => {
    const normalized = normalizeProjectIconPath(path);
    if (!normalized) return null;
    const file = await optionalProjectFile(readProjectFile(projectId, environmentId, normalized));
    if (!file || file.sizeBytes > PROJECT_ICON_MAX_BYTES) return null;
    return { ...file, mimeType: iconMimeType(normalized, file.mimeType), path: normalized };
  };

  const resolveProjectIconUncached = async (
    projectId: string,
    environmentId: string | null,
  ): Promise<ResolvedProjectIcon | null> => {
    const upload = readProjectIconUpload(projectId);
    if (upload) {
      return {
        content: upload.content_base64,
        contentEncoding: "base64",
        mimeType: upload.mime_type,
        path: upload.filename,
        sizeBytes: upload.size_bytes,
      };
    }

    const readIcon = (path: string) => tryProjectIcon(projectId, environmentId, path);
    const triedPaths = new Set<string>();
    const customPath = readProjectIconOverride(projectId);
    if (customPath) {
      triedPaths.add(customPath);
      const icon = await readIcon(customPath);
      if (icon) return icon;
    }

    const manifest = await optionalProjectFile(readProjectFile(projectId, environmentId, "package.json"));
    const manifestPath = manifest && manifestProjectIconPath(manifest);
    if (manifestPath && !triedPaths.has(manifestPath)) {
      triedPaths.add(manifestPath);
      const icon = await readIcon(manifestPath);
      if (icon) return icon;
    }

    const candidates = PROJECT_ICON_CANDIDATES.filter((path) => !triedPaths.has(path));
    for (const path of candidates) triedPaths.add(path);
    for (let offset = 0; offset < candidates.length; offset += PROJECT_ICON_BATCH_SIZE) {
      const batch = candidates.slice(offset, offset + PROJECT_ICON_BATCH_SIZE);
      const icons = await Promise.all(batch.map(readIcon));
      const icon = icons.find((candidate) => candidate !== null);
      if (icon) return icon;
    }

    const sources = await Promise.all(
      PROJECT_ICON_SOURCE_FILES.map((path) => optionalProjectFile(readProjectFile(projectId, environmentId, path))),
    );
    for (const source of sources) {
      if (source?.contentEncoding !== "utf8" || source.sizeBytes > PROJECT_ICON_MAX_BYTES) continue;
      const href = extractProjectIconHref(source.content);
      if (!href) continue;
      for (const path of iconPathsForHref(href)) {
        const icon = await readIcon(path);
        if (icon) return icon;
      }
    }

    for (const path of await searchProjectIcons(projectId, environmentId)) {
      if (triedPaths.has(path)) continue;
      const icon = await readIcon(path);
      if (icon) return icon;
    }
    return null;
  };

  const resolveProjectIcon = (
    projectId: string,
    environmentId: string | null,
    notifyOnPresenceChange = false,
  ): Promise<ResolvedProjectIcon | null> => {
    const cacheKey = iconCacheKey(projectId, environmentId);
    const cached = projectIconCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      if (cached.unavailable)
        return Promise.reject(new ProjectIconUnavailableError("Project icon files could not be read"));
      return Promise.resolve(cached.icon);
    }
    const pending = pendingProjectIconResolutions.get(cacheKey);
    if (pending) {
      if (notifyOnPresenceChange) pending.notifyOnPresenceChange = true;
      return pending.promise;
    }

    const generation = projectIconGeneration(projectId);
    const cacheResolution = (icon: ResolvedProjectIcon | null, unavailable = false) => {
      if (projectIconGeneration(projectId) !== generation) return;
      const ttl = unavailable
        ? PROJECT_ICON_UNAVAILABLE_CACHE_MS
        : icon
          ? PROJECT_ICON_CACHE_MS
          : PROJECT_ICON_MISS_CACHE_MS;
      projectIconCache.set(cacheKey, { expiresAt: Date.now() + ttl, icon, unavailable });
      if (environmentId !== null) return;
      const previous = lastKnownPresence.get(projectId) ?? null;
      const presence = icon ? createHash("sha256").update(icon.content).digest("hex") : unavailable ? null : false;
      lastKnownPresence.set(projectId, presence);
      if (resolution.notifyOnPresenceChange && presence !== previous) publishProjectIconChange(projectId);
    };

    const resolution = {
      notifyOnPresenceChange,
      promise: resolveProjectIconUncached(projectId, environmentId)
        .then(
          async (found) => {
            const icon = found && (await resizeProjectIcon(found));
            cacheResolution(icon);
            return icon;
          },
          (error: unknown) => {
            if (error instanceof ProjectIconUnavailableError) cacheResolution(null, true);
            throw error;
          },
        )
        .finally(() => {
          if (pendingProjectIconResolutions.get(cacheKey) === resolution)
            pendingProjectIconResolutions.delete(cacheKey);
        }),
    };
    pendingProjectIconResolutions.set(cacheKey, resolution);
    return resolution.promise;
  };

  const handlers = {
    async listProjectIconPresence() {
      const projects = await ctx.bb.sdk.projects.list();
      const entries = new Map<string, ProjectIconPresence>();
      const cold = new Map<string, Promise<ResolvedProjectIcon | null>>();
      const now = Date.now();
      for (const { id } of projects) {
        const cached = projectIconCache.get(iconCacheKey(id, null));
        const presence = lastKnownPresence.get(id);
        entries.set(id, presence ?? null);
        if (cached && cached.expiresAt > now) continue;
        if (presence !== undefined) {
          void resolveProjectIcon(id, null, true).catch(() => {});
        } else {
          cold.set(id, resolveProjectIcon(id, null));
        }
      }
      if (cold.size > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            Promise.allSettled(cold.values()),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, LIST_PRESENCE_COLD_BUDGET_MS);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        for (const id of cold.keys()) {
          const presence = lastKnownPresence.get(id);
          entries.set(id, presence ?? null);
          const pending = pendingProjectIconResolutions.get(iconCacheKey(id, null));
          if (presence === undefined && pending) pending.notifyOnPresenceChange = true;
        }
      }
      return { projects: Object.fromEntries(entries) };
    },
    async listProjectIconSettings() {
      const projects = await ctx.bb.sdk.projects.list();
      return {
        projects: projects
          .filter((project) => project.kind === "standard")
          .map((project) => ({
            id: project.id,
            name: project.name,
            customPath: readProjectIconOverride(project.id),
            customUploadName: readProjectIconUpload(project.id)?.filename ?? null,
          })),
      };
    },
    async searchProjectIconFiles({ projectId, query }) {
      const hostId = await defaultProjectHostId(projectId);
      const request = {
        projectId,
        includeFiles: "true" as const,
        includeDirectories: "false" as const,
        limit: "100",
        query,
      };
      const result = hostId
        ? await ctx.bb.sdk.projects.paths({ ...request, hostId })
        : await ctx.bb.sdk.projects.paths(request);
      return {
        paths: [
          ...new Set(
            result.paths.flatMap((entry) => {
              if (entry.kind !== "file") return [];
              const path = normalizeProjectIconPath(entry.path);
              return path ? [path] : [];
            }),
          ),
        ].slice(0, 30),
      };
    },
    async setProjectIcon({ projectId, path }) {
      await ctx.bb.sdk.projects.get({ projectId });
      const normalized = path === null ? null : normalizeProjectIconPath(path);
      if (path !== null && normalized === null) {
        throw new Error("Choose a relative image path inside the project");
      }
      if (normalized === null) {
        ctx.db.transaction(() => {
          ctx.db.prepare(`DELETE FROM project_icons WHERE project_id = ?`).run(projectId);
          ctx.db.prepare(`DELETE FROM project_icon_uploads WHERE project_id = ?`).run(projectId);
        })();
      } else {
        ctx.db.transaction(() => {
          ctx.db
            .prepare(
              `INSERT INTO project_icons (project_id, path, updated_at)
             VALUES (?, ?, ?)
             ON CONFLICT(project_id) DO UPDATE SET
               path = excluded.path,
               updated_at = excluded.updated_at`,
            )
            .run(projectId, normalized, Date.now());
          ctx.db.prepare(`DELETE FROM project_icon_uploads WHERE project_id = ?`).run(projectId);
        })();
      }
      clearProjectIconCache(projectId);
      publishProjectIconChange(projectId);
      return { customPath: normalized, customUploadName: null };
    },
    async uploadProjectIcon({ projectId, filename, mimeType, contentBase64 }) {
      await ctx.bb.sdk.projects.get({ projectId });
      const bytes = Buffer.from(contentBase64, "base64");
      if (bytes.byteLength === 0 || bytes.byteLength > PROJECT_ICON_MAX_BYTES) {
        throw new Error("Choose an image smaller than 1 MB");
      }
      const normalizedFilename = filename.trim();
      const canonicalBase64 = bytes.toString("base64");
      if (canonicalBase64 !== contentBase64) {
        throw new Error("The selected image data is invalid");
      }
      const resolvedMimeType = iconMimeType(normalizedFilename, mimeType);
      ctx.db.transaction(() => {
        ctx.db
          .prepare(
            `INSERT INTO project_icon_uploads (
             project_id, filename, mime_type, content_base64,
             size_bytes, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(project_id) DO UPDATE SET
             filename = excluded.filename,
             mime_type = excluded.mime_type,
             content_base64 = excluded.content_base64,
             size_bytes = excluded.size_bytes,
             updated_at = excluded.updated_at`,
          )
          .run(projectId, normalizedFilename, resolvedMimeType, canonicalBase64, bytes.byteLength, Date.now());
        ctx.db.prepare(`DELETE FROM project_icons WHERE project_id = ?`).run(projectId);
      })();
      clearProjectIconCache(projectId);
      publishProjectIconChange(projectId);
      return {
        customPath: null,
        customUploadName: normalizedFilename,
      };
    },
  } satisfies Pick<
    ServerHandlers,
    | "listProjectIconPresence"
    | "listProjectIconSettings"
    | "searchProjectIconFiles"
    | "setProjectIcon"
    | "uploadProjectIcon"
  >;

  return { resolveProjectIcon, clearProjectIconCache, publishProjectIconChange, defaultProjectHostIds, handlers };
}
