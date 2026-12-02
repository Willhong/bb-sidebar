import { spawn } from "node:child_process";

/** Resize large raster icons when ffmpeg is available; preserve the original on failure. */
export async function resizeProjectIcon(icon: {
  content: string;
  contentEncoding: "base64" | "utf8";
  mimeType: string;
  path: string;
  sizeBytes: number;
}) {
  if (icon.sizeBytes <= 32_768 || !["image/png", "image/jpeg", "image/webp"].includes(icon.mimeType)) return icon;
  const input = Buffer.from(icon.content, icon.contentEncoding === "base64" ? "base64" : "utf8");
  try {
    const output = await new Promise<Buffer>((resolve, reject) => {
      const child = spawn(
        "ffmpeg",
        [
          "-v",
          "error",
          "-i",
          "pipe:0",
          "-frames:v",
          "1",
          "-vf",
          "scale=w='min(128,iw)':h='min(128,ih)':force_original_aspect_ratio=decrease",
          "-f",
          "image2pipe",
          "-vcodec",
          "png",
          "pipe:1",
        ],
        { stdio: ["pipe", "pipe", "ignore"] },
      );
      const chunks: Buffer[] = [];
      let size = 0;
      const timer = setTimeout(() => child.kill(), 5_000);
      child.on("error", reject);
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1_000_000) child.kill();
        else chunks.push(chunk);
      });
      child.stdin.on("error", () => {});
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0 && size > 0 && size <= 1_000_000) resolve(Buffer.concat(chunks));
        else reject(new Error("Icon resize failed"));
      });
      child.stdin.end(input);
    });
    return {
      ...icon,
      content: output.toString("base64"),
      contentEncoding: "base64" as const,
      mimeType: "image/png",
      sizeBytes: output.length,
    };
  } catch {
    return icon;
  }
}
