import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Quality } from "../src/server/quality.js";
import { firefox } from "playwright-core";
import { accountStatus, buildCliInvocation } from "../src/server/agents/cli-adapters.js";
import { reviewScreenshots } from "../src/server/agents/visual-review.js";
import { createAlohaPlatform } from "../src/server/index.js";
import { LocalDirectRuntimeBackend } from "../src/server/runtime/launcher.js";

function setup() {
  const root = mkdtempSync(join(tmpdir(), "aloha-account-"));
  const tools = join(root, "tools");
  const home = join(root, "agent-home");
  mkdirSync(join(tools, "bin"), { recursive: true });
  const codex = join(tools, "bin/codex");
  writeFileSync(codex, `#!/bin/sh
set -eu
if env | grep -Eq '^(ANTHROPIC|OPENAI|GEMINI|GOOGLE_GEMINI|CODEX|ALOHA_KERNBOX)_'; then exit 81; fi
if [ "$1" = "--version" ]; then echo "codex-cli 1.0.1"; exit 0; fi
if [ "$1" = "logout" ]; then
  echo 'Not logged in' > "$HOME/login"
  exit 0
fi
if [ "$1 $2" = "login --device-auth" ]; then
  echo https://example.invalid/device
  read -r value
  [ "$value" = "fixture" ] && echo 'Logged in using ChatGPT' > "$HOME/login"
  exit 0
fi
if [ "$1 $2" = "login status" ]; then
  cat "$HOME/login" >&2
  exit 0
fi
[ "$1" = exec ]
echo "$@" | grep -q -- '--skip-git-repo-check'
echo "$@" | grep -q -- 'forced_login_method="chatgpt"'
if echo "$@" | grep -q -- '--model'; then exit 82; fi
if echo "$@" | grep -q -- '--image'; then
  echo "$@" | grep -q -- '--sandbox read-only'
  [ -s "$PWD/0-320.jpg" ]
  [ -s "$PWD/5-1366.jpg" ]
  [ ! -f "$PWD/app.lua" ]
  if [ -f "$HOME/needs-layout" ]; then
    echo '{"type":"item.completed","item":{"type":"agent_message","text":"FIX: Navigation crowded at 320px"}}'
    exit 0
  fi
  touch "$HOME/visual"
  echo '{"type":"item.completed","item":{"type":"agent_message","text":"PASS"}}'
  exit 0
fi
echo "$@" | grep -q 'Keep midnight blue'
if [ -f "$HOME/needs-layout" ]; then
  echo "$@" | grep -q 'Navigation crowded at 320px'
  echo '<h1>Responsive header</h1>' > views/index.etlua
  rm "$HOME/needs-layout"
elif [ -e "$HOME/tried" ]; then
  echo "$@" | grep -q 'homepage failed'
  cp "$HOME/original" app.lua
  echo '<h1>Repaired using account</h1>' > views/index.etlua
else
  cp app.lua "$HOME/original"
  touch "$HOME/tried"
  echo 'error("test failure")' > app.lua
fi
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Updated from account"}}'
`, { mode: 0o755 });
  return { root, tools, home };
}

test("CLI account mode distinguishes subscription and API credentials", async () => {
  const { root, tools, home } = setup();
  const runtime = new LocalDirectRuntimeBackend(home);
  try {
    writeFileSync(join(home, "login"), "Logged in using an API key");
    assert.equal((await accountStatus("codex", tools, root, runtime)).authenticated, false);
    writeFileSync(join(tools, "bin/claude"), '#!/bin/sh\ncat "$HOME/status"\n', { mode: 0o755 });
    for (const authMethod of ["api_key", "claude.ai"]) {
      writeFileSync(join(home, "status"), JSON.stringify({ loggedIn: true, authMethod }));
      assert.equal((await accountStatus("claude-code", tools, root, runtime)).authenticated, authMethod === "claude.ai");
    }
    const args = buildCliInvocation({ adapter: "claude-code", binaryPath: "claude", provider: "anthropic",
      prompt: "task", model: "unrelated", account: true }).args;
    assert.ok(!args.includes("--model") && args.includes("acceptEdits"));
  } finally { rmSync(root, { force: true, recursive: true }); }
});

