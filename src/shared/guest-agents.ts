const google = ["accounts.google.com", "oauth2.googleapis.com", "www.googleapis.com",
  "daily-cloudcode-pa.googleapis.com", "cloudcode-pa.googleapis.com", "aicode.googleapis.com", "businessaicode.googleapis.com"];
const openai = ["auth.openai.com", "api.openai.com", "chatgpt.com"];
const anthropic = ["claude.ai", "platform.claude.com", "console.anthropic.com", "api.anthropic.com"];
export const guestAgents = {
  agy: {label:"Antigravity", version:"1.6.4", login:"agy login --no-browser", hosts:google, memory:224, size:117},
  codex: {label:"Codex", version:"0.180.0", login:"codex login --device-auth", hosts:openai, memory:256, size:158},
  claude: {label:"Claude Code", version:"2.1.358", login:"claude auth login --claudeai", hosts:anthropic, memory:384, size:162},
  gemini: {label:"Gemini CLI", version:"0.74.1", login:"gemini", hosts:[...google,"generativelanguage.googleapis.com"], memory:384, size:74},
  opencode: {label:"OpenCode", version:"1.19.6", login:"opencode auth login", hosts:["opencode.ai","api.openai.com","api.anthropic.com","generativelanguage.googleapis.com"], memory:384, size:75}
};
export type GuestAgent = keyof typeof guestAgents;
export function guestAgent(id: string): GuestAgent | undefined {
  const name = id.slice("guest-".length);
  return id.startsWith("guest-") && Object.hasOwn(guestAgents, name) ? name as GuestAgent : undefined;
}

export interface GuestEdit { path:string; before:string|null; content:string }
export interface GuestReview { id:string; files:GuestEdit[] }
export function guestLoginUrl(name: GuestAgent, raw: string | null) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password && !url.port &&
      guestAgents[name].hosts.includes(url.hostname) ? url.href : null;
  } catch { return null; }
}

// A PTY chunk can end halfway through a URL. Do not offer a partial link or
// reuse a link from a previous command, even if the earlier host was allowed.
export function activeGuestLogin(agent: GuestAgent, plain: string): string | null {
  const start = plain.lastIndexOf("\nisolated ");
  const current = start < 0 ? plain : plain.slice(start);
  const urls = current.match(/https:\/\/[^\s"'<>)\]]+(?=\s)/g) ?? [];
  for (const raw of urls.reverse()) {
    const link = guestLoginUrl(agent,raw);
    if (!link) continue;
    const url = new URL(link);
    if (url.hostname === "accounts.google.com") {
      if (/^\/o\/oauth2\/(v2\/)?auth$/.test(url.pathname) && url.searchParams.get("client_id") &&
          url.searchParams.get("response_type") === "code") return link;
      continue;
    }
    if (url.hostname === "auth.openai.com" && /^\/(codex\/)?device\/?$/.test(url.pathname)) return link;
    if (["claude.ai","console.anthropic.com","platform.claude.com","opencode.ai"].includes(url.hostname)
        && /\/(authorize|device|login)\/?$/.test(url.pathname)) return link;
  }
  return null;
}
