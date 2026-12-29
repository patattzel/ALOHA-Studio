import type { EventsDb } from "../db/events-db.js";
import type { Schedule } from "../../shared/research.js";
import type { AgentOrchestrator } from "../agents/agent-orchestrator.js";
import { parseResearch } from "../agents/research.js";
import { randomUUID } from "node:crypto";

const key = "editorial_jobs_v1";
export function schedules(db: EventsDb) {
  return db.getSetting<Schedule[]>(key) ?? [];
}
export function nextRun(s: Pick<Schedule, "period" | "day" | "hour">, now: number) {
  const t = new Date(now);
  t.setUTCHours(s.hour, 0, 0, 0);
  if (s.period === "weekly") {
    t.setUTCDate(t.getUTCDate() + ((7 + s.day - t.getUTCDay()) % 7));
    if (+t <= now) t.setUTCDate(t.getUTCDate() + 7);
  } else {
    t.setUTCDate(s.day);
    if (+t <= now) t.setUTCMonth(t.getUTCMonth() + 1);
  }
  return t.toISOString();
}
export function saveSchedule(db: EventsDb, s: Schedule, now = Date.now()) {
  const all = schedules(db);
  if (
    !s ||
    !["weekly", "monthly"].includes(s.period) ||
    !Number.isInteger(s.day) ||
    !Number.isInteger(s.hour) ||
    s.hour < 0 ||
    s.hour > 23 ||
    (s.period === "weekly" ? s.day < 0 || s.day > 6 : s.day < 1 || s.day > 28) ||
    typeof s.brief !== "string" ||
    !s.brief.trim() ||
    s.brief.length > 3500 ||
    all.length >= 8
  )
    throw Error("Review the brief, day and UTC hour. Up to eight recurring tasks.");
  const item: Schedule = {
    id: randomUUID(),
    brief: s.brief,
    period: s.period,
    day: s.day,
    hour: s.hour,
    research: parseResearch(s.research),
    next: nextRun(s, now),
  };
  db.setSetting(key, [...all, item]);
  return item;
}
export function cancelSchedule(db: EventsDb, id: string) {
  db.setSetting(
    key,
    schedules(db).filter((s) => s.id !== id),
  );
}
export async function runDue(
  db: EventsDb,
  orchestrator: AgentOrchestrator,
  notify: (message: unknown) => void,
  now = Date.now(),
) {
  if (orchestrator.isBusy()) return;
  const all = schedules(db);
  const task = all.find((s) => Date.parse(s.next) <= now);
  if (!task) return;
  const requestId = "schedule:" + task.id + ":" + task.next;
  task.last = new Date(now).toISOString();
  task.next = nextRun(task, now);
  task.status = "Started";
  db.setSetting(key, all);
  let ok = false;
  try {
    const out = await orchestrator.enqueueRun({
      prompt: task.brief,
      research: task.research,
      trigger: "user-prompt",
      scheduled: true,
      requestId,
    });
    ok = out.ok;
    notify(
      db.addChatMessage({
        role: "assistant",
        content: "Scheduled research\n\n" + out.summary,
        runId: out.runId,
        commitSha: out.checkpoint?.sha,
        costUsd: out.costUsd,
      }),
    );
  } catch {
    notify(
      db.addChatMessage({
        role: "assistant",
        content: "Scheduled research could not finish. Review the task and your AI connection.",
      }),
    );
  }
  db.setSetting(
    key,
    schedules(db).map((s) => (s.id === task.id ? { ...s, status: ok ? "Completed" : "Failed" } : s)),
  );
}
