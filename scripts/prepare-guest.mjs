// Resolve during the build only. Never download a rootfs while handling a user request.
import { fetchDistro } from "unkernel/node";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cacheDir = mkdtempSync(join(tmpdir(), "aloha-alpine-"));
try {
  const image = await fetchDistro("alpine", { cacheDir });
  const sha = createHash("sha256").update(readFileSync(image)).digest("hex");
  if (sha !== "562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc") {
    throw Error("Unexpected Alpine image. Check the pinned Unkernel release.");
  }
  copyFileSync(image, "vendor/alpine.erofs");
} finally {
  rmSync(cacheDir, { recursive: true, force: true });
}
