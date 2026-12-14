/**
 * Saving a downloaded brief. The files themselves come from the API (GET /runs/{id}/brief.json
 * and /brief.md; the mock client renders the same Markdown as the backend), so the UI never
 * writes its own version of the brief.
 */
import type { RunDetail } from "@/lib/api/types";

/** Saves text as a file through a temporary object URL. */
export function downloadFile(filename: string, content: string, mimeType: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** "data-analyst-bangalore-brief" from the run summary, or the run id when it has no role. */
export function exportFileStem(detail: RunDetail): string {
  // The request's location, not the brief's (which may carry "(India-wide postings used as a proxy)").
  const role = detail.request?.role ?? detail.summary.role;
  const location = detail.request?.location ?? detail.summary.location;
  const name = role ? `${role} ${location ?? ""}` : `run ${detail.run.run_id.slice(0, 8)}`;
  return `${name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")}-brief`;
}
