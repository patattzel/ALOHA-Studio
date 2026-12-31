# ALOHA on Cloudron

For a new installation, start with [Cloudron setup](install.md#cloudron). To check a change, open **Workspace → Test draft**, then **View report**. This guide explains what happens before the new version reaches visitors.

## What to keep from Staltz

André Staltz’s [essay](https://staltz.com/aloha-stack.html) and [agent instructions](https://staltz.com/ALOHA.md) describe an experiment with a persisted TodoMVC app. The most useful idea is shortening the time from a request to a working change, including the time to notice and repair failures. The example does not establish that autonomous review catches every serious defect. A minute of exposure can be enough for an irreversible disclosure or a destructive migration.

This review started at [ALOHA 7410334](https://github.com/patattzel/ALOHA-Studio/tree/7410334). The technology choices fit the experiment. The release and feedback mechanisms needed changes.

| Area | Initial behavior | Decision |
| --- | --- | --- |
| Editing | Vendored HTMX and Alpine, plain Lapis, no app build. Automatic publication routed visitors to the editable preview. | Keep immediate preview. Give public requests a complete release, even during file replacement. The Studio build remains independent. |
| Review | The post-save handler reran static checks and reported success even for a blocked result. | Show the actual result. Offer asynchronous agent fixes with a bounded diff and a clean revision check. |
| Repair | A successful agent exit could mark an unchanged or unpublished app healed. A preview homepage response cleared unrelated incidents. | Require changed code and a preview smoke test. Keep repairs pending in Safe Preview until publication. Observe preview reports without triggering paid repairs. |
| Audit | Local Git and SQLite snapshots already fit the workflow. Raw terminal saves could bypass checkpoints. | Checkpoint terminal edits after a quiet period. Keep Git metadata outside the writable app tree. The model behind an interactive terminal is unknown. |
| Design | The custom starter already prescribed a hero, badges, navigation, feature cards and branding. | Ask for the intended audience and first task. Default to a minimal heading. Keep specialized starters optional and app CSS independent from Appearance. |

## How a release works

1. Agents edit the preview. Normal Studio saves run validation. Supported terminal edits trigger a refresh of the selected preview route after 180 ms without writes. [Checkpoint timing](quality.md#how-studio-groups-edits) is separate. Checks still run if the preview fails. Edits during a running check trigger another check of the newest draft. Use **Safe Preview** for multi-step changes where intermediate versions could already render.
2. **Safe Preview** waits for an administrator to choose **Publish**. **Instant Live** can publish a checked administrator edit automatically. Editor changes stay in the draft. Studio validates the exact Git archive, prepares the idle blue or green directory and starts OpenResty on its own Unix socket. A busy slot has five seconds to drain before Studio defers the release.
3. The candidate must serve `GET /` with HTTP 200 or 302 within three seconds. A fixed Nginx health endpoint alone would miss routing and template failures. Firefox and any configured account review, UI plans and VM checks must pass. Requests already in flight retain their socket. Studio records the active SHA for recovery after restart. A failed draft check blocks the checkpoint. Publishing an existing revision runs the checks again.
4. Enable **Let the AI review and fix saved code** under **Settings → Site** for model review. This sends source to the configured agent and may cost money. Studio reviews agent, expert, terminal and repair saves. It skips stale or dirty revisions, empty diffs, diffs over 48 kB, starter initialization, appearance-only edits, restores and review commits. A fix creates one `[auto-review]` checkpoint. A clean review adds no snapshot. The review runs after the change and can itself be wrong. CLI adapters may select their own model.

The preview has a separate SQLite file and uploads under `app/preview/`, its own cookie namespace and session secret, and a sandbox bridge. Simulated inbox events arrive there. IMAP events follow the active live slot. Release checks start from empty SQLite and uploads on every run. Only the actual release uses the production database and real mail bridge. The [migration check](architecture.md#which-copy-did-i-just-test) uses a temporary copy of live SQLite or a separate PostgreSQL cluster with the public schema and migration history. Check [schema changes and initial rows](migrate.md#review-database-changes-before-publishing) before publishing. Plan backwards-compatible migrations and back up production data. Data-dependent failures can still occur on Live. A code rollback cannot undo sent mail or deleted rows. A full data restore explicitly replaces live data and briefly stops live workers after tests pass.


## Hold a live version

In **History**, choose **Hold live version** before a large change. Visitors keep seeing the selected code across edits and restarts. Automatic publication and live rollback pause. Preview and draft checks still work. **Publish & hold** runs the checks on the selected checkpoint, then switches visitors to it. The draft stays intact. **Release hold** resumes the configured mode for future changes without publishing the draft immediately.

A hold applies to code. The production database and uploads stay active. Check that older code supports the current schema and back up data before switching. **Restore** replaces the draft. A full data restore requires releasing the hold and choosing Instant Live. Studio blocks it in Safe Preview to keep live code and data together.

## UI tests available to agents

In the app directory run `aloha-ui` to check preview. The Cloudron image bundles Playwright and Firefox. For local development install the browser as described in the README and run `/path/to/ALOHA-Studio/scripts/aloha-ui.mjs /path/to/run/sockets/preview.sock` from the app directory.

Firefox always checks the homepage. Without a plan it also probes common input fields and menu controls and follows up to three local navigation links per width. Use explicit steps for form submission, authenticated routes and important workflows. To check the user journey, save a root-level `ui-checks.json`. Adapt the selectors to the actual interface. This example opens a menu and checks that a link becomes visible.

```json
[
  { "path": "/", "click": "#menu-toggle", "visible": "#menu-panel", "text": "Projects" },
  { "path": "/login", "visible": "input[type=password]" }
]
```

Each of up to ten plans gets a fresh browser context at 320, 375, 390, 430, 768 and 1366 pixels. Release checks share a disposable database across all six widths. Use `{{width}}` for unique values and update older assertions that expect two submissions. The runner checks page exceptions, failed requests, HTTP errors, missing elements, horizontal overflow, clipping, overlapping text and obstructed or undersized touch controls. These are heuristic checks in Firefox. Verify important flows on real devices too. Local form submissions and HTMX writes use the test socket. Browser routing blocks requests to other origins, service workers and WebSockets. CLI runs against the ordinary preview use its persistent test data.

When an AI account is selected, Studio also sends screenshots of the test pages to its signed-in CLI for a visual review. The screenshots can include static site content and test fixtures. Keep secrets out of test pages. Account usage limits apply. The CLI needs image support. An unavailable account, incomplete review or reported defect blocks publication. The current live site can still restart. This visual check runs independently of the optional source review.

Use **Test draft** in the workspace, then choose **Fix with AI** if a check fails. AI edits default to two repair attempts. Administrators can set **Repair attempts** from zero to five under **Settings → Tools → Project memory & limits**. Each attempt counts toward the configured AI call limit. Studio repeats checks before release. For a new draft import with no prior browser test file, a repair may disambiguate a reported duplicate local link by appending a unique ID to the same click selector. All other test definitions remain frozen. Terminal edits can also trigger repairs when an account is selected and automatic terminal repair is enabled in **Settings → Site**. Manual publication of a historical checkpoint never rewrites it to pass a check.

## Automated Kernbox release checks

Studio runs the two fixture files locally in [offline Linux](offline.md) by default. You can skip the connection steps below for local tests. The remainder of this section describes the optional remote service. Once configured, it is required for every release.

[AI account sign-in](https://github.com/patattzel/ALOHA-Studio/blob/main/README.md#connect-an-ai-account-without-a-model-api-key) lets the agent work without a model API key. Studio uses the separate Kernbox token below to manage disposable VMs.

Use a dedicated [Kernbox 0.16 account](https://github.com/patattzel/kernbox/tree/4bef477) with no secrets, private files, workspaces or shared mounts. Instance creation and deletion require a **full** personal access token. Grant it only to Studio. Rotate it regularly.

1. Set `ALOHA_KERNBOX_URL` to an HTTPS origin such as `https://kernbox.example.org` and `ALOHA_KERNBOX_TOKEN` to the token. Set `ALOHA_KERNBOX_REQUIRED=1` to keep releases blocked if both settings go missing. The URL must resolve to a public address. Only explicit development auth allows HTTP on 127.0.0.1. Studio rejects redirects.
2. Alternatively, on Cloudron store `{"url":"https://kernbox.example.org","token":"REPLACE_ME"}` in `/app/data/studio/kernbox.json` owned by `cloudron`, mode `0600`. Protect backups of this plaintext file. Environment credentials take precedence as a pair. Restart Studio after configuration. Keep credentials out of the app repository, prompts and browser.
3. Choose **Test draft** in the workspace and open **View report**. The authenticated equivalent is `POST /api/tests/run` with `{}`. **Fix with AI** (`{"repair":true}`) can use the configured provider and budget. Safe Preview waits for publication. Instant Live can publish a successful administrator repair unless the live version is held.
4. Add app-specific checks to the app repository. For example, a form that saves a name in an entries table can use the following `ui-checks.json`.

```json
[{"path":"/","steps":[
  {"fill":"#name","value":"Row{{width}}"},
  {"click":"button[type=submit]"},
  {"text":"Saved Row{{width}}"}
]}]
```

After native OpenResty and Firefox finish, Studio stops the test worker. It uploads a SHA-256 checked archive to a fresh unkernel guest through the Kernbox API. The archive contains Lua/EtLua source, optional test SQL, the synthetic SQLite state and the pinned ARM64 tools. It excludes production databases, uploads, static assets, Git history and environment files. Keep secrets out of source and tests. Source and test data leave the Studio host. Test logs can reach the AI provider for repairs.

The guest has networking and shared storage disabled. It compiles Lua and EtLua, checks database integrity and foreign keys, runs optional `tests/kernbox.sql` with SQLite in bail mode and optional `tests/kernbox.lua` with LuaJIT, then repeats integrity checks. Example SQL for the form above

```sql
CREATE TEMP TABLE verify(rows_saved INTEGER CHECK(rows_saved = 6));
INSERT INTO verify SELECT count(*) FROM entries WHERE name IN ('Row320', 'Row375', 'Row390', 'Row430', 'Row768', 'Row1366');
```

Use Lua `assert` for pure modules, for example `assert(require("calc").add(2, 3) == 5)`. The guest exposes `ALOHA_DB_PATH` and `src/` on the Lua search path. Lapis, ngx, HTTP routing and UI checks run on the native host. Test mail is simulated and the test bridge blocks external HTTP. Only the VM has network isolation. The Cloudron launcher separates live, agent and test privileges. Local direct development uses a single OS user. Review untrusted code accordingly.

Studio deletes the guest even after failed tests. If deletion fails, the next run retries cleanup using the guest ID stored in Studio. After connection loss during instance creation, check the dedicated account for orphaned `aloha-*` guests. API errors, timeouts, truncated output, missing configuration for a declared VM test, and failed checks block release. Restart restores the last published version without depending on Kernbox. Without configuration or declared VM tests, existing sites use local OpenResty checks and run Firefox with or without a plan.

Agent edits can trigger up to the configured number of repairs under the same workspace lock. The agent receives bounded diagnostics. Subsequent attempts must keep the failing test files unchanged. Infrastructure failures stop the run. Direct terminal and manual edits can be repaired with the Studio button. The optional post-save code review remains independent.

The Docker build prepares the guest runtime. For local integration run `bash scripts/build-kernbox-runtime.sh` with EtLua installed (override `ETLUA_PATH` if needed). Set `ALOHA_TEST_KERNBOX_URL` and `ALOHA_TEST_KERNBOX_TOKEN` for a disposable service account before `npm test`. This enables the real VM scenario with a simulated model provider.

## Manual archive export

As an administrator, choose **Settings → Tools → Kernbox check, code only** or the authenticated endpoint `GET /api/export?mode=check`. This bundles regular Lua and EtLua source from the latest saved HEAD and a compiler script. It omits the DB, uploads, Git history, static assets and uncommitted files. Check source for embedded secrets before sharing it. The separate **App + database** export includes the live database. Keep it private.

Use a fresh private Kernbox instance with LuaJIT and EtLua installed. Upload the archive to `/work` and run the following in the guest.

```sh
set -eu
dir=$(mktemp -d)
tar -xzf /work/aloha-check.tar.gz -C "$dir"
cd "$dir"/aloha-*
luajit aloha-check.lua
```

The check compiles source without executing app handlers. It cannot verify the Cloudron bridges, database, HTTP routing or UI. For a single local run a network-disabled unkernel guest with a read-only mount is sufficient. A managed VM is worthwhile when sharing a reproducible toolchain across people or projects.
