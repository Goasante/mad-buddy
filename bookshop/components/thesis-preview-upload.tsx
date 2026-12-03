"use client";
import { useState } from "react";

export default function ThesisPreviewUpload({ files }: { files: Record<string, { sha256: string; size: number }> }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  return <form onSubmit={async event => {
    event.preventDefault();
    const selected = new FormData(event.currentTarget).getAll("files") as File[];
    setBusy(true); setMessage("Checking the v0.5.2 candidate…");
    try {
      const names = Object.keys(files), seen = new Set<string>();
      if (selected.length !== names.length) throw Error(`Select all ${names.length} customer files, including subfolders.`);
      const staged: { path: string; file: File }[] = [];
      for (const file of selected) {
        const path = names.find(name => name.split("/").at(-1) === file.name);
        if (!path || seen.has(path) || file.size !== files[path].size) throw Error("Unexpected, duplicate or changed candidate file.");
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())), byte => byte.toString(16).padStart(2, "0")).join("");
        if (hash !== files[path].sha256) throw Error("A file does not match the v0.5.2 candidate.");
        staged.push({ path, file }); seen.add(path);
      }
      for (let i = 0; i < staged.length; i++) {
        const { path, file } = staged[i];
        setMessage(`Uploading ${i + 1} of ${staged.length}: ${path}`);
        const compressed = await new Response(file.stream().pipeThrough(new CompressionStream("gzip"))).blob();
        if (compressed.size > 4 * 1024 * 1024) throw Error("This file exceeds the preview upload limit.");
        const response = await fetch("/api/admin/thesis-preview?path=" + encodeURIComponent(path), { method: "POST", headers: { "X-Preview-Compression": "gzip", "Content-Type": "application/octet-stream" }, body: compressed });
        const result = await response.json();
        if (!response.ok) throw Error(result.error || "Upload unavailable.");
      }
      setMessage("Verifying every stored file…");
      const response = await fetch("/api/admin/thesis-preview?finalize=1", { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "Verification unavailable.");
      setMessage(`Private preview ready. All ${result.files} candidate files verified.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Upload unavailable."); }
    finally { setBusy(false); }
  }}>
    <label>Candidate customer files<input type="file" name="files" multiple required disabled={busy} /></label>
    <p className="fine">Select all {Object.keys(files).length} files inside CUSTOMER_DELIVERY, including its subfolders. Keep marketing assets and internal review files out of this selection.</p>
    <button className="button gold" type="submit" disabled={busy}>{busy ? "Uploading…" : "Upload private preview"}</button>
    <p role="status" aria-live="polite">{message}</p>
  </form>;
}
