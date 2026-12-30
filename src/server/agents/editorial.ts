import type { Research } from "../../shared/research.js";
import { gather, readPublic } from "./research.js";
import { journal, parseStory, saveArticle, used, writingPrompt } from "./journal.js";
import type { SiteConfig } from "../../shared/types.js";
import type { TimeMachine } from "../versioning/time-machine.js";
import { htmlText } from "./research.js";
import { WorkspaceChanged } from "../versioning/time-machine.js";
import { brief } from "./history.js";
const md = (s: string) =>
  s
    .replace(/[\\\[\]_\x60*<>#|~]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
export async function editorial(
  tm: TimeMachine,
  cfg: SiteConfig,
  r: Research,
  prompt: string,
  stage: (s: string) => void,
  reply: (s: string) => Promise<string>,
  scheduled = false,
  beginWrite = () => {},
  runtime?: import("../runtime/launcher.js").RuntimeBackend,
) {
  const root = tm.options.appRepoDir,
    entries = journal(root);
  if (r.mode === "audit") {
    const checks = new Map<string, string>();
    const report: string[] = [];
    for (const entry of entries) {
      for (const item of entry.sources) {
        if (!checks.has(item.url)) {
          if (checks.size >= 36) continue;
          stage("Rechecking source " + (checks.size + 1));
          const s = await readPublic(item.url, { ...r, render: false }).catch(() => null);
          checks.set(item.url, s?.hash ?? "");
        }
        const actual = checks.get(item.url);
        if (item.hash !== actual)
          report.push(
            "- " +
              md(entry.title) +
              " (" +
              new URL(item.url).hostname +
              ") " +
              (actual
                ? "Source text changed. Recheck the cited claims."
                : "Unavailable. Check the link or use a replacement."),
          );
      }
    }
    return {
      summary: entries.length
        ? "### Source check\nChecked " +
          checks.size +
          " distinct sources from the newest journal entries (up to 36).\n\n" +
          (report.join("\n") || "No differences found in the checked text.")
        : "No Studio journal articles to check yet.",
    };
  }
  const { found, failures, searchFailed } = await gather(r, stage, undefined, runtime ? { runtime, cwd: root } : undefined);
  const prior = entries.flatMap((e) => e.sources);
  if (scheduled && r.mode === "article" && found.every((s) => prior.some((old) => old.hash === s.hash)))
    return { summary: "The checked sources are unchanged. No new draft." };
  let style = "";
  try {
    style = htmlText(
      tm
        .readRepoFile("views/index.etlua")
        .slice(0, 10000)
        .replace(/<%[\s\S]*?%>/g, ""),
    ).text;
  } catch {}
  const request = writingPrompt(
    r,
    prompt,
    found,
    style,
    entries.map((e) => e.title),
  );
  stage("Comparing sources and writing");
  const story = parseStory(await reply(request), found);
  stage("Checking citations");
  const ids = used(story),
    sources = ids.map((n) => found[n - 1]);
  if (scheduled && r.mode === "article" && sources.every((s) => prior.some((old) => old.hash === s.hash)))
    return { summary: "No new material in the cited sources. No article added." };
  const detail = [
    found.length + " sources read, " + ids.length + " cited",
    searchFailed ? "Search unavailable. Used supplied links." : "",
    failures.length ? failures.length + " unreadable links." : "",
    ids.length === 1 ? "Only one source cited. Cross-check before publishing." : "",
    new Set(sources.map((s) => new URL(s.url).hostname)).size === 1 && ids.length > 1
      ? "Citations come from one host."
      : "",
    story.review ? md(story.review) : "",
  ]
    .filter(Boolean)
    .join(" ");
  const sourceList = sources
    .map(
      (s, i) =>
        i +
        1 +
        ". [" +
        md(s.title) +
        "](<" +
        s.url +
        ">) (" +
        (s.date ? s.date + ", " : "") +
        "read " +
        s.accessed +
        ")",
    )
    .join("\n");
  const text = story.sections
    .map(
      (s) =>
        "### " +
        md(s.heading) +
        "\n\n" +
        md(s.text) +
        " " +
        s.refs.map((n) => "[" + (ids.indexOf(n) + 1) + "]").join(" "),
    )
    .join("\n\n");
  const summary =
    "## " +
    md(story.title) +
    "\n\n" +
    (r.mode === "report" ? text : md(story.description)) +
    "\n\n" +
    detail +
    "\n\n### Sources\n" +
    sourceList;
  if (r.mode === "report") return { summary };
  if (await tm.hasWorkspaceChanges()) throw new WorkspaceChanged();
  beginWrite();
  const route = saveArticle(root, cfg, r, story, found);
  return {
    summary:
      summary +
      "\n\nDraft saved for review. Check quotations, dates and claims before publication.\n\n" +
      route,
    route,
    title: brief(story.title, 90),
  };
}
