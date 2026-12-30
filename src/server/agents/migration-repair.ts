import { isDeepStrictEqual } from "node:util";
import { pageBrief } from "./migration-plan.js";

// Only the reviewed migration reference is shortened. Preserve the decisions,
// approved media, constraints and all routes when more than one page failed.
export function repairBrief(prompt:string, diagnostic:string, routes:string[], allowNarrowing:boolean) {
  const paths = new Set(Array.from(diagnostic.matchAll(/\b(?:\d{3,4}px|on) (\/[\w/-]*)(?=[,;\s]|$)/g),m=>m[1]));
  const path = paths.size===1 ? [...paths][0] : undefined;
  const focused = path && routes.includes(path) && !/migration comparison|missing.*pages/i.test(diagnostic)
    ? pageBrief(prompt,path) : prompt;
  const rules = allowNarrowing
    ? "For an ambiguous newly generated local link click ONLY, you may append #unique-id to the exact original CSS selector in ui-checks.json. Give the intended anchor that id in the view. Keep the same href, scope, quoting, actions, assertions, order and test files. No other test edits are allowed."
    : "All tests are frozen. Read ui-checks.json to trace the failed step, but edit only the implementation.";
  return [
    "Repair the existing checked draft. The original import below supplies constraints and reference data only. Do not rebuild the site or repeat the original test-authoring task.",
    rules, focused, rules
  ].join("\n");
}

// Compare immutable Git objects, not agent-writable files. A new import may
// disambiguate the same link. It may never remove a step, change a target,
// edit SQL/Lua tests, use a selector list or replace an existing journey.
const journey = /^100644 blob ([0-9a-f]{40})\tui-checks\.json$/;
export function hasJourney(tree:string) {
  return tree.split("\n").some(line=>line.endsWith("\tui-checks.json"));
}

export async function onlyNarrowedLinks(before:string, after:string, diagnostic:string,
  readBlob:(hash:string)=>Promise<string>) {
  const oldFiles=before.split("\n"), newFiles=after.split("\n");
  const i=oldFiles.findIndex(line=>journey.test(line));
  if(i<0 || !journey.test(newFiles[i] ?? "") || oldFiles.length!==newFiles.length ||
     oldFiles.some((file,index)=>index!==i && file!==newFiles[index])) return false;
  try {
    const load=async (line:string)=>JSON.parse(await readBlob(journey.exec(line)![1]));
    const original=await load(oldFiles[i]), next=await load(newFiles[i]);
    if (!Array.isArray(original) || !Array.isArray(next)) return false;
    let narrowed=0;
    const normalize=(s:string)=>s.replace(/\\(["'])/g,"$1");
    const errors=normalize(diagnostic).split("\n").filter(line=>line.includes("strict mode violation"));
    const compare=(a:unknown,b:unknown)=>{
      if(typeof a!=="string" || typeof b!=="string" || b===a) return;
      if(!/^(?:(?:header|footer|main|nav|section|article|div|li|ul|ol|aside|[.#][\w-]+) +)*a\[href=(["'])\/(?!\/)[\w./-]*\1\]$/.test(a)) return;
      if(!b.startsWith(a) || !/^#[a-zA-Z][\w-]{0,79}$/.test(b.slice(a.length))) return;
      if(!errors.some(line=>line.includes(" tap "+a+": strict mode violation") ||
        line.includes(" click "+a+": strict mode violation"))) return;
      narrowed++;
      return true;
    };
    for (const [idx,plan] of original.entries()) {
      if (compare(plan.click,next[idx]?.click)) plan.click=next[idx].click;
      for (const [j,step] of (plan.steps??[]).entries()) {
        const other=next[idx]?.steps?.[j];
        if (compare(step.click,other?.click)) step.click=other.click;
      }
    }
    return narrowed>0 && isDeepStrictEqual(original,next);
  } catch {return false;}
}
