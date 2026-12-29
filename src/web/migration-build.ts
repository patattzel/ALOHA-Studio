import type { AgentJobSummary } from "../shared/types.js";
import { ApiError, requestJson } from "./api.js";

const endpoint = "/api/migration/build";
type Progress = Pick<AgentJobSummary, "status"> & {
  startedAt?: string;
  progress?: { lines?: import("./run-console.js").RunLine[]; stage: string; repair?: {attempt:number;limit:number;reason:string}; quiet?: number; written?: boolean; steps?: { done: number; total: number } };
  error?: string | null;
};

export async function startMigration(
  message: string,
  requestId: string,
  archive?: File,
  selected: string[] = [],
  nameProject = false,
  rehearsal = "",
) {
  const fields = { message, requestId, ...(nameProject ? { nameProject } : {}) };
  const upload = archive && selected.length ? new FormData() : undefined;
  if (upload && archive) {
    upload.set("archive", archive, "site.zip");
    upload.set("manifest", JSON.stringify({ ...fields, selected, ...(rehearsal ? {rehearsal} : {}) }));
  }
  try {
    const result = await requestJson<{ ok?: boolean; requestId?: string }>(endpoint, {
      method: "POST",
      headers: { Prefer: "respond-async" },
      body: upload ?? JSON.stringify(fields),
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

export async function migrationStatus(
  requestId: string,
  update?: (job?: Progress) => void,
  signal?: AbortSignal,
): Promise<Progress | undefined> {
  let failures = 0;
  while (!signal?.aborted) {
    let job: Progress | undefined;
    try {
      job = await requestJson<Progress>(endpoint + "/" + encodeURIComponent(requestId), {
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });
      failures = 0;
    } catch (err) {
      if (!update || ++failures >= 5 || (err instanceof ApiError && [401, 403].includes(err.status))) return;
    }
    if (signal?.aborted) return;
    if (job && job.status !== "queued" && job.status !== "running") return job;
    update?.(job);
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}
