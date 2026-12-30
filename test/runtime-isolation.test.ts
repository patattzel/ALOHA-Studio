import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket, WebSocketServer } from "ws";
import { gather } from "../src/server/agents/research.js";
import { AppRouterServer } from "../src/server/app-router.js";
import type { RuntimeBackend, RuntimeOneShotSpec } from "../src/server/runtime/launcher.js";
import { generateNginxConf, OpenRestyManager, type OpenRestyInstanceConfig } from "../src/server/runtime/openresty-manager.js";
import { validateAppDirectory, validateSingleFileContent } from "../src/server/security/lua-gate.js";
import { StudioAuth } from "../src/server/security/studio-auth.js";

const lua = { skip: !process.env.CI && !!spawnSync("luajit",["-v"]).error };
const runtime: OpenRestyInstanceConfig = {id:"openresty-live",socketPath:"/run/live.sock",runtimeDir:"/run/live",
  appRoot:"/app",luaSdkDir:"/sdk",dbPath:"/data/app.db",uploadsDir:"/uploads",bridgeSocketPath:"/run/bridge",
  bridgeToken:"",cronToken:"",sessionSecret:"",siteName:"Demo",safeMode:true,codeCache:"on"};

test("Safe Mode checks slash-separated module names, package paths and private environment access", lua, async () => {
  for (const code of ['require("resty/shell")','require "ngx/pipe"','local f=package.loaders[2]',
    'package.path="./?.lua"', 'debug.getinfo(1)', 'io.open("/proc/self/environ")','os.getenv("ALOHA_BRIDGE_TOKEN")']) {
    const result = await validateSingleFileContent("app.lua",code,{safeMode:true});
    assert.ok(result.blocks.length, code);
  }
  for (const starter of ["blank","portal-auth","atlas","volunteer-club","mail-helpdesk"]) {
    const result = await validateAppDirectory(join(process.cwd(),"templates/starters",starter),{safeMode:true});
    assert.deepEqual(result.blocks,[]);
  }
});

test("Generated Lua guards hide loader internals, keep SDK access and restrict cosockets to the configured targets", lua, () => {
  const conf = generateNginxConf(runtime);
  const code = conf.split("init_by_lua_block {")[1].split("\n  }")[0];
  const preview = generateNginxConf({...runtime,codeCache:"off"});
  // OpenResty copies package.path from the parent into each uncached VM.
  assert.doesNotMatch(preview,/init_by_lua_block/);
  assert.ok(preview.includes("content_by_lua_block {") && preview.split("content_by_lua_block {")[1].includes(code.trim()));
  const script = `
    local trusted = loadstring
    ngx={socket={tcp=function() return {connect=function(_,host) return host end} end}}
    ${code}
    assert(require("bit"))
    local parser = trusted('local s=require("socket"); s.url={}; return s',"@/usr/local/share/lua/5.1/socket/url.lua")()
    assert(parser.url and not parser.tcp and not parser.udp)
    for _,mod in ipairs({"ffi","jit","resty/shell","ngx/pipe","socket","socket.core","loadkit"}) do
      assert(not pcall(require,mod),mod)
    end
    assert(not debug.getinfo and not require("debug").getupvalue and debug.traceback)
    assert(not package.path and not package.loaders and not require("package").loaders)
    local path, loaders = trusted('return package.path, package.loaders',"@/usr/local/share/lua/5.1/loadkit.lua")()
    assert(path == "/app/?.lua;/app/?/init.lua" and type(loaders) == "table")
    assert(not loadstring('return package.loaders',"@/usr/local/share/lua/5.1/loadkit.lua")())
    assert(not pcall(function() package.path="/tmp/?.lua" end))
    assert(not pcall(io.open,"/proc/self/environ"))
    assert(not os.getenv("ALOHA_BRIDGE_TOKEN") and not os.getenv("ALOHA_SESSION_SECRET"))
    assert(not os.getenv("CLOUDRON_POSTGRESQL_URL"))
    assert(trusted('local v=os.getenv("ALOHA_BRIDGE_TOKEN");return v',"@/sdk/aloha/bridge.lua")()=="secret")
    assert(trusted('local v=os.getenv("ALOHA_SESSION_SECRET");return v',"@/app/config.lua")()=="secret")
    assert(trusted('local v=debug.getinfo(1);return v',"@/usr/local/share/lua/5.1/lapis/util/functions.lua")())
    assert(not pcall(ngx.socket.udp))
    local sock=ngx.socket.tcp()
    assert(not pcall(sock.connect,sock,"127.0.0.1",5433))
    assert(not pcall(sock.connect,sock,"unix:/run/other"))
    assert(sock:connect("127.0.0.1",5432))
    assert(sock:connect("unix:/run/bridge"))
  `;
  execFileSync("luajit",["-e",script],{env:{ ...process.env, ALOHA_SAFE_MODE:"1", ALOHA_BRIDGE_SOCKET:"/run/bridge",
    ALOHA_BRIDGE_TOKEN:"secret", ALOHA_SESSION_SECRET:"secret", CLOUDRON_POSTGRESQL_URL:"postgres://user:pass@127.0.0.1:5432/db" }});
});

