import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROJECT_ICON_CANDIDATES } from "./project-icons";
import { PROJECT_ICONS_CHANNEL } from "./contract";
import { PROJECT_ICONS_TAG } from "./rpc-tags";
import plugin from "./server";
import { deferred } from "./test-fixtures";
import { createFakePluginHost, disposers, standardProject } from "./test-server";

const svgFile = (content: string) => ({
  content,
  contentEncoding: "utf8" as const,
  mimeType: "image/svg+xml",
  sizeBytes: Buffer.byteLength(content),
});

const iconHash = (content: string) => createHash("sha256").update(content).digest("hex");

afterEach(() => vi.useRealTimers());

describe("project icons", () => {
  it("stores per-project choices and searches only supported image files", async () => {
    const project = standardProject();
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb-sidebar",
      sdk: {
        projects: {
          get: async () => project,
          list: async () => [project],
          paths: async () => ({
            paths: [
              {
                kind: "file" as const,
                name: "brand.svg",
                path: "public/brand.svg",
                positions: [],
                score: 1,
              },
              {
                kind: "file" as const,
                name: "readme.md",
                path: "README.md",
                positions: [],
                score: 0.5,
              },
            ],
            truncated: false,
          }),
        },
      },
    });
    await plugin(bb);
    disposers.push(() => harness.lifecycle.dispose());

    await expect(harness.behavior.callRpc("listProjectIconSettings", {})).resolves.toEqual({
      projects: [
        {
          id: "proj_1",
          name: "Sidebar",
          customPath: null,
          customUploadName: null,
        },
      ],
    });
    await expect(
      harness.behavior.callRpc("searchProjectIconFiles", {
        projectId: "proj_1",
        query: "brand",
      }),
    ).resolves.toEqual({ paths: ["public/brand.svg"] });

    await expect(
      harness.behavior.callRpc("setProjectIcon", {
        projectId: "proj_1",
        path: "public/brand.svg",
      }),
    ).resolves.toEqual({
      customPath: "public/brand.svg",
      customUploadName: null,
    });
    await expect(harness.behavior.callRpc("listProjectIconSettings", {})).resolves.toEqual({
      projects: [
        {
          id: "proj_1",
          name: "Sidebar",
          customPath: "public/brand.svg",
          customUploadName: null,
        },
      ],
    });
    expect(harness.inspection.realtimeSignals).toContainEqual({
      channel: "project-icons",
      payload: { projectId: "proj_1" },
    });

    await expect(
      harness.behavior.callRpc("uploadProjectIcon", {
        projectId: "proj_1",
        filename: "brand.svg",
        mimeType: "image/svg+xml",
        contentBase64: "PHN2Zy8+",
      }),
    ).resolves.toEqual({
      customPath: null,
      customUploadName: "brand.svg",
    });
    await expect(harness.behavior.callRpc("listProjectIconSettings", {})).resolves.toEqual({
      projects: [
        {
          id: "proj_1",
          name: "Sidebar",
          customPath: null,
          customUploadName: "brand.svg",
        },
      ],
    });
    const response = await harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_1");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    await expect(response.text()).resolves.toBe("<svg/>");
    const etag = response.headers.get("etag");
    expect(etag).toMatch(/^"[a-f0-9]{64}"$/);
    expect(response.headers.get("cache-control")).toBe("private, max-age=3600");
    const cached = await harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_1", {
      headers: { "if-none-match": etag! },
    });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe("");
    await expect(harness.behavior.callRpc("listProjectIconPresence", {})).resolves.toEqual({
      projects: { proj_1: expect.stringMatching(/^[a-f0-9]{64}$/) },
    });
  });

  it("serves an automatically discovered favicon through the local route", async () => {
    const project = standardProject();
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb-sidebar",
      sdk: {
        projects: {
          get: async () => project,
          fileContent: async ({ path }) => {
            if (path !== "favicon.svg") throw new Error("not found");
            return {
              content: '<svg xmlns="http://www.w3.org/2000/svg"/>',
              contentEncoding: "utf8" as const,
              mimeType: "image/svg+xml",
              sizeBytes: 46,
            };
          },
        },
      },
    });
    await plugin(bb);
    disposers.push(() => harness.lifecycle.dispose());

    const [response, concurrentResponse] = await Promise.all([
      harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_1"),
      harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_1"),
    ]);
    expect(response.status).toBe(200);
    expect(concurrentResponse.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    await expect(response.text()).resolves.toContain("<svg");
    expect(harness.inspection.sdk.callsTo("projects.fileContent")).toEqual([
      [{ projectId: "proj_1", hostId: "host_1", path: "package.json" }],
      ...PROJECT_ICON_CANDIDATES.slice(0, 6).map((path) => [{ projectId: "proj_1", hostId: "host_1", path }]),
    ]);
  });

  it("finds icons outside the conventional paths through project file search", async () => {
    const project = standardProject();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb-sidebar",
      sdk: {
        projects: {
          get: async () => project,
          files: async ({ query }) => ({
            files:
              query === "icon"
                ? [
                    { name: "favicon.svg", path: "node_modules/pkg/favicon.svg" },
                    { name: "icon-picker.png", path: "docs/icon-picker.png" },
                    { name: "favicon.ico", path: "apps/frontend/src/assets/img/favicon.ico" },
                  ]
                : [{ name: "logo.svg", path: "app/frontend/public/pictures/logo.svg" }],
            truncated: false,
          }),
          fileContent: async ({ path }) => {
            if (path !== "apps/frontend/src/assets/img/favicon.ico") throw new Error("not found");
            return { content: svg, contentEncoding: "utf8" as const, mimeType: "image/x-icon", sizeBytes: 46 };
          },
        },
      },
    });
    await plugin(bb);
    disposers.push(() => harness.lifecycle.dispose());

    const response = await harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_1");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/x-icon");
    expect(harness.inspection.sdk.callsTo("projects.files")).toEqual([
      [{ projectId: "proj_1", hostId: "host_1", query: "icon", limit: "100" }],
      [{ projectId: "proj_1", hostId: "host_1", query: "logo", limit: "100" }],
    ]);
    const reads = harness.inspection.sdk
      .callsTo("projects.fileContent")
      .map(([args]) => (args as { path: string }).path);
    expect(reads.at(-1)).toBe("apps/frontend/src/assets/img/favicon.ico");
    expect(reads).not.toContain("node_modules/pkg/favicon.svg");
    expect(reads).not.toContain("docs/icon-picker.png");
  });

  it("prefers the image declared in package.json bb.branding", async () => {
    const project = standardProject();
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb-sidebar",
      sdk: {
        projects: {
          get: async () => project,
          fileContent: async ({ path }) => {
            if (path === "package.json") {
              const content = JSON.stringify({ bb: { branding: { icon: "brand/mark.png" } } });
              return { content, contentEncoding: "utf8" as const, mimeType: "application/json", sizeBytes: 40 };
            }
            if (path === "brand/mark.png" || path === "favicon.svg") {
              return { content: path, contentEncoding: "utf8" as const, mimeType: "image/png", sizeBytes: 10 };
            }
            throw new Error("not found");
          },
        },
      },
    });
    await plugin(bb);
    disposers.push(() => harness.lifecycle.dispose());

    const response = await harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_1");
    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("brand/mark.png");
  });

  it("keeps a missing icon a miss when the search finds nothing", async () => {
    const project = standardProject();
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb-sidebar",
      sdk: {
        projects: {
          get: async () => project,
          list: async () => [project],
          files: async () => ({ files: [], truncated: false }),
          fileContent: async () => {
            throw new Error("not found");
          },
        },
      },
    });
    await plugin(bb);
    disposers.push(() => harness.lifecycle.dispose());

    await expect(harness.behavior.callRpc("listProjectIconPresence", {})).resolves.toEqual({
      projects: { proj_1: false },
    });
    const response = await harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_1");
    expect(response.status).toBe(404);
    // The app waits an hour before asking again only when the 404 carries this mark.
    expect(response.headers.get("x-bb-sidebar-icon-missing")).toBe("1");
  });

  it("stops at an unavailable candidate batch and retries the host after 60 seconds", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.now();
    const project = standardProject();
    const siblingRead = deferred<ReturnType<typeof svgFile>>();
    let hostReady = false;
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb-sidebar",
      sdk: {
        projects: {
          get: async () => project,
          list: async () => [project],
          fileContent: async ({ path }) => {
            if (!hostReady && path === "favicon.svg") throw new Error("Host host_1 is not connected");
            if (!hostReady && path === "favicon.ico") return siblingRead.promise;
            if (path === "icon.svg" && hostReady) return svgFile("<svg/>");
            throw new Error("ENOENT");
          },
        },
      },
    });
    await plugin(bb);
    disposers.push(() => harness.lifecycle.dispose());

    const getIcon = () => harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_1");
    const listPresence = () => harness.behavior.callRpc("listProjectIconPresence", {});
    const failed = await getIcon();
    siblingRead.reject(new Error("ENOENT"));
    expect(failed.status).toBe(503);
    expect(failed.headers.get("cache-control")).toBe("no-store");
    expect(failed.headers.get("x-bb-sidebar-icon-missing")).toBeNull();
    const fileCalls = harness.inspection.sdk.callsTo("projects.fileContent");
    expect(fileCalls.map(([args]) => (args as { path: string }).path)).toEqual([
      "package.json",
      ...PROJECT_ICON_CANDIDATES.slice(0, 6),
    ]);
    expect(harness.inspection.sdk.callsTo("projects.files")).toEqual([]);

    hostReady = true;
    vi.setSystemTime(now + 59_999);
    expect((await getIcon()).status).toBe(503);
    await expect(listPresence()).resolves.toEqual({ projects: { proj_1: null } });
    expect(harness.inspection.sdk.callsTo("projects.fileContent")).toEqual(fileCalls);

    vi.setSystemTime(now + 60_000);
    await expect(listPresence()).resolves.toEqual({ projects: { proj_1: null } });
    const recovered = await getIcon();
    expect(recovered.status).toBe(200);
    await expect(recovered.text()).resolves.toBe("<svg/>");
    await expect(listPresence()).resolves.toEqual({ projects: { proj_1: iconHash("<svg/>") } });
  });

  it("returns a stale miss while deduplicating refreshes and publishes only when presence changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.now();
    const project = standardProject();
    const refreshedIcon = deferred<ReturnType<typeof svgFile>>();
    let found = false;
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb-sidebar",
      sdk: {
        projects: {
          get: async () => project,
          list: async () => [project],
          files: async () => ({ files: [], truncated: false }),
          fileContent: async ({ path }) => {
            if (found && path === "favicon.svg") return refreshedIcon.promise;
            throw new Error("ENOENT");
          },
        },
      },
    });
    await plugin(bb);
    disposers.push(() => harness.lifecycle.dispose());

    const listPresence = () => harness.behavior.callRpc("listProjectIconPresence", {});
    const getIcon = () => harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_1");
    const manifestReads = () =>
      harness.inspection.sdk
        .callsTo("projects.fileContent")
        .filter(([args]) => (args as { path: string }).path === "package.json");
    await expect(listPresence()).resolves.toEqual({ projects: { proj_1: false } });
    found = true;
    vi.setSystemTime(now + 15 * 60_000 - 1);
    await expect(listPresence()).resolves.toEqual({ projects: { proj_1: false } });
    expect(manifestReads()).toHaveLength(1);

    vi.setSystemTime(now + 15 * 60_000);
    await expect(Promise.all([listPresence(), listPresence()])).resolves.toEqual([
      { projects: { proj_1: false } },
      { projects: { proj_1: false } },
    ]);
    expect(manifestReads()).toHaveLength(2);
    expect(harness.inspection.realtimeSignals).toEqual([]);
    expect(harness.inspection.experimental_rpcInvalidations).toEqual([]);

    refreshedIcon.resolve(svgFile("<svg/>"));
    expect((await getIcon()).status).toBe(200);
    expect(harness.inspection.realtimeSignals).toEqual([
      { channel: PROJECT_ICONS_CHANNEL, payload: { projectId: "proj_1" } },
    ]);
    expect(harness.inspection.experimental_rpcInvalidations).toEqual([[PROJECT_ICONS_TAG]]);
    await expect(listPresence()).resolves.toEqual({ projects: { proj_1: iconHash("<svg/>") } });

    vi.setSystemTime(now + 45 * 60_000 - 1);
    await listPresence();
    expect(manifestReads()).toHaveLength(2);
    vi.setSystemTime(now + 45 * 60_000);
    await listPresence();
    expect((await getIcon()).status).toBe(200);
    expect(manifestReads()).toHaveLength(3);
    expect(harness.inspection.realtimeSignals).toHaveLength(1);
    expect(harness.inspection.experimental_rpcInvalidations).toHaveLength(1);
  });

  it("bounds the cold wait and publishes only the result that missed the response budget", async () => {
    const project = standardProject();
    const slowProject = { ...project, id: "proj_slow" };
    const slowRead = deferred<ReturnType<typeof svgFile>>();
    const slowReadStarted = deferred<void>();
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb-sidebar",
      sdk: {
        projects: {
          get: async ({ projectId }) => (projectId === project.id ? project : slowProject),
          list: async () => [project, slowProject],
          fileContent: async ({ projectId, path }) => {
            if (path !== "favicon.svg") throw new Error("ENOENT");
            if (projectId === project.id) return svgFile("<svg/>");
            slowReadStarted.resolve();
            return slowRead.promise;
          },
        },
      },
    });
    await plugin(bb);
    disposers.push(() => harness.lifecycle.dispose());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const listPresence = () => harness.behavior.callRpc("listProjectIconPresence", {});
    const reply = vi.fn();
    const response = listPresence().then(reply);
    await slowReadStarted.promise;
    await vi.advanceTimersByTimeAsync(249);
    expect(reply).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reply).toHaveBeenCalledWith({ projects: { proj_1: iconHash("<svg/>"), proj_slow: null } });
    await response;
    expect(vi.getTimerCount()).toBe(0);
    expect(harness.inspection.realtimeSignals).toEqual([]);
    expect(harness.inspection.experimental_rpcInvalidations).toEqual([]);

    slowRead.resolve(svgFile("<svg id='slow'/>"));
    expect((await harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_slow")).status).toBe(200);
    expect(harness.inspection.realtimeSignals).toEqual([
      { channel: PROJECT_ICONS_CHANNEL, payload: { projectId: "proj_slow" } },
    ]);
    expect(harness.inspection.experimental_rpcInvalidations).toEqual([[PROJECT_ICONS_TAG]]);
    await expect(listPresence()).resolves.toEqual({
      projects: { proj_1: iconHash("<svg/>"), proj_slow: iconHash("<svg id='slow'/>") },
    });

    await harness.behavior.callRpc("setProjectIcon", { projectId: project.id, path: "favicon.svg" });
    await expect(listPresence()).resolves.toEqual({
      projects: { proj_1: iconHash("<svg/>"), proj_slow: iconHash("<svg id='slow'/>") },
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("picks the earliest candidate even when a lower priority candidate finishes first", async () => {
    const project = standardProject();
    const firstCandidate = deferred<ReturnType<typeof svgFile>>();
    const secondCandidateStarted = deferred<void>();
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb-sidebar",
      sdk: {
        projects: {
          get: async () => project,
          fileContent: async ({ path }) => {
            if (path === "favicon.svg") return firstCandidate.promise;
            if (path === "icon.svg") {
              secondCandidateStarted.resolve();
              return svgFile("<svg id='second'/>");
            }
            throw new Error("ENOENT");
          },
        },
      },
    });
    await plugin(bb);
    disposers.push(() => harness.lifecycle.dispose());

    const response = harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_1");
    await secondCandidateStarted.promise;
    firstCandidate.resolve(svgFile("<svg id='first'/>"));
    await expect((await response).text()).resolves.toBe("<svg id='first'/>");
    expect(harness.inspection.sdk.callsTo("projects.fileContent")).toHaveLength(7);
  });

  it("does not reuse or cache an icon resolution that was invalidated", async () => {
    const project = standardProject();
    let oldReadStarted!: () => void;
    const oldReadStartedPromise = new Promise<void>((resolve) => {
      oldReadStarted = resolve;
    });
    let resolveOldRead!: (file: {
      content: string;
      contentEncoding: "utf8";
      mimeType: string;
      sizeBytes: number;
    }) => void;
    const oldRead = new Promise<{
      content: string;
      contentEncoding: "utf8";
      mimeType: string;
      sizeBytes: number;
    }>((resolve) => {
      resolveOldRead = resolve;
    });
    const { bb, harness } = createFakePluginHost({
      pluginId: "bb-sidebar",
      sdk: {
        projects: {
          get: async () => project,
          fileContent: async ({ path }) => {
            if (path === "old.svg") {
              oldReadStarted();
              return oldRead;
            }
            if (path === "new.svg") {
              return {
                content: "new",
                contentEncoding: "utf8" as const,
                mimeType: "image/svg+xml",
                sizeBytes: 3,
              };
            }
            throw new Error("not found");
          },
        },
      },
    });
    await plugin(bb);
    disposers.push(() => harness.lifecycle.dispose());

    await harness.behavior.callRpc("setProjectIcon", {
      projectId: "proj_1",
      path: "old.svg",
    });
    const firstResponse = harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_1");
    await oldReadStartedPromise;

    await expect(
      harness.behavior.callRpc("setProjectIcon", {
        projectId: "proj_1",
        path: "new.svg",
      }),
    ).resolves.toEqual({
      customPath: "new.svg",
      customUploadName: null,
    });
    const secondResponse = await harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_1");
    expect(secondResponse.status).toBe(200);
    await expect(secondResponse.text()).resolves.toBe("new");

    resolveOldRead({
      content: "old",
      contentEncoding: "utf8",
      mimeType: "image/svg+xml",
      sizeBytes: 3,
    });
    const first = await firstResponse;
    expect(first.status).toBe(200);
    await expect(first.text()).resolves.toBe("old");

    const afterPendingResponse = await harness.behavior.fetchHttp("GET", "/project-icon?projectId=proj_1");
    expect(afterPendingResponse.status).toBe(200);
    await expect(afterPendingResponse.text()).resolves.toBe("new");
  });
});
