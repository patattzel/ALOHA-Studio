<script setup>
import ReleaseDemo from './.vitepress/theme/ReleaseDemo.vue'
</script>

# When does an edit go live? {#aloha-on-cloudron}

You’ve changed the heading on a volunteer sign-up page. A volunteer opens the page at the same moment. Which heading do they see?

## How a release works

Try each step in this **Safe Preview** example. Watch the heading on the right.

<ReleaseDemo />

**What if a check fails?** Live keeps the old heading. Open **View report**, fix the draft and run **Test draft** again. [Try it with a real planner](getting-started.md).

::: details What happens between Test draft and Publish?

Studio checks a fixed version of the files. The homepage must respond with HTTP 200 or 302 within three seconds. Firefox, configured reviews and any required guest tests must pass. New edits invalidate the old result.

Publication repeats the checks, including [database changes](migrate.md#review-database-changes-before-publishing). Studio starts the checked code in a second directory. Only when that server is ready does the router switch new requests to it. Existing requests can finish on the previous server. If a directory is still busy after five seconds, Studio defers its reuse.

[See where each request goes](architecture.md#which-copy-did-i-just-test).
:::

## The idea behind ALOHA {#what-to-keep-from-staltz}

How quickly can you see a change? In [the original ALOHA experiment](https://staltz.com/aloha-stack.html), an agent edited a running to-do app. Visitors saw saved changes immediately.

Studio keeps that short feedback loop in Preview. A volunteer can still sign up while you fix a broken draft. Even **Instant Live** checks an administrator’s edits before publishing them.

::: details What do the five letters mean?

- **Agents** edit the project files.
- **Lapis** runs the Lua code that handles a request.
- **OpenResty** serves the app.
- **HTMX** lets a form replace part of the page.
- **Alpine.js** manages small interactions such as opening a menu.

The app can show an edit without a compilation step. Studio itself has a separate build. [Original agent instructions](https://staltz.com/ALOHA.md) · [Early Studio implementation](https://github.com/patattzel/ALOHA-Studio/tree/7410334)
:::

## Hold a live version

In **History**, use a hold when the first half of a change might pass tests before the rest is ready.

- **Hold live version** keeps the current code online across edits and restarts. Automatic publishing and automatic live rollback pause.
- **Publish & hold** checks a saved version and switches Live to it. Your draft stays intact.
- **Release hold** resumes your chosen mode for future changes. The current draft stays unpublished.

**A hold covers code only.** Visitors can still change records and uploads. Check compatibility before switching back. [Compare recovery options](architecture.md#returning-to-a-working-version).

## UI tests available to agents

Can the volunteer complete a sign-up on a phone? Give Studio [the exact steps to test](quality.md#test-a-specific-journey). The default page check can miss a broken submission.

::: details Run a quick browser check

Run `aloha-ui` in the app directory to check the persistent preview. Local developers can [install Firefox](https://github.com/patattzel/ALOHA-Studio/blob/main/README.md) and run `scripts/aloha-ui.mjs` with the preview socket path.

Without a plan, Firefox checks the homepage, probes common controls and follows up to three local links per width. For a specific journey, add `ui-checks.json` at the app root. Match the selectors to your page.

```json
[
  { "path": "/", "click": "#menu-toggle", "visible": "#menu-panel", "text": "Projects" },
  { "path": "/login", "visible": "input[type=password]" }
]
```

Each of up to ten plans gets a fresh browser context at six widths. Release tests share a disposable database across those widths. Use unique values for submissions. Browser routing blocks other origins, service workers and WebSockets. Check important flows on a real phone too.
:::

::: details Which AI checks run, and what can they change?

**Visual review** uses screenshots when you select an AI account. Keep secrets out of test pages. The provider must support images. Missing access, an incomplete review or a reported defect can block publication. Provider limits and costs apply.

**Fix with AI** sends diagnostics to the provider. Set **Repair attempts** under **Settings → Tools → Project memory & limits**. The default is two and the range is zero to five. Each attempt uses the call budget. Infrastructure errors stop the run.

Repairs preserve test definitions. On a new import without an existing test file, a repair can narrow an ambiguous click selector with a unique ID. Publishing a historical checkpoint never rewrites it to pass.

**Saved code review** is optional under **Settings → Site**. It sends code to the provider after a save. Studio skips stale or dirty versions, empty changes, changes over 48 kB, starter setup, appearance-only edits, restores and review commits. A fix creates one review checkpoint.

**Automatic runtime repair** is a separate option. It needs a change and a successful preview check. Safe Preview still waits for publication. Preview incidents alone never start paid repairs. [Review and repair code](https://github.com/patattzel/ALOHA-Studio/blob/main/src/server/loops/self-heal.ts)
:::

## Automated Kernbox release checks

Add `tests/kernbox.sql` or `tests/kernbox.lua` for [local offline tests](offline.md). Most projects can stop here.

**Remote Kernbox** sends source and synthetic test data to another server. Once configured, a failed connection blocks releases.

::: details Connect a remote test server

Use a dedicated [Kernbox account](https://github.com/patattzel/kernbox/tree/4bef477) without secrets, private workspaces or shared mounts. Studio needs a full personal access token to create and delete guests. Keep it out of source, prompts and browser sessions. Rotate it regularly.

1. Set `ALOHA_KERNBOX_URL` to a public HTTPS origin and `ALOHA_KERNBOX_TOKEN` to the token. Use `ALOHA_KERNBOX_REQUIRED=1` to block releases even if the settings disappear. Redirects are rejected. Only explicit development auth permits HTTP on loopback.
2. Alternatively, on Cloudron save `{"url":"https://kernbox.example.org","token":"REPLACE_ME"}` in `/app/data/studio/kernbox.json`, owned by `cloudron` with mode `0600`. Protect backups of this plaintext file. The environment pair takes precedence.
3. Restart Studio and choose **Test draft → View report**. The authenticated API is `POST /api/tests/run` with `{}`. Setting `repair` to true can spend AI budget and publish a successful administrator repair in Instant Live.

After Firefox finishes, Studio sends the Lua and EtLua code, test SQL, synthetic SQLite database and pinned tools to a disposable guest. It excludes live databases, uploads, static assets, Git history and environment files. Check source for secrets. Repair logs can reach your AI provider.

The guest has no networking or shared storage. It compiles source, verifies database integrity and foreign keys, runs the fixtures, then checks integrity again. HTTP and browser checks run on the Studio host.

Timeouts, truncated output and API errors block release. Studio retries failed guest deletion on the next run. If creation loses its connection, check for orphaned `aloha-*` guests. Restarting the last published version needs no Kernbox connection.
:::

::: details Verify rows saved by six browser sizes

Example for a form that inserts a name into an entries table. Use this journey in `ui-checks.json`.

```json
[{"path":"/","steps":[
  {"fill":"#name","value":"Row{{width}}"},
  {"click":"button[type=submit]"},
  {"text":"Saved Row{{width}}"}
]}]
```

In `tests/kernbox.sql`, fail if the six expected rows are missing.

```sql
CREATE TEMP TABLE verify(rows_saved INTEGER CHECK(rows_saved = 6));
INSERT INTO verify SELECT count(*) FROM entries WHERE name IN ('Row320', 'Row375', 'Row390', 'Row430', 'Row768', 'Row1366');
```

For a pure Lua module try `assert(require("calc").add(2, 3) == 5)`. The guest exposes `ALOHA_DB_PATH` and includes `src/` on the Lua search path.

Docker prepares the guest runtime. Locally, install EtLua and run `bash scripts/build-kernbox-runtime.sh` with `ETLUA_PATH` if needed. Set `ALOHA_TEST_KERNBOX_URL` and `ALOHA_TEST_KERNBOX_TOKEN` for a disposable account before `npm test` to include the remote VM test.
:::

## Manual archive export

Choose **Settings → Tools → Kernbox check, code only** for a compiler check. Look for embedded secrets before sharing. **App + database** includes live records and must stay private.

::: details Compile the archive in a fresh guest

The authenticated endpoint `GET /api/export?mode=check` packages saved Lua and EtLua source and a compiler script. It omits the database, uploads, Git history, static assets and unsaved edits.

Upload the archive to `/work` in a private guest with LuaJIT and EtLua installed.

```sh
set -eu
dir=$(mktemp -d)
tar -xzf /work/aloha-check.tar.gz -C "$dir"
cd "$dir"/aloha-*
luajit aloha-check.lua
```

Compilation checks syntax. Run Studio’s release checks to exercise the database, routing and browser interactions.
:::
