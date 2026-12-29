import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { firefox } from "playwright-core";
import { build } from "vite";
import { sourceFiles, sourceType } from "../src/server/runtime/guest.js";
import { AgentOrchestrator } from "../src/server/agents/agent-orchestrator.js";
import { TimeMachine } from "../src/server/versioning/time-machine.js";
import { EventsDb } from "../src/server/db/events-db.js";
import { StudioServer, type StudioServerOptions } from "../src/server/studio-server.js";
import { inspectArchive, readMigrationBuild } from "../src/server/agents/site-source.js";
import { installMedia, readMedia } from "../src/server/agents/migration-media.js";

const logo = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h20v20Z"/></svg>';
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function fixture(image = logo) {
  const entries: Record<string, string | Buffer> = {
    "example/src/pages/index.astro":
      '---\nconst title = "Flowers";\nconst navItems = [{ label: "Team", href: "/about" }];\nconst faqs = [{question: "When?", answer: "Spring"}];\n---\n<Banner title="Flower shop" /><main class="bg-floral"><h1>Welcome</h1><img src="/logo.svg"></main>',
    "example/src/pages/about.astro": "<h1>About</h1>",
    "example/tailwind.config.mjs":
      'throw Error("never execute"); const theme = { mint: "#badbad", floral: "url(/petals.png)" }',
    "example/public/logo.svg": image,
    "example/public/petals.png": png,
    "example/src/assets/logo.svg": logo.replace("h20", "h10"),
    "example/private/secret.svg": logo,
    "example/public/bad.svg": '<svg onload="alert(1)"></svg>',
    "example/public/fake.png": "<html>fake</html>",
  };
  return execFileSync(
    "python3",
    [
      "-c",
      `
import json,sys,zipfile,io,base64
data=io.BytesIO()
with zipfile.ZipFile(data,'w',zipfile.ZIP_DEFLATED) as z:
 for name,content in json.load(sys.stdin).items():
  z.writestr(name,base64.b64decode(content))
sys.stdout.buffer.write(data.getvalue())`,
    ],
    {
      input: JSON.stringify(
        Object.fromEntries(Object.entries(entries).map(([n, b]) => [n, Buffer.from(b).toString("base64")])),
      ),
    },
  );
}
async function upload(zip: Buffer, selected: string[]) {
  const body = new FormData();
  body.set("manifest", JSON.stringify({ selected, message: "approved" }));
  body.set("archive", new Blob([new Uint8Array(zip)]), "site.zip");
  const request = new Response(body);
  return readMigrationBuild(Buffer.from(await request.arrayBuffer()), request.headers.get("content-type")!);
}

