import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ isAdmin: vi.fn(), store: vi.fn(), get: vi.fn(), getWithMetadata: vi.fn(), set: vi.fn(), setJSON: vi.fn() }));
vi.mock("@/lib/shop/auth", async () => ({ ...(await vi.importActual<object>("@/lib/shop/auth")), isAdmin: mocks.isAdmin }));
vi.mock("@/lib/shop/store", () => ({ shopStore: mocks.store, audit: vi.fn() }));
vi.mock("./thesis-preview-manifest", async () => {
  const original = await vi.importActual<typeof import("./thesis-preview-manifest")>("./thesis-preview-manifest");
  const { createHash } = await import("node:crypto");
  return { ...original, PREVIEW_FILES: Object.fromEntries(["OPEN_THESIS_ARCHITECT.html", "LICENSE.txt"].map(name => [name, { size: 4, sha256: createHash("sha256").update("test").digest("hex") }])) };
});
import { PACKAGE_SHA256, PREVIEW_PREFIX, SCRIPT_HASHES, previewPath } from "./thesis-preview-manifest";
import { GET } from "@/app/admin/previews/thesis-architect/[...path]/route";
import { POST } from "@/app/api/admin/thesis-preview/route";
const origin = "https://books.example.com";
const context = (path: string[]) => ({ params: Promise.resolve({ path }) });
const request = () => new Request(origin + "/admin/previews/thesis-architect/OPEN_THESIS_ARCHITECT.html");
const upload = (text = "test", path = "OPEN_THESIS_ARCHITECT.html", from = origin) => new Request(origin + "/api/admin/thesis-preview?path=" + encodeURIComponent(path), { method: "POST", headers: { origin: from, "x-preview-compression": "gzip" }, body: new Uint8Array(gzipSync(text)) });
const finalize = () => new Request(origin + "/api/admin/thesis-preview?finalize=1", { method: "POST", headers: { origin } });
const entry = (text = "test") => ({ data: new TextEncoder().encode(text).buffer, metadata: { sha256: createHash("sha256").update("test").digest("hex") } });
beforeEach(() => {
  vi.clearAllMocks(); mocks.isAdmin.mockResolvedValue(false);
  mocks.store.mockReturnValue({ get: mocks.get, getWithMetadata: mocks.getWithMetadata, set: mocks.set, setJSON: mocks.setJSON });
  mocks.get.mockResolvedValue({ packageSha256: PACKAGE_SHA256 });
  mocks.getWithMetadata.mockResolvedValue(entry());
  mocks.set.mockResolvedValue({ modified: true });
  process.env.NEXT_PUBLIC_APP_URL = origin;
});
describe("Thesis Architect owner-only v0.5.2 preview", () => {
  it("blocks anonymous workspace, guide and practice files before storage reads", async () => {
    for (const path of [["OPEN_THESIS_ARCHITECT.html"], ["The_Thesis_Architect_Guide.pdf"], ["Examples", "ESSAY_Practice_Project.json"]]) {
      const result = await GET(request(), context(path));
      expect(result.status).toBe(401); expect(result.headers.get("Cache-Control")).toContain("no-store");
    }
    expect(mocks.store).not.toHaveBeenCalled();
  });
  it("rejects traversal and unknown paths", () => {
    for (const parts of [["..", "LICENSE.txt"], ["%2e%2e"], ["Examples/ESSAY_Practice_Project.json"], ["a\\b"], ["unknown.html"], ["", "LICENSE.txt"]]) expect(previewPath(parts)).toBeNull();
    expect(previewPath(["LICENSE.txt"])).toBe("LICENSE.txt");
  });
  it("keeps incomplete or older packages inaccessible", async () => {
    mocks.isAdmin.mockResolvedValue(true); mocks.get.mockResolvedValue({ packageSha256: "old" });
    expect((await GET(request(), context(["OPEN_THESIS_ARCHITECT.html"]))).status).toBe(404);
    expect(mocks.getWithMetadata).not.toHaveBeenCalled();
  });
  it("refuses corrupt stored bytes even with correct hash metadata", async () => {
    mocks.isAdmin.mockResolvedValue(true); mocks.getWithMetadata.mockResolvedValue(entry("evil"));
    expect((await GET(request(), context(["OPEN_THESIS_ARCHITECT.html"]))).status).toBe(404);
  });
  it("serves compressed noncached HTML with file-specific script hashes", async () => {
    mocks.isAdmin.mockResolvedValue(true); const result = await GET(request(), context(["OPEN_THESIS_ARCHITECT.html"]));
    expect(result.status).toBe(200); expect(gunzipSync(Buffer.from(await result.arrayBuffer())).toString()).toBe("test");
    expect(result.headers.get("Content-Encoding")).toBe("gzip");
    expect(result.headers.get("Cache-Control")).toBe("private, no-store");
    expect(result.headers.get("Netlify-CDN-Cache-Control")).toBe("no-store");
    expect(result.headers.get("Vary")).toBe("Cookie");
    const csp = result.headers.get("Content-Security-Policy")!;
    for (const hash of SCRIPT_HASHES["OPEN_THESIS_ARCHITECT.html"]) expect(csp).toContain("'sha256-" + hash + "'");
    expect(csp).toContain("connect-src 'none'"); expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("script-src 'unsafe-inline'");
  });
  it("requires owner login and same origin for upload and finalization", async () => {
    expect((await POST(upload("test", "LICENSE.txt", "https://other.example"))).status).toBe(403);
    expect((await POST(upload())).status).toBe(401);
    expect((await POST(finalize())).status).toBe(401);
    expect(mocks.store).not.toHaveBeenCalled();
  });
  it("validates content before writing and does not publish readiness per file", async () => {
    mocks.isAdmin.mockResolvedValue(true);
    expect((await POST(upload())).status).toBe(200);
    expect(mocks.set).toHaveBeenCalledWith(PREVIEW_PREFIX + "OPEN_THESIS_ARCHITECT.html", new TextEncoder().encode("test").buffer, { metadata: { sha256: createHash("sha256").update("test").digest("hex") } });
    expect(mocks.setJSON).not.toHaveBeenCalled();
  });
  it("rejects changed, oversized decoded and unknown files before writes", async () => {
    mocks.isAdmin.mockResolvedValue(true);
    expect((await POST(upload("evil"))).status).toBe(400);
    expect((await POST(upload("longer than expected"))).status).toBe(400);
    expect((await POST(upload("test", "unknown.html"))).status).toBe(400);
    expect(mocks.store).not.toHaveBeenCalled();
  });
  it("does not unlock an incomplete or corrupt package", async () => {
    mocks.isAdmin.mockResolvedValue(true);
    mocks.getWithMetadata.mockResolvedValueOnce(null);
    expect((await POST(finalize())).status).toBe(409);
    mocks.getWithMetadata.mockResolvedValueOnce(entry("evil"));
    expect((await POST(finalize())).status).toBe(409);
    expect(mocks.setJSON).not.toHaveBeenCalled();
  });
  it("unlocks only after every stored file is verified", async () => {
    mocks.isAdmin.mockResolvedValue(true);
    expect((await POST(finalize())).status).toBe(200);
    expect(mocks.getWithMetadata).toHaveBeenCalledTimes(2);
    expect(mocks.setJSON).toHaveBeenCalledWith(PREVIEW_PREFIX + "ready", { packageSha256: PACKAGE_SHA256, files: 2 });
    expect(mocks.setJSON.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.getWithMetadata.mock.invocationCallOrder[1]);
  });
  it("keeps readiness unpublished after storage failure", async () => {
    mocks.isAdmin.mockResolvedValue(true); mocks.set.mockRejectedValueOnce(Error("failure"));
    expect((await POST(upload())).status).toBe(503); expect(mocks.setJSON).not.toHaveBeenCalled();
  });
  it("rejects oversized requests before reading storage", async () => {
    mocks.isAdmin.mockResolvedValue(true);
    const r = new Request(origin + "/api/admin/thesis-preview?path=LICENSE.txt", { method: "POST", headers: { origin, "content-length": String(5 * 1024 * 1024) } });
    expect((await POST(r)).status).toBe(413); expect(mocks.store).not.toHaveBeenCalled();
  });
});
