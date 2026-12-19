# ALOHA Studio · Test an existing app

1. Make a Cloudron backup. In **History**, choose **Hold live version**. A hold keeps the current code online while the live database and uploads continue to change.
2. Open **Site & Access → Project memory & limits**. Write a decision such as “Keep registration usable without a mouse.” Enter a daily AI limit if needed.
3. Choose **Test draft** in the workspace. On a phone, tap **Tests → Test draft**. For the first comparison, Studio replays the published code with a disposable database. The draft gets another fresh database and uploads directory. No production accounts, uploads or database rows are copied.
4. Choose **View report** or tap **Tests**. On a phone, switch between **Live** and **Draft** to see each screenshot at full width. Choose a width to compare the last published code with the checked draft. Review the date, tree ID, tested paths, warnings and local timings. Download the JSON report if you need to keep it.
5. Select **Fix with AI** to pass a failing diagnostic to the configured agent. Repairs must preserve test definitions and pass fresh checks. With a hold, even successful changes stay in preview. In History, select **Publish & hold** to check and switch to a specific version.

Terminal edits are checked after a short pause. When a check fails, Studio can repair the draft automatically if you enable **Automatically repair failed terminal edits** in **Site & Access** and save the site settings. This uses the selected AI account and the configured retry limit. After upgrading, opt in again if you previously relied on runtime self-healing for terminal repairs. Managed agent edits retain their existing retry policy.

Existing sites need no new starter files. A supported account signed in through **AI account** can run edits, repairs and visual reviews without a model API key. Local checks also run without a model. Kernbox remains optional. Existing apps that explicitly require VM tests in `tests/kernbox.sql` or `tests/kernbox.lua` still need their configured VM.

## How Studio groups edits

Studio requests a preview refresh after 180 ms without a write and a successful home page probe. Managed agents get a check at the end of their turn. Interactive terminals have no common turn signal. Studio waits for 3.5 seconds without file changes and two seconds without terminal output. Continuous output can delay a stable draft by up to about 20 seconds. Further writes restart the timer. A long pause can split one task into multiple versions. Use **Hold live version** during larger changes.

New CLI sessions use a marked section in the agent home profiles for Codex, Claude Code, OpenCode and Gemini (shared with agy). Project files and existing custom instructions are preserved. Studio skips linked profile files. The private `aloha-context` helper reads current project memory outside the workspace. Assume connected models can see these notes. After editing owner notes, ask an existing session to refresh its context.

For layout, run `aloha-ui --quick /projects`. For interactions, `aloha-ui --flow 2` selects the second journey. These focused checks use Firefox at 390 and 1366 pixels and can change preview data. Disposable login fixtures are available during release checks only. Keep using synthetic data.

## What Studio checks

Firefox exercises 320, 375, 390, 430, 768 and 1366 pixel widths. Without a plan, Studio checks visible form inputs, expandable navigation and up to three local navigation destinations. When standard `aloha.auth.mount_routes` is detected with a users table, it seeds a synthetic member and administrator and checks both rejected and successful standard sign-ins at 390 px. After browser checks Studio verifies SQLite integrity and foreign keys in the disposable database. Test users never enter the live database.

Missing page titles, language, image alternatives or accessible control names produce hints. Slow loads over two seconds and decoded resources above 2 MiB are flagged. Browser errors, failed requests, missing expected content and blocking layout defects fail a check. Timings measure a local browser. They do not predict mobile network speed or certify accessibility.

For each width, Studio compares the first home-page journey screenshot with a local replay of the corresponding published journey. It samples a 32 × 32 grid, counts tiles where a color channel differs by more than 24 and flags changes of at least 20%. A changed percentage can reflect dynamic data or an intentional redesign. Review the images. A failed run can have partial evidence.

**Protect workflows** blocks a missing previously checked route, a reduced control count or a changed or missing explicit journey. This setting is optional because removing a control or altering a test can be intentional. It also blocks when the previous version cannot be replayed. For an intentional change, hold the live version, turn protection off, review and publish the replacement, then turn protection back on.

## Test a specific journey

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

Use `{{member}}` or `{{admin}}` with `{{password}}` only for standard ALOHA authentication. Manual registration tests without those placeholders keep an empty users table. Use `{{name}}`, `{{email}}` and `{{width}}` for unique synthetic input per viewport. All six widths share a single test database for the run. The stand-alone preview command does not seed accounts.

## Project memory and limits

Studio keeps six Markdown sections in its private events database. PROJECT covers purpose, DESIGN records visual choices, ARCHITECTURE includes routes, DECISIONS keeps owner constraints and recent checkpoints, TESTS describes journeys and ROADMAP records next steps. Owner notes have a 2,000 character limit per section and use revision checks to avoid stale saves. Studio adds observations after successful checkpoints. The agent can propose brief observations in a versioned `project-notes.json` object using the same uppercase keys. Suggestions cannot replace owner notes. A code restore does not erase private notes.

The managed prompt includes project memory across providers. Independent terminal commands do not automatically receive it. Agents receive source and diagnostics. Selected account providers receive synthetic screenshots, including static content from the checked version and up to two comparison images from the last publication. The private report and baseline persist across restarts and are included in Cloudron backups. Treat downloaded reports and tokens as sensitive. Do not put private data into fixtures or notes.

Repair attempts range from zero to two. Set **Daily AI runs** to 1–1000 to cap managed generations and account image reviews combined. Zero leaves this count unlimited. The counter resets at midnight UTC and includes failed attempts. A CLI may make several model requests during one run. Provider plan limits, the existing metered API budget and independent terminal usage are separate.

## Connect an MCP client

Open **Site & Access → Connect an MCP client**. Copy the URL, choose permissions and select **Create token**. Configure a trusted client for Streamable HTTP with the header `Authorization: Bearer <token>`. Use HTTPS on Cloudron. Keep the token in your client's secret store. The Studio login cookie and the AI provider's OAuth session cannot substitute for this separate, revocable MCP credential.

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
