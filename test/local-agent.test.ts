import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import test from "node:test";
import { createAlohaPlatform } from "../src/server/index.js";
import { Quality } from "../src/server/quality.js";

const execute = promisify(execFile);
function fixture() {
  const root = mkdtempSync(join(tmpdir(),"aloha-tools-"));
  const opts = {dataDir:root,runDir:join(root,"run"),devAuth:true,studioPort:0,livePort:0};
  const agent = join(root,"tools/bin/aloha-agent");
  const run = async (...args:string[]) => JSON.parse((await execute(agent,args)).stdout);
  return {root,opts,agent,run};
}

test("CLI and stdio MCP share private revisioned notes, separately from owner memory",async()=>{
  const {root,opts,agent,run} = fixture();
  let p = await createAlohaPlatform(opts);
  try {
    assert.equal(statSync(join(opts.runDir,"guidance/studio.sock")).mode & 0o777,0o660);
    const q = new Quality(p.eventsDb);
    const prefs = q.preferences();
    q.save({...prefs,notes:{...prefs.notes,DESIGN:"Owner chose blue"}});
    const child = spawn(agent,["mcp"]);
    let stdout = "";
    child.stdout.on("data",d=>stdout+=d);
    child.stdin.end([
      {id:1,method:"initialize",params:{protocolVersion:"2025-06-18"}},
      {method:"notifications/initialized"},
      {id:2,method:"tools/list"},
      {id:3,method:"tools/call",params:{name:"remember",arguments:{key:"layout",text:"Check toolbar at 390px"}}},
      {id:4,method:"tools/call",params:{name:"drop_table",arguments:{}}},
    ].map(req=>JSON.stringify({jsonrpc:"2.0",...req})).join("\n")+"\n");
    assert.equal(await new Promise(resolve=>child.once("close",resolve)),0);
    const messages = stdout.trim().split("\n").map(line=>JSON.parse(line));
    assert.equal(messages.length,4);
    assert.equal(messages[0].result.protocolVersion,"2025-06-18");
    assert.ok(messages[1].result.tools.some((t:{name:string})=>t.name==="ack"));
    assert.equal(messages[3].result.isError,true);
    const first = JSON.parse(messages[2].result.content[0].text);
    await assert.rejects(run("remember","layout","Overwrite without revision"));
    await assert.rejects(run("remember","bad","token=samplefakevalue"));
    await assert.rejects(run("remember","bad","Authorization: Bearer sample-secret"));
    await assert.rejects(run("remember","bad","https://demo.local/?session=sample-secret"));
    const note = await run("remember","layout","Toolbar verified on phone",first.revision);
    await assert.rejects(run("forget","layout",first.revision));
    assert.match(readFileSync(join(opts.runDir,"guidance/context.json"),"utf8"),/Toolbar verified/);
    assert.equal(await p.timeMachine.hasWorkspaceChanges(),false);
    await p.stop();
    p = await createAlohaPlatform(opts);
    const memory = await run("memory");
    assert.equal(memory.notebook[0].text,note.text);
    assert.equal(memory.owner.DESIGN,"Owner chose blue");
    await run("forget","layout",note.revision);
    assert.equal((await run("memory")).notebook.length,0);
  } finally {await p.stop();rmSync(root,{recursive:true,force:true});}
});

test("Acknowledge one exact occurrence, redact diagnostics, protect trips and reopen on recurrence",async()=>{
  const {root,opts,run} = fixture();
  const p = await createAlohaPlatform(opts);
  try {
    const report = (route:string) => p.selfHeal.reportError({route,source:"lua",statusCode:500,errorClass:"RenderError",
      message:"missing field token=demo-secret-value",observeOnly:true});
    const {event:a} = await report("/orders?private=1");
    const {event:b} = await report("/tasks");
    const status = await run("status");
    assert.equal(status.health.openErrorsCount,2);
    assert.doesNotMatch(JSON.stringify(status), /demo-secret-value|private=1/);
    assert.equal(status.issues[0].scope,"preview or test");
    const ack = (e: typeof a) => run("ack",e.fingerprint,e.lastSeenAt,"Replayed form in preview");
    const latest = (await report(a.route)).event;
    await assert.rejects(ack(a));
    assert.equal((await ack(latest)).open,1);
    assert.match(JSON.stringify((await run("status")).activity),/Replayed form/);
    assert.equal((await report(a.route)).health.openErrorsCount,2);
    p.eventsDb.updateErrorCircuit(b.fingerprint,{circuitState:"tripped",attemptCount:3});
    await assert.rejects(ack(b));
    assert.equal((await p.selfHeal.getHealthStatus()).state,"rolled_back");
  } finally {await p.stop();rmSync(root,{recursive:true,force:true});}
});

