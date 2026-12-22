import http from "node:http";
import type { CronJobRecord, CronRunRecord, EventsDb } from "../db/events-db.js";

export interface CronExecutionResult {
  jobName: string;
  path: string;
  trigger: "scheduled" | "manual";
  ok: boolean;
  statusCode: number;
  durationMs: number;
  responsePreview: string;
  errorMessage?: string;
}

export interface CronSchedulerOptions {
  eventsDb: EventsDb;
  getLiveSocketPath: () => string | undefined;
  cronToken: string;
  bridgeToken: string;
  tickIntervalMs?: number;
  requestTimeoutMs?: number;
  now?: () => Date;
  onRunCompleted?: (run: CronRunRecord) => void;
  onJobFailed?: (result: CronExecutionResult) => void | Promise<void>;
}

const CRON_MACROS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *"
};

function parseField(field: string, min: number, max: number, normalizeSevenToZero = false): Set<number> | null {
  const result = new Set<number>();
  for (const rawPart of field.split(",")) {
    const part = rawPart.trim();
    if (!part) return null;
    const [rangePart, stepPart] = part.split("/");
    if (part.split("/").length > 2) return null;
    const step = stepPart === undefined ? 1 : Number.parseInt(stepPart, 10);
    if (!Number.isInteger(step) || step < 1) return null;

    let start = min;
    let end = max;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [aStr, bStr] = rangePart.split("-");
      if (rangePart.split("-").length !== 2) return null;
      start = Number.parseInt(aStr, 10);
      end = Number.parseInt(bStr, 10);
      if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
    } else {
      const single = Number.parseInt(rangePart, 10);
      if (!Number.isInteger(single)) return null;
      start = single;
      end = stepPart !== undefined ? max : single;
    }

    const maxAllowed = normalizeSevenToZero ? Math.max(max, 7) : max;
    if (start < min || end > maxAllowed || start > end) return null;

    for (let v = start; v <= end; v += step) {
      result.add(normalizeSevenToZero && v === 7 ? 0 : v);
    }
  }
  return result.size > 0 ? result : null;
}

export function matchesCronSchedule(schedule: string, date: Date): boolean {
  const trimmed = schedule.trim();
  const expanded = CRON_MACROS[trimmed.toLowerCase()] ?? trimmed;
  const parts = expanded.split(/\s+/);
  if (parts.length !== 5) return false;

  const [minExpr, hourExpr, domExpr, monExpr, dowExpr] = parts;
  const minutes = parseField(minExpr, 0, 59);
  const hours = parseField(hourExpr, 0, 23);
  const doms = parseField(domExpr, 1, 31);
  const months = parseField(monExpr, 1, 12);
  const dows = parseField(dowExpr, 0, 6, true);
  if (!minutes || !hours || !doms || !months || !dows) return false;

  const m = date.getUTCMinutes();
  const h = date.getUTCHours();
  const dom = date.getUTCDate();
  const mon = date.getUTCMonth() + 1;
  const dow = date.getUTCDay();

  if (!minutes.has(m) || !hours.has(h) || !months.has(mon)) return false;

  // Standard Vixie cron semantics: if both DOM and DOW are restricted, either matches.
  const domWildcard = domExpr === "*";
  const dowWildcard = dowExpr === "*";
  if (!domWildcard && !dowWildcard) {
    return doms.has(dom) || dows.has(dow);
  }
  return doms.has(dom) && dows.has(dow);
}

function minuteKey(date: Date): string {
  return date.toISOString().slice(0, 16);
}

export class CronScheduler {
  private timer: NodeJS.Timeout | null = null;
  private readonly runningJobs = new Set<string>();
  private readonly lastTriggeredMinute = new Map<string, string>();
  private readonly tickIntervalMs: number;
  private readonly requestTimeoutMs: number;
  private readonly now: () => Date;

