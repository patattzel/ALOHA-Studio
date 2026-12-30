// Resolve during the build only. Never download a rootfs while handling a user request.
import { fetchDistro } from "unkernel/node";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cacheDir = mkdtempSync(join(tmpdir(), "aloha-guest-"));
async function download(name) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchDistro(name, { cacheDir });
    } catch (error) {
      // Retry temporary release-host outages only. Never retry an integrity error.
      if (attempt >= 3 || !/^GET .*: (429|5\d\d)\b/.test(error.message)) throw error;
      const seconds = 3 * 2 ** attempt;
      console.warn(`Retrying ${name} download in ${seconds}s`);
      await delay(seconds * 1000);
    }
  }
}

try {
  for (const [name, expected] of [
    ["alpine", "562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc"],
    ["debian", "15c80aff5089bf6cbcd82964bcecafa1bea5086aa526170bcbd4974b947cdf78"]
  ]) {
    const image = await download(name);
    const sha = createHash("sha256").update(readFileSync(image)).digest("hex");
    if (sha !== expected) throw Error("Unexpected " + name + " image. Check the pinned Unkernel release.");
    copyFileSync(image, "vendor/" + name + ".erofs");
  }
} finally {
  rmSync(cacheDir, { recursive: true, force: true });
}
