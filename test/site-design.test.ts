import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { firefox } from "playwright-core";
import { creativeDirection, designDefaults } from "../src/server/agents/design-direction.js";
import { workflow } from "../src/server/agents/workspace-guide.js";
import { formatSafeRichText } from "../src/web/chat-markdown.js";
import { shareImage, sharePath, withPageMetadata } from "../src/server/site-metadata.js";
import { editLiteral } from "../src/server/inline-text.js";
import { TimeMachine } from "../src/server/versioning/time-machine.js";
import { createAlohaPlatform } from "../src/server/index.js";

const site = { liveOriginUrl: "https://site.example", siteName: "Musik & Werk" };
test("Design prompts vary with the project and preserve existing visual decisions", () => {
  assert.ok(workflow.includes(designDefaults));
  assert.match(designDefaults, /faithful migrations/);
  const cases = Array.from({ length: 24 }, (_, i) => creativeDirection("studio" + i, "A repair shop"));
  assert.ok(new Set(cases).size > 16);
  assert.equal(cases[0], creativeDirection("studio0", "A repair shop"));
  assert.ok(!cases[0].includes("studio0"));
});

test("Chat renders markdown structurally without executing HTML or loading external content", () => {
  const raw =
    "## Heading\n\n**Text** · result; done\n\n1. First\n2. Second\n\n|a|b|\n|---|---|\n|1|2|\n\n[Help](https://example.org) ![a](https://example.org/i) [x](javascript:alert(1)) [local](file:///app/x) <img src=x>\n\n```js\na(); b();\n```";
  const html = formatSafeRichText(raw, true);
  for (const part of [
    "<h2>Heading",
    "<strong>Text</strong>",
    "<ol>",
    "<table>",
    "<pre>",
    "a(); b();",
    "noopener noreferrer",
    "&lt;img",
  ])
    assert.ok(html.includes(part), part);
  assert.doesNotMatch(html, /<img|href="(?:javascript|file):|·|result;/);
  assert.match(
    formatSafeRichText("[main.lua](file:///app/data/app/repo/main.lua#L20)"),
    /<code>main.lua<\/code>/,
  );
  assert.doesNotMatch(formatSafeRichText("[source](FiLe:///app/data/app/repo/notes)"), /href=/i);
  assert.match(formatSafeRichText("Preserve · original; words"), /Preserve · original; words/);
  assert.match(
    formatSafeRichText("Migrate the approved parts of this site into this ALOHA draft. <script>"),
    /long-message/,
  );
});

test("Metadata tracks the page, drops query strings and respects authored tags and noindex", () => {
  const doc =
    "<html><head><title>Musik &amp; Werk</title></head><body><main><h1>Workshop</h1><p>Listen to live performances in Zürich this summer.</p></main></body></html>";
  const html = withPageMetadata(doc, site, "/events?secret=no");
  assert.match(html, /<title>Workshop \| Musik &amp; Werk<\/title>/);
  assert.match(html, /name="description" content="Listen/);
  assert.match(html, /rel="canonical" href="https:\/\/site.example\/events"/);
  assert.match(html, /twitter:card/);
  assert.doesNotMatch(html, /secret/);
  assert.equal(withPageMetadata(html, site, "/events"), html);
  const next = withPageMetadata(
    doc.replace("Workshop", "Concerts").replace("summer", "winter"),
    site,
    "/events",
  );
  assert.match(next, /og:title" content="Concerts/);
  assert.match(next, /og:description".*winter/);
  const custom = withPageMetadata(
    doc.replace(
      "</head>",
      '<meta name="description" content="Own copy"><meta property="og:image" content="/static/own.jpg"></head>',
    ),
    site,
    "/",
  );
  assert.match(custom, /https:\/\/site.example\/static\/own.jpg/);
  assert.match(custom, /og:description" content="Own copy"/);
  assert.doesNotMatch(custom, /__aloha/);
  const photo = withPageMetadata(
    doc
      .replace("<head>", '<head><link rel="canonical" href="/work"><meta name="description" content="">')
      .replace("<main>", '<main><img data-share src="/static/piano.jpg" alt="Two keys">'),
    site,
    "/events",
  );
  assert.match(photo, /og:image" content="https:\/\/site.example\/static\/piano.jpg"/);
  assert.match(photo, /og:image:alt" content="Two keys"/);
  assert.equal(photo.match(/name="description"/g)?.length, 1);
  assert.match(photo, /canonical" href="https:\/\/site.example\/work"/);
  const privatePage = doc.replace("</head>", '<meta name="robots" content="noindex"></head>');
  assert.equal(withPageMetadata(privatePage, site, "/"), privatePage);
  const image = shareImage(site);
  assert.equal(image.readUInt32BE(16), 1200);
  assert.equal(image.readUInt32BE(20), 630);
  assert.ok(image.length > 10000);
  assert.notEqual(sharePath(site), sharePath({ ...site, siteName: "Festival" }));
  assert.notDeepEqual(image, shareImage({ ...site, siteName: "Festival" }));
});

test("A text edit can only replace one static text node, never template code or an ambiguous match", (t) => {
  const root = mkdtempSync(join(tmpdir(), "aloha-copy-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  mkdirSync(join(root, "views"));
  const file = join(root, "views/index.etlua");
  const tm = Object.assign(Object.create(TimeMachine.prototype), { options: { appRepoDir: root } });
  writeFileSync(file, '<p> Hello &amp; dear </p><p><%= name %></p><p><a href="/">Link</a> more</p>');
  const edited = editLiteral(tm, "p", "Hello & dear", "<%= 42 %> & text");
  assert.equal(
    edited.content,
    '<p> &#60;%= 42 %&#62; &#38; text </p><p><%= name %></p><p><a href="/">Link</a> more</p>',
  );
  assert.throws(() => editLiteral(tm, "p", "<%= name %>", "unwanted"));
  assert.throws(() => editLiteral(tm, "p", "Link more", "unwanted"));
  writeFileSync(join(root, "views/second.etlua"), "<p>Hello &amp; dear</p>");
  assert.throws(() => editLiteral(tm, "p", "Hello & dear", "no"), /repeated/);
  assert.throws(() => editLiteral(tm, "script", "Hello", "no"));
});

test(
  "Preview lets an owner change one headline, cancel and save in a checked draft without AI",
  {
    skip: !existsSync("dist/web/index.html"),
    timeout: 90000,
  },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "aloha-writing-"));
    const platform = await createAlohaPlatform({
      dataDir: root,
      runDir: join(root, "run"),
      devAuth: true,
      studioPort: 0,
      livePort: 0,
    });
    const browser = await firefox.launch();
    try {
      const tm = platform.timeMachine;
      const cfg = platform.eventsDb.getSiteConfig()!;
      platform.eventsDb.saveSiteConfig({ ...cfg, publishMode: "safe", accessMode: "public" });
      const cp = await platform.orchestrator.withWorkspaceLock(() =>
        tm.writeRepoFileChecked({
          relPath: "views/index.etlua",
          content: "<h1>Repair workshop</h1>\n<p>Book a repair with our local team.</p>",
          safeMode: true,
          publishMode: "safe",
        }),
      );
      const current = platform.eventsDb.getSiteConfig()!;
      const card = platform.liveUrl + sharePath(current);
      const png = await fetch(card);
      assert.equal(png.headers.get("content-type"), "image/png");
      assert.equal(Buffer.from(await png.arrayBuffer()).readUInt32BE(16), 1200);
      platform.eventsDb.saveSiteConfig({ ...current, accessMode: "only_me" });
      assert.equal((await fetch(card)).status, 404);
      assert.match((await fetch(platform.liveUrl)).headers.get("x-robots-tag") || "", /noindex/);
      platform.eventsDb.saveSiteConfig(current);
      const page = await browser.newPage({ viewport: { width: 1340, height: 840 } });
      page.setDefaultTimeout(12000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.request.post(platform.studioUrl + "/auth/dev-login", { data: { username: "owner" } });
      const preview = page.waitForResponse(
        (r) => r.request().isNavigationRequest() && r.url().startsWith(platform.liveUrl),
      );
      const landing = page.waitForResponse(
        r => r.request().isNavigationRequest() && r.url().startsWith(platform.liveUrl) && r.status() === 200,
      );
      await page.goto(platform.studioUrl + "/_studio/");
      assert.match((await preview).headers()["x-robots-tag"], /noindex/);
      assert.match((await landing).headers()["x-robots-tag"], /noindex/);
      const heading = page.frameLocator("#preview-iframe").getByRole("heading", { name: "Repair workshop" });
      await heading.waitFor();
      await page.click("#preview-details");
      await page.getByRole("heading", { name: "Search result", exact: true }).waitFor();
      await page.locator(".page-details button").click();
      await page.click("#btn-edit-text");
      await heading.click();
      await page.locator(".text-edit textarea").fill("Cancel this edit");
      await page.keyboard.press("Escape");
      assert.ok(await tm.isCleanCheckpoint(cp.sha));
      await page.setViewportSize({ width: 375, height: 760 });
      await page.click("#mob-btn-preview");
      await page.click("#btn-edit-text");
      await heading.click();
      const bounds = await page.locator(".text-edit").boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 375);
      await page.locator(".text-edit textarea").fill("Piano workshop");
      const saved = page.waitForResponse((r) => r.url().endsWith("/api/preview/text"), { timeout: 55000 });
      await page.getByRole("button", { name: "Save text" }).click();
      const response = await saved;
      assert.ok(response.ok(), (await response.text()).slice(0, 300));
      assert.equal((await response.json()).checkpoint.isPublished, false);
      assert.match(tm.readRepoFile("views/index.etlua"), /Piano workshop/);
      assert.equal(platform.eventsDb.getSiteConfig()!.publishedCommitSha, cfg.publishedCommitSha);
      const stale = await page.request.put(platform.studioUrl + "/api/preview/text", {
        headers: { Origin: platform.studioUrl, ...{"x-aloha-tab":(await page.locator('meta[name="aloha-tab"]').getAttribute("content"))!} },
        data: { tag: "h1", before: "Piano workshop", after: "Stale replacement", sha: cp.sha },
      });
      assert.equal(stale.status(), 409);
      assert.equal(platform.eventsDb.listChatMessages(2).length, 0);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      await platform.stop();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  "Visual review flags decorative counters and static grids while accepting interactive items",
  { timeout: 60000 },
  async () => {
    const root = mkdtempSync(join(tmpdir(), "audit-"));
    const socket = join(root, "audit.sock");
    const server = createServer((req, res) => {
      const cards = req.url === "/items";
      res.setHeader("Content-Type", "text/html");
      const tiles = ["Cello", "Violin", "Viola"]
        .map((label, i) =>
          cards
            ? `<article><h2>${label}</h2><a style="display:block;line-height:48px" href="/${label}">See ${label}</a></article>`
            : `<article><small>0${i + 1}</small><h2>${label}</h2><p>New · Featured</p></article>`,
        )
        .join("");
      res.end(`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>${cards ? "Instruments" : "Home"}</title></head><body><main><h1>Instruments</h1>
      <section style="display:grid">${tiles}</section></main></body></html>`);
    });
    try {
      await new Promise<void>((done) => server.listen(socket, done));
      writeFileSync(join(root, "ui-checks.json"), JSON.stringify([{ path: "/" }, { path: "/items" }]));
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [resolve("scripts/aloha-ui.mjs"), socket, "--review"],
        { cwd: root, timeout: 50000, maxBuffer: 6000000 },
      );
      const evidence = stdout.split("ALOHA_EVIDENCE=")[1];
      const pages = JSON.parse(evidence).pages as { path: string; warnings: string[] }[];
      assert.deepEqual(new Set(pages.map((p) => p.path)), new Set(["/", "/items"]));
      for (const page of pages) {
        for (const signal of [
          "section numbers",
          "repeated cards",
          "repeated punctuation",
          "descriptive page title",
        ])
          assert.equal(
            page.warnings.some((w) => w.includes(signal)),
            page.path === "/",
            signal + " on " + page.path,
          );
      }
    } finally {
      server.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
