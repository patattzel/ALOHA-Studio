# How ALOHA Studio runs a site

Each installation serves one application. [Docker](docker.md) and [native Ubuntu](vps.md) share a Linux build and use separate OS accounts for Studio, the public app, the agent and browser checks. The local owner signs in at `/_studio/`. All persistent standalone data lives under `/var/lib/aloha-studio`. The visitor app and Studio share one configured origin.

On Cloudron, each installation uses the platform identity service. The Cloudron manifest exposes one HTTP port, 3000. Visitors open `/`. Editors open `/_studio/` and sign in with Cloudron. The Node server handles Studio and forwards site requests to the application router. The default setup shares one origin. Treat people who can ship app JavaScript as trusted authors. A preview database separates data and does not give the browser a separate origin.

## From a request to a working edit

[André Staltz’s ALOHA experiment](https://staltz.com/aloha-stack.html) uses agents, Lapis, OpenResty, HTMX and Alpine.js to shorten the edit cycle. Studio keeps the app source directly executable. Only the Studio control plane needs the TypeScript build.

1. A managed agent, interactive CLI or editor changes files in the app repository. The preview worker uses `lua_code_cache off`. A normal Lua edit becomes visible on the next request without rebuilding or signalling the server.
2. A supported write triggers a refresh of the selected preview route after 180 ms of quiet. This timer does not wait on the homepage. A broken page should show its error. The timer measures scheduling, not the time to paint.
3. A managed task checks its work at the end of the turn. Studio groups terminal writes after 3.5 seconds of quiet, with an allowance for ongoing terminal output. See [grouping and local tools](quality.md#how-studio-groups-edits).
4. Studio validates the draft and tests a frozen Git tree. A newer write invalidates an older check. Successful saves make a local Git checkpoint. A remote Git account is optional.
5. Safe Preview waits for **Publish**. Instant Live publishes a passing version automatically unless **Hold live version** is active. Hold is useful when a multi-step change may be valid halfway through.
6. Optional reviews check eligible, clean revisions after commit. Runtime monitoring can record server and browser incidents. Automated repair has a cooldown, an attempt limit and a workspace guard. Preview events are observational. A failed preview service needs infrastructure recovery, not an AI rewrite of the site.

## Which copy did I just test?

| Action | Code | Data and effects |
| --- | --- | --- |
| Reload preview or run `aloha-ui --quick /` in a Studio shell | Editable workspace | Persistent preview SQLite, uploads and sandbox bridge |
| Run `aloha-ui --flow 1` | Same preview | First saved journey. It can change preview data |
| Choose **Test draft** | Frozen candidate | Dedicated OpenResty test worker, disposable SQLite, uploads and Firefox journeys |
| SQLite migration check | Candidate against a copy | Checks the homepage, integrity and foreign keys on a temporary copy of a populated live SQLite database. This does not cover PostgreSQL migrations |
| Visit the public site without preview authorization | Active published slot | Live database, uploads and configured integrations |

Use synthetic data. The migration copy can contain real records. AI reviews can send code, notes and screenshots to the configured provider. [Review the privacy and access controls](quality.md) before enabling them.

## Process boundaries and deployment

The container starts a launcher on a Unix socket and drops privileges for Studio. The launcher starts the CLI, preview, test and live processes with scoped Linux user and group permissions. Preview and test use the same numeric user with different group contexts. The preview shares the workspace group with the CLI. Linux permissions and separate paths are the local boundaries. Those boundaries apply to connected sessions.

[Isolate](isolated-agents.md) boots one on-demand Debian kernel in a separate, permission-restricted Node process for the chosen CLI. A private, versioned tool cache supplies the read-only executable. The guest gets a temporary home, provider-specific TLS network policy and a filtered source copy. Only the owning administrator can attach or approve a frozen edit proposal. Approval is single-use and bound to the WebSocket attachment. Studio validates the proposal and checks the draft under the workspace lock. The existing preview and history pipeline handles accepted edits.

[Offline Linux](offline.md) runs in a separate Node child process on demand. Each guest has a read-only in-memory seed and disposable writable storage. Project tests in `tests/kernbox.lua` or `tests/kernbox.sql` use this runtime by default. If [remote Kernbox](aloha-review.md#automated-kernbox-release-checks) is configured it remains required. Regular preview and Firefox checks run inside the Studio installation.

To publish, Studio prepares the inactive live directory, starts OpenResty and verifies an internal HTTP endpoint over its Unix socket. The router switches the active slot once ready. Existing requests can finish on the old slot. The application-level homepage and browser checks run earlier against the candidate. A successful socket probe alone cannot validate application routes.

## When the preview is unavailable

Open **Reload preview** after a few seconds. This requests a health check and allows a missing worker to restart. No preview request is replayed against live. To inspect the installation, replace the example host below.

```sh
curl -fsS https://example.org/health
```

- `ok` tracks the launcher and live worker so Cloudron can keep a working public app running during a preview failure.
- `openrestyPreview` reports the separate preview service. A passing draft report does not guarantee that this service is reachable.
- If preview is false, check the container log and `/run/aloha/nginx-preview/logs/error.log`. Studio checks that a leftover socket refused a connection and still has the same identity before removing it. A regular file, link or active listener requires investigation.
- If preview is true but a route fails, run `aloha-ui --quick /path` from Studio and examine that route and the error log. A health probe does not run any site Lua.

### Preview loads but form submissions fail

Run the relevant saved journey with `aloha-ui --flow 1` in a Studio shell using synthetic data. A clean release database may pass a check that fails with persistent data. Compare the current schema and the worker's access to the preview database and its SQLite sidecars. Never delete a WAL to fix a write error. It can contain committed changes.

On Cloudron, Studio and the preview worker share the workspace group. Startup prepares `app/preview/test.db` and repairs legacy access on its WAL, SHM and journal files before the worker starts. Each owner runs the helper unprivileged. Only regular, singly linked files owned by that identity in the expected group receive mode 0660. Live data is outside this operation.

## Returning to a working version

Use **History → Publish & hold** to leave the draft and database in place while switching the live code. Use a code-only restore to replace draft files. A full restore replaces the database and also uploads when the checkpoint includes them. Studio asks for confirmation. Later data changes can be lost. Neither option reverses external effects such as email already sent. Checkpoints are scoped to the application and do not replace a whole-installation backup.

Implementation references include [startup](https://github.com/patattzel/ALOHA-Studio/blob/main/start.sh), [orchestration](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/index.ts), [OpenResty management](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/runtime/openresty-manager.ts), [routing](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/app-router.ts), [history](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/versioning/time-machine.ts) and [review and repair](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/loops/self-heal.ts).
