import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { EventsDb } from "../src/server/db/events-db.js";
import { StudioServer } from "../src/server/studio-server.js";

test("HTTPS personas use the Lua session cookie in both preview contexts and clear both for guests", async t => {
  const dir = mkdtempSync(join(tmpdir(), "studio-persona-"));
  const previewDbPath = join(dir, "preview.db");
  const db = new DatabaseSync(previewDbPath);
  db.exec(`CREATE TABLE _aloha_users(id INTEGER PRIMARY KEY,email,display_name,password_hash,role,email_verified,disabled,created_at);
           CREATE TABLE _aloha_sessions(user_id,token_hash,csrf_token,expires_at,created_at,last_seen_at);`);
  const eventsDb = new EventsDb(":memory:");
  const studio = new StudioServer({
    host: "127.0.0.1", port: 0, toolsDir: dir, webDistDir: dir, eventsDb, previewDbPath,
    getSiteConfig: () => ({}), getLiveOriginUrl: () => "https://qa.example",
    studioAuth: {
      authenticateCookieHeader: () => ({id:"owner",role:"admin",authMode:"dev"}),
      detectHttps: () => true, signPreviewToken: () => "preview"
    },
    timeMachine: {options:{appRepoDir:dir}}, orchestrator: {isBusy: () => false}
  } as never);
  const {port} = await studio.start();
  t.after(async () => { await studio.stop(); eventsDb.close(); db.close(); rmSync(dir,{recursive:true,force:true}); });
  for (const persona of ["member","guest"]) {
    const response = await fetch(`http://127.0.0.1:${port}/api/preview/persona`, {
      method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({persona})
    });
    assert.equal(response.status, 200);
    const cookies = response.headers.getSetCookie();
    const frame = cookies.find(c => c.startsWith("aloha_frame_aloha_app_sid="))!;
    const direct = cookies.find(c => c.startsWith("aloha_draft_aloha_app_sid="))!;
    assert.match(frame,/HttpOnly.*Secure; SameSite=None; Partitioned/);
    assert.match(direct,/HttpOnly.*SameSite=Lax; Secure/);
    const token = frame.split(";")[0].split("=")[1];
    assert.equal(direct.split(";")[0].split("=")[1], token);
    if (persona === "member") {
      assert.ok(db.prepare("SELECT 1 FROM _aloha_sessions WHERE token_hash=?").get(createHash("sha256").update(token).digest("hex")));
    } else {
      assert.equal(token,"");
      assert.ok([frame,direct].every(c => c.includes("Max-Age=0;")));
    }
  }
});
