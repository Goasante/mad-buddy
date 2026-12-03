import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { isAdmin, privateHeaders, sameOrigin } from "@/lib/shop/auth";
import { audit, shopStore } from "@/lib/shop/store";
import { PACKAGE_SHA256, PREVIEW_FILES, PREVIEW_PREFIX, previewPath } from "@/lib/shop/thesis-preview-manifest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: privateHeaders });
const MAX_PACKED = 4 * 1024 * 1024;
async function boundedBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw Error("EMPTY_BODY");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    size += next.value.byteLength;
    if (size > MAX_PACKED) { await reader.cancel(); throw Error("TOO_LARGE"); }
    chunks.push(next.value);
  }
  return Buffer.concat(chunks);
}
export async function POST(request: Request) {
  if (!sameOrigin(request)) return reply({ error: "Invalid request origin." }, 403);
  if (!(await isAdmin())) return reply({ error: "Sign in required." }, 401);
  if (Number(request.headers.get("content-length") || 0) > MAX_PACKED)
    return reply({ error: "Maximum compressed upload is 4 MB per file." }, 413);
  const url = new URL(request.url);
  const path = previewPath((url.searchParams.get("path") || "").split("/"));
  if (url.searchParams.get("finalize") !== "1" && !path) return reply({ error: "Unknown preview file." }, 400);
  try {
    if (url.searchParams.get("finalize") === "1") {
      const store = shopStore(), names = Object.keys(PREVIEW_FILES);
      for (let i = 0; i < names.length; i += 8) {
        const valid = await Promise.all(names.slice(i, i + 8).map(async name => {
          const entry = await store.getWithMetadata(PREVIEW_PREFIX + name, { type: "arrayBuffer" });
          const expected = PREVIEW_FILES[name];
          return Boolean(entry && entry.metadata.sha256 === expected.sha256 && entry.data.byteLength === expected.size && createHash("sha256").update(new Uint8Array(entry.data)).digest("hex") === expected.sha256);
        }));
        if (valid.some(value => !value)) return reply({ error: "The preview is incomplete or a stored file failed verification. Upload the complete candidate again." }, 409);
      }
      await store.setJSON(PREVIEW_PREFIX + "ready", { packageSha256: PACKAGE_SHA256, files: names.length });
      await audit("private-preview.ready", "thesis-architect-v0.5.2");
      return reply({ ok: true, files: names.length });
    }
    const expected = PREVIEW_FILES[path!];
    if (request.headers.get("x-preview-compression") !== "gzip") return reply({ error: "Use the preview uploader." }, 400);
    const packed = await boundedBody(request);
    let data: Buffer;
    try { data = gunzipSync(packed, { maxOutputLength: expected.size + 1 }); }
    catch { return reply({ error: "Invalid or oversized compressed file." }, 400); }
    if (data.byteLength !== expected.size || createHash("sha256").update(data).digest("hex") !== expected.sha256)
      return reply({ error: "File does not match the v0.5.2 candidate." }, 400);
    await shopStore().set(PREVIEW_PREFIX + path, new Uint8Array(data).buffer, { metadata: { sha256: expected.sha256 } });
    return reply({ ok: true, path });
  } catch (error) {
    if (error instanceof Error && error.message === "TOO_LARGE") return reply({ error: "Maximum compressed upload is 4 MB per file." }, 413);
    return reply({ error: "Preview upload could not be completed. Retry the unchanged package." }, 503);
  }
}