test("Exported SDK ignores unauthenticated router identity, scheme and client IP", lua, () => {
  const exported = generateNginxConf(runtime,true);
  assert.doesNotMatch(exported,/env ALOHA_TRUST_ROUTER_HEADERS;/);
  assert.match(exported,/ngx\.req\.clear_header/);
  const script = `
    package.path="./lua/?.lua;"..package.path
    package.loaded["cjson.safe"]={}
    package.loaded["aloha.db"]={}
    package.loaded["aloha.bridge"]={}
    package.loaded["aloha.mail"]={}
    local util=require("aloha.util")
    local auth=require("aloha.auth")
    local req={headers={["x-aloha-client-ip"]="unknown",["x-aloha-external-proto"]="http",
      ["x-aloha-cloudron-email"]="visitor@example.org",["x-aloha-cloudron-role"]="admin"},method="POST",remote_addr="127.0.0.1"}
    assert(util.client_ip(req)=="127.0.0.1")
    local app={before_filter=function(self,fn) self.run=fn end}
    auth.install(app,{secret=string.rep("x",32),csrf_exempt_paths={"/"}})
    local ctx={req=req,cookies={},write=function()end}
    assert(app.cookie_attributes(ctx,"sid","x"):find("Secure"))
    app.run(ctx)
    assert(ctx.current_user==nil)
  `;
  execFileSync("luajit",["-e",script],{env:{...process.env,ALOHA_TRUST_ROUTER_HEADERS:"",ALOHA_LIVE_ORIGIN:"https://site.invalid"}});
});

test("Standalone logout revokes studio, preview and handoff credentials", async () => {
  const auth = new StudioAuth({ env: { ALOHA_STANDALONE:"1" } });
  const user = {id:"owner",username:"admin",name:"Owner",authMode:"dev" as const};
  const studio = await auth.signSessionToken(user);
  const preview = await auth.signPreviewToken({mode:"preview",sub:user.id});
  const handoff = await auth.signVisitorToken({purpose:"live_handoff",ssoUser:{...user, role:"admin"}});
  assert.ok(await auth.verifySessionToken(studio));
  assert.ok(await auth.verifyPreviewToken(preview));
  assert.ok(await auth.verifyVisitorToken(handoff));
  auth.invalidateLiveSessions(user.id);
  assert.equal(await auth.verifySessionToken(studio),null);
  assert.equal(await auth.verifyPreviewToken(preview),null);
  assert.equal(await auth.verifyVisitorToken(handoff),null);
});

test("Research routes script-dependent pages through one isolated renderer without passing credentials", async () => {
  const calls: RuntimeOneShotSpec[] = [];
  const backend = { kind:"native-isolated", runShortTask: async (spec: RuntimeOneShotSpec) => {
    calls.push(spec);
    return { exitCode:0, stdout:JSON.stringify(["A".repeat(100),"B".repeat(100)]) };
  }} as RuntimeBackend;
  const result = await gather({ mode:"report", language:"en", query:"", render:true,
    urls:["https://one.invalid/","https://two.invalid/"] },()=>{},async ()=>({
      status:200,headers:{"content-type":"text/html"},body:"<script>document.body.textContent='demo'</script>"
    }),{runtime:backend,cwd:"/repo"});
  assert.equal(result.found.length,2);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].env,{});
  assert.deepEqual(calls[0].args,[]);
  assert.match(calls[0].command,/\/scripts\/research-render\.mjs$/);
});