test("History binds a reason to the exact draft and derives file summaries for unannotated saves",async()=>{
  const {root,opts,run} = fixture();
  const p = await createAlohaPlatform(opts);
  try {
    const tm = p.timeMachine;
    const file = join(tm.options.appRepoDir,"views/index.etlua");
    tm.options.checkRelease = async ()=>{};
    await p.orchestrator.withWorkspaceLock(async()=>{
      await assert.rejects(run("test"),/Studio is busy/);
      const save = ()=>tm.createCheckpoint({subject:"Save terminal edits",trigger:"terminal",agent:"terminal",
        model:"unknown",costUsd:0,safeMode:true,publishMode:"safe"});
      writeFileSync(file,"<h1>Projects</h1>");
      const note = await run("note","Neue Überschrift","Damit Projekte leichter zu finden sind","agy");
      assert.equal(note.target,"pending");
      const saved = await save();
      assert.equal(saved.subject,"Neue Überschrift");
      assert.equal(saved.agent,"agy");
      assert.deepEqual(saved.files,["views/index.etlua"]);
      writeFileSync(file,"<h1>Draft</h1>");
      await run("note","Not this change","Must not leak to later versions","codex");
      writeFileSync(file,"<h1>Other change</h1>");
      const cp = await save();
      assert.equal(cp.subject,"Updated views");
      assert.equal(cp.reason,undefined);
      await run("note","Reviewed heading","Shorten on mobile","claude",cp.sha);
      const history = await run("history");
      assert.equal(history[0].reason,"Shorten on mobile");
      assert.equal(history[1].reason,"Damit Projekte leichter zu finden sind");
      assert.equal(history[2].trigger,"starter-init");
      await assert.rejects(run("note","Override","Different reason","codex",saved.sha));
      assert.equal(await tm.hasWorkspaceChanges(),false);
    });
  } finally {await p.stop();rmSync(root,{recursive:true,force:true});}
});

test("Agents can run checks on disposable data without publishing or creating history",async()=>{
  const {root,opts,run} = fixture();
  const p = await createAlohaPlatform(opts);
  try {
    const before = await run("history");
    assert.match((await run("test")).result,/Draft passed/);
    const status = await run("status");
    assert.equal(status.checks.current,true);
    assert.equal(status.checks.passed,true);
    assert.deepEqual(await run("history"),before);
    assert.equal(existsSync(join(root,"app","checks","scratch")),false);
  } finally {await p.stop();rmSync(root,{recursive:true,force:true});}
});

