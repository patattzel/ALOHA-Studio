import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { firefox } from "playwright-core";
import { THEME_PRESETS } from "../src/shared/theme-presets.js";

test("Data separates SQLite preview and live PostgreSQL, edits and filters rows and reviews first publication", {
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
    let holdMail = false;
    const applied: boolean[] = [];
    const writes: unknown[] = [];
    const publishes: unknown[] = [];
    let publishId = "";
    let polls = 0;
    const plan = {engine: "postgres", revision:"verified", changes:["Create events"], risks: [] as string[],
      tables: [{name:"events", rows:3, starterRows:2, keys:["1","2","<script>"]}]};
    let liveEmpty = false;
    let liveUnavailable = false;
    let venue = "Published";
    const config = {
      siteName: "Private fixture", postgresConfigured: false, onboarded: true, accessMode: "only_me", starterId: "blank", safeMode: true,
      publishMode: "safe", studioOriginUrl: origin, liveOriginUrl: origin, allowedInternalHosts: [],
      agentConfig: {adapter:"direct-llm",provider:"openai",builderModel:"fixture",guardModel:"fixture"}
    };
    const health = {state:"healthy",detail:"",label:"OK",pendingPublishCount:0,openErrorsCount:0,circuitTrippedFingerprints:[]};
    const bootstrap = {user:{id:"owner",name:"Owner",role:"admin"},config,health,budget:{todayUsd:0,dailyCapUsd:10,totalUsd:0,runCountToday:0},theme:THEME_PRESETS.clean,
      cards:[],messages:[],secrets:[],checkpoints:[{sha:"aaaaaaa",createdAt:new Date().toISOString(),subject:"Update events",trigger:"manual-edit"}],cliTools:[],previewUrl:origin+"/",previewToken:"preview",liveUrl:origin};
    const table = (name:string, rowCount:number) => ({name,rowCount,columns:[
      {name:"id",type:"INTEGER",pk:true,notnull:true,hasDefault:true},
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
      if (path === "/api/publish/plan") return route.fulfill({json:plan});
      if (path === "/api/publish") {
        publishes.push(request.postDataJSON());
        if (publishes.length === 1) {
          publishId = request.headers()["x-aloha-publish-id"];
          return route.fulfill({status:202,json:{publishId}});
        }
        return route.fulfill({json:{ok:true}});
      }
      if (publishId && path === "/api/publish/status/" + publishId) {
        if (request.method() !== "GET") errors.push("Unexpected publish retry");
        if (++polls === 1) return route.fulfill({status:202,json:{publishId}});
        return route.fulfill({json:{ok:true}});
      }
      if (path === "/api/bootstrap") return route.fulfill({json:bootstrap});
      if (path === "/api/guard/status") return route.fulfill({json:{health,cards:[],errorEvents:[]}});
      if (path === "/api/migration/tables") {
        applied.push(request.postDataJSON().apply);
        return route.fulfill({json:{report:[{name:"tickets",columns:2,created:true,added:1,unchanged:0}]}});
      }
      if (/^\/api\/data\/(?:preview\/)?tables\/events\/(?:rows|csv)$/.test(path)) {
        const live = !path.includes("preview");
        const method = request.method();
        if (method !== "GET") {
          const body = request.postDataJSON();
          writes.push({path, method, body});
          if (method === "PATCH") {
            if (live) venue = body.values.venue;
            else records[0].venue = body.values.venue;
          }
          return route.fulfill({json:{ok:true,imported:1}});
        }
        if (path.endsWith("/csv")) return route.fulfill({contentType:"text/csv",body:"id,venue\n1,Event"});
      }
      if (path.startsWith("/api/data/")) {
        if (request.method() !== "GET") errors.push("Unexpected mutation "+path);
        reads.push(path);
      }
      if (path === "/api/mail" && holdMail) await new Promise(resolve=>setTimeout(resolve,500));
      if (path === "/api/data/users" || path === "/api/mail") return route.fulfill({json:[]});
      if (path === "/api/data/review") return route.fulfill({json:[{name:"events",candidate:true,brokenLinks:0,rows:1}]});
      if (path === "/api/data/tables") {
        if (liveUnavailable) return route.fulfill({status:503,json:{error:"Unavailable"}});
        const info = table("events",1);
        const engine = config.postgresConfigured ? "postgres" : "sqlite";
        return route.fulfill({json:{engine,tables:liveEmpty ? [] : [info]}});
      }
      if (path === "/api/data/tables/events/rows") return route.fulfill({json:{rows:[{id:1,venue}],total:1}});
      if (path === "/api/data/preview/tables") {
        if (unavailable) return route.fulfill({status:409,json:{error:"Unavailable"}});
        const tables = [table("events",101),table("empty",0)];
        if (applied.includes(true)) tables.push(table("tickets",1));
        return route.fulfill({json:{engine:"sqlite",tables}});
      }
      if (path === "/api/data/preview/tables/tickets/rows") return route.fulfill({json:{rows:[{id:1,venue:"New venue"}],total:1}});
      if (path === "/api/data/preview/tables/empty/rows") return route.fulfill({json:{rows:[],total:0}});
      if (path === "/api/data/preview/tables/events/rows") {
        const rows = records.filter(r=>r.venue.includes(url.searchParams.get("search")??""))
          .filter(r=>url.searchParams.get("filterColumn")!=="venue" || r.venue===url.searchParams.get("filterValue"));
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
    const frames = new Map<number,number[]>();
    for (const section of ["data","history","settings"]) {
      await page.click('[data-nav-tab="'+section+'"]');
      if (section === "data") await page.waitForSelector(".table-browser table");
      for (const width of [320,390,768,1024,1440,1920,2560]) {
        await page.setViewportSize({width,height:860});
        const layout = await page.locator(".scroll-page").evaluate(el=>{
          const box = el.querySelector(".page-container")!.getBoundingClientRect();
          const title = el.querySelector(".page-title")!.getBoundingClientRect();
          return {frame:[box.left,box.right,title.left,title.top],overflow:el.scrollWidth-el.clientWidth};
        });
        assert.ok(layout.overflow <= 1, section+" overflows at "+width);
        if (section === "data") frames.set(width, layout.frame);
        else assert.deepEqual(layout.frame,frames.get(width),section+" alignment at "+width);
        if (width >= 1440) {
          assert.ok(layout.frame[1]-layout.frame[0] >= 1200 && layout.frame[1]-layout.frame[0] <= 1400);
          if (section === "settings") {
            const tops = await page.locator(".access-card").evaluateAll(cards=>cards.map(c=>c.getBoundingClientRect().top));
            assert.equal(new Set(tops).size,1);
          }
        }
      }
    }
    await page.setViewportSize({width:375,height:812});
    await page.click('[data-nav-tab="data"]');
    await page.waitForSelector(".table-browser table");
    const preview = page.locator('[data-table-source="preview"]');
    const live = page.locator('[data-table-source="live"]');
    const tableView = page.locator(".table-browser table");
    assert.equal(await preview.getAttribute("aria-pressed"),"true");
    assert.match(await preview.innerText(),/Preview SQLite\s+2/);
    assert.match(await live.innerText(),/Live SQLite\s+1/);
    assert.equal(await page.locator("#btn-add-table-row,#btn-import-csv,#btn-export-csv").count(),3);
    assert.equal(await page.locator("#review-cleanup").count(),0);
    assert.equal(await tableView.locator("tbody tr").count(),100);
    assert.ok(await page.evaluate(()=>document.querySelector(".table-browser")!.scrollWidth<=innerWidth));
    await page.click('[data-page="1"]');
    await tableView.getByText("Sample 101",{exact:true}).waitFor();
    await page.fill("#table-search-input","Sample 59");
    await page.press("#table-search-input","Enter");
    await tableView.getByText("Sample 59",{exact:true}).waitFor();
    assert.equal(await tableView.locator("tbody tr").count(),1);
    await page.fill("#table-search-input","Sample");
    await page.selectOption("#table-filter-column","venue");
    await page.fill("#table-filter-value","Sample 1");
    await page.press("#table-filter-value","Enter");
    await tableView.getByText("Sample 1",{exact:true}).waitFor();
    assert.equal(await tableView.locator("tbody tr").count(),1);
    await page.click("#table-search-form [type=reset]");
    await tableView.getByText("Sample 99",{exact:true}).waitFor();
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
    assert.match(await preview.innerText(),/Preview SQLite\s+3/);
    assert.equal(await page.locator('[data-select-table="tickets"]').getAttribute("aria-pressed"),"true");
    assert.deepEqual(applied,[false,true]);
    config.postgresConfigured = true;
    liveEmpty = true;
    holdMail = true;
    await open();
    holdMail = false;
    assert.equal(await preview.getAttribute("aria-pressed"),"true");
    assert.match(await live.innerText(),/Live PostgreSQL\s+0/);
    await live.click();
    await page.getByText("No live PostgreSQL tables found.", {exact:true}).waitFor();
    await page.waitForSelector("#btn-refresh-data:enabled");
    liveEmpty = false;
    await page.click("#btn-refresh-data");
    await tableView.getByText("Published").waitFor();
    assert.equal(await page.locator("#review-cleanup").count(),0);
    assert.ok(await page.evaluate(()=>document.querySelector(".table-browser")!.scrollWidth<=innerWidth));
    for (const source of ["live","preview"]) {
      const base = source === "live" ? "/api/data/tables/events" : "/api/data/preview/tables/events";
      if (source === "preview") await preview.click();
      await page.locator("[data-start-row-edit]").first().click();
      await page.fill('[data-edit-col="venue"]', "Changed "+source);
      await page.click("[data-save-row]");
      await tableView.getByText("Changed "+source).waitFor();
      await page.click("#btn-add-table-row");
      await page.fill('[data-add-col="venue"]',"New");
      await page.click('.table-form [type=submit]');
      await tableView.getByText("Changed "+source).waitFor();
      await page.click("#btn-import-csv");
      await page.fill("#csv-text-input","venue\nTest");
      await page.click('.table-form [type=submit]');
      await tableView.getByText("Changed "+source).waitFor();
      const download = page.waitForEvent("download");
      await page.click("#btn-export-csv");
      assert.equal((await download).suggestedFilename(),source+"-events.csv");
      await page.locator("[data-delete-row]").first().click();
      await page.click('.studio-confirm [value="confirm"]');
      await page.getByText("Row deleted from "+source+".",{exact:true}).waitFor();
      assert.deepEqual(writes.splice(0),[
        {path:base+"/rows",method:"PATCH",body:{pkColumn:"id",pkValue:1,values:{venue:"Changed "+source}}},
        {path:base+"/rows",method:"POST",body:{values:{venue:"New"}}},
        {path:base+"/csv",method:"POST",body:{csv:"venue\nTest"}},
        {path:base+"/rows",method:"DELETE",body:{pkColumn:"id",pkValue:1}}
      ]);
    }
    liveUnavailable = true;
    await page.click("#btn-refresh-data");
    await tableView.getByText("Changed preview").waitFor();
    await live.click();
    await page.getByText("Live database unavailable.",{exact:false}).waitFor();
    assert.equal(await tableView.count(),0);
    liveUnavailable = false;
    await preview.click();
    await tableView.getByText("Changed preview").waitFor();
    plan.risks.push("Would drop a column");
    await page.click("#btn-publish");
    await page.getByText("Would drop a column").waitFor();
    assert.equal(await page.locator(".publish-review [data-confirm]").count(),0);
    await page.click(".publish-review [data-cancel]");
    plan.risks = [];
    await page.click("#btn-publish");
    await page.click(".publish-review summary");
    await page.getByText("events · 3 rows in Preview · 2 starter rows", {exact:true}).waitFor();
    await page.getByText("Other starter rows stay.", {exact:false}).waitFor();
    assert.equal(await page.locator(".publish-review script").count(),0);
    assert.equal(await page.locator(".publish-review input:checked").count(),0);
    await page.check('[data-copy-key="1"]');
    await page.keyboard.press("Escape");
    await page.waitForSelector(".publish-review",{state:"detached"});
    assert.deepEqual(publishes,[]);
    await page.click("#btn-publish");
    await page.click(".publish-review summary");
    await page.check("[data-copy-all]");
    await page.uncheck('[data-copy-key="1"]');
    await page.getByText("2 rows selected").waitFor();
    const pending = page.waitForResponse(r => r.url().includes("/api/publish/status/"));
    await page.click(".publish-review [data-confirm]");
    await pending;
    assert.equal(await page.isDisabled("#btn-publish"),true);
    await page.getByText("Published latest version to visitors.").waitFor();
    assert.equal(polls,2);
    assert.deepEqual(publishes,[{migration:{revision:"verified",selections:[{table:"events",keys:["1","<script>"]}]}}]);
    await tableView.getByText("Changed preview").waitFor();
    plan.revision = "no-changes";
    plan.changes = [];
    plan.tables = [];
    const noChanges = page.waitForResponse(r=>new URL(r.url()).pathname==="/api/publish");
    await page.click("#btn-publish");
    await noChanges;
    assert.deepEqual(publishes.at(-1),{migration:{revision:"no-changes",selections:[]}});
    await page.waitForSelector("#btn-publish:enabled");
    await page.waitForSelector("#btn-refresh-data:enabled");
    venue = "Published";
    config.postgresConfigured = false;
    unavailable=true;
    await page.click("#btn-refresh-data");
    await page.getByText("Preview unavailable.",{exact:false}).waitFor();
    assert.equal(await tableView.count(),0);
    assert.equal(await preview.getAttribute("aria-pressed"),"true");
    reads.length=0;
    bootstrap.user.role="viewer";
    await page.goto(origin+"/_studio/");
    await page.locator("[data-nav-tab]").first().waitFor();
    assert.equal(await page.locator('[data-nav-tab="data"]').count(),0);
    assert.ok(!reads.some(path=>path.includes("/data/")));
    assert.equal(await page.locator("[data-table-source], #btn-add-table-row, #transfer-file, [data-delete-row]").count(),0);
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
  }
});
