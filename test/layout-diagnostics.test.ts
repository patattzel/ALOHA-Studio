import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

async function journey(html: string, plan: object, checks: object[] = [], destination = "") {
  const root = mkdtempSync(join(tmpdir(), "layout-"));
  const socket = join(root, "preview.sock");
  const server = createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end('<!doctype html><html lang="en"><title>Test</title><body style="margin:0">' +
      (request.url?.startsWith("/next") ? destination : html) + "</body></html>");
  });
  try {
    await new Promise<void>(done => server.listen(socket, done));
    writeFileSync(join(root, "ui-checks.json"), JSON.stringify([{ path: "/", ...plan }]));
    return await promisify(execFile)(process.execPath, [resolve("scripts/aloha-ui.mjs"), socket, "--flow", "1"], {
      cwd:root, timeout:40000, env:{...process.env, ALOHA_IMPORT_CHECKS:JSON.stringify(checks)}
    });
  } finally {
    server.close();
    rmSync(root, {recursive:true, force:true});
  }
}

test("Migration menus must actually show and hide links despite explicit journeys", {timeout:60000}, async () => {
  const alpine = readFileSync(resolve("vendor/static/alpine.min.js"), "utf8");
  const run = (panelClass:string, show="open") => journey("<main>Home</main>", {visible:"main"},
    [{path:"/next",schemas:[],menu:true}], `
      <style>.hidden { display:none } @media(min-width:768px) { header button { display:none } }</style>
      <header x-data="{ open: false }">
        <form><button aria-controls="secret-menu" aria-expanded="false">Submit</button></form>
        <button type="button" aria-controls="secret-menu"
          :aria-expanded="open" @click="open = !open">Menu</button>
        <nav id="secret-menu" class="${panelClass}" x-show="${show}">
          ${'<a href="/secret">Private destination</a>'.repeat(6)}
        </nav>
      </header>
      <script>${alpine}</script>`);
  await assert.rejects(run("hidden"), (error:any) => {
    assert.match(error.stderr, /375px mobile menu: opening.*links.*hidden.*x-show/);
    assert.doesNotMatch(error.stderr, /secret|Private destination|Call log/);
    return true;
  });
  await assert.rejects(run("", "true"), /375px mobile menu: closing.*links/);
  assert.match((await run("")).stdout, /PASS 375px mobile menu open and close/);
  await assert.rejects(journey('<header><a href="/" style="display:block;height:44px">Logo</a><a href="/secret" hidden>Secret</a></header>', {},
    [{path:"/",schemas:[],menu:true}]), /375px mobile menu: show navigation links directly/);
});

test("Journey diagnostics retain initial and destination layout defects after an ambiguous tap", async () => {
  const initial = `
    <a href="/next?private=secret" style="display:block;height:44px">Continue</a>
    <footer><private-secret role="button" id="secret" style="display:block;width:9px;height:12px">secret</private-secret></footer>`;
  const destination = `
    <header style="position:fixed;inset:0 0 auto;height:80px;z-index:2"><span>secret</span>
      <a href="/">secret</a><a href="/">secret</a>
    </header>
    <form><input name="secret" style="height:44px"></form>`;
  await assert.rejects(journey(initial, {steps:[{visible:"a"},{click:"a"},{click:"header a[href='/']"}]},
    [{path:"/",schemas:[]}], destination), (error: any) => {
    const detail = error.stderr;
    assert.match(detail, /390px .*on \/next step 3 tap header a\[href='\/'\]: strict mode violation/);
    assert.match(detail, /1366px .*step 3 click .*strict mode violation/);
    assert.match(detail, /Touch target too small: footer\[2\]>element 9×12/);
    assert.match(detail, /on \/next form\[2\]>input covered by fixed header\[1\] at \d+,\d+/);
    assert.doesNotMatch(error.stdout + detail, /secret|private|<a |Call log/);
    assert.ok(detail.length < 1200);
    return true;
  });
});

test("Layout diagnostics quantify overflow, clipping and checkbox label size without attributes", async () => {
  await assert.rejects(journey(`
    <main><div style="width:400px;height:44px"></div>
    <div style="overflow:hidden;width:40px"><button name="secret" style="width:80px;height:44px">x</button></div>
    <label for="secret" style="display:block;width:80px;height:12px"></label>
    <input id="secret" type="checkbox"></main>`, {}), (error:any) => {
    assert.match(error.stderr, /390px \/ Horizontal overflow 400px \(\+10px\) near main>div\[1\]/);
    assert.match(error.stderr, /clipped horizontally by main>div\[2\] right \+40px/);
    assert.match(error.stderr, /Touch target too small: main>input\[4\] via main>label\[3\] 80×12/);
    assert.doesNotMatch(error.stderr + error.stdout, /secret/);
    return true;
  });
});

test("The longer anti-spam wait applies only to a timed route", {timeout:60000}, async () => {
  const html = `<form><input name="website" hidden><input name="form_start" type="hidden">
    <button type="button" style="height:44px;width:80px" onclick="setTimeout(()=>document.querySelector('output').hidden=false,4400)">Send</button>
    <output hidden>secret</output></form>`;
  const steps = [{click:"button"},{text:"secret"}];
  const checks = [{path:"/form",schemas:[],trapTiming:true}];
  const result = await journey(html, {path:"/form/",steps}, checks);
  assert.match(result.stdout, /PASS 1366/);
  await assert.rejects(journey(html, {path:"/ordinary",steps}, checks), (error:any) => {
    assert.match(error.stderr, /390px,1366px \/ordinary step 2 text: Timeout 4000ms exceeded/);
    assert.doesNotMatch(error.stderr, /secret/);
    return true;
  });
});

test("Form comparison checks the original trap and timing field within the same form", {timeout:60000}, async () => {
  const timing = '<input type="hidden" name="formStartTime">';
  const trap = '<input name="company_url" tabindex="-1" hidden>';
  const check = {path:"/next",schemas:[],trap:true,trapTiming:true,
    formProtection:[{timing:"formStartTime",trap:"company_url",timingFirst:true}]};
  const run = (fields:string) => journey("<main>Home</main>",{visible:"main"},[check],"<form>"+fields+"</form>");
  await run(timing+trap);
  await assert.rejects(run(trap+timing), /place original trap after formStartTime/);
  await assert.rejects(run(timing+"</form><form>"+trap), /restore hidden formStartTime field/);
  await assert.rejects(run(timing+trap.replace("hidden",'hidden value="canary"')), (err:any) => {
    assert.match(err.stderr,/empty offscreen spam trap/);
    assert.doesNotMatch(err.stderr,/canary/);
    return true;
  });
  await journey("<main>Home</main>",{visible:"main"},[{...check,trap:false,formProtection:[{timing:"formStartTime"}]}],
    "<form>"+timing+"</form>");
});
