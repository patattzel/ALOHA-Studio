import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {tmpdir} from "node:os";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {firefox} from "playwright-core";
import {AppRouterServer,getTrustedClientIp} from "../src/server/app-router.js";
import {StudioAuth} from "../src/server/security/studio-auth.js";
import {EventsDb} from "../src/server/db/events-db.js";
import {StudioServer} from "../src/server/studio-server.js";
import type {SiteConfig} from "../src/shared/types.js";

test("HTTPS cookie selection and administrator claim",async()=>{
 const auth=new StudioAuth({studioOrigin:"https://studio.example",sessionSecret:"test-secret-0123456789abcdef"});
 assert.equal(auth.extractSessionToken("aloha_studio_sid=test"),null);
 assert.equal(auth.extractSessionToken("__Host-aloha_studio=secure; aloha_studio_sid=test"),"secure");
 assert.equal(auth.detectHttps({headers:{"x-forwarded-proto":"http"}}),true);
 assert.equal(getTrustedClientIp({socket:{remoteAddress:"172.50.0.1"},headers:{"x-real-ip":"10.0.0.1"}} as never),"172.50.0.1");
});

test("Studio issues a tab proof only on a document, authorizes the owner explicitly and denies unframed browser calls",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"studio-check-"));
 const db=new EventsDb(":memory:");
 let user={authMode:"oidc",id:"test",username:"test",groups:[] as string[]};
 writeFileSync(join(dir,"index.html"),"<!doctype html><html><head></head><body>Studio</body></html>");
 const studio=new StudioServer({host:"127.0.0.1",port:0,toolsDir:dir,webDistDir:dir,eventsDb:db,getSiteConfig:()=>({accessMode:"only_me"}),studioAuth:{authenticateCookieHeader:()=>user,detectHttps:()=>false},timeMachine:{options:{appRepoDir:dir}},orchestrator:{isBusy:()=>false}} as never);
 const {port}=await studio.start();
 t.after(async()=>{await studio.stop();db.close();rmSync(dir,{recursive:true,force:true})});
 const root="http://127.0.0.1:"+port;
 const api=root+"/api/insights";
 assert.equal((await fetch(api)).status,403);
 assert.equal(db.getSetting("studio_owner_sub"),null);
 user.groups=["admins"];
 assert.equal((await fetch(api)).status,200);
 assert.equal(db.getSetting("studio_owner_sub"),"test");
 assert.doesNotMatch(await (await fetch(root+"/_studio/")).text(),/aloha-tab/);
 const browser=await firefox.launch();
 t.after(()=>browser.close());
 const page=await browser.newPage();
 await page.goto(root+"/_studio/");
 assert.deepEqual(await page.evaluate(async()=>{
   const proof=document.querySelector("meta[name=aloha-tab]")?.getAttribute("content")||"";
   const valid=await fetch("/api/insights",{headers:{"x-aloha-tab":proof}});
   const denied=await fetch("/api/insights");
   const html=await (await fetch("/_studio/")).text();
   return [proof.length,valid.status,denied.status,html.includes("aloha-tab")];
 }),[64,200,403,false]);
});

test("Private HTTPS forms retain their preview on local OpenResty redirects only", async t=>{
 const dir=mkdtempSync(join(tmpdir(),"preview-post-")),socket=join(dir,"sock");
 const db=new EventsDb(":memory:");
 const origin="https://private.example";
 const auth=new StudioAuth({studioOrigin:origin,sessionSecret:"test-secret-0123456789abcdef"});
 const token=await auth.signPreviewToken({mode:"preview"});
 const cfg={siteName:"Fixture",accessMode:"only_me",studioOriginUrl:origin,liveOriginUrl:origin} as SiteConfig;
 const upstream=http.createServer((req,res)=>{
   const url=req.url==="/local" ? "http://private.example/?saved=1#map" :
     req.url==="/relative" ? "/?error=1" :
     req.url==="/auth-test" ? "http://private.example/auth/login" : "https://outside.example/";
   res.writeHead(302,{"Location":url,"Content-Type":req.url==="/local"?"text/html":"text/plain"});
   res.end();
 });
 await new Promise<void>(resolve=>upstream.listen(socket,resolve));
 const router=new AppRouterServer({host:"127.0.0.1",port:0,getSiteConfig:()=>cfg,eventsDb:db,previewSocketPath:socket,getLiveSocketPath:()=>socket,studioAuth:auth} as never);
 const {port}=await router.start();
 t.after(async()=>{await router.stop();db.close();upstream.close();rmSync(dir,{recursive:true,force:true})});
 const request=(path:string,method:string)=>new Promise<string>((resolve,reject)=>{
   http.request({host:"127.0.0.1",port,path,method,headers:{host:"private.example","sec-fetch-dest":"iframe"}},res=>{
     res.resume();
     resolve(res.headers.location||"");
   }).on("error",reject).end();
 });
 const init=await request("/?__aloha_preview_token="+token,"GET");
 const id=new URL(init,origin).searchParams.get("__aloha_draft");
 assert.ok(id);
 const post=(path:string)=>request(path+"?__aloha_draft="+id,"POST");
 assert.equal(await post("/local"),origin+"/?saved=1&__aloha_draft="+id+"#map");
 assert.equal(await post("/relative"),origin+"/?error=1&__aloha_draft="+id);
 assert.equal(await post("/external"),"https://outside.example/");
 assert.equal(await post("/auth-test"),origin+"/auth/login");
});