  constructor(private readonly options: CronSchedulerOptions) {
    this.tickIntervalMs = Math.max(1000, options.tickIntervalMs ?? 15_000);
    this.requestTimeoutMs = Math.max(1000, options.requestTimeoutMs ?? 30_000);
    this.now = options.now ?? (() => new Date());
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, this.tickIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  async tick(overrideDate?: Date): Promise<CronExecutionResult[]> {
    const current = overrideDate ?? this.now();
    const key = minuteKey(current);
    const jobs = this.options.eventsDb.listCronJobs();
    const due: CronJobRecord[] = [];

    for (const job of jobs) {
      if (this.runningJobs.has(job.name)) continue;
      if (this.lastTriggeredMinute.get(job.name) === key) continue;
      if (job.lastRunAt && job.lastRunAt.slice(0, 16) === key) {
        this.lastTriggeredMinute.set(job.name, key);
        continue;
      }
      if (!matchesCronSchedule(job.schedule, current)) continue;
      this.lastTriggeredMinute.set(job.name, key);
      due.push(job);
    }

    const results: CronExecutionResult[] = [];
    for (const job of due) {
      results.push(await this.executeJob(job, "scheduled"));
    }
    return results;
  }

  async runJobNow(name: string): Promise<CronExecutionResult> {
    const job = this.options.eventsDb.listCronJobs().find((j) => j.name === name);
    if (!job) {
      throw new Error(`Cron job not found: ${name}`);
    }
    if (this.runningJobs.has(job.name)) {
      throw new Error(`Cron job '${job.name}' is already running`);
    }
    return await this.executeJob(job, "manual");
  }

  private async executeJob(job: CronJobRecord, trigger: "scheduled" | "manual"): Promise<CronExecutionResult> {
    this.runningJobs.add(job.name);
    const startedAt = new Date().toISOString();
    const startedMs = Date.now();

    try {
      const socketPath = this.options.getLiveSocketPath();
      if (!socketPath) {
        throw new Error("Live worker socket is not available");
      }
      const { statusCode, body } = await this.invokeUnixRoute(socketPath, job.path);
      const durationMs = Date.now() - startedMs;
      const ok = statusCode >= 200 && statusCode < 400;
      const responsePreview = body.replace(/\s+/g, " ").trim().slice(0, 280);
      const errorMessage = ok ? undefined : `Cron route ${job.path} returned HTTP ${statusCode}`;

      this.options.eventsDb.markCronJobRun(job.name);
      const runRecord = this.options.eventsDb.addCronRun({
        jobName: job.name,
        path: job.path,
        trigger,
        statusCode,
        ok,
        durationMs,
        responsePreview,
        errorMessage: errorMessage ?? null,
        startedAt,
        finishedAt: new Date().toISOString()
      });
      this.options.onRunCompleted?.(runRecord);

      const result: CronExecutionResult = {
        jobName: job.name,
        path: job.path,
        trigger,
        ok,
        statusCode,
        durationMs,
        responsePreview,
        errorMessage
      };
      if (!ok) {
        await Promise.resolve(this.options.onJobFailed?.(result)).catch(() => undefined);
      }
      return result;
    } catch (err) {
      const durationMs = Date.now() - startedMs;
      const errorMessage = err instanceof Error ? err.message : String(err);
      const runRecord = this.options.eventsDb.addCronRun({
        jobName: job.name,
        path: job.path,
        trigger,
        statusCode: 0,
        ok: false,
        durationMs,
        responsePreview: "",
        errorMessage,
        startedAt,
        finishedAt: new Date().toISOString()
      });
      this.options.onRunCompleted?.(runRecord);
      const result: CronExecutionResult = {
        jobName: job.name,
        path: job.path,
        trigger,
        ok: false,
        statusCode: 0,
        durationMs,
        responsePreview: "",
        errorMessage
      };
      await Promise.resolve(this.options.onJobFailed?.(result)).catch(() => undefined);
      return result;
    } finally {
      this.runningJobs.delete(job.name);
    }
  }

  private invokeUnixRoute(socketPath: string, path: string): Promise<{ statusCode: number; body: string }> {
    return new Promise((resolve, reject) => {
      const payload = JSON.stringify({ triggeredBy: "aloha-cron-scheduler", timestamp: new Date().toISOString() });
      const req = http.request(
        {
          socketPath,
          path,
          method: "POST",
          agent: false,
          headers: {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(payload)),
            "x-aloha-cron-token": this.options.cronToken,
            "x-aloha-bridge-token": this.options.bridgeToken
          },
          signal: AbortSignal.timeout(this.requestTimeoutMs)
        },
        (res) => {
          const chunks: Buffer[] = [];
          let total = 0;
          res.on("data", (chunk: Buffer) => {
            if (total < 16_384) {
              chunks.push(chunk);
              total += chunk.length;
            }
          });
          res.on("error", reject);
          res.once("end", () => {
            resolve({
              statusCode: res.statusCode ?? 502,
              body: Buffer.concat(chunks).toString("utf8")
            });
          });
        }
      );
      req.on("error", reject);
      req.write(payload);
      req.end();
    });
  }
}
