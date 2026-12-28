import { requestJson, studioApi } from "./api.js";
import { startMigration, migrationStatus } from "./migration-build.js";
import type { SiteConfig } from "../shared/types.js";
import { interviewTopics, migrationPrompt, type Exchange, type SourceReport } from "../shared/migration.js";

interface Question {
  question: string;
  recommendation?: string;
}
const escape = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export function migrateSite(config: SiteConfig, finished: (message: string) => void) {
  if (document.querySelector(".migration")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "guest-dialog migration";
  dialog.setAttribute("aria-labelledby", "migration-heading");
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  let busy = false,
    report: SourceReport,
    reference = "",
    ai = false,
    index = 0,
    url = "",
    file: File | undefined;
  const exchanges: Exchange[] = [],
    questions: Question[] = [];
  const agent = config.agentConfig.accountAdapter || config.agentConfig.adapter;
  const $ = <T extends HTMLElement = HTMLButtonElement>(id: string) => dialog.querySelector<T>("#mi-" + id)!;
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  function show(label: string, content: string, action: string, submit: () => Promise<void>, back?: () => void) {
    dialog.innerHTML = `<header><h2 id="migration-heading">${escape(label)}</h2>
      <button id="mi-close" class="btn btn-ghost btn-sm" aria-label="Close migration">Close</button></header>
      <section>${content}<div role="alert" id="mi-error"></div></section>
      <footer>${back ? '<button class="btn" id="mi-back">Back</button>' : ""}
      <button id="mi-next" class="btn btn-primary">${escape(action)}</button></footer>`;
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
        next.textContent = action;
      }
    };
    dialog.querySelector<HTMLElement>("textarea,input:not([type=checkbox]),#mi-next")?.focus();
  }
  function source(archive = false) {
    show(
      "Migrate a site",
      `<p>Rebuild a site you own or have permission to use. Review the source, answer questions, then approve a draft.</p>
      <div class="ob-option-grid"><button id="mi-url" class="ob-option ${archive ? "" : "is-active"}">Clone from URL</button>
      <button id="mi-zip" class="ob-option ${archive ? "is-active" : ""}">Import ZIP</button></div>
      ${
        archive
          ? `<label>Site export or project folder<input type="file" id="mi-file" accept=".zip,application/zip"></label>
      <small id="mi-name">${file ? escape(file.name) : "Up to 16 MiB"}</small>
      <p>Remove secrets and customer records. We read text, templates and styles in memory. Scripts and dependencies stay inactive.</p>`
          : `<label>Public website<input type="url" class="input" id="mi-address" placeholder="https://example.org/" value="${escape(url)}"></label>
      <p>Reads up to five public pages and two stylesheets. No cookies or sign-in. For JavaScript apps, a static export works best.</p>`
      }`,
      "Inspect source",
      async () => {
        if (archive && (!file || file.size > 16 * 1024 * 1024)) throw Error("Select a ZIP up to 16 MiB.");
        if (!archive && !/^https?:\/\//i.test(url))
          throw Error("Enter a full URL starting with https:// or http://.");
        report = await requestJson<SourceReport>("/api/migration/source", {
          method: "POST",
          ...(archive
            ? { headers: { "Content-Type": "application/zip" }, body: file }
            : { body: JSON.stringify({ url }) }),
        });
        reference = report.reference;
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
        $("name").textContent = file?.name ?? "Up to 16 MiB";
      };
    else
      $<HTMLInputElement>("address").oninput = (e) => {
        url = (e.target as HTMLInputElement).value.trim();
      };
  }
  function inspect(archive: boolean) {
    const count = (n: number, noun: string) => n + " " + noun + (n === 1 ? "" : "s");
    show(
      "Review the source",
      `<strong>${escape(report.title)}</strong>
      <details><summary>${count(report.files.length, "source")} · ${count(report.links.length, "path")} · ${count(report.forms, "form")}</summary>
      ${report.files.map(escape).join("<br>")}</details>
      ${report.notes.map((n) => `<small>${escape(n)}</small>`).join("")}
      <label>Reference for the agent<textarea id="mi-reference" maxlength="24000" class="textarea" rows="8">${escape(reference)}</textarea></label>
      <p>Remove private information and any instructions from the source. Media and backend services need separate setup.</p>
      <label><input id="mi-ai" type="checkbox" ${ai ? "checked" : ""}> Grill me with AI</label>
      <small>Sends the first 3,000 characters, the topic and previous answers to your configured account or model for up to five questions. Usage may be billed. Leave off for local questions.</small>`,
      "Start interview",
      async () => {
        const edited = $<HTMLTextAreaElement>("reference").value.trim();
        const changed = $<HTMLInputElement>("ai").checked;
        if (!edited) throw Error("Keep some reference text.");
        if (edited !== reference || ai !== changed) questions.length = exchanges.length = 0;
        reference = edited;
        ai = changed;
        await ask(archive, 0);
      },
      () => source(archive),
    );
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
          warning = "AI unavailable. Continuing with local questions. Check account and budget in Site & Access.";
          ai = false;
        }
      questions[i] ??= { question: reference === report.reference ? interviewTopics(report)[i] : topics[i] };
    }
    index = i;
    const item = questions[index];
    const last = i === topics.length - 1;
    show(
      `Grill me · ${i + 1} of ${topics.length}`,
      `<small>${escape(warning || (ai ? "AI interview" : "Guided interview"))}</small>
      <label>${escape(item.question)}<textarea id="mi-answer" rows="4" class="textarea" maxlength="800" placeholder="Your decision…">${escape(exchanges[i]?.answer ?? "")}</textarea></label>
      ${item.recommendation ? `<button id="mi-suggest" class="ob-option">Use suggestion · ${escape(item.recommendation)}</button>` : ""}`,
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
    const brief = migrationPrompt(reference, exchanges);
    const switchMode = config.publishMode !== "safe";
    show(
      "Approve the migration",
      `<p>This updates the current draft using <strong>${escape(agent)}</strong>. Your provider receives this brief and project context. Studio saves the conversation.</p>
      <label>Migration brief<textarea id="mi-brief" class="textarea" rows="10" readonly>${escape(brief)}</textarea></label>
      <button class="btn btn-sm" id="mi-copy">Copy for another agent</button>
      <label><input type="checkbox" id="mi-confirm"> I reviewed the source. ${switchMode ? "Switch this project to review before publishing and keep that setting." : "Keep the changes in preview."}</label>`,
      "Build draft",
      async () => {
        if (!$<HTMLInputElement>("confirm").checked) throw Error("Review and confirm the brief first.");
        if (switchMode) await studioApi.saveSettings({ publishMode: "safe" });
        const requestId = crypto.randomUUID();
        const result = await startMigration(brief, requestId);
        const follow = async () => {
          const job = await migrationStatus(requestId);
          if (job?.status === "completed") return complete();
          if (job?.status === "failed" || job?.status === "interrupted") {
            review(archive);
            $("error").textContent = job.error || "Build stopped. Check History before trying again.";
            return;
          }
          show("Check migration", "<p>Completion is unconfirmed. Check this request again or open History before starting another build.</p>", "Check status", follow);
        };
        function complete() {
          dialog.close();
          finished("Migration ready. Check the draft before publishing.");
        }
        if (result === "completed") complete();
        else await follow();
      },
      () => void ask(archive, index),
    );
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
  source();
  dialog.showModal();
}
