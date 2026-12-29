import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createAlohaPlatform } from "../src/server/index.js";
import { LauncherDaemon } from "../src/server/launcher-daemon.js";
import { assertGuestCapacity } from "../src/server/runtime/guest.js";
import { SocketLauncherBackend } from "../src/server/runtime/launcher.js";
import { generateNginxConf } from "../src/server/runtime/openresty-manager.js";
import { validateAppDirectory, validateSingleFileContent } from "../src/server/security/lua-gate.js";
import { TimeMachine } from "../src/server/versioning/time-machine.js";

function temp(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), "aloha-rt-"));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return dir;
}

test("Installed systems require OIDC or the explicit standalone setup", async t => {
  const dir = temp(t);
  for (const env of [{CLOUDRON_APP_ORIGIN:"https://studio.invalid"}, {CLOUDRON:"1"}, {HOST:"0.0.0.0"}]) {
    await assert.rejects(createAlohaPlatform({dataDir:dir,runDir:dir,env}), /OIDC|loopback/);
    assert.equal(existsSync(join(dir,"studio","admin-bootstrap-password.txt")),false);
  }
  assert.throws(() => assertGuestCapacity(384,500*1024**2), /memory/);
  assertGuestCapacity(384,600*1024**2);
});

test("Agent and app contexts stay separate, including disconnected RPCs", async t => {
  const root = temp(t);
  const opts = {socketPath:join(root,"s"), appUid:2000,appGid:2000,agentUid:2001,agentGid:2001,
    testUid:2002,testGid:2002,guidanceGid:2003,agentHome:join(root,"home"),cloudronGid:1000,
    useSetpriv:true,allowedAppRoot:root,toolsRoot:root};
  for (const bad of [{testUid:0},{testGid:-1},{testUid:NaN},{guidanceGid:1000},{agentUid:2000}]) {
    await assert.rejects(new LauncherDaemon({...opts,...bad}).listen(), /UID/);
  }
  mkdirSync(join(root,"bin"));
  const command = join(root,"bin","probe");
  const daemon = new LauncherDaemon({...opts,useSetpriv:false});
  await daemon.listen();
  const backend = new SocketLauncherBackend(opts.socketPath);
  try {
    writeFileSync(command,"#!"+process.execPath+"\nconsole.log(JSON.stringify(['ALOHA_SESSION_SECRET','CLOUDRON_POSTGRESQL_URL','OPENAI_BASE_URL'].map(k=>k in process.env)))",{mode:0o755});
    const spec = {cwd:root,command,args:[],env:{ALOHA_SESSION_SECRET:"unused",CLOUDRON_POSTGRESQL_URL:"unused",OPENAI_BASE_URL:"stub"}};
    const result = await backend.runShortTask(spec);
    assert.deepEqual(JSON.parse(result.stdout),[false,false,true]);
    assert.equal(existsSync(opts.agentHome),false);
    // The daemon must not wait for the normal timeout when the caller disappears.
    writeFileSync(command,"#!"+process.execPath+"\nrequire('node:fs').writeFileSync('started',String(process.pid));setTimeout(()=>process.exit(1),15000)");
    for (const op of ["run_task","run_acp"]) {
      rmSync(join(root,"started"),{force:true});
      const sock = createConnection(opts.socketPath);
      await once(sock,"connect");
      sock.write(JSON.stringify({op,spec:{...spec,prompt:"test"}})+"\n");
      for (let n=0;n<200 && !existsSync(join(root,"started"));n++) await sleep(20);
      const pid = Number(readFileSync(join(root,"started"),"utf8"));
      sock.destroy();
      let alive = true;
      for (let n=0;n<100 && alive;n++) {
        await sleep(20);
        try {process.kill(pid,0);} catch {alive=false;}
      }
      assert.equal(alive,false,op);
      assert.equal(await backend.ping(),true);
    }
  } finally {await daemon.close();}
});

test("Restore removes old SQL checks and preserves unsaved files on rejection", async t => {
  const root=temp(t);
  const appRepoDir=join(root,"repo");
  let reject=false;
  const tm = new TimeMachine({appRepoDir,publishedDir:join(root,"live"),appDbPath:join(root,"data/app.db"),
    snapshotsDir:join(root,"studio/snapshots"),templatesDir:join(process.cwd(),"templates"),
    vendorDir:join(process.cwd(),"vendor/static"),luaSdkDir:join(process.cwd(),"lua"),
    checkRelease:async () => { if (reject) throw Error("failed offline check"); }});
  const init={siteName:"Run",safeMode:true,publishMode:"safe" as const};
  for (const starterId of ["..","../blank","/tmp","missing"]) {
    await assert.rejects(tm.initializeFromStarter({...init,starterId}),/starter ID/);
  }
  const first=await tm.initializeFromStarter({...init,starterId:"blank"});
  const tests=join(appRepoDir,"tests");
  mkdirSync(tests,{recursive:true});
  const old=join(tests,"kernbox.sql");
  writeFileSync(old,"SELECT 42;");
  await tm.createCheckpoint({...init,agent:"agent",model:"fake",costUsd:0,trigger:"terminal",subject:"second"});
  const unsaved=join(appRepoDir,"uncommitted.txt");
  writeFileSync(unsaved,"keep me");
  const restore=()=>tm.restoreCheckpoint({...init,sha:first.sha,mode:"code_only"});
  reject=true;
  await assert.rejects(restore(),/failed offline check/);
  assert.equal(readFileSync(old,"utf8"),"SELECT 42;");
  assert.equal(readFileSync(unsaved,"utf8"),"keep me");
  reject=false;
  await restore();
  assert.equal(existsSync(old),false);
  assert.equal(await tm.hasWorkspaceChanges(),false);
});

