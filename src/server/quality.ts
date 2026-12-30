import { brief } from "./agents/history.js";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type AgentNote, topics, maxRepairAttempts, type Evidence, type Notes, type Preferences, type Report } from "../shared/quality.js";
import type { EventsDb } from "./db/events-db.js";
import { CheckFailure } from "./runtime/kernbox.js";

// Keep the confirmation above the noisy, truncated browser diagnostics.
export function browserSummary(lines: string[], routeCount: number) {
  const proof = "PASS Migration comparison on " + routeCount + " routes";
  if (routeCount && !lines.includes(proof)) {
    throw new CheckFailure("Migration comparison did not run. No route confirmation from the browser.");
  }
  return ((routeCount ? proof + "\n" : "") + lines.filter(line => line !== proof).join("\n")).slice(0, 3000);
}

function blank(): Notes {
  return { PROJECT: "", DESIGN: "", ARCHITECTURE: "", DECISIONS: "", TESTS: "", ROADMAP: "" };
}
function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}
function textFile(dir: string, name: string) {
  const path = join(dir, name);
  if (!existsSync(path)) return "";
  const st = statSync(path);
  return st.isFile() && st.size <= 512 * 1024 ? readFileSync(path, "utf8") : "";
}
export function planFor(root: string) {
  const file = textFile(root, "ui-checks.json");
  const flows: string[] = [];
  const plan = ["Load the home page at six widths and check layout, scripts, labels and load time."];
  if (file) {
    const definitions = JSON.parse(file);
    if (!Array.isArray(definitions) || !definitions.length || definitions.length > 10)
      throw new CheckFailure("Expected 1–10 UI checks");
    for (const p of definitions) {
      if (typeof p?.path !== "string") throw new CheckFailure("Invalid journey path");
      flows.push(digest(JSON.stringify(p)));
      plan.push(
        p.path.slice(0, 120) + ", " + (p.steps?.length || 0) + " steps" + (p.click ? " and click" : "")
      );
    }
  } else {
    plan.push("Try synthetic form values, open navigation and follow up to three local links.");
  }
  return { plan, flows };
}

export function difference(previous: string, current: string) {
  const a = Buffer.from(previous, "base64"),
    b = Buffer.from(current, "base64");
  if (a.length !== 32 * 32 * 3 || b.length !== a.length) throw Error("Incomplete visual comparison");
  let count = 0;
  for (let i = 0; i < a.length; i += 3) {
    if (Math.max(...[0, 1, 2].map((c) => Math.abs(a[i + c] - b[i + c]))) > 24) count++;
  }
  return Math.round((count * 1000) / 1024) / 10;
}

