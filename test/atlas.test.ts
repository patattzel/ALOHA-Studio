import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firefox } from "playwright-core";
import { createAlohaPlatform } from "../src/server/index.js";

test("Atlas dispatch, stale edits, CSRF, persistence and mobile navigation", async () => {
  const root = mkdtempSync(join(tmpdir(), "atlas-"));
  const p = await createAlohaPlatform({dataDir:root, runDir:join(root,"run"), devAuth:true,studioPort:0,livePort:0});
  const browser = await firefox.launch();
  try {
    const page = await browser.newPage({viewport:{width:1440,height:960},deviceScaleFactor:1.5});
    page.setDefaultTimeout(5500);
    const shots = process.env.ATLAS_SHOTS;
    const shot = async (name:string) => {
      if(shots) await page.screenshot({path:join(shots,name+".png"), fullPage:true});
    };
    await page.request.post(p.studioUrl+"/auth/dev-login", {data:{username:"owner"}});
    const setup = await page.request.post(p.studioUrl+"/api/onboarding", {data:{starterId:"atlas",accessMode:"public"}});
    assert.equal(setup.status(),200,(await setup.text()).slice(0,250));
    const report = p.eventsDb.getSetting<{pages:Array<{width:number,controls:number}>}>("quality.report");
    assert.ok(report?.pages.length);
    for (const {width,controls} of report.pages) {
      assert.equal(controls,18,"Count the complete board after initial data loads at "+width+"px");
    }
    const errors:string[] = [];
    page.on("pageerror", e=>errors.push(e.message));
    page.on("response", res=>{if(res.status()>=400) errors.push(res.url()+" "+res.status())});
    await page.goto(p.liveUrl);
    const ticket=page.locator(".ticket").first();
    await ticket.waitFor().catch(e=>{throw new Error(JSON.stringify(errors)+e.message)});
    await shot("01-atlas");
    const post = (form:Record<string,string>,token="")=>page.request.post(p.liveUrl+"/ops",{form,headers:{"X-CSRF-Token":token}});
    const token = (await page.locator("meta[name=csrf-token]").getAttribute("content"))!;
    assert.equal((await post({action:"advance",rev:"0"})).status(),403);
    assert.equal((await post({action:"assign",ticket:"2",crew:"1",rev:"0"},token)).status(),422);
    await page.click("[data-zone='4']");
    await page.click("dialog [data-new]");
    await page.fill("[name=title]","Wasserstation auffüllen");
    await page.selectOption("[name=priority]","3");
    await shot("02-meldung");
    await page.click("form button");
    await page.locator("dialog").waitFor({state:"hidden"});
    assert.equal((await post({action:"advance",rev:"0"},token)).status(),409);
    assert.match(await ticket.innerText(),/Wasserstation/);
    await ticket.click();
    await page.selectOption("[name=crew]","4");
    await shot("03-nova");
    await page.click("form button");
    await page.getByText(/Nova im Einsatz/).waitFor();
    await shot("04-einsatz");
    await page.click("nav [data-page='1']");
    await page.click("[data-advance]");
    await page.locator(".sim").getByText("18:45",{exact:true}).waitFor();
    await shot("05-programm");
    await page.selectOption("#stage","4");
    assert.equal(await page.locator(".slot").count(),5);
    await page.click("nav [data-page='2']");
    await page.locator(".team [data-ticket]").filter({hasText:"Wasserstation"}).click();
    await page.click("form button");
    await page.locator("dialog").waitFor({state:"hidden"});
    await page.reload();
    await ticket.waitFor();
    await page.click("nav [data-page='3']");
    await page.getByText("Erledigt · Wasserstation auffüllen").waitFor();
    await shot("06-journal");
    const download = page.waitForEvent("download");
    await page.click("[data-export]");
    assert.equal((await download).suggestedFilename(),"atlas.csv");
    for(const width of [320,390,768,1366]){
      await page.setViewportSize({width,height:844});
      await page.click("nav [data-page='0']");
      assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
      if(width===390) await shot("07-mobil");
    }
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
    await p.stop();
    rmSync(root,{recursive:true,force:true});
  }
});
