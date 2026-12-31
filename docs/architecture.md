<script setup>
import ServerMap from './.vitepress/theme/ServerMap.vue'
import RequestMap from './.vitepress/theme/RequestMap.vue'
</script>

# How Studio runs your app {#how-aloha-studio-runs-a-site}

You assign a crew in Preview, then open the live site. Why is the job still open there?

**One app has three working copies.** Pick a row to follow a save.

<RequestMap />

## Try it yourself {#which-copy-did-i-just-test}

1. In **Preview**, submit a form with a fictional name. Choose **Reload preview**. The entry should still be there.
2. As an administrator, open **Data & Mail → Tables**. Find the entry in **Preview**, then switch to **Live**. The preview entry belongs only to the draft.
3. Run **Test draft**. Even if a browser test fills in the same form, its records disappear after the run.

Watch the [crew assignment at 0:46](videos.md#build-riverfest-from-scratch). For a new site, try the [volunteer planner](getting-started.md).

::: details What about database migrations?

The browser test uses fresh data. A separate [migration rehearsal](migrate.md#review-database-changes-before-publishing) checks the proposed changes.

- **SQLite** uses a temporary copy that can contain real records. Studio checks the homepage, table structure, integrity and foreign keys.
- **PostgreSQL** uses a temporary server with the live `public` schema and migration history. Application rows stay on Live. For apps with migration history, browser checks run in a separate empty database so one-time migrations create their starter records again. Studio checks that the upgraded schema supports the same fields.

Back up Live before changing tables. A rehearsal can miss errors caused by real data or simultaneous writes. Test those changes on a private clone.

In the Studio terminal, `aloha-ui --quick /` opens the current preview. Running `aloha-ui --flow 1` can change its persistent records.
:::

## How an edit reaches visitors {#from-a-request-to-a-working-edit}

An agent or editor changes a file. Preview reads the edit on the next request. No app build is needed.

Studio tests a frozen copy. If you edit again, the old result expires. A successful save gives you a version in **History**.

- **Safe Preview** waits for an administrator to publish.
- **Instant Live** can publish a checked administrator edit automatically.
- **Hold live version** keeps the current code online. Site imports and editor changes stay in Preview.

[Try the publishing example](aloha-review.md#how-a-release-works) or [compare two versions](quality.md).

::: details What runs on the server?

The Studio editor runs on Node.js. The app uses Lapis and Lua in OpenResty. HTMX can fetch a fragment of a page and Alpine.js can update a control in the browser.

Preview reads Lua files afresh. After a supported write, Studio schedules a refresh of the current route after 180 ms without another write. The [checkpoint timer](quality.md#how-studio-groups-edits) runs separately.

Live caches its code. Studio prepares a second directory, starts its server and checks the internal connection. The router then sends new requests to that version. Requests already running can finish on the old one.

[Source for routing](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/app-router.ts) · [OpenResty](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/runtime/openresty-manager.ts) · [History](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/versioning/time-machine.ts)
:::

## Which address should I open? {#browser-boundaries}

Open **Settings → Site**. Use **Studio** to edit and **Live** to see what visitors get. Keep draft links private.

<ServerMap />

::: details Server ports and storage

- [Cloudron](install.md#cloudron) uses two hostnames behind its proxy. The main address serves Studio, its API, sign-in and WebSocket on port 3000. The second address (`LIVE_DOMAIN`, port 3001) serves Live and the authorized preview.
- [Docker](docker.md) and [Ubuntu](vps.md) share one origin. Use a dedicated hostname and a trusted owner. Open `/_studio/` to edit. Persistent files live under `/var/lib/aloha-studio`.

When reusing a domain, remove old service workers and clear site data first. Studio blocks new service worker registrations through its public router.
:::

::: details How the embedded preview stays separate

The frame can run scripts and submit forms. Its opaque origin blocks direct access to the editor. Studio checks the source of messages and creates a new channel for each load. [Approved players](design-system.md#preview-videos-and-admin-approvals) open separately.

A short-lived draft link tells the router which copy to serve. On local HTTP, Studio tests whether the browser accepts secure cookies on loopback. The cookie choice stays fixed for that link. Form security checks still apply.

Studio binds protected requests to the editor tab. Keep `X-Aloha-Tab` and WebSocket credentials out of logs. Cloudron uses host-only sign-in cookies and a single-use handoff to Live. Signing out revokes that user’s sessions and draft grants. Sign in again after a restart.
:::

### Who can access code and data? {#process-boundaries-and-deployment}

::: details Process permissions and agent access

The launcher gives the agent, app and browser checks limited Linux permissions. Preview and tests share a user but have different groups and storage. Preview shares the workspace group with the agent. Local development can run under a single user.

- **Chat and connected terminals** can edit the working files. Only administrators can open terminals. Connected tools can use shared accounts.
- [Isolate](isolated-agents.md) gives one agent a filtered project copy and limited network access. The administrator reviews the files before applying them.
- [Offline Linux](offline.md) runs in a disposable guest. It also runs local SQL and Lua tests. [Remote Kernbox](aloha-review.md#automated-kernbox-release-checks) is optional until configured.

Keep Safe Mode on. Review imported code and extensions. AI review can send source, notes and screenshots to the configured provider. A standalone export using `aloha.auth` needs its own strong `ALOHA_SESSION_SECRET` or equivalent explicit secret.

[Startup](https://github.com/patattzel/ALOHA-Studio/blob/main/start.sh) · [Server](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/index.ts) · [Security policy](https://github.com/patattzel/ALOHA-Studio/blob/main/SECURITY.md)
:::

## When the preview is unavailable

Wait a few seconds and choose **Reload preview**. Studio can restart a missing preview server. It never retries a preview request against Live.

::: details Check the server and the failing page

Replace the example address with your Studio address.

```sh
curl -fsS https://studio.example.org/health
```

- `ok` covers the launcher and Live. It can stay true during a preview outage.
- `openrestyPreview` checks the preview service. If false, inspect the container log and `/run/aloha/nginx-preview/logs/error.log`. Investigate unexpected files, links or active listeners before removing anything.
- If the service is healthy, run `aloha-ui --quick /path` for the failing route. A health probe does not execute page code.
:::

### Preview loads but form submissions fail

[Check the form token and cookies](operations.md#troubleshooting). Compare the preview tables with the structure your code expects. **Never delete a SQLite WAL file to fix a write error.** It may contain saved changes.

::: details Diagnose database permissions on Cloudron

Try the affected journey with synthetic records. Check access to `app/preview/test.db` and its WAL, SHM and journal files. On startup, each owner can repair only its own regular, singly linked files in the expected group. The helper sets mode `0660` and leaves Live alone.
:::

## Returning to a working version

Choose the outcome you need in **History**.

- **Keep the draft and switch Live** with **Publish & hold**. Check that the older version works with current data.
- **Recover the files** with **Restore → Design & Features Only**. Choose Safe Preview first to review the result.
- **Recover files and data** with a full restore. It replaces live code, the database and included uploads. This needs a snapshot, Instant Live and no hold. Later records can be lost.

Sent mail cannot be recalled. Keep a separate [installation backup](operations.md#back-up-and-restore).