type Baseline = Pick<Report, "pages" | "flows" | "images" | "tree"> & { sha: string };
export class Quality {
  constructor(private db: EventsDb) {}
  preferences(): Preferences {
    return (
      this.db.getSetting<Preferences>("quality.policy") ?? {
        revision: 0,
        notes: blank(),
        repairLimit: 2,
        dailyCalls: 0,
        protectFlows: true
      }
    );
  }
  save(input: Preferences) {
    const current = this.preferences();
    if (input?.revision !== current.revision) throw Error("Project settings changed. Reload before saving.");
    if (
      !Number.isInteger(input.repairLimit) ||
      input.repairLimit < 0 ||
      input.repairLimit > maxRepairAttempts ||
      !Number.isInteger(input.dailyCalls) ||
      input.dailyCalls < 0 ||
      input.dailyCalls > 1000 ||
      typeof input.protectFlows !== "boolean"
    )
      throw Error("Invalid quality settings");
    const notes = blank();
    for (const key of topics) {
      const value = input.notes?.[key];
      if (typeof value !== "string" || value.length > 2000) throw Error("Use up to 2,000 characters per note");
      notes[key] = value.trim();
    }
    this.db.setSetting("quality.policy", {
      revision: current.revision + 1,
      notes,
      repairLimit: input.repairLimit,
      dailyCalls: input.dailyCalls,
      protectFlows: input.protectFlows
    });
  }
  private usage() {
    const day = new Date().toISOString().slice(0, 10);
    const last = this.db.getSetting<{ day: string; count: number }>("quality.calls");
    return { day, count: last?.day === day ? last.count : 0 };
  }
  reserveCall() {
    const u = this.usage();
    const limit = this.preferences().dailyCalls;
    if (limit && u.count >= limit) throw Error("Studio AI run limit reached for today (UTC).");
    this.db.setSetting("quality.calls", { day: u.day, count: u.count + 1 });
  }
  notebook() {
    return this.db.getSetting<AgentNote[]>("quality.notebook") ?? [];
  }
  editNote(key: string, text: string | null, revision?: string) {
    if (!/^[a-z][a-z0-9_-]{0,39}$/.test(key)) throw Error("Use a short lowercase note key");
    const notes = this.notebook();
    const prior = notes.find(n => n.key === key);
    if (prior?.revision !== revision || (!prior && text === null)) throw Error("Note changed. Read project memory again.");
    const next = notes.filter(n => n.key !== key);
    if (text !== null) {
      if (next.length >= 20) throw Error("Update or retire a note before adding another.");
      if (!text.trim() || text.length > 480 || brief(text,480).includes("[redacted]") || brief(text,480).includes("[email]"))
        throw Error("Keep notes under 480 characters without credentials or personal data");
      next.unshift({key, text:brief(text,480), updated:new Date().toISOString(), revision:randomUUID(),
        version:this.state().facts.PROJECT.match(/[·,] ([0-9a-f]{7})$/)?.[1] ?? null});
    }
    this.db.setSetting("quality.notebook",next);
    return next;
  }
  state() {
    return {
      notebook: this.notebook(),
      preferences: this.preferences(),
      facts: this.db.getSetting<Notes>("quality.facts") ?? blank(),
      mcp: Boolean(this.db.getSetting("quality.bearer")),
      calls: this.usage().count
    };
  }
  memory() {
    const { preferences, facts } = this.state();
    return topics
      .map((k) => "# " + k + ".md\nOwner: " + preferences.notes[k] + "\nObserved: " + facts[k])
      .join("\n\n");
  }
  remember(root: string, sha: string, subject: string) {
    const facts = this.state().facts;
    const app = textFile(root, "app.lua");
    const paths = [...app.matchAll(/:(get|post|put|delete|patch)\s*\(\s*["'](\/[^"'\n]{0,80})["']/gi)]
      .slice(0, 18)
      .map((m) => m[1].toUpperCase() + " " + m[2]);
    facts.PROJECT = (this.db.getSiteConfig()?.siteName ?? "App") + ", " + sha.slice(0, 7);
    facts.ARCHITECTURE = "Lapis / OpenResty, " + paths.join(", ");
    const colors = [...new Set(textFile(root, "static/css/app.css").match(/#[a-f0-9]{6}\b/gi))].slice(0, 8);
    facts.DESIGN = colors.length
      ? "App palette " + colors.join(", ")
      : "Preserve the existing styles unless asked to change them.";
    facts.TESTS = planFor(root).plan.join(" ").slice(0, 900);
    if (subject)
      facts.DECISIONS = (sha.slice(0, 7) + " " + subject.slice(0, 100) + "\n" + facts.DECISIONS)
        .trim()
        .split("\n")
        .slice(0, 5)
        .join("\n");
    facts.ROADMAP = "";
    // A model may propose observations in a checked version. Keep every owner
    // field separate, even when a suggested note has the same heading.
    try {
      const suggestions = JSON.parse(textFile(root, "project-notes.json") || "{}");
      for (const key of topics) {
        if (typeof suggestions?.[key] === "string") {
          const hint = suggestions[key].trim().slice(0, 500);
          if (hint && !facts[key].includes(hint)) facts[key] = (facts[key] + "\n" + hint).trim().slice(-1400);
        }
      }
    } catch {
      /* Optional observations cannot block a release. */
    }
    this.db.setSetting("quality.facts", facts);
  }
  rotate(enable: boolean) {
    const token = enable ? randomBytes(32).toString("base64url") : null;
    this.db.setSetting("quality.bearer", token && digest(token));
    return token;
  }
  authorized(header?: string) {
    const stored = this.db.getSetting<string>("quality.bearer");
    return Boolean(
      typeof stored === "string" && /^[0-9a-f]{64}$/.test(stored) &&
        header?.startsWith("Bearer ") &&
        timingSafeEqual(Buffer.from(stored), Buffer.from(digest(header.slice(7))))
    );
  }
  latest() {
    return this.db.getSetting<Report>("quality.report");
  }
  baseline() {
    return this.db.getSetting<Baseline>("quality.baseline");
  }
  promote(report: Report, sha: string) {
    const { pages, flows, images, tree } = report;
    this.db.setSetting("quality.baseline", { pages, flows, images, tree, sha });
  }
  begin(tree: string): Report {
    return {
      tree,
      date: new Date().toISOString(),
      passed: false,
      summary: "",
      plan: [],
      flows: [],
      warnings: [],
      visual: [],
      before: [],
      comparedTo: "",
      images: [],
      pages: []
    };
  }
  compare(report: Report, evidence: Evidence, enforce = true) {
    const { pages, images } = evidence;
    Object.assign(report, { pages, images });
    report.warnings = [...new Set(pages.flatMap((p) => p.warnings.map((w) => p.path + ", " + w)))].slice(
      0,
      20
    );
    const old = this.baseline();
    if (!old || old.sha !== this.db.getSiteConfig()?.publishedCommitSha) return;
    report.before = old.images;
    report.comparedTo = old.sha;
    for (const img of images) {
      const prev = old.images.find((i) => i.width === img.width);
      if (!prev) continue;
      const changed = difference(prev.pixels, img.pixels);
      report.visual.push({ width: img.width, changed });
      if (changed >= 20)
        report.warnings.push("Large visual change at " + img.width + "px (" + changed + "% of tiles)");
    }
    const regressions = new Set<string>();
    for (const p of old.pages) {
      const now = pages.find((n) => n.width === p.width && n.path === p.path);
      if (!now) regressions.add("Missing journey " + p.path);
      else if (now.controls < p.controls)
        regressions.add("Fewer controls on " + p.path + " at " + p.width + "px");
    }
    if (
      old.flows.some(
        (id) => report.flows.filter((x) => x === id).length < old.flows.filter((x) => x === id).length
      )
    )
      regressions.add("A published UI test was removed or changed");
    report.warnings.unshift(...regressions);
    // Heuristic counts on the starter can change during an intentional first import.
    // Explicitly authored journeys are protected by default. Saving a policy also
    // allows operators to make the heuristics blocking, or opt out of either.
    const policy = this.preferences();
    if (enforce && regressions.size && policy.protectFlows && (policy.revision > 0 || old.flows.length > 0))
      throw new CheckFailure("Protected workflows changed. " + [...regressions].join(". ").slice(0, 500));
  }
  finish(report: Report, passed: boolean, summary: string, repairable = false) {
    this.db.setSetting("quality.report", { ...report, passed, repairable, summary: summary.slice(0, 8000) });
  }
}
