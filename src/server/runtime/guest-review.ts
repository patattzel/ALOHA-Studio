import { randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import type { GuestReview } from "../../shared/guest-agents.js";
import { applyPlan } from "../agents/direct-llm-adapter.js";
import { validateSingleFileContent } from "../security/lua-gate.js";
import { sourceName } from "./guest.js";

// Only the owner can request a proposal. Never accept a path or content from
// the browser on approval, or re-read the mutable guest after the review.
export async function prepareReview(base: Map<string,Buffer>, data: string): Promise<GuestReview> {
  if (data.length > 6*1024*1024 || (data && !data.endsWith("\n"))) throw Error("Invalid review size");
  const files: GuestReview["files"] = [];
  const seen = new Set<string>();
  let bytes = 0;
  const lines = data.split("\n",514);
  if (lines.length > 513) throw Error("Review exceeds 512 files");
  for (const line of lines.slice(0,-1)) {
    const end = line.indexOf("\0");
    const path = line.slice(2,end);
    const parts = path.split("/");
    if (!line.startsWith("./") || end < 3 || parts.length > 13 || parts.some(p=>!sourceName(p)) ||
        !/\.(lua|etlua|js|mjs|html|css)$/i.test(path) || seen.has(path)) throw Error("Invalid guest file path");
    seen.add(path);
    const encoded = line.slice(end+1);
    const buf = Buffer.from(encoded,"base64");
    if (encoded !== buf.toString("base64")) throw Error("Invalid file encoding");
    const old = base.get(path);
    if (old?.equals(buf)) continue;
    if (files.length >= 64 || (bytes += buf.length) > 2*1024*1024) throw Error("Review exceeds 64 edits or 2 MiB");
    if (!isUtf8(buf) || buf.includes(0) || (old && (!isUtf8(old) || old.includes(0)))) throw Error("Expected text in "+path);
    const content = buf.toString();
    if (/[\u202a-\u202e\u2066-\u2069]/u.test(content)) throw Error("Unsafe text direction controls in "+path);
    const gate = await validateSingleFileContent(path,content,{safeMode:true});
    if (!gate.passed) throw Error(path + " — " + gate.blocks[0].message);
    files.push({path,before:old?.toString() ?? null,content});
  }
  return {id:randomUUID(),files};
}

export function applyReview(root:string, base:Map<string,Buffer>, proposal:GuestReview,
    config:{publishMode:string; liveHeld?:boolean; publishedCommitSha?:string|null}) {
  if (config.publishMode !== "safe" && !(config.liveHeld && config.publishedCommitSha)) {
    throw Error("Hold the live version in History or choose Safe publishing before applying.");
  }
  const paths = applyPlan(root,base,proposal.files);
  for (const file of proposal.files) base.set(file.path,Buffer.from(file.content));
  return paths.length;
}
