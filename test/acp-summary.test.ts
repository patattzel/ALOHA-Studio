import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAlohaPlatform } from "../src/server/index.js";
import { runAcpSession } from "../src/server/agents/acp-adapter.js";

// A real ACP subprocess can announce commands before sending any response text.
const agent = `
const send = msg => console.log(JSON.stringify({ jsonrpc: "2.0", ...msg }));
const update = (sessionUpdate, rest) => send({
  method: "session/update", params: { sessionId: "review", update: { sessionUpdate, ...rest } }
});
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send({ id, result: {} });
  if (method === "session/new") {
    update("available_commands_update", { availableCommands: [{ name: "goal", description: "Run until finished" }] });
    send({ id, result: { sessionId: "review" } });
  }
  if (method === "session/prompt") {
    update("user_message_chunk", { content: { type: "text", text: "Private prompt" } });
    update("agent_thought_chunk", { content: { type: "text", text: "Thinking" } });
    update("tool_call", { title: "Check files" });
    update("agent_message_chunk", { content: { type: "image", data: "private" } });
    if (params.prompt[0].text !== "silent") {
      update("agent_message_chunk", { content: { type: "text", text: "No " } });
      update("future_update", { text: "More metadata" });
      update("agent_message_chunk", { content: { type: "text", text: "issues." } });
    }
    update("usage_update", { used: 12 });
    send({ id, result: { stopReason: "end_turn" } });
  }
});
`;

for (const prompt of ["review", "silent"]) {
  test("ACP keeps session metadata out of " + prompt + " responses", async () => {
    const messages: string[] = [];
    const result = await runAcpSession({
      command: process.execPath, args: ["-e", agent], cwd: process.cwd(), env: {}, prompt,
      timeoutMs: 5000,
      onUpdate: ({ kind, text }) => { if (kind === "message") messages.push(text); }
    });
    assert.equal(result.exitCode, 0);
    assert.match(result.rawLog, /available_commands_update/);
    assert.equal(result.assistantText, prompt === "review" ? "No issues." : "");
    assert.equal(messages.join(""), result.assistantText);
  });
}

test("Site health shows the review outcome while the log retains the actual answer", async () => {
  const root = mkdtempSync(join(tmpdir(), "aloha-review-summary-"));
  const platform = await createAlohaPlatform({
    dataDir: root, runDir: join(root, "run"), devAuth: true, studioPort: 0, livePort: 0
  });
  try {
    const bin = join(root, "tools", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "agy"), "#!" + process.execPath + "\n" + agent, { mode: 0o755 });
    const cfg = platform.eventsDb.getSiteConfig()!;
    cfg.agentConfig.adapter = "antigravity";
    cfg.agentConfig.agentReviewEnabled = true;
    platform.eventsDb.saveSiteConfig(cfg);
    const [cp] = await platform.timeMachine.listCheckpoints();
    await platform.selfHeal.runPostCommitAutoReview({ ...cp, trigger: "terminal" });
    const health = await platform.selfHeal.getHealthStatus();
    assert.equal(health.detail, "AI review completed without edits · " + cp.shortSha);
    assert.equal(health.lastReviewSummary, health.detail);
    const card = platform.eventsDb.listActivityCards(10).find(c => c.kind === "review" && c.runId === cp.shortSha);
    assert.equal(card?.detail, cp.shortSha + " · No issues.");
  } finally {
    await platform.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
