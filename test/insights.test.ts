import test from "node:test";
import assert from "node:assert/strict";
import { EventsDb } from "../src/server/db/events-db.js";
import {
  exampleInsights,
  configureInsights,
  countPage,
  countStep,
  insights,
  insightBrief,
  insightNotice,
  trimInsights,
} from "../src/server/insights.js";
import { pathIndex, remainder } from "../src/server/insight-navigation.js";
import { dayMs, utcDay } from "../src/shared/insights.js";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { firefox } from "playwright-core";

test("Site-wide counting labels only published routes, honours exclusions and discloses settings without paths", (t) => {
  const db = new EventsDb(":memory:");
  const dir = mkdtempSync(join(tmpdir(), "count-"));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, "app.lua"), 'app:get("/events", function() end)\napp:get("/people/:name",show)');
  const now = Date.now();
  const index = pathIndex();
  assert.match(insightNotice(db, true), /Insights is off/);
  assert.equal(insights(db).enabled, false);
  const config = {
    whole: true,
    retention: 0,
    breakdowns: true,
    goal: "/events",
    exclusions: ["/team/*", "/imprint"],
  };
  configureInsights(db, [], config, now);
  for (let i = 0; i < 6; i++) {
    for (const p of [
      "/events?visitor=alice",
      "/team",
      "/team/alice",
      "/private",
      "/imprint",
      "/account",
      "/people/alice",
      "/abc1234567",
      "/orders/a",
    ]) {
      countPage(
        db,
        "GET",
        p,
        {
          "user-agent": "Mobile Alice",
          referer: "https://google.ch/search?q=alice",
          "x-forwarded-for": "192.0.2.11",
        },
        now,
        "https://example.org",
        () => index(dir, "x"),
      );
    }
    countPage(db, "GET", "/events", { dnt: "1" }, now);
  }
  const r = insights(db, now);
  assert.equal(r.total, 12);
  assert.deepEqual(r.sources, [{ name: "Search", views: 12 }]);
  assert.deepEqual(r.devices, [{ name: "Mobile", views: 12 }]);
  assert.deepEqual(r.paths, ["/", "/events", remainder]);
  assert.doesNotMatch(
    JSON.stringify([r, db.getSetting("page_counts_v1"), [...db.viewRows("", "9999", "")]]),
    /alice|192\.0\.2|google.ch/i,
  );
  assert.equal(insights(db, now, { page: "/events" }).total, 6);
  assert.throws(() => insights(db, now, { page: "/team" }));
  const notice = insightNotice(db, false);
  assert.match(notice, /private site/);
  assert.match(notice, /No automatic expiry/);
  assert.doesNotMatch(notice, /team|events|imprint|alice/);
  assert.match(insightBrief(db, false), /Search/);
  configureInsights(db, [], { ...config, exclusions: ["/events"], goal: "", breakdowns: false }, now);
  assert.deepEqual([...db.viewRows("", "9999", "")], []);
  assert.throws(() => configureInsights(db, [], { whole: true, retention: -1 }));
  assert.throws(() => configureInsights(db, [], { whole: true, exclusions: ["/bad?.."] }));
});

test("Legacy counts, variable windows, previous periods and retention do not recover expired data", (t) => {
  const db = new EventsDb(":memory:");
  t.after(() => db.close());
  const now = Date.now(),
    start = now - 400 * dayMs;
  db.setSetting("page_counts_v1", {
    paths: ["/"],
    counts: { [utcDay(start)]: { "/": 9 }, [utcDay(start - 45 * dayMs)]: { "/": 100 } },
  });
  assert.equal(insights(db, start).total, 9);
  assert.equal(insights(db, start).whole, false);
  configureInsights(db, ["/"], { retention: 0 }, start);
  for (let i = 0; i < 11; i++) countPage(db, "GET", "/", {}, start + dayMs);
  for (let i = 0; i < 4; i++) countPage(db, "GET", "/", {}, now);
  const range = { from: utcDay(start + dayMs), to: utcDay(start + dayMs) };
  const r = insights(db, now, range);
  assert.equal(r.total, 11);
  assert.equal(r.prior, 9);
  assert.match(insightBrief(db, false, range), /"prior":9/);
  assert.equal(insights(db, now).total, null);
  const all = insights(db, now, { from: utcDay(start) });
  assert.equal(all.total, 24);
  assert.ok(all.series.length <= 60);
  assert.throws(() => insights(db, now, { from: "2025-02-31" }));
  configureInsights(db, ["/"], { retention: 30 }, now);
  trimInsights(db, now);
  assert.equal([...db.viewRows("", "9999", "")].length, 1);
  configureInsights(db, ["/"], { retention: 0 }, now);
  assert.equal(insights(db, now).earliest, utcDay(now - 29 * dayMs));
  configureInsights(db, []);
  assert.equal([...db.viewRows("", "9999", "")].length, 0);
});

