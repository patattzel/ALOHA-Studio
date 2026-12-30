// The server issues this capability only to a top-level Studio document.
// It never goes into a URL, storage, preview message or redirected request.
export function tabKey() {
  const value = typeof document !== "undefined" && document.querySelector<HTMLMetaElement>('meta[name="aloha-tab"]')?.content;
  return value && /^[a-f0-9]{64}$/i.test(value) ? value : undefined;
}

export function studioFetch(path: string, init: RequestInit = {}) {
  const base = "https://studio.invalid";
  const url = new URL(path, base);
  if (!path.startsWith("/") || url.origin !== base || !/^\/(?:api|auth)\//.test(url.pathname)) {
    throw new Error("This request must stay in Studio.");
  }
  const headers = new Headers(init.headers);
  const key = tabKey();
  if (key) headers.set("X-Aloha-Tab", key);
  return fetch(path, {...init, headers, redirect: "error", credentials: "same-origin", mode: "same-origin"}).then(response => {
    if (typeof window !== "undefined" && (response.status === 401 ||
        (response.status === 403 && url.pathname === "/api/guard/status"))) {
      window.dispatchEvent(new Event("studio-session-expired"));
    }
    return response;
  });
}
