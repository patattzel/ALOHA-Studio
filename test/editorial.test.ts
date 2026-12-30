import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firefox } from "playwright-core";
import { EventsDb } from "../src/server/db/events-db.js";
import { createAlohaPlatform } from "../src/server/index.js";
import { inferResearch, type Research, type Schedule } from "../src/shared/research.js";
import {
  gather,
  parseResearch,
  publicURL,
  pdfLabel,
  htmlText,
  readPublic,
  type Source,
} from "../src/server/agents/research.js";
import { saveArticle, parseStory, journal, writingPrompt } from "../src/server/agents/journal.js";
import { configureInsights, countPage, insights, insightBrief } from "../src/server/insights.js";
import {
  saveSchedule,
  cancelSchedule,
  schedules,
  runDue,
  nextRun,
} from "../src/server/loops/editorial-scheduler.js";
import type { AgentOrchestrator } from "../src/server/agents/agent-orchestrator.js";
import type { SiteConfig } from "../src/shared/types.js";
import { accountReply } from "../src/server/agents/visual-review.js";
import type { RuntimeBackend, RuntimeAcpSpec } from "../src/server/runtime/launcher.js";

test("Antigravity writing uses an activity window without changing screenshot reviews", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "studio-writing-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/agy"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  let stalled = false;
  const calls: RuntimeAcpSpec[] = [];
  const backend = {
    runShortTask: async () => ({ stdout: "Logged in", stderr: "", exitCode: 0 }),
    runAcpTask: async (spec: RuntimeAcpSpec) => {
      calls.push(spec);
      spec.onActivity?.({kind: "message"});
      return { assistantText: "Result", exitCode: stalled ? 124 : 0, rawLog: "" };
    },
  } as unknown as RuntimeBackend;
  let updates = 0;
  const write = () => accountReply("antigravity", [], backend, root, root, "research", () => updates++);
  assert.equal(await write(), "Result");
  assert.equal(updates, 1);
  assert.equal(calls[0].idleMs, 600_000);
  assert.equal(calls[0].timeoutMs, undefined);
  await accountReply("antigravity", [], backend, root, root, "review");
  assert.equal(calls[1].timeoutMs, 120_000);
  assert.equal(calls[1].idleMs, undefined);
  stalled = true;
  await assert.rejects(write(), /No writing activity/);
});

