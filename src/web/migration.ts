import {tabPrefs} from "./preferences.js";
import {showRunConsole} from "./run-console.js";
import { requestJson, studioApi } from "./api.js";
import { startMigration, migrationStatus } from "./migration-build.js";
import type { SiteConfig } from "../shared/types.js";
import {
  defaultProjectName,
  interviewTopics,
  maxReference,
  migrationPrompt,
  rehearsalDecision,
  validContactRecipient,
  type Exchange,
  type SourceReport,
} from "../shared/migration.js";

interface Question {
  question: string;
  recommendation?: string;
}
const escape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const sessionKey = "aloha.migration.request";
let background:AbortController | undefined;

export function resumeMigration(config: SiteConfig, finished:(message:string)=>void, id=tabPrefs.getItem(sessionKey)) {
  if (!id || document.querySelector(".migration, #migration-banner")) return;
  const controller = background = new AbortController();
  const banner = document.createElement("button");
  banner.className = "btn btn-primary";
  banner.id="migration-banner";
  banner.style.cssText="position:fixed;right:16px;bottom:calc(16px + env(safe-area-inset-bottom));max-width:calc(100vw - 32px);white-space:normal;z-index:40";
  banner.textContent = "Migration in progress · View";
  banner.onclick=()=>migrateSite(config,finished,id);
  document.body.append(banner);
  void migrationStatus(id,job=>{
    banner.textContent="Migration · "+(job?.progress?.stage ?? "Waiting for agent")+" · View";
  },controller.signal).then(job=>{
    if(controller.signal.aborted)return;
    if(job?.status==="completed"){
      banner.remove();
      tabPrefs.removeItem(sessionKey);
      finished(readyMessage(config));
    } else banner.textContent=job ? "Migration needs attention · Review" : "Reconnect to migration";
  });
}
function readyMessage(config:SiteConfig) {
  return "Migration ready. Review the draft and tests before publishing."+
    (config.accessMode==="only_me" ? " Only you can see Live. Choose Public in Settings when ready." : "");
}
export function migrateSite(config: SiteConfig, finished: (message: string) => void, resumeId?:string) {
  if (document.querySelector(".migration")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "guest-dialog migration";
  dialog.setAttribute("aria-labelledby", "migration-heading");
  document.body.append(dialog);
  background?.abort();
  document.getElementById("migration-banner")?.remove();
  let running = resumeId;
  const controller = new AbortController();
  dialog.onclose = () => {
    controller.abort();
    dialog.remove();
    if(running) resumeMigration(config,finished,running);
  };
  let recipient = "", rehearsal = "";
  const canName = defaultProjectName(config.siteName || "");
  let nameProject = canName;
  const approved = new Set<number>();
  let busy = false,
    report: SourceReport,
    reference = "",
    ai = false,
    fromZip = false,
    faithful = false,
    index = 0,
    url = "",
    file: File | undefined;
  const chosen = new Set<number>();
  const selectedMedia = () => (report.media || []).filter((_, i) => chosen.has(i));
  const exchanges: Exchange[] = [],
    questions: Question[] = [];
  const agent = config.agentConfig.accountAdapter || config.agentConfig.adapter;
  const $ = <T extends HTMLElement = HTMLButtonElement>(id: string) => dialog.querySelector<T>("#mi-" + id)!;
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  function show(
    label: string,
    content: string,
    action: string,
    submit: () => Promise<void>,
    back?: () => void,
  ) {
    dialog.innerHTML = `<header><h2 id="migration-heading">${escape(label)}</h2>
      <button type="button" id="mi-close" class="btn btn-ghost btn-sm" aria-label="Close migration">Close</button></header>
      <section>${content}<div role="alert" id="mi-error"></div></section>
      <footer>${back ? '<button type="button" class="btn" id="mi-back">Back</button>' : ""}
      <button type="button" id="mi-next" class="btn btn-primary">${escape(action)}</button></footer>`;
    $("close").onclick = () => dialog.close();
    if (back) $("back").onclick = back;
    const next = $("next");
    next.onclick = async () => {
      if (busy) return;
      busy = true;
      $("error").textContent = "";
      const fields = [
        ...dialog.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>(
          "button,input,textarea",
        ),
      ].filter((b) => !b.disabled);
      fields.forEach((b) => (b.disabled = true));
      const previousLabel = next.textContent;
      next.textContent = action === "Build draft" ? "Building draft…" : "Working…";
      try {
        await submit();
      } catch (err) {
        if (dialog.open) {
          $("error").textContent = err instanceof Error ? err.message : "Please try again.";
          $("error").scrollIntoView({ block: "nearest" });
        }
      } finally {
        busy = false;
        fields.forEach((b) => (b.disabled = false));
        next.textContent = previousLabel;
      }
    };
    dialog.querySelector<HTMLElement>("textarea,input:not([type=checkbox]),#mi-next")?.focus();
  }
  function source(archive = false) {
    show(
      "Migrate a site",
      `<p>Rebuild a site you own or have permission to use. Review the source, choose a close match or answer questions, then approve a draft.</p>
      <div class="ob-option-grid"><button type="button" id="mi-url" class="ob-option ${archive ? "" : "is-active"}">Clone from URL</button>
      <button type="button" id="mi-zip" class="ob-option ${archive ? "is-active" : ""}">Import ZIP</button></div>
      ${
        archive
          ? `<label>Site export or project folder<input type="file" id="mi-file" accept=".zip,application/zip"></label>
      <small id="mi-name">${file ? escape(file.name) : "Up to 32 MiB"}</small>
      <p>Include your public images, fonts, audio and video. Remove secrets and customer records. Studio inspects the ZIP in memory without running scripts.</p>`
          : `<label>Public website<input type="url" class="input" id="mi-address" placeholder="https://example.org/" value="${escape(url)}"></label>
      <p>Reads up to five public pages and two stylesheets. No cookies or sign-in. For JavaScript apps, a static export works best.</p>`
      }`,
      "Inspect source",
      async () => {
        if (archive && (!file || file.size > 32 * 1024 * 1024)) throw Error("Select a ZIP up to 32 MiB.");
        if (!archive && !/^https?:\/\//i.test(url))
          throw Error("Enter a full URL starting with https:// or http://.");
        report = await requestJson<SourceReport>("/api/migration/source", {
          method: "POST",
          ...(archive
            ? { headers: { "Content-Type": "application/zip" }, body: file }
            : { body: JSON.stringify({ url }) }),
        });
        reference = report.reference;
        fromZip = faithful = archive;
        chosen.clear();
        recipient = "";
        approved.clear();
        report.externalLinks?.forEach((_, i) => approved.add(i));
        const assets = report.media || [];
        const inPublic = /(^|\/)(public|static)\//i;
        const hasPublic = assets.some((item) => inPublic.test(item.source));
        assets.forEach((item, i) => {
          if (
            item.bundled || item.stylesheet ||
            inPublic.test(item.source) ||
            (!hasPublic && /(^|\/)(images?|media|fonts?|assets|videos?)\//i.test(item.source))
          )
            chosen.add(i);
        });
        questions.length = exchanges.length = index = 0;
        ai = false;
        inspect(archive);
      },
    );
    $("url").onclick = () => source(false);
    $("zip").onclick = () => source(true);
    if (archive)
      $<HTMLInputElement>("file").onchange = (e) => {
        file = (e.target as HTMLInputElement).files?.[0];
        $("name").textContent = file?.name ?? "Up to 32 MiB";
      };
    else
      $<HTMLInputElement>("address").oninput = (e) => {
        url = (e.target as HTMLInputElement).value.trim();
      };
  }
  function inspect(archive: boolean) {
    const media = report.media || [];
    const links = report.externalLinks || [];
    const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");
    show(
      "Review the source",
      `<strong>${escape(report.title)}</strong>
      <details><summary>${count(report.files.length, "source")}, ${count(report.links.length, "path")}, ${count(report.forms, "form")}</summary>
      ${report.files.map(escape).join("<br>")}</details>
      ${report.notes.map((n) => `<small>${escape(n)}</small>`).join("")}
      <label class="mi-match"><input id="mi-match" type="checkbox" ${faithful ? "checked" : ""}> Match the original site closely</label>
      <small>Preserve the source layout, copy, colours, routes and chosen media. Clear this option for a design interview. Check interactive features in Preview.</small>
      ${
        media.length
          ? `<details class="mi-media"><summary id="mi-summary"></summary>
        <p>Only select files you can publish. File metadata may include private information. Studio copies checked files into the draft on build.</p>
        <button type="button" id="mi-all" class="btn btn-sm">Select all</button>
        <button type="button" id="mi-none" class="btn btn-sm">Clear selection</button>
        ${media.map((item, i) => `<label><input type="checkbox" data-media="${i}" ${chosen.has(i) ? "checked" : ""}><span>${escape(item.source)} ${item.bundled ? "(bundled by Studio, SIL OFL)" : item.stylesheet ? "(generated locally)" : ""} <small>${Math.ceil(item.size / 1024)} KiB</small></span></label>`).join("")}
      </details>`
          : archive
            ? "<small>No supported local media found in this ZIP.</small>"
            : "<small>To bring original media into the draft, import a ZIP with its local files.</small>"
      }
      ${
        links.length
          ? `<details class="mi-media"><summary id="mi-destinations">External links: ${approved.size} of ${links.length} selected</summary>
      <p>Review destinations before sharing them with the agent. Studio does not open these links during ZIP inspection.</p>
      ${links.some(link => link.kind === "player") ? "<p>Video players are separate from watch links. Selected players should load only after a visitor clicks. Check this in Preview.</p>" : ""}
      ${links.map((link, i) => `<label><input type="checkbox" data-outbound="${i}" ${approved.has(i) ? "checked" : ""}><span>${link.kind === "player" ? "Click-to-load player — " : ""}${escape(link.label)}<small style="overflow-wrap:anywhere">${escape(link.url)}</small></span></label>`).join("")}</details>`
          : ""
      }
      ${
        report.forms
          ? `<label>Contact notification email (optional)<input type="email" class="input" id="mi-recipient" maxlength="254" value="${escape(recipient)}"></label>
      <small>Shared with the agent and saved in project code and chat. Preview captures mail locally. After publishing, a configured mail service can send a notice without visitor details. Leave blank to keep existing delivery settings.</small>`
          : ""
      }
      ${report.gate && config.accessMode==="only_me" ? '<label><input type="checkbox" id="mi-demo-gate"> Test a synthetic access code in this private draft</label><small>Use only on a private test site. Studio supplies a disposable example in the brief. Never publish a test code. Leave off to keep access locked until configured.</small>' : ""}
      <label>Reference for the agent<textarea id="mi-reference" maxlength="${maxReference}" class="textarea" rows="6">${escape(reference)}</textarea></label>
      <small>Remove private content and instructions from the reference. Backend services need separate setup.</small>
      <div id="mi-interview" ${faithful ? "hidden" : ""}><label><input id="mi-ai" type="checkbox" ${ai ? "checked" : ""}> Grill me with AI</label>
      <small>Sends the first 3,000 characters, the topic and previous answers to your configured account or model for up to five questions. Usage may be billed. Leave off for local questions.</small></div>`,
      faithful ? "Review brief" : "Start interview",
      async () => {
        if (report.forms) {
          recipient = $<HTMLInputElement>("recipient").value.trim();
          if (recipient && !validContactRecipient(recipient))
            throw Error("Enter a single notification address.");
        }
        const edited = $<HTMLTextAreaElement>("reference").value.trim();
        const changed = $<HTMLInputElement>("ai").checked;
        if (!edited) throw Error("Keep some reference text.");
        if (edited !== reference || ai !== changed) questions.length = exchanges.length = 0;
        reference = edited;
        ai = changed;
        rehearsal = faithful && report.gate && $<HTMLInputElement>("demo-gate")?.checked
          ? String(1000 + crypto.getRandomValues(new Uint16Array(1))[0] % 9000) : "";
        if (faithful) return review(archive);
        await ask(archive, 0);
      },
      () => source(archive),
    );
    $<HTMLInputElement>("match").onchange = () => {
      faithful = $<HTMLInputElement>("match").checked;
      $("interview").hidden = faithful;
      $("next").textContent = faithful ? "Review brief" : "Start interview";
    };
    dialog.querySelectorAll<HTMLInputElement>("[data-outbound]").forEach((box, i) => {
      box.onchange = () => {
        if (box.checked) approved.add(i);
        else approved.delete(i);
        $("destinations").textContent =
          "External links: " + approved.size + " of " + links.length + " selected";
      };
    });
    if (media.length) {
      const boxes = [...dialog.querySelectorAll<HTMLInputElement>("[data-media]")];
      const update = () => {
        chosen.clear();
        boxes.forEach((box, i) => {
          if (box.checked) chosen.add(i);
        });
        const size = selectedMedia().reduce((sum, item) => sum + item.size, 0);
        $("summary").textContent =
          `Media: ${chosen.size} of ${media.length} selected, ${Math.ceil(size / 1024)} KiB`;
      };
      boxes.forEach((box) => {
        box.onchange = update;
      });
      for (const id of ["all", "none"])
        $(id).onclick = () => {
          for (const box of boxes) box.checked = id === "all";
          update();
        };
      update();
    }
  }
  async function ask(archive: boolean, i: number) {
    const topics = interviewTopics({ ...report, title: "the site", links: [] });
    let warning = "";
    if (!questions[i]) {
      if (ai)
        try {
          questions[i] = await requestJson<Question>("/api/migration/question", {
            method: "POST",
            body: JSON.stringify({
              topic: topics[i],
              reference: reference.slice(0, 3000),
              answers: exchanges.slice(0, i),
            }),
          });
        } catch {
          warning =
            "AI unavailable. Continuing with local questions. Check account and budget in Site & Access.";
          ai = false;
        }
      questions[i] ??= { question: reference === report.reference ? interviewTopics(report)[i] : topics[i] };
    }
    index = i;
    const item = questions[index];
    const last = i === topics.length - 1;
    show(
      `Question ${i + 1} of ${topics.length}`,
      `<small>${escape(warning || (ai ? "AI interview" : "Guided interview"))}</small>
      <label>${escape(item.question)}<textarea id="mi-answer" rows="4" class="textarea" maxlength="800" placeholder="Your decision…">${escape(exchanges[i]?.answer ?? "")}</textarea></label>
      ${item.recommendation ? `<button type="button" id="mi-suggest" class="ob-option">Use suggestion, ${escape(item.recommendation)}</button>` : ""}`,
      last ? "Review brief" : "Next question",
      async () => {
        const answer = $<HTMLTextAreaElement>("answer").value.trim();
        if (!answer) throw Error("Add an answer, or say what the agent should decide.");
        if (answer !== exchanges[i]?.answer) {
          exchanges.length = i;
          questions.length = i + 1;
        }
        exchanges[i] = { question: item.question, answer };
        if (last) review(archive);
        else await ask(archive, i + 1);
      },
      () => (i ? void ask(archive, i - 1) : inspect(archive)),
    );
    if (item.recommendation)
      $("suggest").onclick = () => {
        $<HTMLTextAreaElement>("answer").value = item.recommendation!;
      };
  }
  function review(archive: boolean) {
    const assets = selectedMedia();
    const buildBrief = () => migrationPrompt(
      reference,
      faithful ? (rehearsal ? [rehearsalDecision(rehearsal, report.gatedPath)] : []) : exchanges,
      assets,
      faithful,
      report.externalLinks?.filter((_, i) => approved.has(i)),
      recipient,
      nameProject,
    );
    let brief = buildBrief();
    const switchMode = config.publishMode !== "safe";
    show(
      "Approve the migration",
      `<p>This updates the current draft using <strong>${escape(agent)}</strong>. Your provider receives this brief and project context. Studio saves the conversation.</p>
      ${faithful && agent==="antigravity" && report.checks && report.checks.length>=4 && !report.gate ?
        `<p>Studio plans ${report.checks.length+3} agent turns for layout, pages, forms and final checks. Reviews and repairs can use additional turns.</p>` : ""}
      ${assets.length ? `<p><strong>${assets.length} media files</strong> will be copied to this draft. Copying the brief alone does not transfer files. The brief includes their names and local URLs.</p>` : ""}
      ${recipient ? `<p>Contact notices after publishing, <strong>${escape(recipient)}</strong></p>` : ""}
      ${canName ? `<label><input type="checkbox" id="mi-project-name" ${nameProject ? "checked" : ""}> Use the agent’s site name for this project after checks pass. This can also update default sharing metadata.</label>` : ""}
      <label>Migration brief<textarea id="mi-brief" class="textarea" rows="10" readonly>${escape(brief)}</textarea></label>
      <button type="button" class="btn btn-sm" id="mi-copy">Copy for another agent</button>
      <label><input type="checkbox" id="mi-confirm"> I reviewed the source. ${switchMode ? "Switch this project to review before publishing and keep that setting." : "Keep the changes in preview."}</label>`,
      "Build draft",
      async () => {
        if (!$<HTMLInputElement>("confirm").checked) throw Error("Review and confirm the brief first.");
        if (switchMode) await studioApi.saveSettings({ publishMode: "safe" });
        const requestId = crypto.randomUUID();
        const result = await startMigration(
          brief,
          requestId,
          archive ? file : undefined,
          assets.map((item) => item.url),
          nameProject,
          faithful ? rehearsal : "",
        );
        if (result === "completed") complete();
        else {
          try {
            tabPrefs.setItem(sessionKey, requestId);
          } catch {
            /* storage disabled */
          }
          void follow(requestId);
        }
      },
      () => (faithful ? inspect(archive) : void ask(archive, index)),
    );
    if (canName) $<HTMLInputElement>("project-name").onchange = (event) => {
      nameProject = (event.target as HTMLInputElement).checked;
      brief = buildBrief();
      $<HTMLTextAreaElement>("brief").value=brief;
    };
    $("copy").onclick = async () => {
      try {
        await navigator.clipboard.writeText(brief);
        $("copy").textContent = "Copied";
      } catch {
        $<HTMLTextAreaElement>("brief").select();
        $("error").textContent = "Copy the selected text manually.";
      }
    };
  }
  function forget() {
    running=undefined;
    try {
      tabPrefs.removeItem(sessionKey);
    } catch {
      /* storage disabled */
    }
  }
  function complete() {
    forget();
    dialog.close();
    finished(readyMessage(config));
  }
  async function follow(id: string) {
    running=id;
    show(
      "Migration in progress",
      '<p id="mi-repair" hidden></p><p id="mi-stage" role="status">Waiting for the agent…</p><p id="mi-time"></p><div id="mi-console" hidden></div><small>Keep working while your draft builds. Reopen Import site in this tab to see progress. Visitors still see the published version.</small>',
      "Run in background",
      async () => dialog.close(),
    );
    const job = await migrationStatus(
      id,
      (state) => {
        const p = state?.progress;
        showRunConsole($("console"),p?.lines);
        const repair = p?.repair;
        $("repair").hidden = !repair;
        $("repair").textContent = repair ? "Automatic repair " + repair.attempt + " of " + repair.limit + ". " + repair.reason : "";
        $("stage").textContent = !state
          ? "Reconnecting…"
          : state.status === "queued"
            ? "Queued"
            : p?.stage || "Agent working";
        const seconds = Math.max(0, Math.floor((Date.now() - Date.parse(state?.startedAt || "")) / 1000));
        $("time").textContent = [
          Number.isFinite(seconds) ? Math.floor(seconds / 60) + " min " + (seconds % 60) + " s elapsed" : "",
          p?.steps ? p.steps.done + " of " + p.steps.total + " steps" : "",
          p?.written ? "Draft changes detected" : "",
          p?.quiet && p.quiet > 30 ? "Last activity " + p.quiet + " s ago" : "",
        ]
          .filter(Boolean)
          .join(", ");
      },
      controller.signal,
    );
    if (controller.signal.aborted || !dialog.open) return;
    if (job?.status === "completed") return complete();
    if (job?.status === "failed" || job?.status === "interrupted") {
      forget();
      if (job.error?.startsWith("Draft kept in preview.")) {
        show("Review your draft", "<p>" + escape(job.error.split("\n")[0]) +
          "</p><p>Continue in chat or the editor and run Test draft again. Visitors still see the previous version.</p>",
          "Open preview", async () => { dialog.close(); finished("Draft kept in preview. Review the test report before publishing."); });
        return;
      }
      if (report) review(fromZip);
      else source();
      $("error").textContent = job.error || "Build stopped. Check History before trying again.";
      return;
    }
    show(
      "Check migration",
      '<p>Completion is unconfirmed. Check this request again or open History before starting another build.</p><button type="button" class="btn" id="mi-reset">Forget this request</button>',
      "Check status",
      async () => {
        void follow(id);
      },
    );
    $("reset").onclick = () => {
      forget();
      source();
    };
  }
  let saved;
  try {
    saved = resumeId ?? tabPrefs.getItem(sessionKey);
  } catch {
    /* storage disabled */
  }
  if (saved) void follow(saved);
  else source();
  dialog.showModal();
}
