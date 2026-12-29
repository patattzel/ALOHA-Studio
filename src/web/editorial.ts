import { requestJson } from "./api.js";
import { inferResearch, type Research, type Schedule } from "../shared/research.js";
export type Task = { research?: Research; insights?: "suggest" | "edit" };
type Counts = {
  paths: string[];
  rows: { path: string; total: number | null; week: number | null; previous: number | null }[];
};
type Start = (text: string, task: Task) => string | undefined;
export function showEditorial(initial: string, start: Start, tab: "research" | "insights" = "research") {
  const d = document.createElement("dialog");
  d.className = "guest-dialog page-details editorial";
  d.setAttribute("aria-label", "Editorial tools");
  d.innerHTML =
    '<header><div><button type="button" class="btn btn-ghost">Research</button><button type="button" class="btn btn-ghost">Insights</button></div><button type="button" class="btn btn-sm">Close</button></header><section></section><div role="alert"></div>';
  const section = d.querySelector("section")!;
  const error = d.querySelector<HTMLElement>('[role="alert"]')!;
  const [research, insights, close] = d.querySelectorAll("button");
  const fail = (e: unknown) => (error.textContent = e instanceof Error ? e.message : "Request failed.");
  const submit=(text:string,task:Task)=>{
    const problem=start(text,task);
    if(problem){error.textContent=problem;return;}
    d.close();
  };
  const render = (which: typeof tab) => {
    tab = which;
    error.textContent = "";
    section.textContent = "Loading…";
    research.setAttribute("aria-pressed", String(tab === "research"));
    insights.setAttribute("aria-pressed", String(tab === "insights"));
    void (tab === "research" ? showSearch() : showCounts()).catch(fail);
  };
  close.onclick = () => d.close();
  research.onclick = () => render("research");
  insights.onclick = () => render("insights");
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
  const input = (name: string) => section.querySelector<HTMLInputElement>('[name="' + name + '"]')!;
  async function showSearch() {
    const data = await requestJson<{ engine: string; tasks: Schedule[] }>("/api/research");
    if (tab !== "research") return;
    section.innerHTML =
      '<form><label>What do you need?<textarea name="brief" rows="3" maxlength="3500" required placeholder="Research the history of the violin and write a blog post"></textarea></label>' +
      '<div class="pair"><label>Result<select name="mode"><option value="report">Research in Chat</option><option value="article">Blog draft</option><option value="audit">Review journal sources</option></select></label>' +
      '<label>Language<select name="language"><option value="de">Deutsch</option><option value="en">English</option><option value="fr">Français</option><option value="it">Italiano</option></select></label></div>' +
      '<div id="source-fields"><label>Public search terms<input name="query" maxlength="180" placeholder="A short public topic"></label><small id="provider"></small>' +
      '<label>Source links<textarea name="urls" placeholder="One public HTTPS page or PDF per line" rows="2"></textarea></label>' +
      '<label class="inline"><input type="checkbox" name="render"> Render inline scripts offline on sparse pages</label>' +
      '<label id="byline">Author (optional)<input name="author" maxlength="80" placeholder="Site name"></label></div>' +
      '<label>Repeat<select name="period"><option value="">Once</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>' +
      '<div class="pair" hidden id="repeat"><label>Day<select name="day"></select></label><label>Hour (UTC)<input name="hour" type="number" min="0" max="23" value="8"></label></div>' +
      '<small id="scope"></small><button class="btn btn-primary" type="submit">Start research</button></form><div id="tasks"></div>';
    const guessed = inferResearch(initial);
    input("brief").value = initial;
    input("query").value = guessed?.query ?? "";
    input("mode").value = guessed?.mode ?? "report";
    input("language").value = guessed?.language ?? "en";
    input("urls").value = guessed?.urls.join("\n") ?? "";
    section.querySelector("#provider")!.textContent =
      "Only the search terms go to " +
      data.engine +
      ". Leave them blank to read just your links. Excerpts and your brief go to the selected model.";
    const sync = () => {
      const repeat = input("period").value,
        audit = input("mode").value === "audit",
        article = input("mode").value === "article";
      section.querySelector<HTMLElement>("#byline")!.hidden = !article;
      section.querySelector<HTMLElement>("#source-fields")!.hidden = audit;
      section.querySelector<HTMLElement>("#repeat")!.hidden = !repeat;
      section.querySelector("#scope")!.textContent =
        (repeat ? "Starts at the next scheduled time. Each run can use model quota. " : "") +
        (audit
          ? "Check saved citations for changes and unavailable links."
          : article
            ? "Creates a checked draft for your review. Visitors keep the published version."
            : "Replies in Chat without changing the site.");
      section.querySelector("button[type=submit]")!.textContent = repeat
        ? "Schedule"
        : audit
          ? "Check sources"
          : article
            ? "Research and draft"
            : "Start research";
    };
    input("mode").onchange = sync;
    input("period").onchange = () => {
      const monthly = input("period").value === "monthly";
      input("day").replaceChildren(
        ...(monthly
          ? Array.from({ length: 28 }, (_, i) => String(i + 1))
          : ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
        ).map((v, i) => new Option(v, String(monthly ? i + 1 : i))),
      );
      input("day").value = "1";
      sync();
    };
    sync();
    const schedule = initial.match(
      /(?:jeden|every)\s+(montag|monday|dienstag|tuesday|mittwoch|wednesday|donnerstag|thursday|freitag|friday|samstag|saturday|sonntag|sunday)/i,
    );
    if (schedule || /monatlich|monthly|jeden monat/i.test(initial)) {
      input("period").value = schedule ? "weekly" : "monthly";
      input("period").dispatchEvent(new Event("change"));
      if (schedule)
        input("day").value = String(
          Math.floor(
            [
              "sonntag",
              "sunday",
              "montag",
              "monday",
              "dienstag",
              "tuesday",
              "mittwoch",
              "wednesday",
              "donnerstag",
              "thursday",
              "freitag",
              "friday",
              "samstag",
              "saturday",
            ].indexOf(schedule[1].toLowerCase()) / 2,
          ),
        );
    }
    section.querySelector("form")!.onsubmit = async (e) => {
      e.preventDefault();
      const brief = input("brief").value.trim();
      const audit = input("mode").value === "audit";
      const research = {
        query: audit ? "" : input("query").value.trim(),
        mode: input("mode").value,
        urls: audit ? [] : input("urls").value.trim().split(/\s+/).filter(Boolean),
        render: !audit && input("render").checked,
        language: input("language").value,
        author: input("author").value.trim(),
      } as Research;
      if (!brief || (!audit && !research.query && !research.urls.length))
        return fail(Error("Add a brief and public search terms or links."));
      if (!input("period").value) {
        submit(brief, { research });
        return;
      }
      const button = section.querySelector<HTMLButtonElement>("button[type=submit]")!;
      button.disabled = true;
      try {
        await requestJson("/api/research", {
          method: "POST",
          body: JSON.stringify({
            brief,
            research,
            period: input("period").value,
            day: Number(input("day").value),
            hour: Number(input("hour").value),
          }),
        });
        initial = "";
        render("research");
      } catch (e) {
        button.disabled = false;
        fail(e);
      }
    };
    for (const job of data.tasks) {
      const row = document.createElement("p"),
        button = document.createElement("button");
      button.className = "btn btn-sm";
      button.textContent = "Stop schedule";
      row.textContent =
        job.brief.slice(0, 90) +
        " (" +
        job.period +
        ") " +
        (job.status ?? "") +
        ". Next run " +
        new Date(job.next).toLocaleString() +
        " ";
      button.onclick = () =>
        void requestJson("/api/research/" + job.id, { method: "DELETE" })
          .then(() => row.remove())
          .catch(fail);
      row.append(button);
      section.querySelector("#tasks")!.append(row);
    }
  }
  async function showCounts() {
    const stats = await requestJson<Counts>("/api/insights");
    if (tab !== "insights") return;
    section.innerHTML =
      '<h2>Page views</h2><p id="count-state"></p><small>Only successful public page requests count. No visitor IDs, cookies, referrers or query strings are stored by Insights. Privacy opt-outs are respected. Counts expire after 30 days.</small>' +
      "<table><thead><tr><th>Path</th><th>30 days</th><th>7 days</th><th>Prior 7</th></tr></thead><tbody></tbody></table>" +
      '<div id="analysis"><small>Fewer than five views are hidden. Only visible totals and eligible paths go to the selected model when you ask. Page views cannot measure unique visitors.</small><div class="pair"><button class="btn" id="suggest">Suggest changes</button><button class="btn" id="improve">Improve draft</button></div></div>' +
      '<form><label>Public paths to count<textarea rows="3" name="paths" placeholder="/&#10;/contact"></textarea></label><small>One exact public path per line. Avoid personal or sensitive pages. Removing a path erases its counts.</small><button type="submit" class="btn btn-primary"></button></form>';
    section.querySelector("#count-state")!.textContent = stats.paths.length
      ? "Counting selected paths."
      : "Off. Add public paths to start counting.";
    input("paths").value = stats.paths.join("\n");
    section.querySelector("button[type=submit]")!.textContent = stats.paths.length
      ? "Save paths"
      : "Start counting";
    for (const row of stats.rows) {
      const tr = document.createElement("tr");
      for (const val of [row.path, row.total, row.week, row.previous]) {
        const cell = document.createElement("td");
        cell.textContent = String(val ?? "—");
        tr.append(cell);
      }
      section.querySelector("tbody")!.append(tr);
    }
    section.querySelector("table")!.hidden = !stats.rows.length;
    section.querySelector<HTMLElement>("#analysis")!.hidden = !stats.rows.some((r) => r.total !== null);
    section.querySelector<HTMLButtonElement>("#suggest")!.onclick = () => {
      submit("Suggest improvements from the available page counts.", { insights: "suggest" });
    };
    section.querySelector<HTMLButtonElement>("#improve")!.onclick = () => {
      submit("Prepare one improvement for review based on the page counts.", { insights: "edit" });
    };
    section.querySelector("form")!.onsubmit = async (e) => {
      e.preventDefault();
      const paths = input("paths")
        .value.split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      if (!paths.length && !stats.paths.length) return fail(Error("Enter at least one path."));
      if (stats.paths.some((p) => !paths.includes(p)) && !confirm("Erase counts for removed paths?")) return;
      try {
        await requestJson("/api/insights", { method: "PUT", body: JSON.stringify({ paths }) });
        render("insights");
      } catch (e) {
        fail(e);
      }
    };
  }
  render(tab);
}