test("Draft frame is opaque, can still load private assets, change pages, and call the picker",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"app-review-")), socket=join(dir,"sock");
 const db=new EventsDb(":memory:");
 const auth=new StudioAuth({devAuth:true,sessionSecret:"test-secret-0123456789abcdef"});
 const token=await auth.signPreviewToken({mode:"preview"});
 const cfg={siteName:"Testing",accessMode:"invite",studioOriginUrl:"",liveOriginUrl:""} as SiteConfig;
 const upstream=http.createServer((req,res)=>{
   if(req.url?.startsWith("/static/sample.css")){res.setHeader("Content-Type","text/css");res.end("h1{color:rgb(120,45,10)}");return;}
   if(req.url==="/large"){res.setHeader("Content-Type","text/html");res.end(Buffer.alloc(11*1024*1024));return;}
   res.setHeader("Content-Type","text/html");
   res.end('<!doctype html><html><head><link rel="stylesheet" href="/static/sample.css"></head><body><h1>Draft</h1><a href="/next">Next</a></body></html>');
 });
 await new Promise<void>(resolve=>upstream.listen(socket,resolve));
 const router=new AppRouterServer({host:"127.0.0.1",port:0,getSiteConfig:()=>cfg,eventsDb:db,previewSocketPath:socket,getLiveSocketPath:()=>socket,studioAuth:auth} as never);
 const parent=http.createServer((req,res)=>{
   res.setHeader("Content-Type","text/html");
   res.end('<iframe sandbox="allow-forms allow-scripts allow-same-site-none-cookies" src="'+cfg.liveOriginUrl+'/?__aloha_preview_token='+token+'"></iframe><script>const f=document.querySelector("iframe");f.onload=()=>f.contentWindow.postMessage({type:"aloha:init",channel:"a".repeat(32)},"*");onmessage=e=>{if(e.source===f.contentWindow&&e.data.type==="aloha:ready")document.title=e.origin+e.data.route}</script>');
 });
 await new Promise<void>(resolve=>parent.listen(0,"127.0.0.1",resolve));
 const {port}=await router.start();
 cfg.liveOriginUrl="http://127.0.0.1:"+port;
 cfg.studioOriginUrl="http://127.0.0.1:"+(parent.address() as {port:number}).port;
 t.after(async()=>{await router.stop();db.close();parent.close();upstream.close();rmSync(dir,{recursive:true,force:true})});
 const invite=db.createInvite({scope:"live",role:"viewer",label:"test",maxUses:1,ttlSeconds:3600}).invite;
 const sid=await auth.signVisitorToken({accessMode:"invite",inviteId:invite.id});
 const headers={cookie:"aloha_visitor_sid="+sid};
 assert.equal((await fetch(cfg.liveOriginUrl,{headers})).status,200);
 db.revokeInvite(invite.id);
 for(let i=0;i<105;i++)db.createInvite({scope:"live",role:"viewer",label:"x"});
 assert.equal((await fetch(cfg.liveOriginUrl,{headers})).status,403);
 const previewHeaders={cookie:"aloha_preview_token="+token};
 assert.equal((await fetch(cfg.liveOriginUrl+"/large",{headers:previewHeaders})).status,502);
 // The router must reject the declared size before reading any bytes. Sending
 // the entire body here races the early 413 with a client-side EPIPE.
 const oversize = await new Promise<number | undefined>((resolve,reject)=>{
   const req = http.request(cfg.liveOriginUrl,{
     method:"POST",headers:{...previewHeaders,"content-length":10*1024*1024+1},
     signal:AbortSignal.timeout(5000)
   },res=>{res.resume();resolve(res.statusCode)});
   req.on("error",reject);
   req.flushHeaders();
 });
 assert.equal(oversize,413);
 const browser=await firefox.launch();
 t.after(()=>browser.close());
 const page=await browser.newPage();
 await page.goto(cfg.studioOriginUrl);
 await page.waitForFunction(()=>document.title==="null/",null,{timeout:3500});
 const frame=page.frameLocator("iframe");
 assert.equal(await frame.locator("h1").evaluate(h=>getComputedStyle(h).color),"rgb(120, 45, 10)");
 await frame.locator("a").click({timeout:2000});
 await page.waitForFunction(()=>document.title==="null/next",null,{timeout:3500});
});

