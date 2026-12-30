#!/usr/bin/env node
// This is a fixed entry point, invoked as the isolated test user. Never
// inherit Studio environment variables or execute workspace JavaScript.
// Optional rendering uses an empty browser with offline subrequests. No visitor
// cookies, script downloads, workers, DNS or model tools are needed for inline JS.
async function launchRenderer() {
  const { firefox } = await import("playwright-core");
  return firefox.launch({
    firefoxUserPrefs: {
      "media.peerconnection.enabled": false,
      "network.dns.disablePrefetch": true,
      "network.prefetch-next": false,
    },
    env: { PATH: process.env.PATH ?? "", HOME: "/tmp", LANG: "C.UTF-8" },
  });
}
async function renderShell(html, browser) {
  let context;
  try {
    context = await browser.newContext({
      offline: true,
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    await context.route("**/*", (route) => route.abort());
    await context.routeWebSocket("**/*", (ws) => ws.close());
    const page = await context.newPage();
    await page.setContent(
      '<meta http-equiv="Content-Security-Policy" content="default-src ' +
        "'none'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" +
        '">' +
        html,
      { timeout: 4500 },
    );
    return (await page.locator("body").innerText({ timeout: 2000 })).slice(0, 32000);
  } finally {
    await context?.close().catch(()=>{});

  }
}

const chunks = [];
let size = 0;
for await (const chunk of process.stdin) {
  if ((size += chunk.length) > 1_500_000) throw Error("Renderer input too large");
  chunks.push(chunk);
}
const pages = JSON.parse(Buffer.concat(chunks).toString("utf8"));
if (!Array.isArray(pages) || pages.length > 6 || pages.some(p => typeof p !== "string" || p.length > 400000)) {
  throw Error("Invalid renderer input");
}
const browser = await launchRenderer();
try {
  const texts = [];
  for (const html of pages) texts.push(await renderShell(html,browser).catch(() => ""));
  process.stdout.write(JSON.stringify(texts));
} finally {
  await browser.close();
}
