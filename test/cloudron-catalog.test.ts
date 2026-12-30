import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildCatalogEntry,
  mergeCatalog,
  validateCatalog,
  verifyProject
} from "../scripts/cloudron-versions.mjs";

const ROOT_DIR = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PKG_VERSION: string = JSON.parse(readFileSync(join(ROOT_DIR, "package.json"), "utf8")).version;

test("Cloudron and the guide use the same Studio icon", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT_DIR, "CloudronManifest.json"), "utf8"));
  const icon = readFileSync(join(ROOT_DIR, manifest.icon));
  assert.deepEqual(icon, readFileSync(join(ROOT_DIR, "docs/public/logo.png")));
  assert.equal(icon.readUInt32BE(16), 256);
  assert.equal(icon.readUInt32BE(20), 256);
  assert.deepEqual(readFileSync(join(ROOT_DIR, "src/web/logo.svg")), readFileSync(join(ROOT_DIR, "logo.svg")));
});

test("CloudronManifest.json passes community app verification", async () => {
  const result = await verifyProject({ rootDir: ROOT_DIR });
  assert.equal(result.version, PKG_VERSION);
  const manifest = JSON.parse(readFileSync(join(ROOT_DIR, "CloudronManifest.json"), "utf8"));
  assert.equal(manifest.minBoxVersion, "10.0.0");
  assert.equal(manifest.httpPort, 3000);
  assert.ok(manifest.addons.oidc);
  assert.ok(manifest.addons.sendmail);
  assert.ok(manifest.addons.recvmail);
  assert.ok(manifest.addons.postgresql?.optional);
});

test("buildCatalogEntry and mergeCatalog generate valid digest-pinned CloudronVersions.json", async () => {
  const digest = `ghcr.io/patattzel/aloha-studio@sha256:${"a".repeat(64)}`;
  const sha = "b".repeat(40);
  const { version, entry } = await buildCatalogEntry({
    rootDir: ROOT_DIR,
    image: digest,
    revision: sha,
    repo: "patattzel/ALOHA-Studio",
    publishState: "published"
  });

  const catalog = mergeCatalog({ existingCatalog: undefined, version, entry, stable: true });
  validateCatalog(catalog);
  assert.equal(catalog.versions[PKG_VERSION].manifest.httpPort, 3000);
  assert.equal(catalog.versions[PKG_VERSION].manifest.httpPorts.LIVE_DOMAIN.containerPort, 3001);
  assert.equal(catalog.versions[PKG_VERSION].manifest.dockerImage, digest);
  assert.equal(catalog.versions[PKG_VERSION].manifest.packageUrl, `https://github.com/patattzel/ALOHA-Studio/tree/${sha}`);
  const logo = `https://raw.githubusercontent.com/patattzel/ALOHA-Studio/${sha}/logo.png`;
  assert.equal(entry.manifest.iconUrl, logo);
  assert.ok(entry.manifest.mediaLinks.includes(logo));
  assert.ok(!catalog.versions[PKG_VERSION].manifest.description.startsWith("file://"));

  const dir = mkdtempSync(join(tmpdir(), "aloha-cat-"));
  try {
    const outPath = join(dir, "CloudronVersions.json");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(outPath, JSON.stringify(catalog, null, 2), "utf8");
    const verified = await verifyProject({ rootDir: ROOT_DIR, catalogPath: outPath, tag: `v${PKG_VERSION}` });
    assert.equal(verified.catalogChecked, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