test("Standalone guards duplicate grants and worker loads, keeps WebSockets busy and closes broken streams", async t => {
  const dir=mkdtempSync(join(tmpdir(),"runtime-proxy-")), socket=join(dir,"worker");
  const upstream=http.createServer((req,res)=>{
    res.setHeader("Content-Type","application/octet-stream");
    res.setHeader("X-Robots-Tag","index");
    if (req.url==="/broken") {
      res.write("short");
      setTimeout(()=>res.destroy(),50);
    } else res.end("ok");
  });
  const wsServer = new WebSocketServer({server:upstream});
  upstream.listen(socket);
  await once(upstream,"listening");
  const auth=new StudioAuth({env:{ALOHA_STANDALONE:"1"}});
  const cfg={studioOriginUrl:"http://localhost", liveOriginUrl:"http://localhost", accessMode:"public"};
  const router=new AppRouterServer({host:"127.0.0.1",port:0,getSiteConfig:()=>cfg,
    getLiveSocketPath:()=>socket,previewSocketPath:socket,studioAuth:auth} as never);
  const origin="http://127.0.0.1:"+(await router.start()).port;
  cfg.liveOriginUrl=cfg.studioOriginUrl=origin;
  t.after(async()=>{await router.stop();wsServer.close();upstream.close();rmSync(dir,{force:true,recursive:true});});
  assert.equal((await fetch(origin+"/?__aloha_draft=one&__aloha_draft=two",{method:"POST"})).status,403);
  assert.equal((await fetch(origin+"/sw.js",{headers:{"service-worker":"script"}})).status,403);
  assert.match((await fetch(origin+"/login")).headers.get("x-robots-tag")!,/noindex/);
  await assert.rejects(async()=>{await (await fetch(origin+"/broken",{signal:AbortSignal.timeout(3000)})).text();},
    err => (err as Error).name!=="TimeoutError");
  const ws=new WebSocket(origin.replace("http:","ws:")+"/events");
  await once(ws,"open");
  let drained=false;
  const release=router.waitUntilIdle(socket).then(()=>{drained=true;});
  await sleep(60);
  assert.equal(drained,false);
  ws.close();
  await release;
  assert.equal(drained,true);
});


test("Reload resolves the PostgreSQL service again and refuses linked error logs", async t => {
  const dir=mkdtempSync(join(tmpdir(),"runtime-pg-")), socket=join(dir,"app");
  const service=http.createServer((_req,res)=>res.end("ok"));
  service.listen(socket);
  await once(service,"listening");
  const starts:string[]=[];
  const backend={
    getServiceStatus:async()=>({running:starts.length>0,pid:null}),
    startService:async({env}:{env:Record<string,string>})=>{
      starts.push(new URL(env.CLOUDRON_POSTGRESQL_URL).hostname);
      assert.equal(env.ALOHA_TRUST_ROUTER_HEADERS,"1");
    },
    shutdown:async()=>{}
  };
  let calls=0;
  const manager=new OpenRestyManager(backend as unknown as RuntimeBackend, async host=>{
    assert.equal(host,"database");
    return {address:"192.0.2."+(++calls),family:4};
  });
  t.after(async()=>{await manager.stopAll(); service.close();rmSync(dir,{force:true,recursive:true});});
  await manager.startOrReload({...runtime, runtimeDir:dir,socketPath:socket,uploadsDir:join(dir,"uploads"),
    postgresUrl:"postgres://role:example@database:5432/db"});
  await manager.reloadCodeOrConfig(runtime.id);
  assert.deepEqual(starts,["192.0.2.1","192.0.2.2"]);
  const log=join(dir,"logs","error.log");
  rmSync(log);
  symlinkSync(join(dir,"nginx.conf"),log);
  await assert.rejects(manager.reloadCodeOrConfig(runtime.id),/ELOOP|symbolic|Unsafe/);
  assert.equal(starts.length,2);
});
