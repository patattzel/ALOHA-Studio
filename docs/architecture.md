# How ALOHA Studio runs a site

Each installation serves one application. Open **Settings → Site** to check the Studio and Live addresses. [Docker](docker.md) and [native Ubuntu](vps.md) share a Linux build and use separate OS accounts for Studio, the public app, the agent and browser checks. The local owner signs in at `/_studio/`. All persistent standalone data lives under `/var/lib/aloha-studio`. The visitor app and Studio share one configured origin.

On Cloudron, the main app location (`CLOUDRON_APP_ORIGIN`, port 3000) serves Studio, its API, WebSocket and OIDC callback. The [additional HTTP service](https://docs.cloudron.io/packaging/manifest/#httpports) (`LIVE_DOMAIN`, port 3001) serves the live app and sandboxed preview. Each listener checks the configured hostname. Cloudron probes Studio health internally. Both ports belong behind the Cloudron proxy. See [Cloudron administrator access](install.md#administrator-access) for owner and group rules.

## Browser boundaries

Cloudron uses distinct origins. Studio login and tab cookies are host-only. Private site sign-in uses a short-lived, single-use handoff for a separate Live session. Studio logout invalidates these sessions and draft grants for that user. A restart requires a fresh sign-in. Standalone uses a shared origin. Treat people who can publish JavaScript as trusted authors. Use a dedicated hostname for this installation. Studio rejects service worker registration through its public router. When repurposing an old domain, check for existing service workers and clear old site data in your browser first.

- Open `/_studio/` as a top-level page. Studio issues a browser-bound proof with that navigation. Protected browser API calls send it in `X-Aloha-Tab` and the WebSocket handshake uses a subprotocol. Session and role checks still apply. Keep these headers out of logs. Reload open Studio tabs after a server restart.
- The embedded preview uses a sandbox with scripts and forms enabled and an opaque origin. Its JavaScript cannot directly read the editor DOM. Element selection checks the frame, origin and a fresh message channel for each load. Studio keeps account credentials and the tab proof out of this channel.
- Studio opens [approved video players](design-system.md#preview-videos-and-admin-approvals) in a separate frame after confirmation. The player can use its own origin while the draft remains isolated. A Preview approval leaves Live unchanged.
- On local HTTP, Studio checks whether the browser accepts secure cookies on loopback when the preview opens. Browsers that support them use a separate set of draft cookies tied to the Studio session. The choice stays fixed for that preview link. Forms still require a valid CSRF token.
- Browser storage, cookie behavior and requests from the frame may differ from the published site. Test authentication, submissions and navigation in a private session on a test installation before launch. Use synthetic records. Avoid sharing preview URLs or login links.

See the [security policy](https://github.com/patattzel/ALOHA-Studio/blob/main/SECURITY.md) for reporting and deployment guidance.

## From a request to a working edit

[André Staltz’s ALOHA experiment](https://staltz.com/aloha-stack.html) uses agents, Lapis, OpenResty, HTMX and Alpine.js to shorten the edit cycle. Studio keeps the app source directly executable. Only the Studio control plane needs the TypeScript build.

1. A managed agent, interactive CLI or editor changes files in the app repository. The preview worker uses `lua_code_cache off`. A normal Lua edit becomes visible on the next request without rebuilding or signalling the server.
2. A supported write triggers a refresh of the selected preview route after 180 ms of quiet. This timer does not wait on the homepage. A broken page should show its error. The timer measures scheduling, not the time to paint.
3. A managed task checks its work at the end of the turn. Studio groups terminal writes after 3.5 seconds of quiet, with an allowance for ongoing terminal output. See [grouping and local tools](quality.md#how-studio-groups-edits).
4. Studio validates the draft and tests a frozen Git tree. A newer write invalidates an older check. Successful saves make a local Git checkpoint. A remote Git account is optional.
5. **Safe Preview** waits for an administrator to choose **Publish**. **Instant Live** can publish an administrator’s changes after checks unless **Hold live version** is active. Editor changes and site imports stay in Preview. Hold is useful when a multi-step change may be valid halfway through.
6. Static checks review eligible, clean revisions after commit. AI review of saved code and automatic runtime repair are separate options. Both start disabled on a new site. Runtime monitoring can record incidents even when repairs are off. Automatic repair has a cooldown, an attempt limit and a workspace guard. Preview incidents are observational. Follow [preview recovery](#when-the-preview-is-unavailable) if the service fails.

## Which copy did I just test?

| Action | Code | Data and effects |
| --- | --- | --- |
| Reload preview or run `aloha-ui --quick /` in a Studio shell | Editable workspace | Persistent preview SQLite, uploads and sandbox bridge |
| Run `aloha-ui --flow 1` | Same preview | First saved journey. It can change preview data |
| Choose **Test draft** | Frozen candidate | Dedicated OpenResty test worker, disposable SQLite, uploads and Firefox journeys |
| SQLite migration check | Candidate against a temporary copy | Checks the homepage, schema, integrity and foreign keys. The copy can include live rows |
| PostgreSQL migration check | Candidate against a temporary PostgreSQL cluster | Rehearses against the live `public` schema with applied migration IDs and runs browser journeys using disposable data. Application rows stay on Live |
| Visit the public site without preview authorization | Active published slot | Live database, uploads and configured integrations |

Use synthetic data in journeys. The SQLite migration copy can contain real records. AI reviews can send code, notes and screenshots to the configured provider. [Review the privacy and access controls](quality.md) before enabling them.

## Process boundaries and deployment

The container starts a launcher on a Unix socket and drops privileges for Studio. The launcher starts the CLI, preview, test and live processes with scoped Linux user and group permissions. Preview and test use the same numeric user with different group contexts. The preview shares the workspace group with the CLI. Linux permissions and separate paths are the local boundaries. A connected CLI has direct access to the working draft and can use shared provider sessions. Only Studio administrators can open a terminal. Managed Chat tasks can also change the draft directly.

Safe Mode applies static checks and Lua runtime restrictions. Keep it on, review imported code and use only trusted extensions and command configurations. Studio supplies an application session secret at runtime. When running an exported app separately with `aloha.auth`, supply a strong, unique `ALOHA_SESSION_SECRET` or an equivalent explicit secret. Authentication fails if it has no configured secret.

[Isolate](isolated-agents.md) boots one on-demand Debian kernel in a separate, permission-restricted Node process for the chosen CLI. A private, versioned tool cache supplies the read-only executable. The guest gets a temporary home, provider-specific TLS network policy and a filtered source copy. Only the owning administrator can attach or approve a frozen edit proposal. Approval is single-use and bound to the WebSocket attachment. Studio validates the proposal and checks the draft under the workspace lock. The existing preview and history pipeline handles accepted edits.

[Offline Linux](offline.md) runs in a separate Node child process on demand. Each guest has a read-only in-memory seed and disposable writable storage. Project tests in `tests/kernbox.lua` or `tests/kernbox.sql` use this runtime by default. If [remote Kernbox](aloha-review.md#automated-kernbox-release-checks) is configured it remains required. Regular preview and Firefox checks run inside the Studio installation.

To publish, Studio prepares the inactive live directory, starts OpenResty and verifies an internal HTTP endpoint over its Unix socket. Live workers use Lua code caching. The router switches the active slot once ready. Existing requests can finish on the old slot. The application-level homepage and browser checks run earlier against the candidate. A successful socket probe alone cannot validate application routes.

## When the preview is unavailable

Choose **Reload preview** in **Workspace** after a few seconds. This requests a health check and allows a missing worker to restart. No preview request is replayed against live. To inspect the installation, replace the example host below.

```sh
curl -fsS https://studio.example.org/health
```

- `ok` tracks the launcher and live worker so Cloudron can keep a working public app running during a preview failure.
- `openrestyPreview` reports the separate preview service. A passing draft report does not guarantee that this service is reachable.
- If preview is false, check the container log and `/run/aloha/nginx-preview/logs/error.log`. Studio checks that a leftover socket refused a connection and still has the same identity before removing it. A regular file, link or active listener requires investigation.
- If preview is true but a route fails, run `aloha-ui --quick /path` from Studio and examine that route and the error log. A health probe does not run any site Lua.

### Preview loads but form submissions fail

Run the relevant saved journey with `aloha-ui --flow 1` in a Studio shell using synthetic data. A clean release database may pass a check that fails with persistent data. Compare the current schema and the worker's access to the preview database and its SQLite sidecars. Never delete a WAL to fix a write error. It can contain committed changes.

On Cloudron, Studio and the preview worker share the workspace group. Startup prepares `app/preview/test.db` and repairs legacy access on its WAL, SHM and journal files before the worker starts. Each owner runs the helper unprivileged. Only regular, singly linked files owned by that identity in the expected group receive mode 0660. Live data is outside this operation.

## Returning to a working version

As an administrator, choose **History → Publish & hold** to switch the live code while keeping the draft. Check compatibility with current data before switching. To restore files and keep the existing records, choose **Restore → Design & Features Only**. Select Safe Preview first if you want to review those files before publication. A full restore requires a database snapshot, **Instant Live** and no active hold. It replaces the live code, database and any uploads included in the checkpoint. Studio asks for confirmation. Later data changes can be lost. Neither option reverses external effects such as email already sent. Keep a separate whole-installation backup as checkpoints cover only the application.

The PostgreSQL configuration uses `pg_dump` for snapshots. Rehearsal requires the PostgreSQL server tools in the Studio container and the default `public` schema. Studio blocks publication if the active schema differs. For migration checks, Studio starts a separate local cluster and imports the `public` schema plus `_aloha_migrations` metadata. A rehearsal cannot reproduce every live constraint failure, external integration or concurrent write. Verify backup recovery and data-dependent changes on a private clone. [Review the migration and choose initial rows](migrate.md#review-database-changes-before-publishing) before going live.

Implementation references include [startup](https://github.com/patattzel/ALOHA-Studio/blob/main/start.sh), [orchestration](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/index.ts), [OpenResty management](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/runtime/openresty-manager.ts), [routing](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/app-router.ts), [history](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/versioning/time-machine.ts) and [review and repair](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/loops/self-heal.ts).
