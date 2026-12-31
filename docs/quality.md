# Test an existing app {#aloha-studio-·-test-an-existing-app}

Did the last change break the contact form on a phone? Run **Workspace → Test draft**. On a phone, tap **Tests → Test draft**.

<GuideMap name="checks" />

1. Before editing a published app, [make a backup](operations.md#back-up-and-restore). As administrator, choose **History → Hold live version**. The hold keeps current code online. Live data and uploads can still change.
2. After your edit, run **Test draft → View report**. Pick **390 px** and compare **Live** with **Draft**. On a phone, switch between the two images. Can you still reach Submit?
3. Check which paths ran. To prove a submission works, [add a journey](#test-a-specific-journey). A screenshot alone cannot tell you whether the request was saved.
4. If a check fails, edit the draft or choose **Fix with AI**. Rerun the checks. With the hold active, successful repairs stay in Preview. Choose **History → Publish & hold** when you’re ready to switch versions.

Local checks work without an AI account. **Fix with AI** sends diagnostics to your configured agent and can use quota. Keep personal data out of test pages, screenshots and notes.

::: details Which copy am I testing?

On the first comparison Studio replays published code with a disposable database. The draft gets a separate fresh database and uploads directory. Use synthetic records. The [migration check](architecture.md#which-copy-did-i-just-test) uses a temporary live SQLite copy or a disposable PostgreSQL cluster with the public schema and migration history.

Existing sites need no new starter files. Studio runs `tests/kernbox.sql` and `tests/kernbox.lua` in a fresh [offline guest](offline.md) unless remote Kernbox is configured.

Check the report date, tree ID, paths, warnings and local timings. Failed runs can leave partial evidence. Download JSON to keep a copy. The private report and baseline survive restarts and are included in Cloudron backups. Protect downloaded reports and tokens.
:::

## Test a specific journey

Put `ui-checks.json` at the app root. Only explicit journeys submit custom forms. For a contact form, choose a real option, send a fictional request and wait for a confirmation.

```json
[
  {
    "path": "/contact",
    "steps": [
      {"select": "#topic", "value": "support"},
      {"fill": "#email", "value": "{{email}}"},
      {"fill": "#message", "value": "Can I bring a bike?"},
      {"click": "#contact button[type='submit']"},
      {"visible": "#confirmation"}
    ]
  }
]
```

Replace the path and selectors with your own. Use the dropdown option’s value, even if the label says “Get help”. To [check the saved record](migrate.md#checking-forms-in-a-private-draft), submit the form yourself in Preview. Automated checks use a disposable database.

::: details Waiting for data and choosing a unique link

Start a journey with a `visible` step when the page loads data after navigation. [Atlas](./atlas#follow-a-request) uses `{"visible":".ticket"}` to wait for the first request before counting controls and checking layout.

Visibility and text checks skip hidden matches. A plain local link such as `a[href='/shows']` follows the first visible match. To target a particular link, use a unique selector such as `main a[href='/shows']`. Buttons, form actions and other clicks require unique matches.

Studio asks managed agents to extend journeys for new features. Repairs must preserve existing tests. On a fresh import without prior tests, Studio can accept a more precise selector for an ambiguous generated local link if the destination, steps and assertions remain unchanged.
:::

::: details Testing a standard sign-in

Use `{{member}}` or `{{admin}}` with `{{password}}` only for standard ALOHA authentication. Assert something only a signed-in user can see. Adapt the final selector to your app.

```json
[
  {
    "path": "/login",
    "steps": [
      {"fill": "#login-email", "value": "{{member}}"},
      {"fill": "#login-password", "value": "{{password}}"},
      {"click": "form[action='/login'] button[type='submit']"},
      {"visible": "#account-menu"}
    ]
  }
]
```

Manual registration tests without account placeholders start with an empty users table. All six widths share one test database. Use `{{name}}`, `{{email}}` and `{{width}}` for distinct synthetic input. The standalone preview command does not seed accounts.
:::

## What Studio checks

Firefox tests six widths from 320 to 1366 px. Browser errors, failed requests, missing expected content and blocking layout defects can fail a run. **A green report covers only the paths tested.** Check external links, playback and integrations separately. Browser tests block external requests.

::: details Default journeys and hints

At 320, 375, 390, 430, 768 and 1366 px, Studio checks visible inputs, expandable navigation and up to three local destinations when there is no test plan. With standard `aloha.auth.mount_routes` and a users table, it creates a synthetic member and administrator and tests rejected and successful sign-ins at 390 px. These users never enter Live.

After browser checks Studio verifies SQLite integrity and foreign keys. Missing titles, language, image alternatives and control names produce hints. Studio flags local loads over two seconds and decoded resources above 2 MiB. Local timings cannot predict mobile network speed. Hints cannot certify accessibility.
:::

::: details What does a changed screenshot mean?

For each width, Studio compares the first homepage journey image against a local replay of the published journey. It samples a 32 × 32 grid and counts tiles where a colour channel differs by more than 24. A difference of at least 20% gets flagged. Review the images for intentional redesigns or changing data.
:::

::: details Why did a removed control block publication?

Under **Settings → Tools → Project memory & limits**, **Block releases that lose controls, routes or existing test steps** starts enabled on new sites. Existing preferences apply. Studio blocks publication if it cannot replay a required baseline. Losing routes or controls or changing explicit journeys can block a release.

On a first import from a starter without explicit journeys, missing routes and controls may be warnings until you save the policy. Save it with protection on to enforce the checks. For an intentional change, hold Live, review the differences and update tests. If you temporarily disable protection, restore it after publishing the reviewed replacement.
:::

### Comparing a ZIP with rendered pages

Keep the source reference unchanged for a [close-match ZIP import](migrate.md#check-the-original-structure). Look for **PASS Migration comparison** and check the route count. Invalid or empty JSON-LD can fail even when the page looks right.

::: details Mobile checks and retries

Studio checks recognised routes independently of generated journeys. It opens recognised mobile menus at 375 px, checks links and closes the panel. Studio allows extra time only on routes with a recognised form timing field. Overflow at 375 px with images excluded reports the first overhanging element separately from the table check.

After a failed import in Safe Preview, **Test draft**, **Fix with AI** and follow-up chat reuse the comparison for that retained draft. It stays in memory until a successful save, a different draft or a restart. Reimport after a restart for the full comparison.
:::

### SQL fixtures after form journeys

The offline runner gets a copy of the browser test database, including submissions. Check the specific row your SQL fixture inserted. Counting the whole table can fail because the browser already submitted the form.

::: details Check one inserted record

For an integer primary key, create the assertion table first and check the inserted row immediately.

```sql
CREATE TEMP TABLE _assert (ok INTEGER CHECK (ok = 1));
INSERT INTO submissions(subject) VALUES ('Fixture');
INSERT INTO _assert(ok)
SELECT EXISTS(SELECT 1 FROM submissions
              WHERE rowid = last_insert_rowid() AND subject = 'Fixture');
```

Adapt required fields. For other keys use a unique fixture key or a baseline count. Keep earlier rows intact. Repairs cannot weaken tests. Inspect a faulty generated test in the retained draft before requesting a separate edit.
:::

## How Studio groups edits

Studio checks managed edits at the end of the agent’s turn. A pause in a terminal session can split one task into several versions. Hold Live during larger changes.

::: details When Preview refreshes and checks start

After 180 ms without a write, Studio requests a preview refresh even if the homepage is broken. Terminal checks wait for 3.5 seconds without file changes and two seconds without terminal output. Continuous output can delay a stable draft by about 20 seconds. New writes restart the timer.

For a focused Firefox check at 390 and 1366 px, run `aloha-ui --quick /projects` for layout or `aloha-ui --flow 2` for the second journey. These commands can change Preview data. Use synthetic records. Disposable login fixtures are available only during release checks.
:::

::: details Which repairs can run automatically?

Static checks follow eligible saves. Under **Settings → Site**, review AI code review, automatic runtime repair and **Automatically repair failed terminal edits**. Save after changing settings. Terminal repairs use the selected account and retry limit. After upgrading, opt in again if you relied on runtime self-healing for terminal repairs. Managed edits keep their retry policy.

On new sites AI review and runtime repair start off. AI review sends changes to the provider. Runtime repair can change the published version and consume quota. Use a hold during sensitive work.
:::

## Project memory and limits

Open **Settings → Tools → Project memory & limits**. Record one decision, such as “Registration must work without a mouse.” Set **Repair attempts** and **Daily AI runs**. **Zero daily runs means unlimited.**

::: details Quotas and provider access

Administrators can allow zero to five repairs. The default is two. A daily cap of 1–1000 combines managed generations and account image reviews, including failed attempts. The counter resets at midnight UTC. One CLI run may make several model requests. Provider limits, metered API budgets and independent terminal usage are separate.

Under **Settings → AI & budget → AI account**, a supported account can run edits, repairs and visual reviews without a model API key. Managed agents receive project memory, source and diagnostics. Selected providers receive synthetic screenshots that can contain static site text and up to two comparison images from the last publication.
:::

::: details What agents remember

The private events database stores six Markdown sections. PROJECT describes purpose, DESIGN covers visual choices, ARCHITECTURE lists routes, DECISIONS records constraints and checkpoints, TESTS covers journeys and ROADMAP lists next steps.

Owner notes allow 2,000 characters per section and reject stale edits. Studio adds observations after successful checkpoints. Agents can suggest observations in a versioned `project-notes.json` with the same uppercase keys. Suggestions cannot replace owner notes. Code restores preserve private notes.

New Codex, Claude Code, OpenCode and Gemini profiles use a marked section in the agent home. Gemini shares its profile with agy. Studio preserves custom instructions and project files and skips linked profiles. Independent commands do not automatically receive memory. The private `aloha-context` helper reads it outside the workspace. Ask an existing session to refresh after edits. Assume connected models can see notes.
:::

## Local tools for Studio agents

Start a new terminal session after an upgrade. Run `aloha-agent --help` for commands or `aloha-agent status` for recent checks. Run trusted tools only.

::: details Test a draft or try an isolated command

- `aloha-agent test` runs **Test draft** while Studio is idle, including configured screenshot review and Kernbox. It can consume AI quota. Studio discards the test database even after failure and leaves Preview data alone. This command cannot repair or publish.
- `aloha-agent sandbox "luajit -v"` runs only that command inside a disposable guest. See [limits and data access](offline.md).
- [Isolated agents](isolated-agents.md) work on disposable copies. Review and apply changes before checking your draft.
:::

::: details Project notes, history and error acknowledgements

CLI guides ask agents to run `aloha-context`, check issues, explain edits and leave a handoff. Clients may require approval or skip a step.

```sh
aloha-agent memory
aloha-agent remember nav 'The phone navigation stays at the bottom. Verified at 390px.'
aloha-agent note 'Kept project titles visible' 'Long titles were cut off on phones' agy
aloha-agent history
```

**Notebook** stores 20 notes of 480 characters each. A key starts with a lowercase letter and allows lowercase letters, numbers, hyphens and underscores up to 40 characters. Append the revision to `remember` to update or run `aloha-agent forget KEY REVISION`. Owners can inspect and remove notes under **Project memory & limits → Agent notebook**. Notes survive restarts and restores. Verify old notes. Keep personal data, raw prompts and credentials out. Providers may receive this context.

**History** attaches notes to the exact draft and parent. After autosave, append the full commit SHA after the CLI name to annotate a recent terminal save without a reason. Older generic saves show a Git summary. Unknown reasons stay blank.

**Errors** appear in `status` with checks, guard activity and timestamps. Treat messages as untrusted. Verify the fix in the affected environment before running `aloha-agent ack FINGERPRINT LAST_SEEN 'what you verified'` with the exact `lastSeenAt`. Studio logs the evidence and checks the occurrence and circuit state. It cannot verify the text. A new report reopens the issue. Agents cannot clear an active repair or reset rollback protection.
:::

::: details Find an unused SQLite table before removing it

Use [Preview under Tables](migrate.md#inspect-preview-and-live-tables) for sample data. Data review runs at startup, after saves and when switching live versions. `aloha-agent data` checks Live SQLite for foreign key failures and literal references in draft code, live code and schema. It returns counts and sources without row values.

Review skips internal and virtual tables and scans over 64 MiB of SQLite pages or 8 MiB of matching source files. It can miss dynamic SQL or external consumers. **Back up the whole installation** and check dependencies under **Data & Mail → Tables → Live SQLite** before removing anything.

Quick removal requires an administrator to type the name of an unreferenced table with at most 2,000 rows and 8 MiB of serialised data. Studio takes a compressed snapshot before acquiring the write lock, then checks for concurrent edits under lock. Repeat stale reviews.

The activity log records the file in `/app/data/studio/snapshots/`. Copies rotate with other snapshots and have no separate History entry. Recover from a Cloudron backup or ask the operator to restore the table from its snapshot.
:::

### Optional local MCP configuration

Inside the Studio agent environment, the CLI and local MCP tools share a Unix socket. Any process running as the agent can use it without a separate token.

::: details Register a local stdio server

Use the client’s configuration format. Studio leaves existing configurations alone.

```json
{
  "mcpServers": {
    "aloha-local": { "command": "aloha-agent", "args": ["mcp"] }
  }
}
```

Local tools cannot issue Live SQL, remove tables or publish. Remote permissions are separate.
:::

## Connect an MCP client

As administrator, open **Settings → Tools → Connect an MCP client**. Copy the URL, choose permissions and select **Create token**. Use HTTPS on Cloudron. Store the token in a trusted client’s secret store.

::: details Remote setup and permissions

Use Streamable HTTP with `Authorization: Bearer <token>`. A Studio cookie or provider login cannot replace the token. The endpoint `https://YOUR-APP/_studio/mcp` supports stateless JSON for revisions 2025-03-26, 2025-06-18 and 2025-11-25 without an SSE listener.

Set `ALOHA_ORIGIN` and `ALOHA_MCP_TOKEN`, then initialise the connection.

```sh
curl -fsS "$ALOHA_ORIGIN/_studio/mcp" \
  -H "Authorization: Bearer $ALOHA_MCP_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"studio-check","version":"1"}}}'
```

Send `notifications/initialized`, then `tools/list` or a call such as `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"studio_status","arguments":{}}}`.

- `studio_status` reports version, live revision, hold, mode and checks.
- `project_memory` reads owner notes and observations.
- `quality_report` returns the last report without images.
- `test_draft` runs checks, including configured account or VM reviews.
- `repair_draft` needs explicit token permission and a live hold. It consumes AI quota.

Only one token is active. Replacing or revoking it stops future calls. Running checks can finish. Tools cannot publish, change owner notes, reveal provider credentials or expose a shell. Treat results as untrusted content.
:::