test("Data review exposes counts only and cleanup requires a fresh owner confirmation and backup",async()=>{
  const {root,opts,run} = fixture();
  const p = await createAlohaPlatform(opts);
  const db = new DatabaseSync(p.timeMachine.options.appDbPath);
  try {
    db.exec("CREATE TABLE obsolete(id INTEGER PRIMARY KEY, body TEXT); INSERT INTO obsolete VALUES (1,'private value'); CREATE TABLE retained(id INTEGER PRIMARY KEY); CREATE VIEW uses_it AS SELECT * FROM retained; CREATE TABLE _aloha_system(id INTEGER)");
    db.exec("PRAGMA foreign_keys=OFF; CREATE TABLE leftovers(parent INTEGER REFERENCES retained(id)); INSERT INTO leftovers VALUES(100); PRAGMA foreign_keys=ON;");
    const result = await run("data");
    const leftovers = result.find((t:{name:string})=>t.name==="leftovers");
    assert.equal(leftovers.brokenLinks,1);
    assert.equal(leftovers.candidate,false);
    assert.doesNotMatch(JSON.stringify(result),/private value|_aloha_system/);
    assert.equal(result.find((t:{name:string})=>t.name==="obsolete").candidate,true);
    assert.equal(result.find((t:{name:string})=>t.name==="retained").candidate,false);
    const login = await fetch(p.studioUrl+"/auth/dev-login",{method:"POST",headers:{"content-type":"application/json"},body:'{"username":"owner"}'});
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    const post = (body:object,auth=true) => fetch(p.studioUrl+"/api/data/cleanup",{method:"POST",headers:{"content-type":"application/json",cookie:auth?cookie:""},body:JSON.stringify(body)});
    assert.equal((await post({name:"obsolete"},false)).status,401);
    assert.equal((await post({name:"retained"})).status,409);
    assert.equal((await post({name:"leftovers"})).status,409);
    assert.equal((await post({name:"_aloha_system"})).status,409);
    const plan = await (await post({name:"obsolete"})).json();
    assert.equal((await post({...plan,confirm:"wrong"})).status,409);
    db.exec("UPDATE obsolete SET body='different'");
    assert.equal((await post({...plan,confirm:"obsolete"})).status,409);
    const fresh = await (await post({name:"obsolete"})).json();
    const response = await post({...fresh,confirm:"obsolete"});
    const removed = await response.json();
    assert.equal(response.status,200,JSON.stringify(removed));
    assert.ok(existsSync(join(p.timeMachine.options.snapshotsDir,removed.snapshot)));
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='obsolete'").get(),undefined);
    assert.ok(db.prepare("SELECT name FROM sqlite_schema WHERE name='retained'").get());
  } finally {db.close();await p.stop();rmSync(root,{recursive:true,force:true});}
});

test("Phone users can inspect history, follow an acknowledgement and retire a note", {
  skip: !existsSync("dist/web/index.html")
}, async () => {
  const {root,opts,run} = fixture();
  const p = await createAlohaPlatform(opts);
  const {firefox} = await import("playwright-core");
  const browser = await firefox.launch();
  try {
    p.eventsDb.saveSiteConfig({...p.eventsDb.getSiteConfig()!,onboarded:true});
    await run("remember","navigation","Bottom bar verified on a phone");
    const tm = p.timeMachine;
    tm.options.checkRelease = async () => {};
    await p.orchestrator.withWorkspaceLock(async () => {
      writeFileSync(join(tm.options.appRepoDir,"views/index.etlua"),"<h1>Projects</h1>");
      await run("note","Wrap longer titles","Read project names on a phone","agy");
      await tm.createCheckpoint({subject:"Save terminal edits",trigger:"terminal",agent:"terminal",
        model:"unknown",costUsd:0,safeMode:true,publishMode:"safe"});
    });
    const {event} = await p.selfHeal.reportError({route:"/projects",source:"lua",statusCode:500,
      errorClass:"RenderError",message:"Unknown field",observeOnly:true});
    const page = await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
    page.setDefaultTimeout(12000);
    await page.request.post(p.studioUrl+"/auth/dev-login",{data:{username:"owner"}});
    await page.goto(p.studioUrl+"/_studio/");
    await page.tap('[data-nav-tab="history"]');
    assert.match(await page.locator(".checkpoint-reason").innerText(),/Read project names/);
    assert.ok(await page.locator(".checkpoint-card").first().evaluate(el=>el.scrollWidth<=el.clientWidth));
    await page.tap("#btn-health-pill");
    await page.tap("#btn-health-open-log");
    await page.waitForSelector("[data-heal-send-err]");
    await run("ack",event.fingerprint,event.lastSeenAt,"Replayed the form in preview");
    await page.waitForSelector("[data-heal-send-err]",{state:"detached"});
    await page.getByText("Agent acknowledged an error").first().waitFor();
    await page.tap("#btn-close-side-drawer");
    await page.tap('[data-nav-tab="settings"]');
    await page.tap("#settings-tab-tools");
    await page.tap("#project-memory > summary");
    await page.locator("#project-memory summary").filter({hasText:"Agent notebook"}).tap();
    await page.tap("[data-forget]");
    await page.tap('.studio-confirm [value="confirm"]');
    await page.waitForSelector("[data-forget]",{state:"detached"});
    assert.deepEqual((await run("memory")).notebook,[]);
  } finally {
    await browser.close();
    await p.stop();
    rmSync(root,{recursive:true,force:true});
  }
});
