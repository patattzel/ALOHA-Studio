import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { defaultProjectName, migrationPrompt, rehearsalDecision, sqlFixtureExample } from "../src/shared/migration.js";
import { execFileSync, spawnSync, execFile } from "node:child_process";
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
import { CheckFailure } from "../src/server/runtime/kernbox.js";
import { checkReason } from "../src/server/agents/agent-orchestrator.js";
import { schemaHints } from "../src/server/agents/migration-schema.js";
import { AgentOrchestrator } from "../src/server/agents/agent-orchestrator.js";
import { TimeMachine } from "../src/server/versioning/time-machine.js";
import { EventsDb } from "../src/server/db/events-db.js";
import { StudioServer, type StudioServerOptions } from "../src/server/studio-server.js";
import { inspectArchive, migrationBrand, readMigrationBuild } from "../src/server/agents/site-source.js";
import { installMedia, readMedia } from "../src/server/agents/migration-media.js";

const logo = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h20v20Z"/></svg>';
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function fixture(image = logo, extra = "", seo = "") {
  const entries: Record<string, string | Buffer> = {
    ...(seo ? { "example/src/components/Seo.astro": seo } : {}),
    "example/src/pages/index.astro":
      '---\nconst title = "Flowers";\nconst navItems = [{ label: "Team", href: "/about" }];\nconst faqs = [{question: "When?", answer: "Spring"}];\n---\n<Banner title="Flower shop" /><main class="bg-floral"><h1>Welcome</h1><img src="/logo.svg"></main>',
    "example/src/pages/about.astro": `<h1>About</h1><a href="https://help.example.org/tips"><h3>Help</h3>More</a><a href="https://ignored.example.org/">Skip</a><form><select required><option disabled selected value="">Choose</option></select></form>${extra}`,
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
async function upload(zip: Buffer, selected: string[], message = "approved", rehearsal = "", privateDraft = false) {
  const body = new FormData();
  body.set("manifest", JSON.stringify({ selected, message, ...(rehearsal ? {rehearsal} : {}) }));
  body.set("archive", new Blob([new Uint8Array(zip)]), "site.zip");
  const request = new Response(body);
  return readMigrationBuild(Buffer.from(await request.arrayBuffer()), request.headers.get("content-type")!, privateDraft);
}

test("Faithful ZIPs generate stable local CSS and retain repeated styles without executing theme code", async () => {
  const chunk = '<section class="container mx-auto bg-mint md:grid-cols-[1.1fr_0.9fr] px-6 py-4 text-3xl md:text-5xl">' +
    '<table class="w-full border-collapse"><tr><td class="p-4">A</td><td class="p-4">B</td></tr></table>' +
    '<textarea class="w-full px-4">private-value</textarea><div class="bg-[url(unsafe)]"></div></section>';
  const zip = fixture(logo, chunk);
  const report = await inspectArchive(zip);
  const sheet = report.media!.find(f => f.stylesheet)!;
  assert.match(sheet.url, /^\/static\/migrated\/utilities-[a-f0-9]{24}\.css$/);
  assert.match(report.reference, /Layout order /);
  assert.match(report.reference, /td p-4/);
  assert.doesNotMatch(report.reference, /private-value|unsafe/);
  const read = await upload(zip, [sheet.url]);
  const css = read.files[0].data.toString();
  assert.match(css, /grid-template-columns:\s*1\.1fr 0\.9fr/);
  assert.match(css, /@media \(min-width: 768px\)/);
  assert.match(css, /\.bg-mint/);
  assert.doesNotMatch(css, /@import|url\(|unsafe|never execute|private-value/i);
  assert.ok(migrationPrompt(report.reference, [], [sheet], true).includes(sheet.url + ". Link it"));
  assert.equal(readMedia("public/injected.css", Buffer.from(css)), undefined);
  const root = mkdtempSync(join(tmpdir(), "migration-css-"));
  try {
    installMedia(root, read.files);
    assert.equal(readFileSync(join(root, sheet.url), "utf8"), css);
    assert.throws(() => installMedia(root, [{ ...read.files[0], data: Buffer.from("changed") }]));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Migration naming accepts one literal brand, never executable templates or conflicting values", () => {
  assert.ok(defaultProjectName("My ALOHA Site"));
  assert.equal(defaultProjectName("My ALOHA Site Redesign"), false);
  assert.equal(defaultProjectName("Flower Shop"), false);
  const meta = (s: string) => '<meta content="' + s + '" property="og:site_name">';
  assert.equal(migrationBrand(meta("Café &amp; Flowers")), "Café & Flowers");
  for (const s of ["<%= settings %>", "{{name}}", "https://bad.example", "token ABCD", "a\u202eb", "x".repeat(81)])
    assert.equal(migrationBrand(meta(s)), undefined);
  assert.equal(migrationBrand('<head><% if desc then %><meta name="description" content="<%= desc %>"><% end %>' + meta("Flower Shop") + "</head>"), "Flower Shop");
  assert.equal(migrationBrand(meta("One") + meta("Two")), undefined);
  assert.equal(migrationBrand("<body>" + meta("Ignored")), undefined);
});

test("Astro and Tailwind references keep local media and reject changed and unsafe files", async () => {
  const zip = fixture();
  const report = await inspectArchive(zip);
  assert.match(report.reference, /bg-floral \/petals.png/);
  assert.match(report.reference, /Navigation: Team → \/about/);
  assert.match(report.reference, /FAQ: When\? Spring/);
  assert.match(report.reference, /banner title: Flower shop/);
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
    const zip = fixture(logo, '<iframe title="Interview" src="https://player.vimeo.com/video/1234567"></iframe>');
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
    let staged = false;
    let suffix = "";
    const fake = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      if (!prompts.length)
        staged = existsSync(join(repo, second.url)) && !(await timeMachine.hasWorkspaceChanges(true));
      prompts.push(raw);
      const answer = {
        summary: "Rebuilt homepage",
        files: [{ path: "views/index.etlua", content: '<img alt="Petals" src="' + second.url + '">' + suffix },
          { path: "views/layout.etlua", content: '<head><meta property="og:site_name" content="Petals"></head>' }],
      };
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
    });
    let origin = "";
    let lastTree = "";
    const preferences = { notes: {}, repairLimit: 0 };
    const orchestrator = new AgentOrchestrator({
      timeMachine,
      eventsDb,
      toolsDir: root,
      dataInspector: { listTables: () => [] },
      quality: {
        preferences: () => preferences,
        latest: () => ({tree:lastTree,passed:false,repairable:true}),
        state: () => ({ preferences, facts: {} }),
        reserveCall() {},
      },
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
    let project = "My ALOHA Site";
    const server = new StudioServer({
      getSiteConfig: () => ({ siteName: project }),
      saveSiteConfig: (c: {siteName: string}) => { project = c.siteName; },
      host: "127.0.0.1",
      port: 0,
      toolsDir: root,
      webDistDir: web,
      eventsDb,
      orchestrator,
      timeMachine,
      getStudioOriginUrl: () => origin,
      studioAuth: { detectHttps: () => false, authenticateCookieHeader: () => ({ authMode: "dev", role: "admin" }) },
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
        '<head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="./styles.css"></head><body><script type="module" src="./test.js"></script>',
      );
      writeFileSync(
        join(web, "test.js"),
        'import {migrateSite} from "./dialog.js";migrateSite({siteName:"My ALOHA Site",publishMode:"safe",agentConfig:{adapter:"direct-llm"}},m=>document.body.textContent=m)',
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
      assert.equal(
        await page.evaluate(() => document.querySelector("dialog")!.scrollWidth <= innerWidth),
        true,
      );
      await page.click("#mi-destinations");
      await page.uncheck('[data-outbound="1"]');
      const player = page.getByLabel("Click-to-load player", { exact: false });
      assert.ok(await player.isChecked());
      await player.uncheck();
      await page.fill("#mi-recipient", "team@example.invalid");
      assert.ok(await page.isChecked("#mi-match"));
      assert.equal(await page.innerText("#mi-next"), "Review brief");
      await page.click("#mi-next");
      assert.ok(await page.isChecked("#mi-project-name"));
      await page.uncheck("#mi-project-name");
      assert.doesNotMatch(await page.inputValue("#mi-brief"), /static og:site_name/);
      await page.check("#mi-project-name");
      const brief = await page.inputValue("#mi-brief");
      assert.ok(brief.startsWith("Migrate the approved parts"));
      assert.match(brief, /static og:site_name/);
      assert.match(brief, /Faithful migration/);
      assert.match(brief, /db.NULL.*Never pass Lua nil/);
      assert.doesNotMatch(brief, /player\.vimeo\.com|1234567|approved player/);
      assert.match(brief, /notify_contact\("team@example.invalid"\)/);
      assert.ok(brief.includes("https://help.example.org/tips") && !brief.includes("ignored.example.org"));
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
      assert.equal(project, "Petals");
      assert.ok(staged, "Media must exist before the first agent request and not count as agent edits");
      assert.ok(prompts[0].includes(second.url));
      assert.doesNotMatch(prompts[0], /iVBORw0K/);
      assert.match(timeMachine.readRepoFile("views/index.etlua"), /Petals/);
      assert.deepEqual(
        execFileSync("git", ["--git-dir", gitDir, "show", "HEAD:" + second.url.slice(1)]),
        png,
      );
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
      assert.match(prompts[0], /AFTER browser journeys/);
      assert.match(prompts[0], /last_insert_rowid/);
      const id = "migration:test-repair";
      const head = () => execFileSync("git",["--git-dir",gitDir,"rev-parse","HEAD"],{encoding:"utf8"});
      const before = head();
      const repairs: unknown[] = [];
      preferences.repairLimit = 1;
      timeMachine.options.checkRelease = async (_dir, tree) => {
        lastTree = tree;
        orchestrator.checkStage("Checking database and offline tests");
        repairs.push(orchestrator.getProgress(id)?.repair);
        throw new CheckFailure("Offline checks failed. CHECK constraint failed: ok = 1");
      };
      const empty = await orchestrator.enqueueRun({trigger:"user-prompt",migration:true,requestId:"migration:no-edits",
        prompt:"Migrate a project",draftOnly:true,migrationMedia:[extra]});
      assert.equal(empty.ok,false);
      assert.match(empty.errorMessage!,/did not change any project files/);
      assert.deepEqual(repairs,[]);
      assert.equal(head(),before);
      assert.ok(!existsSync(join(repo,extra.url)));
      assert.ok(!(await timeMachine.hasWorkspaceChanges()));
      suffix = "<p>Updated</p>";
      const comparison = [{path:"/",schemas:["WebSite"]}];
      const kept = await orchestrator.enqueueRun({trigger:"user-prompt",migration:true,requestId:id,migrationChecks:comparison,
        prompt:"Migrate a project",draftOnly:true,migrationMedia:[extra]});
      assert.equal(kept.ok,false);
      assert.match(kept.errorMessage!,/^Draft kept in preview. Database check failed/);
      assert.deepEqual(repairs,[undefined,{attempt:1,limit:1,reason:"Database check failed."}]);
      assert.equal(orchestrator.getProgress(id),undefined);
      assert.equal(head(),before);
      assert.equal(await timeMachine.matchesReport(lastTree),true);
      assert.ok(existsSync(join(repo,extra.url)) && !existsSync(join(published,extra.url)));
      assert.ok(await timeMachine.hasWorkspaceChanges());
      assert.equal(project,"Petals");
      assert.equal(orchestrator.currentMigrationChecks(),undefined);
      let comparisons = 0;
      timeMachine.options.checkRelease = async () => {
        comparisons++;
        assert.deepEqual(orchestrator.currentMigrationChecks(),comparison);
      };
      await orchestrator.testDraft(false);
      assert.equal(orchestrator.currentMigrationChecks(),undefined);
      suffix = "<p>Repaired</p>";
      await orchestrator.testDraft(true,false,"stale").then(
        ()=>assert.fail("stale repair accepted"), e=>assert.match(e.message,/changed/));
      let repair = false;
      timeMachine.options.checkRelease = async (_dir,tree) => {
        lastTree = tree;
        comparisons++;
        assert.deepEqual(orchestrator.currentMigrationChecks(),comparison);
        if (!repair) { repair = true; throw new CheckFailure("UI checks failed"); }
      };
      await orchestrator.testDraft(true);
      assert.equal(comparisons,3);
      assert.equal(orchestrator.currentMigrationChecks(),undefined);
      timeMachine.options.checkRelease = async () => {
        assert.equal(orchestrator.currentMigrationChecks(),undefined);
      };
      await orchestrator.testDraft(false);
    } finally {
      await browser.close();
      if (origin) await server.stop();
      fake.close();
      eventsDb.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("Import only referenced static Astro URLs and offer separate consent-gated video players", async () => {
  const id = "12345678-9012-4abc-8def-123456789012";
  const watch = "https://www.srf.ch/play/tv/doc/video/story?urn=urn:srf:video:" + id;
  const embed = "https://www.srf.ch/play/embed?urn=urn:srf:video:" + id;
  const component = [
    "---",
    'const url = "' + watch + '";',
    "const frame = '" + embed + "';",
    'const more = "https://team.example.org/about";',
    'const hidden = "https://private.example.org/internal";',
    'const dynamic = "https://computed.example.org/" + key;',
    'const signed = "' + embed + '&key=12345";',
    "---",
    '<iframe title="Film" src={frame}></iframe><a href={url}>Watch</a>',
    '<a href={more}>About</a><a href={dynamic}>Other</a>',
    '<a hidden href={hidden}>Hidden</a><iframe src={signed}></iframe>',
    '<iframe src="https://unknown.example.org/watch">Ignored</iframe>',
    '<iframe src="https://player.vimeo.com/video/123" srcdoc="other"></iframe>',
    '<a href="' + watch + '&ref=private">Bad</a>',
    '<iframe src="' + embed.replace("www.srf.ch", "www.srf.ch.example.org") + '"></iframe>',
    '<iframe src="https://www.youtube-nocookie.com/embed/aZ_3-678901"></iframe>',
  ].join("\n");
  const r = await inspectArchive(fixture(logo, "", component));
  const pairs = r.externalLinks!;
  assert.deepEqual(pairs.filter(p => p.kind), [
    { kind: "player", label: "Film", url: embed },
    { kind: "player", label: "Video", url: "https://www.youtube-nocookie.com/embed/aZ_3-678901" },
  ]);
  assert.ok(pairs.some(p => !p.kind && p.url === watch && p.label === "Watch"));
  assert.ok(pairs.some(p => p.url === "https://team.example.org/about"));
  assert.doesNotMatch(r.reference, /https:|urn:srf:video|Ignored/);
  const brief = migrationPrompt(r.reference, [], [], true, pairs);
  assert.match(brief, /explicitly clicks/);
  assert.ok(brief.includes(watch) && brief.includes(embed));
  assert.doesNotMatch(brief, /private\.example|computed\.example|unknown\.example|srf\.ch\.example|ref=private|key=12345|player\.vimeo/);
  const linksOnly = migrationPrompt(r.reference, [], [], true, pairs.filter(p => !p.kind));
  assert.ok(linksOnly.includes(watch) && !linksOnly.includes(embed));
});

test("Migration normalises supported video addresses and asks for declared click-to-load controls", async () => {
  const html = [
    '<iframe src="https://www.youtube.com/embed/aZ_3-678901"></iframe>',
    '<button data-aloha-player-url="https://player.vimeo.com/video/1234">Play</button>',
    '<button data-aloha-player data-src="https://player.vimeo.com/video/42?token=secret">Bad</button>',
    '<a href="https://www.youtube.com/watch?v=aZ_3-678901">Watch</a>',
  ].join("");
  const report = await inspectArchive(fixture(logo,html));
  const links = report.externalLinks!;
  assert.deepEqual(links.filter(l=>l.kind==="player").map(l=>l.url), [
    "https://www.youtube-nocookie.com/embed/aZ_3-678901", "https://player.vimeo.com/video/1234"
  ]);
  assert.ok(links.some(l=>l.url==="https://www.youtube.com/watch?v=aZ_3-678901" && !l.kind));
  const prompt = migrationPrompt(report.reference, [], [], true, links);
  assert.match(prompt, /data-aloha-player-url/);
  assert.doesNotMatch(prompt, /token=secret|youtube\.com\/embed/);
});

test("Astro class templates retain literal utilities and boolean prop defaults without executing expressions", async () => {
  const extra = '<a class={`px-3 font-medium ${check(path) ? "text-green" : "text-red"}`}>Page</a>';
  const component = '---\nconst { centered = true, filled = false } = Astro.props;\n---\n' +
    '<div class={`max-w-3xl ${centered ? \'mx-auto text-center\' : \'ml-0\'}`}>' +
    '<p class={`${filled ? "bg-yellow" : "bg-white"}`}>Page</p></div>';
  const result = await inspectArchive(fixture(logo, extra, component));
  assert.match(result.reference, /div max-w-3xl mx-auto text-center/);
  assert.match(result.reference, /p bg-white/);
  assert.match(result.reference, /a px-3 font-medium/);
  assert.doesNotMatch(result.reference, /ml-0|bg-yellow|text-green|text-red|check\(path\)|Astro\.props/);
});

test("A first ZIP keeps late responsive styles without inventing accent bars or copying unsafe classes", async () => {
  const cards = Array.from({length:16}, (_, i)=>'<div class="p-'+i+'">Service</div>').join("");
  const fixtureZip = fixture(logo, cards + '<div class="relative bg-white rounded-lg shadow-md p-6 md:grid-cols-[1.1fr_0.9fr]">' +
    '<img class="h-32 md:mr-8" src="/logo.svg"><h3 class="text-2xl font-semibold leading-tight">Service</h3>' +
    '<p class="italic text-teal-dark text-xl md:text-2xl bg-[url(hidden)] text-secret-value">Hello</p>' +
    '<a class="hidden sm:inline">Home</a><span class="border-l-4 border-teal-light">Real border</span></div>');
  const result = await inspectArchive(fixtureZip);
  assert.match(result.reference, /\d+:div relative bg-white rounded-lg shadow-md p-6 md:grid-cols-\[1\.1fr_0\.9fr\]/);
  assert.match(result.reference, /img h-32 md:mr-8/);
  assert.match(result.reference, /h3 text-2xl font-semibold leading-tight/);
  assert.match(result.reference, /p italic text-teal-dark text-xl md:text-2xl/);
  assert.match(result.reference, /a hidden sm:inline/);
  assert.match(result.reference, /span border-l-4 border-teal-light/);
  assert.doesNotMatch(result.reference, /url\(hidden\)|text-secret-value/);
  assert.match(migrationPrompt(result.reference, [], [], true), /coloured top or side bars/);
  assert.doesNotMatch(migrationPrompt(result.reference, [], [], false), /coloured top or side bars/);
});

test("Faithful imports identify local share images and article metadata without source scripts", async () => {
  const archive = fixture(logo,
    '<Layout type="article"><meta name="description" content="Seasonal guide">' +
    '<meta property="og:image" content="/cover.jpg"><meta name="twitter:card" content="summary_large_image">' +
    '<meta name="twitter:image" content="/other.png?hidden=value"><meta property="og:image" content="//outside.org/x.jpg"></Layout>',
    '---\nconst { image = "/petals.png", type = "website" } = Astro.props;\n---\n<script>privateScript()</script>',
  );
  const { reference } = await inspectArchive(archive);
  assert.match(reference, /Default social image: \/petals.png/);
  assert.match(reference, /Social image: \/cover.jpg/);
  assert.match(reference, /og:type: article/);
  assert.match(reference, /description: Seasonal guide/);
  assert.match(reference, /twitter:card: summary_large_image/);
  assert.doesNotMatch(reference, /privateScript|outside\.org|other\.png|hidden=value/);
  const brief = migrationPrompt(reference, [], [], true);
  assert.match(brief, /approved local media for og:image/);
  assert.match(brief, /Keep existing journal pages/);
  assert.doesNotMatch(migrationPrompt(reference, [], [], false), /approved local media for og:image/);
});

test("Review anchor labels separately, keep select defaults and install the optional Inter license", async () => {
  const zip = fixture(
    logo,
    `<style>body{font-family:Inter,sans-serif}</style>
    <a href="http://ignored.test">Insecure</a><a href="https://user:pass@ignored.test/">User</a>
    <a href="https://ignored.test/reset/link">Reset</a><a href="https://ignored.test/?key=private">Query</a>
    <a href="https://ignored.test/#private">Fragment</a><a href="https://intranet.local/">Private</a>`,
  );
  const result = await inspectArchive(zip);
  assert.deepEqual(result.externalLinks, [
    { label: "Help", url: "https://help.example.org/tips" },
    { label: "Skip", url: "https://ignored.example.org/" },
  ]);
  assert.doesNotMatch(result.reference, /https:|user:pass/);
  assert.match(result.reference, /Select required\nOption empty placeholder disabled selected\nChoose/);
  const font = result.media!.find((m) => m.bundled)!;
  const brief = migrationPrompt(result.reference, [], [font], true, result.externalLinks);
  assert.ok(brief.includes("@font-face") && brief.includes(font.url));
  assert.throws(() => migrationPrompt("", [], [], true, [], "a@test.org\nbcc:c@test.org"));
  const root = mkdtempSync(join(tmpdir(), "font-"));
  try {
    const { files } = await upload(zip, [font.url]);
    installMedia(root, files);
    assert.equal(readFileSync(join(root, font.url)).subarray(0, 4).toString(), "wOF2");
    assert.match(readFileSync(join(root, "static/migrated/Inter-OFL.txt"), "utf8"), /SIL Open Font License/);
    await assert.rejects(upload(fixture(), [font.url]));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test(
  "Contact notice sends only a fixed message to a single address",
  { skip: !process.env.CI && !!spawnSync("luajit", ["-v"]).error },
  () => {
    execFileSync("luajit", [
      "-e",
      String.raw`
    package.path = "lua/?.lua;" .. package.path
    package.loaded["aloha.util"] = {trim=function(s) return s end}
    local calls = 0
    package.loaded["aloha.bridge"] = {post=function(path, payload)
      calls = calls+1
      assert(path=="/internal/mail/send" and payload.to=="qa@example.invalid")
      assert(payload.text and not payload.text:find("DETAILS") and not payload.cc and not payload.headers)
      return {status="logged_local"}
    end}
    local mail = require("aloha.mail")
    assert(not mail.notify_contact("a@test.org,b@test.org"))
    assert(not mail.notify_contact("a@test.org\nbcc:b@test.org"))
    assert(mail.notify_contact("qa@example.invalid","DETAILS").status=="logged_local")
    assert(calls==1)
  `,
    ]);
  },
);

test("aloha-ui selects a required option by value on mobile and desktop", { timeout: 60000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "select-"));
  const socket = join(root, "preview.sock");
  const server = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><html lang="en"><title>Contact</title><meta name="viewport" content="width=device-width,initial-scale=1">
    <label>Topic <select required onchange="document.querySelector('output').textContent=this.value"><option value="" selected disabled>Choose</option><option value="support">Help</option></select></label><output></output></html>`);
  });
  try {
    await new Promise<void>((done) => server.listen(socket, done));
    writeFileSync(
      join(root, "ui-checks.json"),
      JSON.stringify([{ path: "/", steps: [{ select: "select", value: "support" }, { text: "support" }] }]),
    );
    await new Promise<void>((done, fail) =>
      execFile(
        process.execPath,
        [resolve("scripts/aloha-ui.mjs"), socket, "--flow", "1"],
        { cwd: root, timeout: 50000 },
        (err) => (err ? fail(err) : done()),
      ),
    );
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Responsive journeys find visible duplicates and keep ambiguous actions strict", { timeout: 75000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "responsive-journey-"));
  const socket = join(root, "preview.sock");
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(`<!doctype html><html lang="en"><title>Programme</title><meta name="viewport" content="width=device-width,initial-scale=1">
      <style>a,button{display:inline-block;padding:16px;min-height:44px}</style>
      <meta name="robots" content="index, follow"><script type="application/ld+json">${req.url === '/empty' ? '' : '{"@type":"WebSite"}'}</script>
      <header hidden><span class="brand">Festival</span><a href="/shows">Shows</a></header>
      ${req.url === "/overflow" ? '<button id="nav" style="position:absolute;left:360px">Menu</button><div style="overflow-x:auto"><table><tr><th>Title</th></tr></table></div>' : ""}
      <main><h1 class="brand">Festival</h1>
      <nav><a href="/shows">All shows</a></nav>
      <span hidden class="detail">Evening programme</span>
      ${req.url === "/shows" ? '<h2 class="detail">Evening programme</h2>' : ''}
      <button>Book</button><button>Cancel</button><span hidden>Hidden only</span></main>
      <footer><a href="/shows">Shows</a></footer>
      ${req.url?.endsWith("timed") ? '<form><label for="website">Website</label><input id="website" name="website" tabindex="-1" hidden>' +
        (req.url === "/timed" ? '<input type="hidden" name="form_start">' : "") + '</form>' : ""}</html>`);
  });
  const run = (plan: object, checks: unknown[] = []) => {
    writeFileSync(join(root, "ui-checks.json"), JSON.stringify([{ path: "/", ...plan }]));
    return new Promise<void>((done, fail) => execFile(
      process.execPath, [resolve("scripts/aloha-ui.mjs"), socket, "--flow", "1"],
      { cwd: root, timeout: 20000, env:{...process.env, ALOHA_IMPORT_CHECKS: JSON.stringify(checks)} },
      (err, stdout, stderr) => err ? fail(Error(stdout + stderr)) : done(),
    ));
  };
  try {
    await new Promise<void>(done => server.listen(socket, done));
    await run({ steps: [
      { visible: ".brand" }, { text: "Festival" }, { click: "a[href='/shows']" },
      { visible: ".detail" }, { text: "Evening programme" },
    ], visible: ".detail", text: "Evening programme" },[{path:"/",schemas:["WebSite"],robots:true,menu:true}]);
    await assert.rejects(run({path:"/overflow",text:"Festival"},[
      {path:"/empty",schemas:["WebSite"]},{path:"/shows",schemas:["BreadcrumbList"]}
    ]), e=>e instanceof Error && /empty JSON-LD/.test(e.message) && /missing JSON-LD BreadcrumbList/.test(e.message) && /390px/.test(e.message));
    const timed={path:"/timed",schemas:[],trapTiming:true,trapLabel:"Website"};
    await run({text:"Festival"},[timed]);
    await assert.rejects(run({text:"Festival"},[{...timed,path:"/untimed"}]),/restore hidden form_start field/);
    await assert.rejects(run({text:"Festival"},[{path:"/",schemas:["WebSite","BreadcrumbList"],trap:true}]),
      /missing JSON-LD BreadcrumbList.*missing offscreen spam trap/);
    await assert.rejects(run({text:"Festival"},[{path:"/empty",schemas:["WebSite"]}]), /empty JSON-LD/);
    await assert.rejects(run({text:"Festival"},[{path:"/",schemas:["WebSite"],schemaShape:["headline=page title","image=URL string","about=Service","makesOffer=array"],scrollTable:true,footerSpacing:["pt-8"],trapLabel:"Website",player:true,inheritHeading:["E-Mail"]}]),
      /headline.*image.*about.*makesOffer.*footer spacing.*h3 color.*trap label.*load button.*table/);
    await assert.rejects(run({text:"Festival"},[{path:"/overflow",schemas:["WebSite"],scrollTable:true}]),
      e=>e instanceof Error && /375px horizontal overflow.*near button\[2\]/.test(e.message) && !e.message.includes("button#nav") && !e.message.includes("restore locally scrollable"));
    await assert.rejects(run({ steps: [{ click: "button" }] }), /strict mode violation/);
    await assert.rejects(run({ steps: [{ text: "Hidden only" }] }), /Timeout.*exceeded/);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("SQL advice checks only the new row after six synthetic form submissions", () => {
  assert.ok(migrationPrompt("Form", [], [], true).includes(sqlFixtureExample));
  assert.match(migrationPrompt("Form", [], [], true), /30 steps per journey/);
  for (const previous of [0,1,6]) {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE submissions(id INTEGER PRIMARY KEY,subject TEXT); CREATE TEMP TABLE _assert(ok INTEGER CHECK(ok = 1));");
      for (let i=0;i<previous;i++) db.exec("INSERT INTO submissions(subject) VALUES('Earlier');");
      db.exec("INSERT INTO submissions(subject) VALUES('Fixture');");
      db.exec(sqlFixtureExample);
      db.exec("INSERT INTO submissions(subject) VALUES('Wrong');");
      assert.throws(() => db.exec(sqlFixtureExample), /CHECK constraint failed/);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM submissions").get()?.n,previous+2);
    } finally { db.close(); }
  }
});

test("Archive anti-spam controls retain names and relative order only inside their actual forms", async () => {
  const extra = '<input type="hidden" name="form_start" value="outside-canary">' +
    '<form><input type="hidden" name="formStartedAt" value="private-canary">' +
    '<div aria-hidden="true"><label for="field">Leave empty</label><input id="field" name="company_url" tabindex="-1" value="private-canary"></div></form>' +
    '<form><span><input type="hidden" name="form-start-time"></span></form>' +
    '<form><div aria-hidden="true"><input name="botcheck" tabindex="-1"><input type="hidden" name="hp_time"></div></form>' +
    '<form><input type="hidden" name="timestamp"><input type="hidden" name="form_start_token">' +
    '<input type="hidden" name="form_time" disabled><input type="text" name="form_start"></form>';
  const report = await inspectArchive(fixture(logo,extra));
  assert.doesNotMatch(JSON.stringify(report), /canary|form_start|form_time/);
  const check = report.checks?.find(c=>c.path==="/about");
  assert.equal(check?.trapTiming,true);
  assert.deepEqual(check?.formProtection,[
    {timing:"formStartedAt",trap:"company_url",label:"Leave empty",timingFirst:true},
    {timing:"form-start-time"},
    {trap:"botcheck",timing:"hp_time"}
  ]);
  const onlyTime = await inspectArchive(fixture(logo,'<form><input type="hidden" name="form_timestamp"></form>'));
  const standalone = onlyTime.checks?.find(c=>c.path==="/about");
  assert.equal(standalone?.trap,false);
  assert.deepEqual(standalone?.formProtection,[{timing:"form_timestamp"}]);
  assert.doesNotMatch(migrationPrompt(onlyTime.reference,[],[],true), /form_start|named website/);
});

test("Schema inventory keeps safe literal and bound facts without unrelated script data", async () => {
  const header = 'const structured = { "@context":"https://schema.org","@graph":[{"@type":"VideoObject","duration":"PT4M","url":"https://private.invalid/","token":"discard"}] }; const other={"name":"unrelated"};';
  const inline = '<script type="application/ld+json" set:html={JSON.stringify(structured)}></script>';
  const result = schemaHints(inline, header).join(" ");
  assert.match(result, /@graph VideoObject.*duration=PT4M/);
  assert.doesNotMatch(result, /unrelated|discard|private.invalid/);
  assert.deepEqual(schemaHints('<script type="application/ld+json">steal()</script>'), []);
  const page = '<nav class="hidden md:block">Home</nav><button class="md:hidden">Menu</button>' +
    '<form><div aria-hidden="true"><input name="website" tabindex="-1" value="do-not-share"></div></form>' +
    '<script type="application/ld+json">{"@type":"Article","headline":"Flowers","unrelated":"do-not-share"}</script>';
  const zip = fixture(logo, page);
  const r = await inspectArchive(zip);
  assert.match(r.reference,/JSON-LD block Article.*headline=Flowers/);
  assert.doesNotMatch(r.reference,/do-not-share/);
  assert.match(r.reference,/Spam trap/);
  const selected = [r.media![0].url];
  const plan = await upload(zip,selected,migrationPrompt(r.reference,[],[],true));
  assert.deepEqual(plan.checks?.find(c=>c.path==="/about"),{path:"/about",schemas:["Article"],robots:false,menu:false,trap:true,form:true,formProtection:[{trap:"website"}]});
  assert.equal((await upload(zip,selected,migrationPrompt("Edited",[],[],true))).checks,undefined);
  assert.equal((await upload(zip,selected,migrationPrompt(r.reference,[],[],false))).checks,undefined);
  assert.equal(checkReason("UI checks failed 320px / Horizontal overflow 345px"),"Content extends past the screen at 320px.");
  assert.equal(checkReason("Migration comparison failed. / missing JSON-LD Article"),"Missing or invalid structured data (JSON-LD).");
});

test("Cloudron launcher passes the migration plan to the UI checker only", async () => {
  const { LauncherDaemon } = await import("../src/server/launcher-daemon.js");
  const { SocketLauncherBackend } = await import("../src/server/runtime/launcher.js");
  const root = mkdtempSync(join(tmpdir(), "import-env-"));
  const socketPath = join(root, "l.sock");
  const daemon = new LauncherDaemon({
    socketPath, appUid: 2000, appGid: 2000, agentUid: 2001, agentGid: 2001,
    agentHome: root, cloudronGid: 1000, useSetpriv: false, allowedAppRoot: root, toolsRoot: root
  });
  try {
    await daemon.listen();
    const backend = new SocketLauncherBackend(socketPath);
    // The real runner must see and reject a malformed plan before starting Firefox.
    const spec = {cwd: root, args: ["--review"], command: resolve("scripts/aloha-ui.mjs"),
      env: {ALOHA_IMPORT_CHECKS: "{}"}, timeoutMs: 8000};
    const result = await backend.runShortTask(spec);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /Invalid migration comparison plan/);
    mkdirSync(join(root, "bin"));
    const command = join(root, "bin", "check-env");
    writeFileSync(command, "#!" + process.execPath + "\nprocess.exit('ALOHA_IMPORT_CHECKS' in process.env ? 1 : 0)", {mode: 0o755});
    assert.equal((await backend.runShortTask({...spec, command})).exitCode, 0);
  } finally {
    await daemon.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Migration proof is required and survives verbose touch diagnostics", async () => {
  const { browserSummary } = await import("../src/server/quality.js");
  const proof = "PASS Migration comparison on 9 routes";
  assert.throws(() => browserSummary(["PASS 320 /"], 9), CheckFailure);
  assert.throws(() => browserSummary([proof], 10), CheckFailure);
  assert.equal(browserSummary(["PASS 320 /"], 0), "PASS 320 /");
  const summary = browserSummary(["x".repeat(3900), proof], 9);
  assert.ok(summary.startsWith(proof));
  assert.equal(summary.length, 3000);
  assert.equal(checkReason("Visual layout review failed. FIX: 768px broken words"), "Visual layout review failed at 768px.");
  assert.equal(checkReason("Migration comparison did not run."), "Source comparison did not run.");
  assert.ok(migrationPrompt("Site", [], [], true).includes("Verify that each rendered script parses as JSON"));
});

test("Faithful plans retain scroll, footer, player, labels and structured arrays",async()=>{
  const extra = '<footer class="pt-16 pb-8"></footer><div class="overflow-x-auto"><table><tr><th>Offer</th></tr></table></div>'+
    '<h3 class="text-lg">Office</h3><form><div aria-hidden="true"><label for="website">Your site</label><input name="website" tabindex="-1"></div></form>'+
    '<iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe>'+
    '<script type="application/ld+json">{"@graph":[{"@type":"WebPage","about":["First","Second"],"areaServed":"Here"},{"@type":"LocalBusiness","makesOffer":[{"@type":"Offer"}]}]}</script>';
  const zip=fixture(logo,extra);
  const report=await inspectArchive(zip);
  const c=report.checks?.find(c=>c.path==="/about")!;
  assert.equal(c.trapLabel,"Your site");
  assert.equal(c.form,true);
  assert.equal(c.trapTiming,undefined);
  const timed = await inspectArchive(fixture(logo,extra.replace("</form>",'<input type="hidden" name="form_start"></form>')));
  assert.equal(timed.checks?.find(c=>c.path==="/about")?.trapTiming,true);
  assert.deepEqual(c.footerSpacing,["pt-16","pb-8"]);
  assert.deepEqual(c.inheritHeading,["Office"]);
  assert.ok(c.scrollTable);
  assert.ok(c.player);
  const chosen=[report.media![0].url];
  const approved=await upload(zip,chosen,migrationPrompt(report.reference,[],[],true,report.externalLinks));
  const declined=await upload(zip,chosen,migrationPrompt(report.reference,[],[],true,[]));
  assert.equal(approved.checks?.find(c=>c.path==="/about")?.player,true);
  assert.equal(declined.checks?.find(c=>c.path==="/about")?.player,undefined);
  assert.doesNotMatch(JSON.stringify(approved.checks),/youtube/);
  assert.deepEqual(c.schemaShape,["about=First","about=Second","makesOffer=array","WebPage.areaServed"]);
  const data=schemaHints('<script type="application/ld+json" set:html={JSON.stringify({"@type":"WebSite","headline":title,"image":imageUrl,"about":["Test"]})}></script>',"").join("");
  assert.match(data,/headline=page title.*image=URL string.*about=Test/);
});

test("Local presentation rules omit external assets and active selectors",async()=>{
  const {presentationStyles}=await import("../src/server/agents/migration-styles.js");
  const css=await presentationStyles(['@import "bad"; @media (max-width:600px){.hero{padding:1rem;background:url(//bad);font-size:18px}} .hero[x]{color:red} .note{background:image-set("bad" 1x);color:blue}']);
  assert.match(css!.data.toString(),/padding:1rem/);
  assert.doesNotMatch(css!.data.toString(),/bad|import|url|red|image-set/);
  const folder=mkdtempSync(join(tmpdir(),"layout-"));
  try {installMedia(folder,[css!]);} finally {rmSync(folder,{recursive:true,force:true});}
});

test("A PHP gate generates an anonymous route check without forwarding PHP or PIN values",async()=>{
  const zip=execFileSync("python3",["-c",`
import zipfile,io,sys
buf=io.BytesIO()
with zipfile.ZipFile(buf,"w") as z:
 z.writestr("site/public/index.php", '<?php $secret="0000"; ?><h1>Welcome</h1><form><input inputmode="numeric" name="access_code[]" value="1234"></form>')
 z.writestr("site/grundlagen/index.html","Unrelated")
 z.writestr("site/public/verwaltung.php","Admin page")
 z.writestr("site/storage/list.csv","guest")
sys.stdout.buffer.write(buf.getvalue())
`]);
  const r=await inspectArchive(zip);
  assert.equal(r.gate,true);
  assert.deepEqual(r.checks,[{path:"/",schemas:[],gate:true}]);
  assert.doesNotMatch(r.reference,/0000|1234|Unrelated|Admin page|guest/);
});

test("Only an approved private rehearsal with an unambiguous local subpage enables login checks", async()=>{
  const source = (mixed=false) => execFileSync("python3",["-c",[
    "import zipfile,io,sys",
    "buf=io.BytesIO()",
    "with zipfile.ZipFile(buf,'w') as z:",
    " z.writestr('site/public/index.php',sys.stdin.read())",
    " z.writestr('site/public/gallery/index.php','<h1>Gallery</h1>')",
    " z.writestr('site/public/logo.svg',"+JSON.stringify(logo)+")",
    "sys.stdout.buffer.write(buf.getvalue())",
  ].join("\n")],{input:(mixed?'<a href="/gallery/">Public link</a>':'')+
    '<form><input inputmode="numeric" name="access_code[]"></form><a href="/gallery/">Gallery</a>'+
    '<p>Use synthetic example code 2345 exclusively for this private test</p>'});
  const zip=source();
  const report=await inspectArchive(zip);
  assert.equal(report.gatedPath,"/gallery/");
  assert.deepEqual(report.checks?.map(c=>c.path),["/"]);
  assert.equal((await inspectArchive(source(true))).gatedPath,undefined);
  const assets=report.media!.map(m=>m.url);
  const decide=(code:string)=>migrationPrompt(report.reference,[rehearsalDecision(code,report.gatedPath)],[],true);
  const approved=decide("5678");
  assert.deepEqual((await upload(zip,[],approved,"5678",true)).checks?.[0]?.rehearsal,{code:"5678",path:"/gallery/"});
  assert.deepEqual((await upload(zip,assets,approved,"5678",true)).checks?.[0]?.rehearsal,{code:"5678",path:"/gallery/"});
  for (const result of [
    await upload(zip,assets,approved,"5678",false),
    await upload(zip,assets,approved,"2345",true),
    await upload(zip,assets,approved,"",true),
    await upload(zip,assets,migrationPrompt(report.reference,[],[],true),"2345",true),
    await upload(zip,assets,decide("invalid"),"invalid",true)
  ]) assert.equal(result.checks?.[0]?.rehearsal,undefined);
});

test("A private gate checks denial and protected navigation on the disposable socket only", {timeout:150000},async()=>{
  const root=mkdtempSync(join(tmpdir(),"private-rehearsal-"));
  mkdirSync(join(root,"checks"));
  const socket=join(root,"checks/test.sock");
  let variant="single", posts=0;
  const server=createServer(async (req,res)=>{
    const good=req.headers.cookie?.includes("approved=yes");
    res.setHeader("content-type","text/html");
    if(req.method==="POST"){
      posts++;
      const data=[];
      for await(const part of req)data.push(part);
      const correct=new URLSearchParams(Buffer.concat(data).toString()).getAll("digit").join("")==="5678";
      if((correct && variant!=="reject") || variant==="bypass") res.setHeader("set-cookie","approved=yes; Path=/; HttpOnly; Secure");
      return res.writeHead(303,{location:"/"}).end();
    }
    const head='<!doctype html><html lang="en"><title>Welcome</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>input,button,a{display:block;box-sizing:border-box;width:120px;height:44px}</style>';
    if(req.url==="/gallery/"){
      if(!good && variant!=="public")return res.writeHead(302,{location:"/"}).end();
      if(variant==="broken")return res.writeHead(404).end();
      return res.end(head+"<h1>Gallery</h1></html>");
    }
    if(good) return res.end(head+'<h1>Private</h1><a href="/gallery/">Photos</a></html>');
    return res.end(head+'<h1>Welcome</h1><form method="post" action="/unlock">'+
      '<input name="digit" inputmode="numeric" aria-label="code">'.repeat(variant==="split"?4:1)+
      '<button>Enter</button></form></html>');
  });
  const run=async (target=socket)=>new Promise<void>((done,fail)=>execFile(process.execPath,[resolve("scripts/aloha-ui.mjs"),target,"--quick","/"],
    {cwd:root,timeout:35000,env:{...process.env,ALOHA_IMPORT_CHECKS:JSON.stringify([{path:"/",schemas:[],gate:true,rehearsal:{code:"5678",path:"/gallery/"}}])}},
    (err,stdout,stderr)=>{
      if (/5678|1678/.test(stdout+stderr)) return fail(Error("Synthetic code in diagnostics"));
      if (err) return fail(Error(stderr.slice(0,500)));
      if(!stdout.includes("PASS Private gate rehearsal"))return fail(Error("Missing rehearsal proof"));
      done();
    }));
  try{
    await new Promise<void>(done=>server.listen(socket,done));
    await run();
    variant="split";
    await run();
    assert.equal(posts,4);
    variant="public";
    await assert.rejects(run(),/protect the imported subpage/);
    assert.equal(posts,4);
    variant="bypass";
    await assert.rejects(run(),/reject the incorrect/);
    variant="reject";
    await assert.rejects(run(),/accept the approved/);
    variant="broken";
    await assert.rejects(run(),/serve the protected subpage/);
    await new Promise<void>(done=>server.close(()=>done()));
    const preview=join(root,"preview.sock");
    await new Promise<void>(done=>server.listen(preview,done));
    const before=posts;
    await assert.rejects(run(preview),/Invalid private gate check/);
    assert.equal(posts,before);
  } finally {
    server.close();
    rmSync(root,{recursive:true,force:true});
  }
});