const r: Research = { mode: "article", language: "de", query: "Vornamen Schweiz", urls: [] };
const sample: Source = {
  title: "A & B",
  url: "https://news.example/foo",
  text: "Evidence",
  accessed: "2026-01-02",
  hash: "1".repeat(64),
};
test("Search only passes the approved query, rejects unsafe redirects and deduplicates excerpts", async () => {
  assert.equal(inferResearch("Recherchiere über Namen und schreibe einen Blogartikel")?.mode, "article");
  assert.equal(inferResearch("Make the header shorter"), undefined);
  assert.throws(() => parseResearch({ ...r, query: "an@example.org" }));
  assert.throws(() => publicURL("http://guest:password@example.org"));
  assert.throws(() => parseResearch({ ...r, urls: ["https://example.org/?token=secret"] }));
  assert.equal(htmlText("<p>Text</p><script>alert(1234)</script><span hidden>Secret</span>").text, "Text");
  const result = await gather(
    { ...r, urls: [sample.url] },
    () => {},
    async (url, options) => {
      if (url.includes("/search/")) {
        assert.equal(new URL(url).searchParams.get("q"), r.query);
        return {
          status: 200,
          body: JSON.stringify({ pages: [{ key: "A" }, { key: "B" }] }),
          headers: { "content-type": "application/json" },
        };
      }
      assert.throws(() => options?.checkRedirect?.(new URL("http://insecure.example")));
      return {
        status: 200,
        headers: { "content-type": "text/html" },
        body: "<h1>Book</h1><p>" + "Public source. ".repeat(20) + "</p>",
      };
    },
  );
  assert.equal(result.found.length, 1);
  await assert.rejects(readPublic("https://127.0.0.1/", r));
  await assert.rejects(
    gather(
      { ...r, query: "", urls: [sample.url] },
      () => {},
      async () => {
        throw Error("unavailable");
      },
    ),
    /No readable/,
  );
});
test("Writing accepts one labelled JSON answer without weakening citation checks", () => {
  const story = JSON.stringify({
    title: "Roses", description: "A garden", category: "Flowers",
    sections: [{ heading: "History", text: "Garden notes", refs: [1] }],
  });
  const wrapped = "Here is the draft.\n```json\n" + story + "\n```\nDone.";
  assert.deepEqual(parseStory(wrapped, [sample]), parseStory(story, [sample]));
  assert.throws(() => parseStory(wrapped, []), /citation/);
  for (const bad of [wrapped + wrapped, "{}" + wrapped, "unfinished", story.slice(0, -1)]) {
    assert.throws(() => parseStory(bad, [sample]), /invalid JSON.*Nothing was saved/);
  }
  assert.match(writingPrompt(r, "Names", [sample], "", []), /one JSON object only/);
});
test("PDF labels respect the title page and do not run into the next page", () => {
  const title = "Die Bevölkerung der Schweiz im Jahr 2024";
  assert.equal(pdfLabel("2024\n\n01\nBevölkerung\n\nNeuchâtel 2025\n\nDie Bevölkerung der Schweiz\nim Jahr 2024\n\fBevölkerung"), title);
  assert.equal(pdfLabel("Short title\fIntroduction"), "Short title");
  assert.equal(pdfLabel("Long title ".repeat(20)), "Long title ".repeat(9).trim() + "…");
});
test("Journal rejects invented references and preserves original sources, cover, archive and sitemap", (t) => {
  const root = mkdtempSync(join(tmpdir(), "studio-journal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const raw = {
    title: "Violins & bows",
    category: "Music",
    description: "Strings",
    sections: [{ heading: "Instruments", text: "Workshop", refs: [1] }],
  };
  assert.throws(() => parseStory(JSON.stringify(raw), []), /citation/);
  assert.throws(() => parseStory(JSON.stringify({ ...raw, title: "<script>" }), [sample]));
  const cfg = { siteName: "Workshop", liveOriginUrl: "https://site.example" } as SiteConfig;
  const story = parseStory(JSON.stringify(raw), [sample]);
  const route = saveArticle(root, {...cfg,siteName:"My ALOHA Site"}, r, story, [sample]);
  const doc = readFileSync(join(root, route), "utf8");
  assert.doesNotMatch(doc,/My ALOHA Site/);
  assert.ok(
    doc.includes("BlogPosting") && doc.includes("A &amp; B") && doc.includes("https://news.example/foo"),
  );
  assert.equal(readFileSync(join(root, route.replace(".html", ".png"))).readUInt32BE(16), 1200);
  assert.throws(() => saveArticle(root, cfg, r, story, [sample]));
  saveArticle(root, cfg, r, { ...story, title: "Music history" }, [sample]);
  assert.equal(journal(root).length, 2);
  assert.match(readFileSync(join(root, "static/journal/sitemap.xml"), "utf8"), /violins-bows/);
});
test("Private counters ignore opt-outs and query data, suppress low volume and forget old counts", (t) => {
  const db = new EventsDb(":memory:");
  t.after(() => db.close());
  assert.deepEqual(insights(db).rows, []);
  assert.throws(() => configureInsights(db, ["/account"]));
  assert.throws(() => configureInsights(db, ["/user/142"]));
  configureInsights(db, ["/", "/contact"]);
  for (const headers of [
    { dnt: "1" },
    { "sec-gpc": "1" },
    { "user-agent": "Googlebot" },
    { "sec-fetch-dest": "iframe" },
    { authorization: "secret" },
  ])
    countPage(db, "GET", "/", headers);
  for (let i = 0; i < 4; i++) countPage(db, "GET", "/?private=yes", { cookie: "never-store" });
  assert.throws(() => insightBrief(db, false));
  countPage(db, "GET", "/", {});
  assert.equal(insights(db).rows[0].week, 5);
  assert.doesNotMatch(JSON.stringify(db.getSetting("page_counts_v1")), /private|never-store/);
  assert.doesNotMatch(insightBrief(db, true), /contact/);
  assert.equal(insights(db, Date.now() + 7 * 86400000).rows[0].previous, 5);
  assert.equal(insights(db, Date.now() + 30 * 86400000).rows[0].total, null);
  configureInsights(db, []);
  assert.equal(insights(db).rows.length, 0);
});
test("Scheduled editorial work runs once and advances before executing", async (t) => {
  const db = new EventsDb(":memory:");
  t.after(() => db.close());
  const now = Date.parse("2026-12-29T12:00:00Z");
  const task = saveSchedule(
    db,
    { brief: "Research", research: r, period: "weekly", day: 1, hour: 8 } as Schedule,
    now,
  );
  assert.equal(task.next, "2027-01-04T08:00:00.000Z");
  assert.equal(nextRun({ period: "monthly", day: 3, hour: 9 }, now), "2027-01-03T09:00:00.000Z");
  let n = 0;
  const agent = {
    isBusy: () => false,
    enqueueRun: async (input: any) => {
      assert.ok(input.scheduled);
      n++;
      return { ok: true, summary: "Checked", costUsd: 0 };
    },
  } as unknown as AgentOrchestrator;
  await Promise.all([1, 2].map(() => runDue(db, agent, () => {}, Date.parse(task.next))));
  assert.equal(n, 1);
  assert.equal(schedules(db)[0].status, "Completed");
  cancelSchedule(db, task.id);
  assert.deepEqual(schedules(db), []);
});
test(
  "Research and Insights on mobile, no automatic search or private preview counts",
  { skip: !existsSync("dist/web/index.html"), timeout: 90000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "studio-editorial-"));
    const platform = await createAlohaPlatform({
      dataDir: root,
      runDir: join(root, "run"),
      devAuth: true,
      studioPort: 0,
      livePort: 0,
    });
    const browser = await firefox.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 375, height: 780 } });
      page.setDefaultTimeout(12000);
      await page.request.post(platform.studioUrl + "/auth/dev-login", { data: { username: "owner" } });
      const db = platform.eventsDb;
      db.saveSiteConfig({ ...db.getSiteConfig()!, onboarded: true, accessMode: "public" });
      configureInsights(db, ["/"]);
      const placeholder = await fetch(platform.liveUrl+"/");
      assert.match(await placeholder.text(),/<title>Coming soon/);
      assert.equal(insights(db).rows[0].week,null);
      await platform.timeMachine.publishCommit(db.getSiteConfig()!.publishedCommitSha!,true);
      await page.goto(platform.studioUrl + "/_studio/");
      await page.click("#open-research");
      await page.locator(".editorial [name=brief]").fill("Check Vornamen");
      await page.locator(".editorial [name=query]").fill(r.query);
      await page.locator(".editorial [name=period]").selectOption("weekly");
      await page.locator(".editorial [type=submit]").click();
      const stop = page.getByRole("button", {name:"Stop schedule"});
      const confirm = page.getByRole("dialog", {name:"Confirm action"});
      await stop.click();
      await confirm.getByRole("button", {name:"Cancel"}).click();
      await confirm.waitFor({state:"detached"});
      assert.equal(schedules(db).length, 1);
      await stop.click();
      await confirm.getByRole("button", {name:"Confirm"}).click();
      await stop.waitFor({state:"detached"});
      assert.equal(schedules(db).length, 0);
      await page.locator(".editorial header button").nth(1).click();
      await page.getByText("Counting selected paths.").waitFor();
      assert.deepEqual(db.getSetting<any>("page_counts_v1").counts, {});
      for (let i = 0; i < 5; i++)
        assert.equal((await fetch(platform.liveUrl + "/?token=private")).status, 200);
      assert.equal(insights(db).rows[0].week, 5);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.locator(".editorial header button").last().click();
      await page.fill("#chat-input", "Recherchiere Vornamen und schreibe einen Blogartikel");
      await page.click("#chat-send-btn");
      await page.getByText("Research and draft").waitFor();
      await page.getByRole("button",{name:"Send directly to Chat"}).waitFor();
      assert.equal(db.listChatMessages().length, 0);
      const path = "/static/journal/spring.html";
      db.addChatMessage({role:"assistant",content:"Spring\n" + path,commitSha:"a".repeat(40)});
      await page.setViewportSize({width: 1400, height: 850});
      await page.reload();
      await page.getByRole("button", {name:"Preview article"}).click();
      assert.equal(await page.locator("#preview-route-input").inputValue(), path);
      assert.equal(new URL((await page.locator("#preview-iframe").getAttribute("src"))!).pathname, path);
    } finally {
      await browser.close();
      await platform.stop();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
