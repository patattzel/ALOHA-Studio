# <img src="logo.png" width="36" height="36" alt="" align="absmiddle"> ALOHA Studio

**Build, test and host web apps with AI on your own server.**

Describe what people should be able to do in your app. ALOHA Studio turns that request into a working draft you can try, edit and publish. Visitors keep using the published version while you work.

[Attach a sketch, PDF or text brief in Chat](https://patattzel.github.io/ALOHA-Studio/getting-started.html#attach-design-references) and follow the agent’s progress through draft checks and saving. For [small changes with agy](https://patattzel.github.io/ALOHA-Studio/getting-started.html#small-changes-with-agy), select an element or name one template or stylesheet.

ALOHA Studio is an independent, [MIT-licensed](LICENSE) project for Docker Compose, native Ubuntu and Cloudron 10+. It takes inspiration from André Staltz’s [ALOHA Stack](https://staltz.com/aloha-stack.html) — **A**gents, **L**apis (Lua), **O**penResty, **H**TMX and **A**lpine.js.

> **Experimental.** Try Studio with sample data first. Keep a current backup before making major changes to a live app.

[Documentation](https://patattzel.github.io/ALOHA-Studio/) | [Short video guides](https://patattzel.github.io/ALOHA-Studio/videos.html) | [Your first app](docs/getting-started.md) | [Migrate a site](docs/migrate.md)

## Install without Cloudron

Clone this repository and choose one path from its root. Both builds use the source on main. The Cloudron catalog tracks tagged releases separately.

| Host | Command |
| --- | --- |
| [Docker Compose](docs/docker.md) | `docker compose up -d --build --wait` |
| [Dedicated Ubuntu 24.04 VPS or bare metal](docs/vps.md) | `sudo bash deploy/systemd/install-linux.sh` |

Open `http://127.0.0.1:3000/_studio/` and use **admin**. Follow the installation guide to read the generated owner password. For a remote host use [an SSH tunnel or an HTTPS reverse proxy](docs/operations.md). Keep a backup of the complete data directory. Standalone uses one local owner and has no Cloudron SSO or managed mail.

## Install on Cloudron

Add this Community App catalog URL to Cloudron 10+ and install **ALOHA Studio**.

```text
https://raw.githubusercontent.com/patattzel/ALOHA-Studio/main/CloudronVersions.json
```

Each installation hosts **one web app**. You can back up, restore or clone it independently in Cloudron. For a two-domain installation, use a dedicated main location for Studio and choose a separate **Live site domain** for visitors. Open Studio from the Cloudron dashboard and sign in. A fresh public site shows an ALOHA coming soon page until you publish.

On a fresh installation, sign in first as the designated administrator. Studio requires Cloudron OIDC and an explicit administrator allow-list or a qualifying group. [Check the Cloudron access rules](docs/install.md#cloudron) before inviting editors. Treat anyone who can publish site code as trusted.

## Build your first app

1. Choose **Safe Preview** and [connect your AI account](#connect-an-ai-account-without-a-model-api-key). You can also use a provider API or Ollama.
2. Open **Chat** and type your first request. On a new site you can also choose **Browse templates**. Use **Import site** for a public URL or ZIP. For a close match, [import the project ZIP](docs/migrate.md#keep-the-original-design-and-media), review the media selection and choose **Match the original site closely**. Review external links, local fonts and any contact notification address. Reopen **Import site** in the same tab to follow a long build.

   > Build a volunteer sign-up page for our school fair. Show the shifts that still need help. Let volunteers reserve a place from their phone and prevent double bookings.

3. Try booking a shift in **Preview**. Pick an element to attach it to a follow-up message. Check the publishing setting below the message box before sending. Preview has its own database and uploads.
4. Choose **Test draft** beside **Publish** (on a phone, **Tests → Test draft**) to check the app. Use **Fix with AI** to ask the agent to fix problems. Keep personal information out of test pages because an external AI provider may receive code and screenshots.
5. In **Safe Preview**, choose **Publish** when you’re ready. **Instant Live** (Turbo) publishes automatically after checks pass. If a check fails, the previous version stays live.

### Check imported tables

As an administrator, open **Data & Mail → Tables** (or **Data → Tables** on standalone). **Preview SQLite** contains the draft’s records. **Live** shows the database used by the published app, either SQLite or PostgreSQL. Both views support search, exact column filters, row editing and CSV transfer. Live changes take effect immediately.

[Import synthetic records](docs/migrate.md#transfer-application-tables-into-a-private-preview) on an **Only me** site. In Safe Preview, **Publish** checks the live schema and blocks changes that could remove tables or columns. When creating a table for the first time, [choose eligible rows by primary key](docs/migrate.md#review-database-changes-before-publishing). The default selection is empty.

## Research and Insights

Use **Research** in Chat to compare sources, draft a blog post or check journal citations. Choose a one-off task or a weekly or monthly schedule. **Insights** compares page views across time periods. Enable site-wide counts with exclusions, or keep an explicit list. Optionally add a goal, ordered funnels and coarse source and device groups. Ask for a suggestion or a checked draft based on the selected period. [Read about sources, data sharing and privacy](docs/research.md).

## Design and editing

Start from the visitor’s task and your own material. Studio gives the agent project-specific guidance for the first design. Use **Edit text** in Preview for quick draft corrections without a model call. Open **SEO** to [review automatically filled metadata and sharing images](docs/design-system.md#check-search-and-sharing).

## Automatic checks in the workspace

Studio tests managed AI edits before saving. After a pause in terminal edits it checks the latest draft, even when the preview fails to load. Switch between **Chat**, **Preview** and **Tests** at the bottom of the phone screen. A failed check leaves the public app running. On desktop the report opens beside Chat. If a request loses its connection, use **Check status** to look up the original job.

Choose **Fix with AI** on a failing draft to request a repair and a fresh check. Under **Site & Access**, you can opt in to automatic repairs of terminal edits with a connected AI account. AI review of saved code and automatic repair of runtime errors are separate choices. New sites leave both off. Check these settings when upgrading, as runtime repairs can change the live site. Automatic checks continue when automatic terminal repairs are off. Provider usage limits and screenshot sharing still apply.

**Preview unavailable** means the editor could not reach its own worker. Choose **Reload preview** to retry. Draft checks use a separate worker and can still pass. See [how to diagnose a preview outage](docs/architecture.md#when-the-preview-is-unavailable).

## Faster edits in the terminal

Administrators can expand **Terminal** from Chat. On first use, choose **Isolate** to review changes in a temporary copy or **Offline shell** to experiment without network access. **Connected shell** gives direct access to the working draft and shared AI accounts. Chat also works directly on the draft. Use a connected agent only with trusted code and instructions. Closing the panel keeps the session running. On a phone, tap **Chat** to return to your messages. Automated requests use one-shot editing modes. A manually launched CLI may still prompt for permissions.

Try [Atlas Festival Operations](docs/atlas.md) on a fresh private site. Assign a team, check the journal and change the style of an urgent request.

In an [isolated session](docs/isolated-agents.md), run `agy-auto`, `codex-auto`, `claude-auto`, `gemini-auto` or `opencode-auto` for the chosen CLI and describe the task. Add `--explain` before the task to check scope without calling a model. The agent can use a focused excerpt or request a full workspace run. For large stylesheets, name one class or ID. Shared rules can supply context, and the terminal explains any switch to the full workspace. Review proposed changes before applying them to the draft.

The agy, Claude and Gemini quick launchers use your CLI permission settings. Review the requested access before approving changes. Start a fresh agy, Gemini, Claude Code, Codex or OpenCode session after updating. Studio installs the guide in the CLI profiles and keeps your app’s own rules in place. Run `aloha-context` to see owner notes, project observations, relevant files and tools. The CLI can send these notes to its provider, so leave private data and credentials out.

For layout work, try `aloha-ui --quick /` or replace `/` with another local page. Use `aloha-ui --flow 1` to exercise the first journey in `ui-checks.json`. Both run on the preview at 390 and 1366 pixels. The complete release checks still run before publication.

## Quality reports, project memory and MCP

Choose **View report** in the workspace or tap **Tests** on your phone. The report compares the candidate with a replay of the live code using disposable data. **Site & Access → Project memory & limits** stores owner instructions separately from automatic observations. Studio includes this context in managed AI runs across model changes. Choose **Connect an MCP client** for optional token-based access.

Local agents can share a notebook across CLI sessions, explain changes in History and acknowledge individual errors with a verification note. Use `aloha-agent status` for recent checks, `aloha-agent memory` for the handoff and `aloha-agent data` for a review of live SQLite tables. Review any proposed removal in **Data & Mail → Tables**. The [local CLI and optional stdio MCP server](docs/quality.md#local-tools-for-studio-agents) work inside Studio without a separate token.

Read the [setup and privacy guide](docs/quality.md) and the [v0.7 stability audit](docs/stability-audit-0.7.md) before enabling automated repairs.

## Check an existing site before publication

Choose **History → Hold live version** before a larger change, especially if you use Instant Live. Visitors keep using the held version while you work in the preview. Choose **Test draft** in the workspace and **Fix with AI** if a check fails.

**Publish & hold** checks a saved version and switches the live code without replacing your draft. The live database and uploads stay active, so check that older code still works with the current data. **Release hold** resumes normal publishing for future changes. [How holds and restores work](docs/aloha-review.md#hold-a-live-version)

- [Local Firefox checks](docs/aloha-review.md#ui-tests-available-to-agents) run at six screen widths with fresh SQLite data and an empty uploads directory for each release check. Add `ui-checks.json` to test specific tasks such as submitting a form or signing in. With an AI account selected, Studio sends screenshots of test pages to the provider for visual review.
- [Isolate](docs/isolated-agents.md) runs your choice of Antigravity, Claude Code, Codex, Gemini CLI or OpenCode in a temporary Debian guest. Sign in separately and review changes before applying them to the draft. For small Antigravity edits, [send a line range with agy-quick](docs/isolated-agents.md#quick-edits-by-line-range).
- [Offline shell](docs/offline.md) opens a throwaway Linux copy of the draft. Try `aloha-agent sandbox "luajit -v"` from a connected terminal. Signed-in agent CLIs stay connected. Only the requested experiment runs offline.
- Lua and SQL fixture tests run locally in a disposable Unkernel guest. A separate token is needed only for [remote Kernbox checks](docs/aloha-review.md#automated-kernbox-release-checks).

## Connect an AI account without a model API key

1. Open **Site & Access → AI account**. Choose **ChatGPT via Codex**, **Claude via Claude Code** or **Google via Antigravity**. New sites can also sign in during setup.
2. Select **Install & sign in** or **Sign in**. Follow the provider link. For ChatGPT, enter the device code on the OpenAI page. Your account or workspace must allow device sign-in and Codex access.
3. When the CLI confirms login, choose **Done → Use account**. The setup wizard saves the selection when you launch the site.
4. If checks fail, choose **Fix with AI**. Edits, enabled reviews and repairs use the CLI session and its default model. The standalone terminal remains independent.

The provider's plan, usage limits and any enabled overage charges apply. ALOHA’s API budget only covers metered proxy requests. **Sign out** pauses account runs for the whole site until someone signs in again. Switching back to **Use configured adapter** explicitly restores the previous adapter and its billing settings.

The CLI stores its session in the site's agent home, outside the app repository. Anyone with Studio terminal access can use that session. Only connect accounts on trusted installations and protect Cloudron backups. The AI profile export does not include CLI session files.

For direct API access to a custom OpenAI-compatible host, configure its own `CUSTOM_API_KEY`. Studio reserves `OPENAI_API_KEY` for OpenAI. Check the provider and key before resuming automated tasks after an upgrade.

## Manage CLI versions

Open **Site & Access → CLI Manager**. Expand Antigravity (agy), Claude Code, Codex, Gemini or OpenCode. **Check** reads the latest stable version from the vendor. **Update** tests and switches to a newer version. Studio checks installed tools daily. Installation of updates is opt-in per tool. Keep the Studio process running for scheduled checks. An open, idle bash prompt is fine. Finish active commands and sign-in sessions before a manual update. Deferred automatic updates retry on a later scheduler tick.

**Pin version** pauses Studio updates. **Roll back** returns to the previous available executable and pins it. For npm tools, **Use & pin** accepts an exact stable version such as `1.2.3`. For agy, pick a previously saved version. Unpin before switching again. Studio retains up to three builds per tool and 25 history events. Older system executables remain available only while present in the image. A tool previously installed by hand in the agent home may need a first **Install** through Studio.

Studio stages each package separately. It checks the vendor SHA-512 digest for agy and uses npm registry integrity checks with lifecycle scripts disabled for npm packages. The agent runs version and help checks before activation. A failed startup check keeps or restores the previous executable. These checks cannot guarantee provider sign-in, model support or compatibility with every workflow. Account files remain in the agent home. No production app release or restart is needed to change a managed CLI. Use a fresh terminal command after switching versions.

## Scroll and copy terminal output on a phone

Swipe vertically inside the workspace or login terminal. Full-screen tools handle wheel events themselves. Tap **Copy** to freeze the currently buffered text. Long-press to select a passage, then tap **Copy selection**, or use **Copy all**. **Done** returns to the running session. The reader contains only text held in the current terminal buffer. Sign-in links and codes can be sensitive. If the browser denies clipboard access, use the system Copy command on the selected text.

## How it works

- Studio keeps Git checkpoints and database snapshots using SQLite or PostgreSQL. You can restore code alone or include the saved data.
- On Cloudron, the live app, AI tools and release checks run under separate Linux accounts. Studio starts and checks the candidate version before routing visitors to it.
- Apps use Lapis on OpenResty with HTMX and Alpine.js. You can edit the app without a frontend build step. Built-in Lua modules support user accounts, email, storage and scheduled tasks.

## Documentation

- [Release checks, UI tests and Kernbox setup](docs/aloha-review.md)
- [Architecture](docs/architecture.md) and [security policy](SECURITY.md)
- [Diagnostic data and retention](docs/operations.md#diagnostic-data)
- [Design, editing and sharing](docs/design-system.md)
- [UX study](docs/ux-study.md) and [interactive prototype source](docs/ux-prototype.html)
- [Roadmap](ROADMAP.md) and [credits](CREDITS.md)

## Local Development & Verification

Prerequisites: Node.js 22.12+ (24 LTS in Docker/CI), OpenResty + LuaJIT + LuaRocks (`lapis`, `lsqlite3`, `etlua`, `pgmoon`), `sqlite3`, `zstd`, `git`. PostgreSQL rehearsals also require compatible PostgreSQL server and client tools (`initdb`, `pg_ctl`, `pg_dump`, `pg_restore`) and a non-root Studio process.

```bash
npm ci
node scripts/prepare-guest.mjs
bash scripts/build-kernbox-runtime.sh
node node_modules/playwright-core/cli.js install --with-deps firefox
npm run typecheck
npm run build
npm test
npm run cloudron:verify
```

For the additional iPhone-profile test, install Playwright WebKit and run `ALOHA_TEST_WEBKIT=1 node --import tsx --test test/terminal-touch.test.ts` after building.

Use local sign-in only in a private development environment. This development command runs the two listeners separately on loopback. Cloudron routes each listener to its own HTTPS hostname. Standalone deployments use a single configured public URL.

```bash
ALOHA_DEV_AUTH=1 ALOHA_DATA_DIR=./data ALOHA_RUN_DIR=/tmp/aloha-run npm run start
# Studio UI:  http://127.0.0.1:3000/_studio/
# Live Site:  http://127.0.0.1:3001
```
