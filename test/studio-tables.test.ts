import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { firefox } from "playwright-core";
import { THEME_PRESETS } from "../src/shared/theme-presets.js";

test("Data separates preview and live tables, filters rows and refreshes after a verified import", {
  skip: !existsSync("dist/web/index.html")
}, async () => {
  const browser = await firefox.launch();
  try {
    const page = await browser.newPage({viewport: {width: 375, height: 812}});
    page.setDefaultTimeout(8000);
    const origin = "https://studio.invalid";
    const key = "c".repeat(64);
    const errors: string[] = [];
    const reads: string[] = [];
    const applied: boolean[] = [];
    const config = {
      siteName: "Private fixture", postgresConfigured: false, onboarded: true, accessMode: "only_me", starterId: "blank", safeMode: true,
      publishMode: "safe", studioOriginUrl: origin, liveOriginUrl: origin, allowedInternalHosts: [],
      agentConfig: {adapter:"direct-llm",provider:"openai",builderModel:"fixture",guardModel:"fixture"}
    };
    const health = {state:"healthy",detail:"",label:"OK",pendingPublishCount:0,openErrorsCount:0,circuitTrippedFingerprints:[]};
    const bootstrap = {user:{id:"owner",name:"Owner",role:"admin"},config,health,budget:{todayUsd:0,dailyCapUsd:10,totalUsd:0,runCountToday:0},theme:THEME_PRESETS.clean,
      cards:[],messages:[],secrets:[],checkpoints:[{sha:"aaaaaaa"}],cliTools:[],previewUrl:origin+"/",previewToken:"preview",liveUrl:origin};
    const table = (name:string, rowCount:number) => ({name,rowCount,columns:[
      {name:"id",type:"INTEGER",pk:true,notnull:true},
      {name:"venue",type:"TEXT",pk:false,notnull:false}
    ]});
    const records = Array.from({length:101},(_,i)=>({id:i+1,venue:"Sample "+(i+1)}));
    let unavailable = false;
    page.on("pageerror",e=>errors.push(e.message));
    await page.routeWebSocket("**/ws",()=>{});
    await page.route("**/*", async route=>{
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      const path = url.pathname;
      if (path === "/_studio/") {
        const html = readFileSync("dist/web/index.html","utf8").replace("<head>",'<head><meta name="aloha-tab" content="'+key+'">');
        return route.fulfill({contentType:"text/html",body:html});
      }
      if (/^\/_studio\/assets\/[\w.-]+$/.test(path)) return route.fulfill({path:"dist/web/"+path.slice("/_studio/".length)});
      if (path === "/health") return route.fulfill({json:{openrestyPreview:true}});
      if (!path.startsWith("/api/")) return route.fulfill({contentType:"text/html",body:"<p>Draft</p>"});
      if (request.headers()["x-aloha-tab"] !== key) errors.push("Missing tab proof");
      if (path === "/api/bootstrap") return route.fulfill({json:bootstrap});
      if (path === "/api/guard/status") return route.fulfill({json:{health,cards:[],errorEvents:[]}});
      if (path === "/api/migration/tables") {
        applied.push(request.postDataJSON().apply);
        return route.fulfill({json:{report:[{name:"tickets",columns:2,created:true,added:1,unchanged:0}]}});
      }
      if (path.startsWith("/api/data/")) {
        if (request.method() !== "GET") errors.push("Unexpected mutation "+path);
        reads.push(path);
      }
      if (path === "/api/data/users" || path === "/api/mail") return route.fulfill({json:[]});
      if (path === "/api/data/review") return route.fulfill({json:[{name:"events",candidate:true,brokenLinks:0,rows:1}]});
      if (path === "/api/data/tables") return route.fulfill({json:{tables:config.postgresConfigured ? [] : [table("events",1)]}});
      if (path === "/api/data/tables/events/rows") return route.fulfill({json:{rows:[{id:1,venue:"Published"}],total:1}});
      if (path === "/api/data/preview/tables") {
        if (unavailable) return route.fulfill({status:409,json:{error:"Unavailable"}});
        const tables = [table("events",101),table("empty",0)];
        if (applied.includes(true)) tables.push(table("tickets",1));
        return route.fulfill({json:{tables}});
      }
      if (path === "/api/data/preview/tables/tickets/rows") return route.fulfill({json:{rows:[{id:1,venue:"New venue"}],total:1}});
      if (path === "/api/data/preview/tables/empty/rows") return route.fulfill({json:{rows:[],total:0}});
      if (path === "/api/data/preview/tables/events/rows") {
        const rows = records.filter(r=>r.venue.includes(url.searchParams.get("search")??""));
        const offset = Number(url.searchParams.get("offset"));
        return route.fulfill({json:{rows:rows.slice(offset,offset+Number(url.searchParams.get("limit"))),total:rows.length}});
      }
      return route.fulfill({status:404,json:{error:"Unavailable"}});
    });
    async function open() {
      await page.goto(origin+"/_studio/");
      await page.click('[data-nav-tab="data"]');
      await page.click('[data-data-sub="tables"]');
      await page.waitForSelector(".table-browser table");
    }
    await open();
    const preview = page.locator('[data-table-source="preview"]');
    const live = page.locator('[data-table-source="live"]');
    const tableView = page.locator(".table-browser table");
    assert.equal(await preview.getAttribute("aria-pressed"),"true");
    assert.match(await preview.innerText(),/Preview\s+2/);
    assert.match(await live.innerText(),/Live SQLite\s+1/);
    assert.equal(await page.locator("#btn-add-table-row,#btn-import-csv,#btn-export-csv,[data-delete-row],[data-start-row-edit],#review-cleanup").count(),0);
    assert.equal(await tableView.locator("tbody tr").count(),100);
    assert.ok(await page.evaluate(()=>document.querySelector(".table-browser")!.scrollWidth<=innerWidth));
    await page.click('[data-page="1"]');
    await tableView.getByText("Sample 101",{exact:true}).waitFor();
    await page.fill("#table-search-input","Sample 59");
    await page.press("#table-search-input","Enter");
    await tableView.getByText("Sample 59",{exact:true}).waitFor();
    assert.equal(await tableView.locator("tbody tr").count(),1);
    await page.click('[data-select-table="empty"]');
    await page.getByText("No rows yet.",{exact:true}).waitFor();
    assert.equal(await tableView.locator("th").count(),2);
    assert.equal(reads.includes("/api/data/tables/events/rows"),false);
    await live.click();
    await tableView.getByText("Published").waitFor();
    assert.equal(await page.locator("#transfer-file").count(),0);
    assert.equal(await page.locator("#review-cleanup").count(),1);
    assert.equal(await page.locator("#btn-add-table-row").count(),1);
    await preview.click();
    await page.click(".table-browser summary");
    await page.setInputFiles("#transfer-file",{name:"sample.json",mimeType:"application/json",buffer:Buffer.from('{"version":1}')});
    await page.click("#transfer-check");
    await page.click("#transfer-apply");
    await tableView.getByText("New venue").waitFor();
    assert.match(await preview.innerText(),/Preview\s+3/);
    assert.equal(await page.locator('[data-select-table="tickets"]').getAttribute("aria-pressed"),"true");
    assert.deepEqual(applied,[false,true]);
    config.postgresConfigured = true;
    await open();
    assert.equal(await preview.getAttribute("aria-pressed"),"true");
    assert.match(await live.innerText(),/Live SQLite\s+0/);
    await page.getByText("PostgreSQL tables and rows are excluded", {exact:false}).waitFor();
    await live.click();
    await page.getByText("No live SQLite tables found.", {exact:true}).waitFor();
    await preview.click();
    await tableView.getByText("Sample 1", {exact:true}).waitFor();
    config.postgresConfigured = false;
    unavailable=true;
    await page.click("#btn-refresh-data");
    await page.getByText("Preview unavailable.",{exact:false}).waitFor();
    assert.equal(await tableView.count(),0);
    assert.equal(await preview.getAttribute("aria-pressed"),"true");
    reads.length=0;
    bootstrap.user.role="viewer";
    await open();
    await tableView.getByText("Published").waitFor();
    assert.ok(!reads.some(path=>path.includes("/preview/")));
    assert.equal(await page.locator("[data-table-source], #btn-add-table-row, #transfer-file, [data-delete-row]").count(),0);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
});
