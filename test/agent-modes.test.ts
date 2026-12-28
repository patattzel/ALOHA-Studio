import test from "node:test";
import assert from "node:assert/strict";
import { buildCliInvocation } from "../src/server/agents/cli-adapters.js";

test("Automated builders use one-shot editing without unrestricted tool approvals", () => {
  const prompt = "--example task with spaces";
  const args = (adapter: Parameters<typeof buildCliInvocation>[0]["adapter"], account = false) =>
    buildCliInvocation({ adapter, account, prompt, model: "model", provider: "provider", binaryPath: "cli" }).args;
  assert.deepEqual(args("antigravity"), [
    "--mode", "accept-edits", "--disable-slash-commands", "-p", prompt, "--output-format", "stream-json"
  ]);
  for (const account of [true, false]) {
    assert.deepEqual(args("claude-code", account), [
      "-p", "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits",
      ...(account ? [] : ["--model", "model"]), "--", prompt
    ]);
    assert.deepEqual(args("codex", account), [
      "exec", "--json", "--skip-git-repo-check", "--sandbox", "workspace-write",
      ...(account ? ["-c", 'forced_login_method="chatgpt"'] : ["--model", "model"]), "--", prompt
    ]);
  }
  assert.deepEqual(args("gemini"), [
    "--approval-mode", "auto_edit", "--output-format", "stream-json", "--model", "model", "--prompt=" + prompt
  ]);
  assert.deepEqual(args("opencode"), ["run", "--format", "json", "-m", "provider/model", "--", prompt]);
});
