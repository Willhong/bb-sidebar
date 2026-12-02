import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { resizeProjectIcon } from "./server-icon-resize";

describe("project icon resizing", () => {
  it.skipIf(spawnSync("ffmpeg", ["-version"]).status !== 0)("downscales a large PNG", async () => {
    const bytes = Buffer.concat([readFileSync("e2e/__snapshots__/darwin/light.png"), Buffer.alloc(33_000)]);
    const result = await resizeProjectIcon({
      content: bytes.toString("base64"),
      contentEncoding: "base64",
      mimeType: "image/png",
      path: "icon.png",
      sizeBytes: bytes.length,
    });
    const png = Buffer.from(result.content, "base64");
    expect(png.readUInt32BE(16)).toBeLessThanOrEqual(128);
    expect(png.readUInt32BE(20)).toBeLessThanOrEqual(128);
    expect(png.length).toBeLessThan(bytes.length);
  });
});
