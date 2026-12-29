// Never let a route supplied by a page choose the origin receiving the preview token.
export function safeUrl(raw: string | null | undefined, fallback = "#"): string {
  if (typeof raw !== "string") return fallback;
  const value = raw.trim();
  if (/[\\\x00-\x1f\x7f]/.test(value)) return fallback;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  if (!/^https?:\/\/[^/]/i.test(value)) return fallback;
  try {
    const url = new URL(value);
    if (!url.username && !url.password) return url.href;
  } catch { /* malformed URL */ }
  return fallback;
}

export function cleanPreviewRoute(route: string): string {
  if (route.length > 4096) return "/";
  const path = safeUrl(route.startsWith("/") ? route : "/" + route, "/");
  const url = new URL(path, "https://preview.invalid");
  if (url.pathname.startsWith("//") || /^\/(?:_studio|auth|api|ws|__aloha_access)(?:\/|$)/i.test(url.pathname)) return "/";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:__aloha_|_r$|access_token$|token$|password$|code$)/i.test(key)) url.searchParams.delete(key);
  }
  return url.pathname + url.search;
}

export function buildPreviewIframeUrl(baseUrl: string, route: string, previewToken: string): string {
  const base = new URL(safeUrl(baseUrl, "/"), window.location.origin);
  const url = new URL(cleanPreviewRoute(route), base.origin);
  if (url.origin !== base.origin) throw new Error("Invalid preview origin");
  if (previewToken) url.searchParams.set("__aloha_preview_token", previewToken);
  return url.href;
}

// An opaque frame has no addressable targetOrigin. Only send the picker and
// theme controls. Never send a session, account, URL or preview credential.
const channels = new WeakMap<HTMLIFrameElement, string>();
// The WindowProxy stays the same across navigation. Invalidate queued
// replies from the previous page before the new document has loaded.
export function navigatePreview(frame: HTMLIFrameElement, url: string) {
  channels.delete(frame);
  frame.src = url;
}

export function initPreview(frame: HTMLIFrameElement) {
  const channel = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
  channels.set(frame, channel);
  frame.contentWindow?.postMessage({type: "aloha:init", channel}, "*");
}

export function validPreviewMessage(frame: HTMLIFrameElement, event: MessageEvent): boolean {
  return !!frame.contentWindow && event.source === frame.contentWindow && event.origin === "null" &&
    !!event.data && typeof event.data === "object" && channels.has(frame) && event.data.channel === channels.get(frame);
}

export function sendPreviewControl(frame: HTMLIFrameElement, payload: Record<string, unknown>) {
  const channel = channels.get(frame);
  if (channel) frame.contentWindow?.postMessage({...payload, channel}, "*");
}