test("Preview data is separate from live, searchable, admin-editable and hides credentials",async t=>{
 const {DatabaseSync}=await import("node:sqlite");
 const {DataInspector}=await import("../src/server/data-inspector.js");
 const dir=mkdtempSync(join(tmpdir(),"studio-data-"));
 const db=new EventsDb(":memory:"), previewDbPath=join(dir,"draft.db");
 const fixture=new DatabaseSync(previewDbPath);
 fixture.exec("CREATE TABLE registrations(id TEXT PRIMARY KEY, name TEXT, session_id TEXT); INSERT INTO registrations VALUES('01','Zoë','private'); CREATE TABLE _aloha_users(id INTEGER)");
 fixture.close();
 let role="editor";
 const studio=new StudioServer({host:"127.0.0.1",port:0,toolsDir:dir,webDistDir:dir,eventsDb:db,previewDbPath,dataInspector:new DataInspector(join(dir,"live.db")),getSiteConfig:()=>({accessMode:"only_me"}),studioAuth:{authenticateCookieHeader:()=>({authMode:"dev",role}),detectHttps:()=>false},timeMachine:{options:{appRepoDir:dir}},orchestrator:{isBusy:()=>false,withWorkspaceLock:(run:()=>Promise<unknown>)=>run()}} as never);
 const {port}=await studio.start();
 t.after(async()=>{await studio.stop();db.close();rmSync(dir,{recursive:true,force:true})});
 const root="http://127.0.0.1:"+port+"/api/data/", base=root+"preview/tables",rows=base+"/registrations/rows";
 assert.equal((await fetch(base)).status,403);
 assert.equal((await fetch(rows)).status,403);
 const write=(method:string,body:object,path=rows)=>fetch(path,{method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
 assert.equal((await write("POST",{values:{id:"02"}})).status,403);
 role="admin";
 const {tables}=await (await fetch(base)).json();
 assert.equal(tables.length,1);
 assert.equal(tables[0].columns.length,3);
 assert.equal(tables[0].rowCount,1);
 assert.equal((await fetch(base+"/_aloha_users/rows")).status,404);
 assert.equal((await write("POST",{values:{id:"02",session_id:"unsafe"}})).status,400);
 assert.equal((await write("POST",{values:{id:"02",name:"Bob"}})).status,200);
 assert.equal((await write("PATCH",{pkColumn:"name",pkValue:"Bob",values:{name:"Mallory"}})).status,400);
 assert.equal((await write("PATCH",{pkColumn:"id",pkValue:"02",values:{name:"Ben"}})).status,200);
 assert.equal((await (await fetch(rows+"?filterColumn=name&filterValue=Ben")).json()).total,1);
 assert.equal((await (await fetch(rows+"?search=private")).json()).total,0);
 assert.equal((await fetch(rows+"?filterColumn=session_id&filterValue=private")).status,400);
 const csv=base+"/registrations/csv";
 assert.equal((await write("POST",{csv:"id,name\n03,Ada\n01,David"},csv)).status,400);
 assert.equal((await (await fetch(rows)).json()).total,2);
 assert.equal((await write("POST",{csv:"id,name\n03,Ada"},csv)).status,200);
 assert.equal(await (await fetch(csv)).text(),"id,name\r\n01,Zoë\r\n02,Ben\r\n03,Ada\r\n");
 assert.equal((await write("DELETE",{pkColumn:"id",pkValue:"02"})).status,200);
 const res=await fetch(rows+"?search=Zo");
 assert.equal(res.headers.get("cache-control"),"no-store");
 assert.deepEqual((await res.json()).rows,[{id:"01",name:"Zoë",session_id:"[hidden]"}]);
 assert.deepEqual(await (await fetch(root+"tables")).json(),{engine:"sqlite",tables:[]});
});

test("A preview reader tolerates a short database lock during worker handover",async t=>{
 const {Worker}=await import("node:worker_threads");
 const {DataInspector}=await import("../src/server/data-inspector.js");
 const dir=mkdtempSync(join(tmpdir(),"preview-handover-"));
 const file=join(dir,"app.db");
 const worker=new Worker(`
   const {parentPort,workerData}=require("node:worker_threads");
   const db=new (require("node:sqlite").DatabaseSync)(workerData);
   db.exec("CREATE TABLE responses(id INTEGER PRIMARY KEY); BEGIN EXCLUSIVE; INSERT INTO responses VALUES(1)");
   parentPort.postMessage("writing");
   setTimeout(()=>{db.exec("COMMIT");db.close()},40);
 `,{eval:true,workerData:file});
 t.after(async()=>{await worker.terminate();rmSync(dir,{recursive:true,force:true})});
 await once(worker,"message");
 assert.equal(new DataInspector(file,true).listTables()[0]?.rowCount,1);
});

test("HTTPS draft GET, POST and upgrade isolate partitioned cookies from legacy preview and live",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"draft-cookies-")),socket=join(dir,"sock");
 const db=new EventsDb(":memory:");
 const origin="https://private.example";
 const auth=new StudioAuth({studioOrigin:origin,sessionSecret:"test-secret-0123456789abcdef"});
 const token=await auth.signPreviewToken({mode:"preview"});
 const cfg={siteName:"Fixture",accessMode:"public",studioOriginUrl:origin,liveOriginUrl:origin} as SiteConfig;
 const upstream=http.createServer((req,res)=>{
   const received=req.headers.cookie||"";
   const csrf=received.match(/(?:^|; )aloha_csrf=([^;]+)/)?.[1];
   if(req.method==="POST" && (!csrf || csrf!==req.headers["x-csrf"])) res.statusCode=403;
   res.setHeader("Set-Cookie",["aloha_csrf=fresh; Path=/; HttpOnly; SameSite=Lax; Secure",
     "aloha_frame_aloha_session=injected","aloha_draft_aloha_session=injected","aloha_preview_token=injected"]);
   res.end(received);
 });
 upstream.on("upgrade",(req,sock)=>{
   const body=req.headers.cookie||"";
   sock.end("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: "+body.length+"\r\n\r\n"+body);
 });
 await new Promise<void>(resolve=>upstream.listen(socket,resolve));
 const router=new AppRouterServer({host:"127.0.0.1",port:0,getSiteConfig:()=>cfg,eventsDb:db,previewSocketPath:socket,getLiveSocketPath:()=>socket,studioAuth:auth} as never);
 const {port}=await router.start();
 t.after(async()=>{await router.stop();db.close();upstream.close();rmSync(dir,{recursive:true,force:true})});
 const request=(path:string,cookie="",method="GET")=>new Promise<{body:string,status:number|undefined,headers:http.IncomingHttpHeaders}>((resolve,reject)=>{
   const upgrade=method==="WS";
   http.request({host:"127.0.0.1",port,path,method:upgrade?"GET":method,headers:{
     host:"private.example","sec-fetch-dest":"iframe",cookie,"x-csrf":"frame",
     ...(upgrade?{connection:"Upgrade",upgrade:"websocket"}:{})
   }},res=>{
     let body="";
     res.on("data",chunk=>body+=chunk);
     res.on("end",()=>resolve({body,status:res.statusCode,headers:res.headers}));
   }).on("error",reject).end();
 });
 const init=await request("/?__aloha_preview_token="+token);
 const grant=new URL(init.headers.location!,origin).search;
 assert.match(grant,/__aloha_draft=/);
 const frame="aloha_frame_aloha_csrf=frame; aloha_frame_aloha_session=frame";
 const legacy="aloha_draft_aloha_csrf=old; aloha_draft_aloha_session=legacy";
 const mixed="aloha_session=live; aloha_visitor_sid=private; "+legacy+"; "+frame;
 const legacyPreview=mixed+"; aloha_preview_token="+token;
 const get=await request("/"+grant,mixed);
 assert.equal(get.body,"aloha_csrf=frame; aloha_session=frame");
 assert.deepEqual(get.headers["set-cookie"],["aloha_frame_aloha_csrf=fresh; Path=/; HttpOnly; Secure; SameSite=None; Partitioned"]);
 for(const cookie of [frame,mixed]){
   const post=await request("/gate"+grant,cookie,"POST");
   assert.equal(post.status,200);
   assert.equal(post.body,get.body);
 }
 const missing=await request("/gate"+grant,legacy,"POST");
 assert.equal(missing.status,403);
 assert.equal(missing.body,"");
 const live=await request("/",mixed);
 assert.equal(live.body,"aloha_session=live");
 assert.deepEqual(live.headers["set-cookie"],["aloha_csrf=fresh; Path=/; HttpOnly; SameSite=Lax; Secure"]);
 const old=await request("/",legacyPreview);
 assert.equal(old.body,"aloha_csrf=old; aloha_session=legacy");
 assert.deepEqual(old.headers["set-cookie"],["aloha_draft_aloha_csrf=fresh; Path=/; HttpOnly; SameSite=Lax; Secure"]);
 assert.equal((await request("/"+grant,mixed,"WS")).body,get.body);
 assert.equal((await request("/",mixed,"WS")).body,live.body);
 assert.equal((await request("/",legacyPreview,"WS")).body,old.body);
 cfg.liveOriginUrl="http://private.example";
 const local=await request("/"+grant,mixed);
 assert.equal(local.body,old.body);
 assert.deepEqual(local.headers["set-cookie"],old.headers["set-cookie"]);
});