test("ChatGPT session runs edits and retries with no proxy token, then fails closed on logout", async () => {
  const { root, home } = setup();
  const platform = await createAlohaPlatform({ dataDir: root, runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0 });
  try {
    const cfg = platform.eventsDb.getSiteConfig()!;
    const quality = new Quality(platform.eventsDb);
    const settings = quality.preferences();
    quality.save({...settings, notes:{...settings.notes, DESIGN:"Keep midnight blue"}});
    cfg.dailyBudgetUsd = 0;
    cfg.publishMode = "turbo";
    cfg.agentConfig.accountAdapter = "codex";
    cfg.agentConfig.autoReviewEnabled = false;
    platform.eventsDb.saveSiteConfig(cfg);
    let tokens = 0;
    platform.llmProxy.mintRunToken = () => { tokens++; throw Error("Unexpected API fallback"); };
    writeFileSync(join(home, "login"), "Logged in using ChatGPT");
    const run = () => platform.orchestrator.enqueueRun({ prompt: "Update heading", trigger: "user-prompt" });
    const done = await run();
    assert.ok(done.ok, done.summary);
    assert.ok(existsSync(join(home, "visual")));
    assert.equal(done.summary, "Updated from account");
    assert.equal(done.checkpoint?.agent, "codex");
    assert.equal(done.costUsd, 0);
    assert.equal(quality.state().calls,3);
    assert.equal(quality.latest()?.images.length,6);
    assert.equal(quality.latest()?.before.length,6);
    assert.match(await (await fetch(platform.liveUrl)).text(), /Repaired using account/);
    assert.equal(existsSync(join(root, "app/repo/login")), false);
    writeFileSync(join(home, "needs-layout"), "1");
    platform.eventsDb.saveSiteConfig({ ...platform.eventsDb.getSiteConfig()!, liveHeld: true });
    assert.match(await platform.orchestrator.testDraft(true), /saved in preview/);
    assert.match(readFileSync(join(root, "app/repo/views/index.etlua"), "utf8"), /Responsive header/);
    assert.match(await (await fetch(platform.liveUrl)).text(), /Repaired using account/);
    assert.equal(tokens, 0);
    writeFileSync(join(home, "login"), "Not logged in");
    const expired = await run();
    assert.equal(expired.ok, false);
    assert.match(expired.summary, /Sign in to ChatGPT/);
    assert.equal(tokens, 0);
    assert.equal(platform.eventsDb.getSiteConfig()?.publishedCommitSha, done.checkpoint?.sha);
  } finally {
    await platform.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Studio account login returns to setup and persists the selected connection", { skip: !existsSync("dist/web/index.html") }, async () => {
  const { root, home } = setup();
  const platform = await createAlohaPlatform({ dataDir: root, runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0 });
  const browser = await firefox.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 }, hasTouch: true });
    page.setDefaultTimeout(12000);
    // A sign-in URL can arrive before the lazy terminal bundle.
    let loadTerminal!: () => void;
    const ready = new Promise<void>(resolve => { loadTerminal = resolve; });
    await page.route(/\/terminal-host-[^/]+\.js$/, async route => {
      await ready;
      await route.continue();
    });
    const login = await page.request.post(platform.studioUrl + "/auth/dev-login", { data: { username: "owner" } });
    assert.equal(login.status(), 200);
    await page.goto(platform.studioUrl + "/_studio/");
    await page.click("#btn-setup");
    await page.click('[data-ob-adapter="codex"]');
    assert.equal(await page.locator("#ob-api-key").count(), 0);
    await page.click("[data-account-login]");
    try {
      await page.waitForSelector('#cli-terminal-url-slot a[href*="example.invalid/device"]');
      assert.ok(await page.locator("#btn-term-copy").isDisabled());
    } finally {
      loadTerminal();
    }
    await page.tap("#btn-term-copy");
    await page.waitForFunction(() => document.querySelector(".terminal-reader pre")?.textContent?.includes("example.invalid/device"));
    await page.tap(".terminal-reader [data-done]");
    await page.fill("#cli-terminal-input", "fixture");
    await page.press("#cli-terminal-input", "Enter");
    await page.waitForFunction(() => document.getElementById("cli-terminal-status")?.textContent === "Stopped");
    await page.click("#btn-term-close");
    await page.waitForSelector("#ob-next-btn:enabled");
    assert.equal(readFileSync(join(home, "login"), "utf8").trim(), "Logged in using ChatGPT");
    await page.click("#ob-skip-btn");
    await page.click('[data-nav-tab="settings"]');
    await page.tap("#settings-tab-tools");
    await page.tap("#cli-manager > summary");
    const tool = page.locator('#cli-manager details[data-id="codex"]');
    await tool.locator("summary").first().tap();
    assert.match(await tool.innerText(), /1.0.1/);
    await tool.getByRole("button", {name:"Pin version"}).tap();
    await tool.getByRole("button", {name:"Unpin"}).waitFor();
    assert.equal(await page.locator(".scroll-page").evaluate(el => el.scrollWidth - el.clientWidth), 0);
    await page.tap("#settings-tab-ai");
    await page.selectOption("#ai-account", "codex");
    await page.click("#save-ai-account");
    await page.waitForFunction(() => document.body.innerText.includes("Currently using ChatGPT via Codex"));
    assert.equal(platform.eventsDb.getSiteConfig()?.agentConfig.accountAdapter, "codex");
    assert.equal(platform.vault.listSecrets().length, 0);
    await page.click("[data-account-logout]");
    await page.waitForFunction(() => document.body.innerText.includes("Signed out."));
    assert.equal(platform.eventsDb.getSiteConfig()?.agentConfig.accountAdapter, "codex");
    assert.equal(readFileSync(join(home, "login"), "utf8").trim(), "Not logged in");
  } finally {
    await browser.close();
    await platform.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Claude and Antigravity image reviews require a complete, supported response", async () => {
  const { root, tools, home } = setup();
  const runtime = new LocalDirectRuntimeBackend(home);
  const images = [320, 375, 390, 430, 768, 1366].map(width => ({ width, data: "/9j/" + "A".repeat(75000) }));
  const review = (id: "claude-code" | "antigravity") => reviewScreenshots(id, images, runtime, tools, join(root, "reviews"));
  try {
    writeFileSync(join(tools, "bin/claude"), `#!${process.execPath}
if (process.argv[2] === "auth") {
  console.log(JSON.stringify({loggedIn:true,authMethod:"claude.ai"}));
} else {
  const msg = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const images = msg.message.content.filter(c => c.type === "image" && c.source.media_type === "image/jpeg");
  if (images.length !== 6 || process.argv[process.argv.indexOf("--tools") + 1] !== "") process.exit(2);
  console.log(JSON.stringify({type:"result",result:"PASS"}));
}`, { mode: 0o755 });
    await review("claude-code");
    writeFileSync(join(tools, "bin/agy"), `#!${process.execPath}
if (process.argv[2] === "login") { console.log("Signed in"); process.exit(0); }
const mode = require("fs").readFileSync(process.env.HOME + "/mode","utf8");
const send = msg => console.log(JSON.stringify({jsonrpc:"2.0", ...msg}));
require("readline").createInterface({input:process.stdin}).on("line", line => {
  const {id, method, params} = JSON.parse(line);
  if (method === "initialize") send({id,result:{agentCapabilities:{promptCapabilities:{image:mode !== "unsupported"}}}});
  if (method === "session/new") send({id,result:{sessionId:"review"}});
  if (method === "session/prompt") {
    if (params.prompt.filter(c => c.type === "image" && c.mimeType === "image/jpeg").length !== 6) process.exit(2);
    send({method:"session/update",params:{update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"PASS"}}}});
    send({id,result:{stopReason:mode}});
  }
});`, { mode: 0o755 });
    for (const mode of ["end_turn", "cancelled", "unsupported"]) {
      writeFileSync(join(home, "mode"), mode);
      if (mode === "end_turn") await review("antigravity");
      else await assert.rejects(review("antigravity"), /No valid screenshot review/);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Workspace checks CLI edits, offers repair, and retests without publishing", {
  skip: !existsSync("dist/web/index.html")
}, async () => {
  const { root, home } = setup();
  const platform = await createAlohaPlatform({
    dataDir: root, runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0
  });
  const browser = await firefox.launch();
  try {
    const config = platform.eventsDb.getSiteConfig()!;
    const qa = new Quality(platform.eventsDb);
    const settings = qa.preferences();
    qa.save({ ...settings, notes: { ...settings.notes, DESIGN: "Keep midnight blue" } });
    config.agentConfig.accountAdapter = "codex";
    config.agentConfig.autoReviewEnabled = false;
    platform.eventsDb.saveSiteConfig({ ...config, onboarded: true, liveHeld: true, publishMode: "turbo" });
    writeFileSync(join(home, "login"), "Logged in using ChatGPT");
    writeFileSync(join(home, "needs-layout"), "1");
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const url = platform.studioUrl;
    await page.request.post(url + "/auth/dev-login", { data: { username: "owner" } });
    await page.goto(url + "/_studio/");
    await page.waitForSelector("#mob-btn-tests");
    const view = join(platform.timeMachine.options.appRepoDir, "views/index.etlua");
    writeFileSync(view, "<h1>CLI draft</h1>");
    await page.waitForSelector('#mob-btn-tests[data-phase="running"]', { timeout: 30000 });
    await page.waitForSelector('#mob-btn-tests[data-phase="failed"]', { timeout: 90000 });
    await page.tap("#mob-btn-tests");
    await page.waitForSelector("#quality-report .qa-fail");
    assert.match(await page.locator(".tests-summary").innerText(), /Navigation crowded/);
    assert.equal(qa.state().calls, 1);
    await page.tap('#quality-report [data-check="repair"]');
    await page.waitForSelector("#quality-report .qa-pass", { timeout: 120000 });
    assert.equal(await page.locator('[data-check="repair"]').count(), 0);
    assert.match(readFileSync(view, "utf8"), /Responsive header/);
    assert.equal(qa.latest()?.images.length, 6);
    assert.equal(qa.state().calls, 3, "one review, one repair and one retest");
    assert.equal(platform.eventsDb.getSiteConfig()?.publishedCommitSha, config.publishedCommitSha);
    assert.doesNotMatch(await (await fetch(platform.liveUrl)).text(), /Responsive header/);
  } finally {
    await browser.close();
    await platform.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
