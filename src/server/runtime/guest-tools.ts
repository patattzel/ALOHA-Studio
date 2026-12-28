import { execFile } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { guestAgents, type GuestAgent } from "../../shared/guest-agents.js";
import { verifiedArchive } from "../agents/cli-packages.js";

// ARM64 packages only. Extract pinned files without npm scripts. Nothing downloaded runs on the host.
const registry = "https://registry.npmjs.org/";
const manifest: Record<GuestAgent, [string,string,string[]][]> = {
  agy: [["https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/linux-arm/cli_linux_arm64.tar.gz",
    "4ccca64dd7eb8aafcc0513350f4d7f3b46c71c2a71751eca329a0c492b4c59fe627d9e741786dcba0fb02c70143747392eb1380573ce0629690868afee409265", ["antigravity"]]],
  codex: [[registry+"@openai/codex/-/codex-0.180.0-linux-arm64.tgz",
    "f1b881aa3e572eb8df0753ca079fd69598ca506850f24a110558b908847083ded95e571dd37f6f8b327780e7ebff7cffd2c51a23ef51c7c19512d4be7ec439b0",
    ["package/vendor/aarch64-unknown-linux-musl/bin/codex","package/vendor/aarch64-unknown-linux-musl/codex-path/rg"]]],
  claude: [[registry+"@anthropic-ai/claude-code-linux-arm64/-/claude-code-linux-arm64-2.1.358.tgz",
    "620a7a730050aee0e000124c1ae36a53dbf30647b4e936365e74ba4d6afeecb8107e2292070aabad3166282202755411648c35f99f0e4e8c4032abd4abe71a12", ["package/claude"]]],
  opencode: [[registry+"opencode-linux-arm64/-/opencode-linux-arm64-1.19.6.tgz",
    "5a79597ba060c4a31e6ae9e25ab7e228d4aadad933e051b001db0131e37958fc2cc54455bba426d9e42ebf54af98960612634ac7255f5f79b5c28aef70ff9cf5", ["package/bin/opencode"]]],
  gemini: [[registry+"node-linux-arm64/-/node-linux-arm64-24.24.0.tgz",
    "a71420e8d4b23526c391cfe4a7533e0225562f9a629a5f86c00eea565868fdcc1d27fec41dbc561a5c8ce2b9da0edb1237aa294484506f79add2dce8b250e8b5", ["package/bin/node"]],
    [registry+"@google/gemini-cli/-/gemini-cli-0.74.1.tgz",
    "41e044b53faa87fd67aaff8cc55ea01a518dce2b49d17e41d9ccbbeef980cf7e6f95cc316181ae6b51fb2ac4a7dfc314b0471e2fb22a57b3a4fe482801bfd926", ["package/bundle","package/package.json"]]]
};

export async function prepareGuestTool(cache: string, agent: GuestAgent) {
  const dir = resolve(cache, agent + "-" + guestAgents[agent].version);
  if (existsSync(dir)) {
    if (!lstatSync(dir).isDirectory()) throw Error("Invalid tool cache");
    return dir;
  }
  mkdirSync(cache,{recursive:true,mode:0o700});
  const temp = mkdtempSync(resolve(cache, ".install-"));
  try {
    for (const [url,hash,files] of manifest[agent]) {
      const archive = await verifiedArchive(url,hash,temp);
      await promisify(execFile)("tar", ["-xzf",archive,"--no-same-owner",...files],
        {cwd:temp,env:{PATH:"/usr/bin:/bin"},timeout:90000});
      unlinkSync(archive);
      const executable = files[0];
      if (executable === "package/bundle") continue;
      for (const file of files) {
        const source = join(temp,file);
        if (!lstatSync(source).isFile()) throw Error("Invalid CLI archive");
        chmodSync(source,0o755);
        renameSync(source,join(temp,file.endsWith("/rg") ? "rg" : agent === "gemini" ? "node" : agent));
      }
    }
    renameSync(temp,dir);
    return dir;
  } finally { rmSync(temp,{recursive:true,force:true}); }
}
