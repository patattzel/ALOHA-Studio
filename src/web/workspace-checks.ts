import type { CheckStatus, Report } from "../shared/quality.js";
import { ApiError, requestJson, studioApi } from "./api.js";
import { icon } from "./icons.js";
import { renderReport } from "./quality.js";

type Escape = (value: unknown) => string;
type Action = "test" | "repair";
const titles = {
  idle: "No checks yet",
  running: "Draft in progress…",
  stale: "Draft changed since last check",
  passed: "Draft checks passed",
  failed: "Checks failed"
};

function describe(s: CheckStatus) {
  if (s.phase !== "failed" || !s.detail) return titles[s.phase];
  const width = s.detail.match(/(\d+)px/)?.[1];
  if (width && /overflow|clipped|outside viewport/i.test(s.detail)) {
    const item = /button outside viewport/i.test(s.detail) ? "A button is off screen" : "Content is cut off";
    return item + " at " + width + " px";
  }
  return s.detail.replace(/^UI checks failed\. Live version unchanged\.\s*/, "").slice(0, 120);
}

export const testsPane = `
  <section id="quality-report" aria-label="Draft tests">
    <div class="tests-head">
      <strong>Draft tests</strong>
      <button class="btn" type="button" data-check="test">Test draft</button>
      <button class="btn btn-icon" id="close-tests" type="button" aria-label="Close tests">${icon("x")}</button>
    </div>
    <div class="tests-scroll">
      <div class="tests-summary" role="status"></div>
      <div class="tests-notice"></div>
      <div class="qa"><div data-results></div></div>
    </div>
  </section>`;

export class WorkspaceChecks {
  private status: CheckStatus = { phase: "idle" };
  private timer?: ReturnType<typeof setTimeout>;
  private reading?: Promise<void>;
  private changed = false;
  private unavailable = false;
  private pending?: Action;
  private problem = "";

  constructor(private esc: Escape, private open: () => void) {}

  private get running() {
    return this.status.phase === "running";
  }

  async refresh() {
    clearTimeout(this.timer);
    if (!document.getElementById("quality-report")) return;
    if (this.reading) {
      // An event can arrive after the server sampled the current status.
      // Coalesce these events into one follow-up rather than racing reads.
      this.changed = true;
      return this.reading;
    }
    this.reading = this.readStatus();
    return this.reading;
  }

  private async readStatus() {
    try {
      while (true) {
        this.changed = false;
        let retry = false;
        try {
          const next = await requestJson<CheckStatus>("/api/quality/status", { signal: AbortSignal.timeout(15_000) });
          if (next.date !== this.status.date) this.problem = "";
          this.status = next;
          this.unavailable = false;
          retry = next.phase === "running";
        } catch (e) {
          // Keep the last known phase so a connection drop cannot enable a second repair.
          this.unavailable = true;
          retry = !(e instanceof ApiError && [401, 403, 404].includes(e.status));
        }
        if (!document.getElementById("quality-report")) return;
        if (this.changed) continue;
        this.paint();
        if (retry) this.timer = setTimeout(() => void this.refresh(), 3000);
        return;
      }
    } finally {
      this.reading = undefined;
    }
  }

  async run(action: Action) {
    if (this.pending || this.running || this.unavailable) return;
    if (action === "repair" && !this.status.repairable) return;
    this.pending = action;
    this.problem = "";
    this.open();
    this.paint();
    let error = "";
    try {
      await studioApi.testDraft(action === "repair", action === "repair" ? this.status.date : undefined);
    } catch (e) {
      error = e instanceof Error ? e.message : "Could not complete checks.";
    } finally {
      // A timed-out POST can still be running. Only repeat the status GET.
      await this.refresh();
      this.pending = undefined;
      if (error && !this.running && this.status.detail !== error.slice(0, 220)) this.problem = error;
      this.paint();
    }
  }

  paint() {
    const s = this.status;
    const busy = !!this.pending || this.running;
    const phase = busy ? "running" : s.phase;
    const headline = this.pending === "repair" ? "Checking and repairing…" : busy ? titles.running : describe(s);
    const glyph = icon(busy ? "refresh" : phase === "failed" ? "alert-triangle" : phase === "passed" ? "check" : "clock", 16);
    const mobile = document.getElementById("mob-btn-tests");
    if (mobile) {
      mobile.dataset.phase = phase;
      mobile.innerHTML = glyph + " Tests";
      mobile.setAttribute("aria-label", "Tests, " + headline);
    }
    document.querySelectorAll<HTMLButtonElement>('[data-check="test"]').forEach(b => {
      b.disabled = busy || this.unavailable;
      b.onclick = () => void this.run("test");
    });
    const panel = document.getElementById("quality-report");
    if (!panel) return;
    const bar = document.getElementById("tests-bar")!;
    const summary = panel.querySelector<HTMLElement>(".tests-summary")!;
    const repair = !busy && !this.unavailable && s.repairable
      ? `<button type="button" class="btn btn-primary" data-check="repair">${icon("sparkles", 15)} Fix with AI</button>`
      : "";
    const label = `<span class="test-outcome">${glyph}<span>${this.esc(headline)}</span></span>`;
    bar.dataset.phase = summary.dataset.phase = phase;
    bar.innerHTML = label + (s.date && !busy ? '<button type="button" class="btn" id="view-report">View report</button>' : "") + repair;
    document.getElementById("view-report")?.addEventListener("click", this.open);
    summary.innerHTML = label + repair;
    for (const root of [bar, summary]) {
      root.querySelector<HTMLButtonElement>("[data-check=repair]")?.addEventListener("click", () => void this.run("repair"));
    }
    const notice = panel.querySelector<HTMLElement>(".tests-notice")!;
    notice.textContent = this.unavailable ? "Could not load test status. Reconnect and try again." : this.problem;
    const results = panel.querySelector<HTMLElement>("[data-results]")!;
    if (!s.date || busy) {
      delete results.dataset.date;
      results.textContent = busy ? "You can keep working while Studio checks your draft." :
        "Choose Test draft to check six screen sizes with a fresh test database. Changes from the terminal are checked automatically.";
      return;
    }
    if (panel.parentElement?.dataset.mobilePane !== "tests" || results.dataset.date === s.date) return;
    // Screenshots are only fetched for an open report. Keep the current width on unrelated updates.
    results.dataset.date = s.date;
    results.textContent = "Loading report…";
    void requestJson<Report | null>("/api/quality/report").then(report => {
      if (results.dataset.date !== s.date) return;
      if (report && report.date === s.date) renderReport(results, report, this.esc);
      else void this.refresh();
    }).catch(() => {
      if (results.dataset.date !== s.date) return;
      delete results.dataset.date;
      results.textContent = "Could not load this report. Reopen Tests to try again.";
    });
  }
}
