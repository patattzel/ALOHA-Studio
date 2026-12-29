import type { EventsDb } from "./db/events-db.js";
import type { IncomingHttpHeaders } from "node:http";
type Stats = { paths: string[]; counts: Record<string, Record<string, number>> };
const key = "page_counts_v1",
  day = 86400000;
const date = (now: number) => new Date(now).toISOString().slice(0, 10);
function load(db: EventsDb, now: number) {
  const stats = db.getSetting<Stats>(key) ?? { paths: [], counts: {} };
  let dirty = false;
  for (const d of Object.keys(stats.counts))
    if (d < date(now - 29 * day)) {
      delete stats.counts[d];
      dirty = true;
    }
  if (dirty) db.setSetting(key, stats);
  return stats;
}
export function configureInsights(db: EventsDb, paths: unknown) {
  if (
    !Array.isArray(paths) ||
    paths.length > 32 ||
    paths.some(
      (p) =>
        typeof p !== "string" ||
        p.length > 120 ||
        !/^\/(?:[a-z][a-z0-9_-]*\/)*(?:[a-z][a-z0-9_-]*(?:\.html)?)?$/.test(p) ||
        /\/(admin|api|user|account|auth|password|invite|reset|login|logout|uploads|private|token)(?:\/|\.|$)/i.test(
          p,
        ),
    )
  )
    throw Error("Choose up to 32 fixed public paths, without IDs, parameters or private sections.");
  const data = load(db, Date.now());
  const counts: Stats["counts"] = {};
  if (paths.length)
    for (const [d, values] of Object.entries(data.counts))
      counts[d] = Object.fromEntries(Object.entries(values).filter(([path]) => paths.includes(path)));
  db.setSetting(key, { paths: [...new Set(paths)], counts });
}
export function countPage(
  db: EventsDb,
  method: string,
  target: string,
  headers: IncomingHttpHeaders,
  now = Date.now(),
) {
  if (
    method !== "GET" ||
    headers["dnt"] === "1" ||
    headers["sec-gpc"] === "1" ||
    headers.authorization ||
    headers["hx-request"] ||
    headers["purpose"] ||
    headers["sec-purpose"] ||
    (headers["sec-fetch-dest"] && headers["sec-fetch-dest"] !== "document") ||
    /bot\b|spider|crawler|headless|preview|monitor|curl\//i.test(String(headers["user-agent"] ?? ""))
  )
    return;
  const path = target.split("?")[0];
  const stats = load(db, now);
  if (!stats.paths.includes(path)) return;
  const row = (stats.counts[date(now)] ??= {});
  row[path] = (row[path] ?? 0) + 1;
  db.setSetting(key, stats);
}
export function insights(db: EventsDb, now = Date.now()) {
  const { paths, counts } = load(db, now);
  const disclose = (n: number) => (n >= 5 ? n : null);
  const rows = paths.map((path) => {
    let total = 0,
      week = 0,
      previous = 0;
    for (const [d, values] of Object.entries(counts)) {
      const n = values[path] ?? 0;
      total += n;
      if (d >= date(now - 6 * day)) week += n;
      else if (d >= date(now - 13 * day)) previous += n;
    }
    return { path, total: disclose(total), week: disclose(week), previous: disclose(previous) };
  });
  return { paths, rows };
}
export function insightBrief(db: EventsDb, edit: boolean) {
  const rows = insights(db).rows.filter((r) => r.total !== null);
  if (!rows.length) throw Error("No eligible page has five views yet.");
  return (
    "Use these aggregate page views only. Fields are 30 days, last 7 days including today UTC and the preceding 7. Null means fewer than five. Never infer visitors, conversions, causes, sensitive traits or journeys. " +
    (edit
      ? "Make one reversible accessibility or navigation improvement in the draft. Preserve the design, text and tracking settings. Do not add tracking. Explain what to compare later."
      : "Suggest up to three specific editorial or usability improvements as hypotheses. Mention limitations and how to test them. No tools or file changes.") +
    "\n" +
    JSON.stringify(rows)
  );
}
