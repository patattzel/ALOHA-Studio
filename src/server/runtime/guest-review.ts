import { randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import type { GuestReview } from "../../shared/guest-agents.js";
import { applyPlan } from "../agents/direct-llm-adapter.js";
import { validateSingleFileContent } from "../security/lua-gate.js";
import { sourceName } from "./guest.js";

// Only the owner can request a proposal. Never accept a path or content from
// the browser on approval, or re-read the mutable guest after the review.
export async function prepareReview(base: Map<string,Buffer>, data: Buffer): Promise<GuestReview> {
  if (data.length > 5*1024*1024) throw Error("Invalid review size");
  const files: GuestReview["files"] = [];
  const seen = new Set<string>();
  let bytes = 0, offset = 0, total = 0;
  // A NUL-terminated path and decimal byte length precede each raw file.
  function field(limit:number) {
    const end = data.indexOf(0,offset);
    if (end < offset || end-offset > limit) throw Error("Invalid review header");
    const value = data.toString("utf8",offset,end);
    offset = end+1;
    return value;
  }
  while (offset < data.length) {
    if (seen.size >= 512) throw Error("Review exceeds 512 files");
    const name = field(1600);
    const path = name.slice(2);
    const parts = path.split("/");
    if (!name.startsWith("./") || parts.length > 13 || parts.some(p=>!sourceName(p)) ||
        !/\.(lua|etlua|js|mjs|html|css)$/i.test(path) || seen.has(path)) throw Error("Invalid guest file path");
    seen.add(path);
    const size = field(7);
    const length = Number(size);
    if (!/^(0|[1-9]\d*)$/.test(size) || offset+length > data.length || (total+=length) > 4*1024*1024)
      throw Error("Invalid review size");
    const buf = data.subarray(offset,offset+length);
    offset += length;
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