test("Workspace preparation touches only owned project directories", {skip:process.getuid?.()===0}, t => {
  const root=temp(t), repo=join(root,"repo"), outside=join(root,"outside");
  mkdirSync(join(repo,"tests"),{recursive:true});
  chmodSync(join(repo,"tests"),0o2750);
  mkdirSync(outside,{mode:0o700});
  symlinkSync(outside,join(repo,"linked"));
  execFileSync(process.execPath,["scripts/prepare-workspace.mjs",repo]);
  assert.equal(statSync(join(repo,"tests")).mode & 0o2770,0o2770);
  assert.equal(statSync(outside).mode & 0o777,0o700);
});

test("Lua validation includes vendor and embedded code and honours inert media",async t=>{
  const root=temp(t);
  mkdirSync(join(root,"vendor/data"),{recursive:true});
  writeFileSync(join(root,"vendor/data/lib.lua"),String.raw`return require("\102fi")`);
  writeFileSync(join(root,"vendor/x.lua"),String.raw`return os["\x65xecute"]`);
  writeFileSync(join(root,"blob.png"),Buffer.from([137,80,78,71,27,76,74]));
  writeFileSync(join(root,"client.mjs"),'let url="/_studio/"');
  const res=await validateAppDirectory(root,{safeMode:true});
  assert.deepEqual(res.blocks.map(b=>b.code).sort(),["FORBIDDEN_FFI","FORBIDDEN_OS_EXECUTE","STUDIO_PATH_REF"]);
  for(const method of ["select_one","scalar","paginate"]) {
    const r=await validateSingleFileContent("views/example.etlua",
      '<% local q = "SELECT " .. name %> <%= db.'+method+'(q) %>',{safeMode:true});
    assert.ok(r.blocks.some(b=>b.code==="RAW_SQL_CONCAT"),method);
  }
});

test("Live nginx configuration omits access logs and protects the Lua reader",()=>{
  const conf=generateNginxConf({id:"openresty-live",socketPath:"/run/live.sock",runtimeDir:"/run/live",appRoot:"/repo",
    luaSdkDir:"/sdk",dbPath:"/data",uploadsDir:"/uploads",bridgeSocketPath:"/run/bridge",bridgeToken:"",cronToken:"",
    sessionSecret:"",siteName:"Demo",safeMode:true,codeCache:"on"});
  assert.match(conf,/lua_code_cache on;/);
  assert.doesNotMatch(conf,/access\.log/);
  assert.match(conf,/sanitize_chunkname\(nil, source\), "t"/);
  for(const key of ["package.preload.ffi","package.preload.jit","package.loaded.jit"]) assert.ok(conf.includes(key+" = nil"));
});

test("A portable export includes a listener and requires explicit origin and session settings",async t=>{
  const root=temp(t);
  const tm = new TimeMachine({appRepoDir:join(root,"repo"),publishedDir:join(root,"live"),
    appDbPath:join(root,"data/app.db"),snapshotsDir:join(root,"studio/snapshots"),
    templatesDir:join(process.cwd(),"templates"),vendorDir:join(process.cwd(),"vendor/static"),luaSdkDir:join(process.cwd(),"lua")});
  await tm.initializeFromStarter({starterId:"blank",siteName:"Export",safeMode:true,publishMode:"safe"});
  const input=await tm.exportStandaloneTarGz("Export");
  const extract=(name:string)=>execFileSync("tar",["-xOzf","-","aloha-app/"+name],{input,encoding:"utf8"});
  const conf=extract("nginx.conf");
  assert.match(conf,/listen 8080;/);
  assert.match(conf,/env ALOHA_LIVE_ORIGIN;/);
  assert.match(conf,/env ALOHA_SESSION_SECRET;/);
  const docker=extract("Dockerfile");
  assert.match(docker,/USER 65534:65534/);
  assert.match(docker,/test -n "\$ALOHA_SESSION_SECRET"/);
  assert.match(docker,/test -n "\$ALOHA_LIVE_ORIGIN"/);
  assert.match(docker,/install luafilesystem/);
});