test("Astro and Tailwind references keep local media and reject changed and unsafe files", async () => {
  const zip = fixture();
  const report = await inspectArchive(zip);
  assert.match(report.reference, /bg-floral \/petals.png/);
  assert.match(report.reference, /Navigation · Team → \/about/);
  assert.match(report.reference, /FAQ · When\? Spring/);
  assert.match(report.reference, /banner title · Flower shop/);
  assert.match(report.reference, /mint #badbad/);
  assert.match(report.reference, /\/about/);
  assert.doesNotMatch(JSON.stringify(report), /M0 0h20|never execute|secret.svg|fake.png|bad.svg|iVBORw0K/);
  assert.match(report.notes.join(" "), /2 media files skipped/);
  assert.match(readMedia("mark.svg", Buffer.from("<svg><path/></svg>"))!.data.toString(), /xmlns=/);
  const urls = report.media!.map((m) => m.url);
  assert.equal(new Set(urls).size, 3);
  const { files } = await upload(zip, urls.slice(0, 2));
  assert.deepEqual(files[1].data, png);
  await assert.rejects(upload(fixture(logo.replace("h20", "h5")), urls));
  await assert.rejects(upload(zip, ["../bad"]));
  for (const unsafe of [
    "<script>alert(1)</script>",
    '<image href="https://site.test"/>',
    '<path fill="url(//site.test)"/>',
    "<foreignObject/>",
  ])
    assert.equal(readMedia("a.svg", Buffer.from("<svg>" + unsafe + "</svg>")), undefined);
  const root = mkdtempSync(join(tmpdir(), "migration-files-"));
  try {
    symlinkSync(tmpdir(), join(root, "static"));
    assert.throws(() => installMedia(root, files));
    rmSync(join(root, "static"));
    installMedia(root, files);
    installMedia(root, files);
    assert.deepEqual(sourceFiles(root), []);
    assert.equal(sourceType(urls[0].slice(1)), false);
    const target = join(root, urls[0]);
    writeFileSync(target, "existing");
    assert.throws(() => installMedia(root, files));
    assert.equal(readFileSync(target, "utf8"), "existing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Local fonts, video and audio retain their bytes and LFS pointers are skipped", async () => {
  for (const [name, magic] of [
    ["type.woff2", "wOF2"],
    ["film.mp4", "....ftypisom"],
    ["song.ogg", "OggS"],
  ]) {
    const data = Buffer.from(magic + "..........");
    assert.deepEqual(readMedia(name, data)?.data, data);
  }
  assert.equal(readMedia("photo.webp", Buffer.from("version https://git-lfs.github.com/spec/v1")), undefined);
});

test(
  "Mobile faithful ZIP import checkpoints only approved images with the generated view",
  { timeout: 60000 },
  async () => {
    const zip = fixture();
    const report = await inspectArchive(zip);
    const [first, second, third] = report.media!;
    const root = mkdtempSync(join(tmpdir(), "studio-media-"));
    const repo = join(root, "app/repo");
    const published = join(root, "app/published");
    const web = join(root, "web");
    mkdirSync(web);
    const gitDir = join(root, "studio/app-repo.git");
    const timeMachine = new TimeMachine({
      appRepoDir: repo,
      publishedDir: published,
      appDbPath: join(root, "app/data/app.db"),
      snapshotsDir: join(root, "studio/snapshots"),
      gitDir,
      templatesDir: resolve("templates"),
      vendorDir: resolve("vendor/static"),
      luaSdkDir: resolve("lua"),
    });
    const eventsDb = new EventsDb(":memory:");
    const prompts: string[] = [];
    const fake = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      prompts.push(raw);
      const answer = {
        summary: "Rebuilt homepage",
        files: [{ path: "views/index.etlua", content: '<img alt="Petals" src="' + second.url + '">' }],
      };
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
    });
    let origin = "";
    const preferences = { notes: {}, repairLimit: 0 };
    const orchestrator = new AgentOrchestrator({
      timeMachine,
      eventsDb,
      toolsDir: root,
      dataInspector: { listTables: () => [] },
      quality: { preferences: () => preferences, state: () => ({ preferences, facts: {} }), reserveCall() {} },
      llmProxy: {
        getBaseUrl: () => "http://127.0.0.1:" + (fake.address() as import("node:net").AddressInfo).port,
        mintRunToken: () => "local",
        revokeRunToken() {},
      },
      getSiteConfig: () => ({
        publishMode: "safe",
        safeMode: true,
        dailyBudgetUsd: 30,
        agentConfig: {
          adapter: "direct-llm",
          provider: "openai",
          builderModel: "test",
          autoReviewEnabled: false,
        },
      }),
      broadcast() {},
      onReloadPreview: async () => {},
    } as unknown as ConstructorParameters<typeof AgentOrchestrator>[0]);
    const server = new StudioServer({
      host: "127.0.0.1",
      port: 0,
      toolsDir: root,
      webDistDir: web,
      eventsDb,
      orchestrator,
      timeMachine,
      getStudioOriginUrl: () => origin,
      studioAuth: { authenticateCookieHeader: () => ({ authMode: "dev", role: "admin" }) },
    } as unknown as StudioServerOptions);
    const browser = await firefox.launch();
    try {
      await timeMachine.initializeFromStarter({
        starterId: "blank",
        siteName: "Demo",
        safeMode: true,
        publishMode: "safe",
      });
      await build({
        configFile: false,
        logLevel: "error",
        build: {
          outDir: web,
          lib: {
            entry: resolve("src/web/migration.ts"),
            formats: ["es"],
            fileName: () => "dialog.js",
          },
        },
      });
      copyFileSync("src/web/styles.css", join(web, "styles.css"));
      writeFileSync(
        join(web, "index.html"),
        '<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="./styles.css"><body><script type="module" src="./test.js"></script>',
      );
      writeFileSync(
        join(web, "test.js"),
        'import {migrateSite} from "./dialog.js";migrateSite({publishMode:"safe",agentConfig:{adapter:"direct-llm"}},m=>document.body.textContent=m)',
      );
      await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
      origin = "http://127.0.0.1:" + (await server.start()).port;
      const page = await browser.newPage({ viewport: { width: 375, height: 780 }, hasTouch: true });
      page.setDefaultTimeout(8000);
      await page.goto(origin + "/_studio/");
      await page.click("#mi-zip");
      await page.setInputFiles("#mi-file", { name: "example.zip", mimeType: "application/zip", buffer: zip });
      await page.click("#mi-next");
      assert.match(await page.innerText("#mi-summary"), /2 of 3/);
      await page.click("#mi-summary");
      await page.uncheck('[data-media="0"]');
      assert.equal(await page.evaluate(() => document.querySelector("dialog")!.scrollWidth <= innerWidth), true);
      await page.check("#mi-match");
      await page.click("#mi-next");
      const brief = await page.inputValue("#mi-brief");
      assert.match(brief, /Faithful migration/);
      assert.ok(brief.includes(second.url) && !brief.includes(first.url) && !brief.includes(third.url));
      await page.click("#mi-back");
      assert.match(await page.innerText("#mi-summary"), /1 of 3/);
      await page.click("#mi-next");
      await page.check("#mi-confirm");
      assert.equal(prompts.length, 0);
      await page.click("#mi-next");
      await page.waitForSelector("body:has-text('Migration ready'), #mi-error:not(:empty)");
      assert.match(await page.innerText("body"), /Migration ready/);
      assert.equal(prompts.length, 1);
      assert.ok(prompts[0].includes(second.url));
      assert.doesNotMatch(prompts[0], /iVBORw0K/);
      assert.match(timeMachine.readRepoFile("views/index.etlua"), /Petals/);
      assert.deepEqual(execFileSync("git", ["--git-dir", gitDir, "show", "HEAD:" + second.url.slice(1)]), png);
      assert.ok(!existsSync(join(repo, first.url)) && !existsSync(join(repo, third.url)));
      assert.ok(!existsSync(join(published, second.url)));
      // Simulate a failed release check. The previous draft stays intact.
      const extra = readMedia("more.svg", Buffer.from(logo))!;
      let checked = false;
      timeMachine.options.checkRelease = async (dir) => {
        checked = existsSync(join(dir, extra.url));
        throw Error("Fixture check failed");
      };
      const failed = await orchestrator.enqueueRun({
        trigger: "user-prompt",
        prompt: "Try another import",
        draftOnly: true,
        migrationMedia: [extra],
      });
      assert.equal(failed.ok, false);
      assert.ok(checked);
      assert.ok(!existsSync(join(repo, extra.url)));
      assert.deepEqual(readFileSync(join(repo, second.url)), png);
    } finally {
      await browser.close();
      if (origin) await server.stop();
      fake.close();
      eventsDb.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
