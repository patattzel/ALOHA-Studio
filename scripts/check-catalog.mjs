import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { buildCatalogEntry, mergeCatalog } from "./cloudron-versions.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const repo = process.env.GITHUB_REPOSITORY || "patattzel/ALOHA-Studio";
const { version } = JSON.parse(readFileSync("CloudronManifest.json", "utf8"));
const existingCatalog = JSON.parse(git("show", "HEAD^:CloudronVersions.json"));
const after = JSON.parse(readFileSync("CloudronVersions.json", "utf8"));
const { manifest, ts, publishState } = after.versions[version];
const image = manifest.dockerImage;
assert.equal(image.split("@")[0], `ghcr.io/${repo.split("/")[0].toLowerCase()}/aloha-studio`);
const revision = git("rev-parse", `refs/tags/v${version}^{commit}`);
git("merge-base", "--is-ancestor", revision, "HEAD^");
const { entry } = await buildCatalogEntry({
  rootDir: process.cwd(), image, revision, repo, publishState,
  existingEntry: existingCatalog.versions[version], now: new Date(ts)
});
assert.deepEqual(after, mergeCatalog({ existingCatalog, version, entry }));
console.log("Validated catalog for", version);
