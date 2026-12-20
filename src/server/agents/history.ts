import type { CheckpointSummary } from "../../shared/types.js";

// History is visible to other Studio users. Do not retain terminal transcripts.
export function brief(value: string, limit = 180) {
  return value.replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\b(\w+:\/\/)[^/\s@]+@/g, "$1[redacted]@")
    .replace(/(\/[^\s?#]*)[?#]\S+/g, "$1[redacted]")
    .replace(/\b(?:authorization|cookie)\s*[:=].*$/i, "[redacted]")
    .replace(/\b(?:bearer\s+|(?:\w+_)?(?:password|passwort|secret|token|api[-_ ]?key)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi, "[redacted]")
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|aloha_mcp_)[\w-]+/g, "[redacted]")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi, "[email]")
    .replace(/\s+/g, " ").trim().slice(0, limit);
}

export type ChangeNote = { what: string; why: string; agent?: string };
export function explainCheckpoint(cp: CheckpointSummary, changes: string[], note?: ChangeNote | null) {
  const files = changes.map(line => line.slice(2));
  cp.files = files.slice(0, 12);
  cp.fileCount = files.length;
  if (note) {
    cp.subject = cp.trigger === "auto-review" ? "[auto-review] " + note.what : note.what;
    cp.reason = note.why;
    if (note.agent) cp.agent = note.agent;
  } else if (cp.trigger === "terminal" && cp.subject === "Save terminal edits") {
    const actions: Record<string,string> = { A: "Added", M: "Updated", D: "Removed" };
    const action = changes.length && changes.every(line => line[0] === changes[0][0])
      ? actions[changes[0][0]] ?? "Changed" : "Changed";
    const areas = new Set(files.map(file => file.endsWith(".css") ? "styles" : file.endsWith(".etlua") ? "views" :
      file === "app.lua" ? "app logic" : file === "ui-checks.json" || file.startsWith("tests/") ? "tests" :
      file.endsWith(".js") ? "browser scripts" : file));
    cp.subject = files.length ? action + " " + [...areas].slice(0, 3).join(", ") +
      (areas.size > 3 ? " +" + (areas.size - 3) : "") : "Terminal checkpoint";
  }
  return cp;
}
