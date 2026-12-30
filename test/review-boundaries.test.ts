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
 assert.equal((await fetch(cfg.liveOriginUrl,{method:"POST",headers:previewHeaders,body:Buffer.alloc(10*1024*1024+1)})).status,413);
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
