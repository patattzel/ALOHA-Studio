import { readdirSync, lstatSync } from "node:fs";
import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import type { TimeMachine } from "./versioning/time-machine.js";

const allowed =
  /^(?:h[1-6]|p|li|blockquote|figcaption|button|a|strong|em|small|span|label|summary|dt|dd|caption|th)$/;
const normal = (s: string) => s.replace(/\s+/g, " ").trim();
const unavailable =
  "This text is dynamic, repeated or has changed. Select a unique phrase or use Pick Element in chat.";

// The frame only supplies a tag and displayed text. Ignore paths, selectors,
// offsets, HTML and code supplied by the page. Resolve against the saved views.
export function editLiteral(tm: TimeMachine, tag: string, before: string, after: string, contextId?: string) {
  if (
    ![tag, before, after].every((v) => typeof v === "string") ||
    !allowed.test(tag) ||
    (contextId !== undefined && (typeof contextId !== "string" || !contextId || contextId.length > 256)) ||
    !normal(before) ||
    !normal(after) ||
    before.length > 2000 ||
    after.length > 2000 ||
    normal(before) === normal(after) ||
    /[\0-\x08\x0b-\x1f]/.test(after)
  )
    throw Error("Choose a different, non-empty text of at most 2,000 characters.");
  const pending = ["views"];
  let match: { relPath: string; content: string } | undefined;
  let bytes = 0,
    count = 0;
  while (pending.length) {
    const dir = pending.pop()!;
    for (const file of readdirSync(tm.resolveSafeRepoPath(dir), { withFileTypes: true })) {
      if (++count > 500) throw Error("Too many views for inline editing. Use chat instead.");
      const relPath = dir + "/" + file.name;
      if (file.isDirectory()) {
        pending.push(relPath);
        continue;
      }
      if (!file.isFile() || !file.name.endsWith(".etlua")) continue;
      const stat = lstatSync(tm.resolveSafeRepoPath(relPath));
      if ((bytes += stat.size) > 3 * 1024 * 1024 || stat.nlink !== 1)
        throw Error("Use chat for large or linked views.");
      const source = tm.readRepoFile(relPath);
      // Mask Lua, preserving UTF-16 positions. A dynamic expression can never
      // match displayed text. Reject malformed script blocks conservatively.
      const masked = source.replace(/<%[\s\S]*?%>/g, (m) => "\ue000".repeat(m.length));
      if (masked.includes("<%")) throw Error(unavailable);
      const stack: DefaultTreeAdapterMap["node"][] = [
        parseFragment(masked, { sourceCodeLocationInfo: true }),
      ];
      while (stack.length) {
        const n = stack.pop()!;
        if (!("childNodes" in n)) continue;
        if ("tagName" in n) {
          if (
            ["template", "script", "style", "svg", "noscript", "textarea", "select", "code", "pre"].includes(
              n.tagName,
            )
          )
            continue;
          const child = n.childNodes[0];
          if (
            n.tagName === tag &&
            n.childNodes.length === 1 &&
            child &&
            "value" in child &&
            !child.value.includes("\ue000") &&
            normal(child.value) === normal(before)
          ) {
            if (contextId) {
              let ancestor: DefaultTreeAdapterMap["node"] | null = n;
              let id: string | undefined;
              while (ancestor && "tagName" in ancestor) {
                id = ancestor.attrs.find(a => a.name === "id")?.value;
                if (id !== undefined) break;
                ancestor = ancestor.parentNode;
              }
              if (id !== contextId) continue;
            }
            const loc = child.sourceCodeLocation;
            if (match || !loc || !n.sourceCodeLocation?.endTag) throw Error(unavailable);
            const raw = source.slice(loc.startOffset, loc.endOffset);
            if (raw.includes("<") || raw.includes("%>")) throw Error(unavailable);
            const literal = after.trim().replace(/[&<>"'{}]/g, (c) => "&#" + c.charCodeAt(0) + ";");
            const start = loc.startOffset + raw.length - raw.trimStart().length;
            const end = loc.endOffset - (raw.length - raw.trimEnd().length);
            match = { relPath, content: source.slice(0, start) + literal + source.slice(end) };
          }
        }
        for (const child of n.childNodes) stack.push(child);
      }
    }
  }
  if (!match) throw Error(unavailable);
  return match;
}