test("A funnel advances in order once per tab without sending any path or identifier", async (t) => {
  const db = new EventsDb(":memory:");
  t.after(() => db.close());
  const steps = ["/", "/events", "/thanks"];
  assert.throws(() => configureInsights(db, [], { whole: true, funnels: [steps], exclusions: ["/events"] }));
  configureInsights(db, [], { whole: true, funnels: [steps] });
  assert.match(insightNotice(db, true), /Session storage/);
  assert.equal(countPage(db, "GET", "/", { "sec-gpc": "1" }), "");
  const browser = await firefox.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const bodies: { step: number; id: string }[] = [];
  await page.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (req.method() === "POST") {
      assert.equal(url.pathname, "/__aloha/step");
      assert.equal(req.headers().referer, undefined);
      assert.equal(req.headers()["x-aloha-funnel"], "1");
      const body = req.postDataJSON();
      assert.deepEqual(Object.keys(body).sort(), ["id", "step"]);
      bodies.push(body);
      await route.fulfill({ status: 204 });
    } else {
      await route.fulfill({
        contentType: "text/html",
        body: "<h1>Public page</h1>" + countPage(db, "GET", url.pathname, {}),
      });
    }
  });
  for (const p of ["/events", "/", "/", "/thanks", "/events", "/thanks", "/thanks"]) {
    await page.goto("https://example.org" + p + "?utm=private");
    await page.waitForLoadState("networkidle");
  }
  assert.deepEqual(
    bodies.map((b) => b.step),
    [0, 1, 2],
  );
  for (const body of bodies) {
    countStep(db, body, { dnt: "1" });
    for (let i = 0; i < 5; i++) {
      countPage(db, "GET", steps[body.step], {});
      countStep(db, body, {});
    }
  }
  assert.deepEqual(insights(db).funnels[0].counts, [5, 5, 5]);
  assert.match(insightBrief(db, false), /"counts":\[5,5,5\]/);
  configureInsights(db, [], { whole: true, funnels: [["/", "/thanks"]] });
  countStep(db, bodies[0], {});
  assert.deepEqual(insights(db).funnels[0].counts, [null, null]);
  assert.ok(![...db.viewRows("", "9999", "")].some((r) => r.bucket.startsWith("step:")));
});

test(
  "Insights works at mobile and desktop widths, preserves selected range for agent",
  { timeout: 60000 },
  async (t) => {
    const { build } = await import("vite");
    const { readFileSync, readdirSync } = await import("node:fs");
    const dir = mkdtempSync(join(tmpdir(), "iv-web-"));
    const db = new EventsDb(":memory:");
    t.after(() => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const now = Date.now();
    const paths = ["/", "/workshops", "/contact"];
    configureInsights(
      db,
      [],
      { whole: true, retention: 0, breakdowns: true, goal: "/contact", funnels: [paths] },
      now - 89 * dayMs,
    );
    const config = db.getSetting<{ funnels: { id: string }[] }>("page_counts_v1")!;
    for (let i = 0; i < 90; i++) {
      const d = utcDay(now - i * dayMs);
      for (const [j, path] of paths.entries()) {
        const n = Math.round((10 - j * 3) * (4 + Math.sin(i * 1.2) + Math.sin(i * 0.4)) * (i < 30 ? 1.2 : 1));
        db.addViews(d, path, ["views"], n);
        db.addViews(d, path, ["device:Mobile", "source:Search"], Math.ceil(n * 0.6));
        db.addViews(d, path, ["device:Desktop or other", "source:Direct or unknown"], Math.floor(n * 0.4));
        db.addViews(d, path, ["step:" + config.funnels[0].id], Math.round(n * (1 - j * 0.25)));
      }
    }
    await build({
      configFile: false,
      logLevel: "error",
      build: {
        outDir: dir,
        lib: { entry: join(process.cwd(), "src/web/editorial.ts"), formats: ["es"], fileName: () => "app.js" },
      },
    });
    const browser = await firefox.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(4500);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname === "/app.js")
        return route.fulfill({ path: join(dir, "app.js"), contentType: "text/javascript" });
      if (u.pathname === "/api/insights") {
        if (route.request().method() === "PUT") {
          const body = route.request().postDataJSON();
          configureInsights(db, body.paths, body, now);
        }
        if (u.searchParams.get("example")==="1") return route.fulfill({json:exampleInsights(Object.fromEntries(u.searchParams),now)});
        return route.fulfill({ json: insights(db, now, Object.fromEntries(u.searchParams)) });
      }
      const css =
        readFileSync("src/web/styles.css", "utf8") +
        readFileSync(join(dir, readdirSync(dir).find((n) => n.endsWith(".css"))!), "utf8");
      await route.fulfill({
        contentType: "text/html",
        body:
          "<!doctype html><style>" +
          css +
          '</style><script type="module">import {showEditorial} from "/app.js";showEditorial("",(msg,task)=>{document.title=JSON.stringify(task)},"insights")</script>',
      });
    });
    await page.goto("http://studio.invalid/");
    await page.locator("#suggest").waitFor();
    const before=insights(db,now);
    await page.click("#iv-example");
    await page.waitForSelector("#iv-back");
    assert.equal(await page.locator("#iv-config,#suggest,#improve").count(),0);
    await page.locator("[name=period]").selectOption("all");
    await page.locator(".iv-plot button").nth(31).waitFor();
    assert.match(await page.locator(".iv-flow").innerText(),/register/);
    await page.click("#iv-back");
    await page.waitForSelector("#suggest");
    assert.deepEqual(insights(db,now),before);
    for (const width of [1440, 1024, 768, 320]) {
      await page.setViewportSize({ width, height: 940 });
      assert.equal(
        await page.locator(".editorial section").evaluate((e) => e.scrollWidth <= e.clientWidth),
        true,
        String(width),
      );
      if (process.env.INSIGHT_SCREENSHOTS)
        await page.screenshot({ path: ".tmp/Insights-" + width + ".jpg", quality: 92 });
    }
    await page.locator(".iv-plot button").first().focus();
    await page.keyboard.press("ArrowRight");
    assert.match(await page.locator("output").innerText(), /views/);
    await page.locator("[name=period]").selectOption("all");
    await page.locator(".iv-plot button").nth(31).waitFor();
    await page.locator("[name=period]").selectOption("custom");
    const start = utcDay(now - 4 * dayMs);
    await page.locator("[name=from]").fill(start);
    await page.getByText("Apply dates").click();
    await page.locator(".iv-plot button").nth(6).waitFor({ state: "detached" });
    await page.locator("[name=page]").selectOption({ label: "/workshops" });
    await page.locator(".iv-flow").waitFor({ state: "detached" });
    await page.locator("#suggest").click();
    assert.deepEqual(JSON.parse(await page.title()), {
      insights: "suggest",
      insightRange: { from: start, to: utcDay(now), page: "/workshops" },
    });
    assert.deepEqual(errors, []);
  },
);

