import type { AgentJobSummary } from "../shared/types.js";
import { ApiError, requestJson } from "./api.js";

const endpoint = "/api/migration/build";
type Progress = Pick<AgentJobSummary, "status"> & { error?: string | null };

export async function startMigration(message: string, requestId: string, archive?: File, selected: string[] = []) {
  const upload = archive && selected.length ? new FormData() : undefined;
  if (upload && archive) {
    upload.set("archive", archive, "site.zip");
    upload.set("manifest", JSON.stringify({ message, requestId, selected }));
  }
  try {
    const result = await requestJson<{ ok?: boolean; requestId?: string }>(endpoint, {
      method: "POST",
      headers: { Prefer: "respond-async" },
      body: upload ?? JSON.stringify({ message, requestId }),
      signal: AbortSignal.timeout(upload ? 120000 : 15000),
    });
    // Older servers return the final result synchronously.
    if (result.ok === true) return "completed";
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) throw error;
    // A lost acknowledgement does not mean the job failed. Never replay the POST.
  }
  return "pending";
}

export async function migrationStatus(requestId: string, attempts = 100): Promise<Progress | undefined> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 3000));
    try {
      const job = await requestJson<Progress>(endpoint + "/" + encodeURIComponent(requestId), {
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
      if (job.status !== "queued" && job.status !== "running") return job;
    } catch {
      return undefined;
    }
  }
}
