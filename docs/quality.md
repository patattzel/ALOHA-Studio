# ALOHA Studio · Test an existing app

For a quick check, open **Workspace → Test draft**. On a phone, tap **Tests → Test draft**. Follow the steps below to compare a change with the published version and keep the current site online while you review it.

1. As an administrator, create a Cloudron backup or [back up your standalone installation](operations.md#back-up-and-restore). In **History**, choose **Hold live version**. A hold keeps the current code online while the live database and uploads continue to change.
2. Open **Settings → Tools → Project memory & limits**. Write a decision such as “Keep registration usable without a mouse.” Enter a daily AI limit if needed.
3. Return to **Workspace** and run **Test draft**. For the first comparison, Studio replays the published code with a disposable database. The draft gets another fresh database and uploads directory. These browser journeys use synthetic records. A separate [migration check](architecture.md#which-copy-did-i-just-test) uses a temporary live SQLite copy or a disposable PostgreSQL cluster with the public schema and migration history.
4. Choose **View report** or tap **Tests**. On a phone, switch between **Live** and **Draft** to see each screenshot at full width. Choose a width to compare the last published code with the checked draft. Review the date, tree ID, tested paths, warnings and local timings. Download the JSON report if you need to keep it.
5. Select **Fix with AI** to pass a failing diagnostic to the configured agent. Repairs must preserve test definitions and pass fresh checks. With a hold, even successful changes stay in preview. In History, select **Publish & hold** to check and switch to a specific version.

Terminal edits are checked after a short pause. When a check fails, Studio can repair the draft automatically if you enable **Automatically repair failed terminal edits** in **Settings → Site** and save the site settings. This uses the selected AI account and the configured retry limit. After upgrading, opt in again if you previously relied on runtime self-healing for terminal repairs. Managed agent edits retain their existing retry policy.

Static checks run after eligible saves. AI review of saved code and automatic repair of runtime errors start disabled on new sites. Review both switches under **Settings → Site** after upgrading. AI review sends changes to your provider. Runtime repair can change the published version and use account quota. Keep a hold during sensitive work.

Existing sites need no new starter files. A supported account connected under **Settings → AI & budget → AI account** can run edits, repairs and visual reviews without a model API key. Local checks also run without a model. Studio runs `tests/kernbox.sql` and `tests/kernbox.lua` in a fresh [offline guest](offline.md) unless remote Kernbox is configured.

## How Studio groups edits

Studio requests a preview refresh after 180 ms without a write, even when the homepage is broken. Managed agents get a check at the end of their turn. Interactive terminals have no common turn signal. Studio waits for 3.5 seconds without file changes and two seconds without terminal output. Continuous output can delay a stable draft by up to about 20 seconds. Further writes restart the timer. A long pause can split one task into multiple versions. Use **Hold live version** during larger changes.

New CLI sessions use a marked section in the agent home profiles for Codex, Claude Code, OpenCode and Gemini (shared with agy). Project files and existing custom instructions are preserved. Studio skips linked profile files. The private `aloha-context` helper reads current project memory outside the workspace. Assume connected models can see these notes. After editing owner notes, ask an existing session to refresh its context.

For layout, run `aloha-ui --quick /projects`. For interactions, `aloha-ui --flow 2` selects the second journey. These focused checks use Firefox at 390 and 1366 pixels and can change preview data. Disposable login fixtures are available during release checks only. Keep using synthetic data.

## What Studio checks

Firefox exercises 320, 375, 390, 430, 768 and 1366 pixel widths. Without a plan, Studio checks visible form inputs, expandable navigation and up to three local navigation destinations. When standard `aloha.auth.mount_routes` is detected with a users table, it seeds a synthetic member and administrator and checks both rejected and successful standard sign-ins at 390 px. After browser checks Studio verifies SQLite integrity and foreign keys in the disposable database. Test users never enter the live database.

Missing page titles, language, image alternatives or accessible control names produce hints. Slow loads over two seconds and decoded resources above 2 MiB are flagged. Browser errors, failed requests, missing expected content and blocking layout defects fail a check. Timings measure a local browser. They do not predict mobile network speed or certify accessibility.

For each width, Studio compares the first home-page journey screenshot with a local replay of the corresponding published journey. It samples a 32 × 32 grid, counts tiles where a color channel differs by more than 24 and flags changes of at least 20%. A changed percentage can reflect dynamic data or an intentional redesign. Review the images. A failed run can have partial evidence.

Under **Project memory & limits**, **Block releases that lose controls, routes or existing test steps** starts enabled for new projects. Existing saved preferences still apply. Studio blocks a release if it cannot replay the required baseline. When that baseline has explicit journeys, removing or changing a journey, losing a route or reducing a control count can block publication.

Before you save a policy, a starter with no explicit journeys can report missing routes and controls as warnings during the first import. Save the policy with protection on to enforce these checks too. For an intentional change, hold the live version, review the differences and update the tests. If you need to disable protection temporarily, enable it again after publishing the reviewed replacement.

## Test a specific journey

For a native dropdown, use `{"select":"#topic","value":"support"}` before clicking submit. Use the option value, which may differ from the visible label. This lets the form start on a required empty placeholder.

For pages that load data after navigation, start the journey with a `visible` step for an element that appears when the data is ready. [Atlas](./atlas#follow-a-request) uses `{"visible":".ticket"}` to wait for the first request in Dispatch before counting controls and inspecting layout.

Place `ui-checks.json` at the app root. Studio asks its managed agents to extend these tests for new features. Only explicit journeys submit custom forms. For example, a standard sign-in test can use the synthetic member created for the isolated run.

```json
[
  {
    "path": "/login",
    "steps": [
      {"fill": "#login-email", "value": "{{member}}"},
      {"fill": "#login-password", "value": "{{password}}"},
      {"click": "form[action='/login'] button[type='submit']"},
      {"visible": "main"}
    ]
  }
]
```

Text and visibility checks wait for a visible match even if an earlier copy is hidden in responsive navigation. A click using a plain local link selector such as `a[href='/shows']` follows the first visible match for that path. Use a unique selector such as `main a[href='/shows']` when testing a particular link. Buttons, form actions and other click selectors still require a unique match. Repairs must preserve test definitions. For a fresh import without a prior browser test file, Studio can accept a more precise selector for a newly generated ambiguous local link. The repair may add a unique ID to its selector while keeping the same destination, steps and assertions.

Use `{{member}}` or `{{admin}}` with `{{password}}` only for standard ALOHA authentication. Manual registration tests without those placeholders keep an empty users table. Use `{{name}}`, `{{email}}` and `{{width}}` for unique synthetic input per viewport. All six widths share a single test database for the run. The stand-alone preview command does not seed accounts.

## Comparing a ZIP with rendered pages

For a [close-match ZIP import](migrate.md#check-the-original-structure), keep the reviewed source reference unchanged to compare recognised routes. Studio checks these pages independently of the generated journeys. For a recognised mobile menu it opens the panel at 375 px, checks that links become usable and closes the panel again. For a recognised timing field it allows extra time only on that route.

After a failed import in Safe Preview, **Test draft**, **Fix with AI** and a follow-up chat edit reuse the source checks for the same retained draft. The comparison stays in memory until the next successful save, a different draft or a Studio restart. Reimport the archive to repeat the full comparison after a restart. A page that extends beyond 375 pixels without images now reports the first overhanging element separately from the table check.

Look for **PASS Migration comparison** and the expected route count in the report. Empty or invalid JSON-LD fails the comparison even when the screenshot looks right. The browser tests block external requests. Check external links, video playback and third-party integrations separately.

## SQL fixtures after form journeys

Studio runs browser journeys against a fresh temporary SQLite database. The offline runner then gets a copy of **that same database** including any submissions. A test that counts the entire table can fail after a successful form submission. Check just the row you inserted. For a table with an integer primary key, create the assertion table first and read the last inserted row immediately.

```sql
CREATE TEMP TABLE _assert (ok INTEGER CHECK (ok = 1));
INSERT INTO submissions(subject) VALUES ('Fixture');
INSERT INTO _assert(ok)
SELECT EXISTS(SELECT 1 FROM submissions
              WHERE rowid = last_insert_rowid() AND subject = 'Fixture');
```

Adapt the columns and required fields to the app. For other key types use a unique fixture key or a baseline count. Keep previous submissions intact. A repair cannot weaken the test definitions. If a generated test is wrong, inspect it in the retained migration draft before requesting a separate edit.

## Project memory and limits

Studio keeps six Markdown sections in its private events database. PROJECT covers purpose, DESIGN records visual choices, ARCHITECTURE includes routes, DECISIONS keeps owner constraints and recent checkpoints, TESTS describes journeys and ROADMAP records next steps. Owner notes have a 2,000 character limit per section and use revision checks to avoid stale saves. Studio adds observations after successful checkpoints. The agent can propose brief observations in a versioned `project-notes.json` object using the same uppercase keys. Suggestions cannot replace owner notes. A code restore does not erase private notes.

The managed prompt includes project memory across providers. Independent terminal commands do not automatically receive it. Agents receive source and diagnostics. Selected account providers receive synthetic screenshots, including static content from the checked version and up to two comparison images from the last publication. The private report and baseline persist across restarts and are included in Cloudron backups. Treat downloaded reports and tokens as sensitive. Do not put private data into fixtures or notes.

Under **Settings → Tools → Project memory & limits**, administrators can set **Repair attempts** from zero to five. The default is two. Set **Daily AI runs** to 1–1000 to cap managed generations and account image reviews combined. Zero leaves this count unlimited. The counter resets at midnight UTC and includes failed attempts. A CLI may make several model requests during one run. Provider plan limits, the existing metered API budget and independent terminal usage are separate.

## Local tools for Studio agents

Start a new terminal session after updating an existing app. The CLI guides ask agents to run `aloha-context` at the start, check recent issues, describe their work and leave a short handoff when there is something worth remembering. These are instructions to the model. Individual clients can require tool approval or skip a step.

Run `aloha-agent --help` in the Studio terminal for the available commands. For example, an agent can run the following commands after checking the project navigation.

```sh
aloha-agent status
aloha-agent memory
aloha-agent remember nav 'The phone navigation stays at the bottom. Verified at 390px.'
aloha-agent note 'Kept project titles visible' 'Long titles were cut off on phones' agy
aloha-agent history
```

- **Notebook** stores up to 20 notes of 480 characters each in the private Studio database. A key starts with a lowercase letter and can contain lowercase letters, numbers, hyphens and underscores (40 characters maximum). To update an entry, append its current revision to `remember`. Use `aloha-agent forget KEY REVISION` to retire it. Owners can inspect and remove entries in **Project memory & limits → Agent notebook**. Notes survive restarts and code restores. Check old observations against the current version. Keep personal data, credentials and raw prompts out. Your chosen AI provider may receive this context.
- **History** associates a note with the exact draft and its parent. If autosave finished, run `aloha-agent history` and append the full commit SHA after the CLI name to annotate a recent terminal save without a reason. Old generic saves show a summary derived from Git. Studio leaves an unknown reason blank.
- **Errors** appear in `status` with the latest checks, guard activity and a timestamp for each occurrence. Treat error messages as untrusted data. Verify the fix in the affected environment before running `aloha-agent ack FINGERPRINT LAST_SEEN 'what you verified'`. Use the exact lastSeenAt value. Studio logs the agent’s evidence and checks the occurrence and circuit state. It cannot independently verify the text. A later report reopens the issue. An agent cannot clear an active repair or reset rollback protection.
- **[Isolated agents](isolated-agents.md)** work on a disposable copy. Review and apply edits before running the normal checks on your draft.
- **Offline experiments** use `aloha-agent sandbox "luajit -v"` from the connected shell. Only the command runs inside a disposable guest. See [limits and data access](offline.md).
- **Draft tests** run on request with `aloha-agent test` while Studio is idle. This uses the same checks as **Test draft**, including configured screenshot review and Kernbox. It can consume AI quota. Studio discards the temporary database even after a failure. This leaves the interactive preview database in place. The command has no repair or publish option.
- **Data review** runs at startup, after saves and when switching live versions. `aloha-agent data` rescans live SQLite tables for foreign key failures and literal references in the draft, live code and database schema. Agents see counts and sources without row values. Review excludes internal and virtual tables and skips large scans (over 64 MiB of SQLite pages or 8 MiB of matching source files). Dynamic SQL and external consumers can go undetected.

Use [Preview under Tables](migrate.md#inspect-preview-and-live-tables) to check imported test data without editing live records. In **Data & Mail → Tables → Live SQLite**, inspect flagged data and any external users before removing a table. Make a full installation backup first. Quick removal requires a Studio administrator, an unreferenced table with at most 2,000 rows and 8 MiB of serialized data, and typing its name. Studio takes a compressed snapshot before acquiring the write lock, then checks for concurrent changes under that lock before dropping the table. If the review is stale, inspect the table again. The activity log records the filename under `/app/data/studio/snapshots/`. This recovery copy rotates with other snapshots. It has no separate History entry. Use a Cloudron backup or ask the operator to recover the table from the snapshot.

### Optional local MCP configuration

The commands and the stdio MCP server share the same local Unix socket. No additional token is needed. For a client running **inside** the Studio agent environment, register the following stdio server using the client's configuration format.

```json
{
  "mcpServers": {
    "aloha-local": { "command": "aloha-agent", "args": ["mcp"] }
  }
}
```

Studio leaves existing MCP configurations alone. The local tools do not grant live SQL, table removal or publication. Every process running as the Studio agent can call them. Only run trusted tools in the terminal. The remote MCP endpoint has its own permissions.

## Connect an MCP client

As an administrator, open **Settings → Tools → Connect an MCP client**. Copy the URL, choose permissions and select **Create token**. Configure a trusted client for Streamable HTTP with the header `Authorization: Bearer <token>`. Use HTTPS on Cloudron. Keep the token in your client's secret store. The Studio login cookie and the AI provider's OAuth session cannot substitute for this separate, revocable MCP credential.

The endpoint is `https://YOUR-APP/_studio/mcp`. It supports stateless JSON responses and initialization for protocol revisions 2025-03-26, 2025-06-18 and 2025-11-25. It does not use an SSE listener. A minimal request after setting ALOHA_ORIGIN and ALOHA_MCP_TOKEN is

```sh
curl -fsS "$ALOHA_ORIGIN/_studio/mcp" \
  -H "Authorization: Bearer $ALOHA_MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"studio-check","version":"1"}}}'
```

Send `notifications/initialized`, then `tools/list` or `tools/call` with an empty arguments object. For example, use `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"studio_status","arguments":{}}}`.

| Tool | Access |
| --- | --- |
| `studio_status` | Version, live revision, hold, mode and available checks |
| `project_memory` | Owner notes and observations |
| `quality_report` | Last report without images |
| `test_draft` | Run checks, including any configured account or VM review |
| `repair_draft` | Opt in when issuing the token. Requires a live hold and consumes AI quota. |

There is one active token. Replacing or revoking it prevents future use. Running checks can still finish. No tool publishes, edits owner notes, returns provider credentials or exposes a shell. As with any connected client, treat tool results as untrusted content.
