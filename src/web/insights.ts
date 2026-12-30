import { confirmDialog } from "./layers.js";
import { requestJson } from "./api.js";
import type { Task } from "./editorial.js";
import { retentionOptions, shiftDay, type InsightReport } from "../shared/insights.js";
import { overview, bindGraph, esc } from "./insight-report.js";
import "./insights.css";

function preferences(r: InsightReport) {
  return `<details class="iv-settings" ${r.enabled ? "" : "open"}><summary>${r.enabled ? "Counting & privacy" : "Set up Insights"}</summary>
    <form id="iv-config">
    <label>Coverage<select name="coverage">
    <option value="whole">Whole public site</option><option value="paths" ${r.whole ? "" : "selected"}>Selected paths only</option>
    ${r.enabled ? '<option value="off">Stop and erase counts</option>' : ""}</select></label>
    <div id="iv-fields">
    <label id="iv-list">Public paths to count<textarea rows="3" name="paths" placeholder="/&#10;/courses">${r.whole ? "" : esc(r.paths.join("\n"))}</textarea></label>
    <label>Exclude pages and sections<textarea name="exclusions" rows="2" placeholder="/thanks&#10;/team/*">${esc(r.exclusions.join("\n"))}</textarea></label>
    <small>One path per line. Only public HTML is eligible. Private sections and likely IDs are skipped. Unrecognised public routes are grouped under Other public pages. Exclude sensitive pages before starting.</small>
    <div class="pair"><label>Keep daily totals<select name="retention">${retentionOptions.map((n) => '<option value="' + n + '" ' + (r.retention === n ? "selected" : "") + ">" + (n ? n + " days" : "No expiry") + "</option>").join("")}</select></label>
    <label>Goal page (optional)<input name="goal" placeholder="/thanks" value="${esc(r.goal)}"></label></div>
    <label class="inline"><input type="checkbox" name="breakdowns" ${r.breakdowns ? "checked" : ""}>Group by device and traffic source</label>
    <small>Classifies headers on this server. No raw user agents, referrers, query strings or IP addresses are stored by Insights.</small>
    <label>Funnels (optional)<textarea rows="2" name="funnels" placeholder="/ > /courses > /contact">${esc(r.funnels.map((f) => f.steps.join(" > ")).join("\n"))}</textarea></label>
    <label>Add a step<input name="next-page" list="iv-pages" placeholder="Find a page"></label>
    <datalist id="iv-pages">${r.paths.filter(p=>p.startsWith("/")).map(p=>'<option value="'+esc(p)+'"></option>').join("")}</datalist>
    <button type="button" class="btn" id="iv-append">Append to funnel</button>
    <small>Up to five sequences, one per line. A funnel remembers progress in tab session storage and sends a step number and shared funnel key to this site. No tracking cookie or visitor ID. Check your privacy notice and consent requirements first.</small>
    </div>
    <small>Removing pages, groups or funnels erases their totals. Shortening retention removes older data. Review your privacy notice after changing settings.</small>
    <button type="submit" class="btn btn-primary">${r.enabled ? "Save settings" : "Start counting"}</button></form></details>`;
}
function controls(r: InsightReport, period: string) {
  return `<form class="iv-filters" id="iv-range">
    <div class="pair"><label>Period<select name="period">${[
      ["7", "Last 7 days"],
      ["30", "Last 30 days"],
      ["90", "Last 90 days"],
      ["365", "Last year"],
      ["all", "All retained history"],
      ["custom", "Custom dates"],
    ]
      .map(([v, t]) => '<option value="' + v + '" ' + (period === v ? "selected" : "") + ">" + t + "</option>")
      .join("")}</select></label>
    <label>Page<select name="page"><option value="">All pages</option>${r.paths.map((p) => "<option " + (r.page === p ? "selected" : "") + ">" + esc(p) + "</option>").join("")}</select></label></div>
    <div id="iv-dates" ${period === "custom" ? "" : "hidden"}><div class="pair">${(["from", "to"] as const).map((k) => "<label>" + (k === "from" ? "From" : "Through") + '<input required type="date" min="' + r.earliest + '" max="' + r.today + '" name="' + k + '" value="' + r[k] + '"></label>').join("")}</div>
    <button type="submit" class="btn">Apply dates</button></div></form>`;
}
type Submit = (text: string, task: Task) => void;
export async function showInsights(el: HTMLElement, submit: Submit, current: () => boolean, readOnly=false) {
  let revision = 0;
  async function load(params = "", period = "30", focus = "", body?: unknown) {
    const example = new URLSearchParams(params).get("example")==="1";
    const n = ++revision;
    el.setAttribute("aria-busy", "true");
    const err = el.querySelector('[role="alert"]');
    if (err) err.textContent = "";
    try {
      const r = await requestJson<InsightReport>(
        "/api/insights" + params,
        body ? { method: "PUT", body: JSON.stringify(body) } : undefined,
      );
      if (n !== revision || !current()) return;
      el.innerHTML =
        '<div class="iv-heading"><h2>Insights</h2><small>' +
        (example ? "Example data only" : !r.enabled ? "Counting is off." : r.whole ? "Whole public site" : "Counting selected paths.") +
        "</small></div>" +
        '<div role="alert"></div>' +
        (example ? '<p role="status">Sample of 90 days. No real traffic is recorded here.</p><button type="button" id="iv-back" class="btn">Back to my site</button>' : "") +
        (body
          ? '<p role="status">Settings saved. Check your privacy notice. The writing agent now has the current configuration.</p>'
          : "") +
        (r.enabled
          ? controls(r, period) + overview(r,example || readOnly)
          : "<p>See which pages get attention and where readers stop. Counting starts only when you enable it.</p>") +
        (example || readOnly ? "" : preferences(r) + '<button type="button" id="iv-example" class="btn">Explore sample data</button>') +
        "<small>" +
        (r.changed ? "Last configured " + r.changed + ". " : "") +
        "Public pages only. Do Not Track and Global Privacy Control are respected. Hosting logs and backups are separate.</small>";
      const field = (k: string) => el.querySelector<HTMLInputElement>('[name="' + k + '"]')!;
      if(example) {
        el.querySelector<HTMLButtonElement>("#iv-back")!.onclick = () => void load();
      } else if (!readOnly) {
      el.querySelector<HTMLButtonElement>("#iv-example")!.onclick = () => void load("?example=1");
      const form = el.querySelector<HTMLFormElement>("#iv-config")!;
      const toggle = () => {
        el.querySelector<HTMLElement>("#iv-fields")!.hidden = field("coverage").value === "off";
        el.querySelector<HTMLElement>("#iv-list")!.hidden = field("coverage").value !== "paths";
      };
      toggle();
      field("coverage").onchange = toggle;
      el.querySelector<HTMLButtonElement>("#iv-append")!.onclick=()=>{
        const step=field("next-page"), list=field("funnels");
        if (!step.value.startsWith("/")) return step.focus();
        list.value+=(list.value.split("\n").at(-1)?.trim() ? " > " : "")+step.value.trim();
        step.value="";
        list.focus();
      };
      form.onsubmit = async (e) => {
        e.preventDefault();
        const lines = (k: string) =>
          field(k)
            .value.split("\n")
            .map((x) => x.trim())
            .filter(Boolean);
        const mode = field("coverage").value,
          enabled = mode !== "off",
          whole = mode !== "paths";
        const config = {
          enabled,
          whole,
          paths: whole ? [] : lines("paths"),
          exclusions: lines("exclusions"),
          retention: Number(field("retention").value),
          goal: enabled ? field("goal").value.trim() : "",
          breakdowns: enabled && field("breakdowns").checked,
          funnels: enabled ? lines("funnels").map((l) => l.split(">").map((s) => s.trim())) : [],
        };
        const removesData = !enabled || (r.breakdowns && !config.breakdowns) ||
          (config.retention>0 && (!r.retention || config.retention<r.retention)) ||
          r.funnels.some(f=>!config.funnels.some(steps=>steps.join(">")===f.steps.join(">"))) ||
          r.paths.some(path=>(!whole && !config.paths.includes(path)) ||
            config.exclusions.some(rule=>rule.endsWith("/*") ? path===rule.slice(0,-2) || path.startsWith(rule.slice(0,-1)):rule===path));
        if (
          r.enabled && removesData &&
          !await confirmDialog(
            enabled
              ? "Save these settings? Removed paths, groups and funnels and any expired totals will be erased."
              : "Stop counting and erase all Insights totals?",
          )
        )
          return;
        void load("", "30", "saved", config);
      };
      }
      if (r.enabled) {
        const refresh = () => {
          const period = field("period").value;
          const custom = period === "custom";
          const from = custom
            ? field("from").value
            : period === "all"
              ? r.earliest
              : [r.earliest, shiftDay(r.today, 1 - Number(period))].sort()[1];
          const qs = new URLSearchParams({
            page: field("page").value,
            from,
            to: custom ? field("to").value : r.today,
          });
          if (example) qs.set("example","1");
          void load("?" + qs, period, el.ownerDocument.activeElement === field("page") ? "page" : "period");
        };
        field("period").onchange = () => {
          const custom = field("period").value === "custom";
          el.querySelector<HTMLElement>("#iv-dates")!.hidden = !custom;
          if (!custom) refresh();
        };
        field("page").onchange = refresh;
        el.querySelector<HTMLFormElement>("#iv-range")!.onsubmit = (e) => {
          e.preventDefault();
          refresh();
        };
        bindGraph(el);
        const insightRange = { from: r.from, to: r.to, page: r.page };
        for (const [id, action] of [
          ["suggest", "suggest"],
          ["improve", "edit"],
        ] as const) {
          const button = el.querySelector<HTMLButtonElement>("#" + id);
          if (button)
            button.onclick = () =>
              submit(
                (action === "edit" ? "Prepare one improvement for review" : "Suggest improvements") +
                  " using Insights for " +
                  r.from +
                  " to " +
                  r.to +
                  ".",
                { insights: action, insightRange },
              );
        }
      }
      if (focus === "saved") el.scrollTop = 0;
      else if (focus) field(focus)?.focus();
    } catch (e) {
      if (n !== revision || !current()) return;
      if (!err) {
        el.textContent = "";
        throw e;
      }
      err.textContent = e instanceof Error ? e.message : "Could not load insights.";
      err.scrollIntoView({ block: "nearest" });
    } finally {
      if (current() && n === revision) el.removeAttribute("aria-busy");
    }
  }
  await load();
}
