// One origin serves Studio, WebSockets, preview and visitors. Only expose that listener.
export function standaloneOrigin(env: NodeJS.ProcessEnv, port:number) {
  if (env.ALOHA_STANDALONE !== "1") return;
  if (env.ALOHA_DEV_AUTH || env.ALOHA_DEV_PASSWORD || env.ALOHA_DISABLE_SETPRIV ||
      env.CLOUDRON_OIDC_ISSUER || env.CLOUDRON_APP_ORIGIN || env.LIVE_DOMAIN) {
    throw Error("Standalone requires local owner authentication and one origin");
  }
  const raw = env.ALOHA_STUDIO_ORIGIN || "http://127.0.0.1:" + port;
  const url = new URL(raw);
  const loopback = ["127.0.0.1","localhost","[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw Error("ALOHA_STUDIO_ORIGIN must be an HTTPS origin or loopback HTTP");
  }
  return url.origin;
}