test("Revocation stops open invited sockets and denies existing draft handles and new upgrades",async t=>{
 const {WebSocket,WebSocketServer}=await import("ws");
 const db=new EventsDb(":memory:");
 const auth=new StudioAuth({devAuth:true,sessionSecret:"test-secret-0123456789abcdef"});
 const dir=mkdtempSync(join(tmpdir(),"invite-")),socket=join(dir,"sock");
 const app=http.createServer((_req,res)=>res.end("ok"));
 const ws=new WebSocketServer({server:app});
 app.listen(socket);
 await once(app,"listening");
 const cfg={accessMode:"invite",studioOriginUrl:"https://studio.example",liveOriginUrl:""} as SiteConfig;
 const router=new AppRouterServer({host:"127.0.0.1",port:0,getSiteConfig:()=>cfg,eventsDb:db,
   previewSocketPath:socket,getLiveSocketPath:()=>socket,studioAuth:auth} as never);
 const {port}=await router.start();
 const url=cfg.liveOriginUrl=cfg.studioOriginUrl="http://127.0.0.1:"+port;
 t.after(async()=>{await router.stop();for(const client of ws.clients) client.terminate();ws.close();app.close();db.close();rmSync(dir,{recursive:true,force:true})});
 const live=db.createInvite({scope:"live",role:"viewer"}).invite;
 const studio=db.createInvite({scope:"studio",role:"viewer"}).invite;
 const token=await auth.signPreviewToken({mode:"preview",sub:"invite:"+studio.id});
 const entry=await fetch(url+"/?__aloha_preview_token="+token,{redirect:"manual",headers:{"sec-fetch-dest":"iframe"}});
 assert.equal(entry.status,303);
 const draft=url+entry.headers.get("location");
 assert.equal((await fetch(draft)).status,200);
 const sid=await auth.signVisitorToken({accessMode:"invite",inviteId:live.id});
 const visitor=new WebSocket(url.replace("http:","ws:"),{headers:{cookie:"aloha_visitor_sid="+sid}});
 const preview=new WebSocket(draft.replace("http:","ws:"),{origin:"null"});
 await Promise.all([once(visitor,"open"),once(preview,"open")]);
 const close=async(client:InstanceType<typeof WebSocket>,id:string)=>{
   const closed=once(client,"close",{signal:AbortSignal.timeout(3000)});
   db.revokeInvite(id);
   await closed;
 };
 await close(preview,studio.id);
 assert.equal(visitor.readyState,WebSocket.OPEN);
 assert.equal((await fetch(draft)).status,403);
 const denied=new WebSocket(draft.replace("http:","ws:"),{origin:"null"});
 assert.match((await once(denied,"error"))[0].message,/403/);
 await close(visitor,live.id);
});