test("Real app router measures only eligible public pages and accepts same-origin funnel steps", async (t) => {
  const { AppRouterServer } = await import("../src/server/app-router.js");
  const { createServer } = await import("node:http");
  const db = new EventsDb(":memory:");
  const dir = mkdtempSync(join(tmpdir(), "iv-app-"));
  const socket = join(dir, "website.sock");
  const server = createServer((req, res) => {
    if (req.url === "/robots") res.setHeader("X-Robots-Tag", "noindex");
    res.setHeader("Content-Type", "text/html");
    res.end("<html><head><title>Example</title></head><body><h1>Example</h1></body></html>");
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  const cfg = {
    liveOriginUrl: "",
    accessMode: "public",
    studioOriginUrl: "https://studio.invalid",
    siteName: "Example",
    publishedCommitSha: "abc",
  };
  const router = new AppRouterServer({
    host: "127.0.0.1",
    port: 0,
    previewSocketPath: socket,
    getLiveSocketPath: () => socket,
    liveRoot: () => dir,
    eventsDb: db,
    studioAuth: { detectHttps: () => false, verifyPreviewToken: async () => ({}) },
    getSiteConfig: () => cfg,
  } as unknown as import("../src/server/app-router.js").AppRouterOptions);
  t.after(async () => {
    await router.stop();
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { port } = await router.start();
  const base = (cfg.liveOriginUrl = "http://127.0.0.1:" + port);
  configureInsights(db, [], { whole: true, funnels: [["/", "/contact"]], exclusions: ["/team/*"] });
  for (const p of ["/team/a", "/robots", "/login", "/admin"]) {
    assert.doesNotMatch(await (await fetch(base + p)).text(), /data-aloha-funnel/);
  }
  for (const headers of [{ cookie: "aloha_preview_token=demo" }, { dnt: "1" }, { "sec-gpc": "1" }]) {
    assert.doesNotMatch(
      await (await fetch(base + "/", { headers: new Headers(Object.entries(headers)) })).text(),
      /data-aloha-funnel/,
    );
  }
  assert.deepEqual([...db.viewRows("", "9999", "")], []);
  const browser = await firefox.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const p of ["/", "/contact"]) {
    const post = page.waitForResponse((r) => r.url().endsWith("/__aloha/step"), { timeout: 5000 });
    await page.goto(base + p);
    assert.equal((await post).status(), 204);
  }
  const records = () => [...db.viewRows("", "9999", "")].filter((row) => row.bucket.startsWith("step:"));
  assert.deepEqual(
    records().map((r) => r.views),
    [1, 1],
  );
  const id = records()[0].bucket.slice(5);
  for (const origin of ["https://other.invalid", base]) {
    if (origin === base) cfg.accessMode = "private";
    await fetch(base + "/__aloha/step", {
      method: "POST",
      headers: { origin, "content-type": "application/json", "x-aloha-funnel": "1" },
      body: JSON.stringify({ id, step: 0 }),
    });
  }
  assert.deepEqual(
    records().map((r) => r.views),
    [1, 1],
  );
});
