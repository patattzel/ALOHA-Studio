# Changelog

## [0.21.11] - 2026-12-31

### Security

- Update ws to 8.23.4 to prevent denial of service from excessive decompression and processing many small buffered chunks (GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525).

## [0.21.10] - 2026-12-31

- Run PostgreSQL browser journeys with fresh starter records on repeat publications. The upgrade check still uses a separate copy of the live schema and migration history, without visitor data.
- Check that the upgraded database supports the fields used by a fresh install. Verify that later releases preserve imported rows and subsequent edits.
- Give connected agents a working example of the ordered migrations API.

## [0.21.9] - 2026-12-31

- Publish selected Preview rows into new SQLite and PostgreSQL tables even when the app creates starter content. Studio verifies the initial rows again under a write lock before copying. Existing Live tables stay out of the import.
- Show starter counts and explain which records will change in the publish dialog. Leave all rows unchecked to skip copying.
- Guide the agent to keep sample data in tests and create requested starter content once in a migration.

## [0.21.8] - 2026-12-31

- Keep form submissions and browser requests in the correct preview session on local HTTP and standalone HTTPS. Draft and visitor cookies stay separate.
- Test form saves, reloads, preview personas and rejected requests in Chrome, Firefox and WebKit.
- Follow the path from a draft edit to a live release with interactive diagrams and shorter English guides. The updated Riverfest video shows saving and reloading directly in Preview.

## [0.21.7] - 2026-12-30

- Let supported video players use their own origin after confirmation in Studio. The draft keeps its isolated sandbox.
- Share player validation between imports and preview. Show the provider before connecting, omit the referrer and offer the matching public video page.
- Explain blocked embeds in Preview. Admins can approve and revoke exact external HTTPS addresses under Settings → Site → Preview embeds.
- Derive spam checks from the imported form fields and guide migrations to use supported app settings.
- Wait for the terminal to finish loading and processing the sign-in link before copying its text.

## [0.21.6] - 2026-12-30

- In migrations with a mobile menu, test the opened links on a touch screen even when the project supplies its own browser journeys. Check that closing the menu hides the links again.
- Guide the agent to use a single source of visibility for a collapsible panel and preserve line breaks in long headings without clipping text.

## [0.21.5] - 2026-12-30

- Check newly authored offline Lua tests with the same syntax and safety policy as the release before locking them for repairs. Keep existing tests and the final release gate intact.
- Separate form logic into testable functions that run in LuaJIT without modifying the module loader. Keep browser validation and server errors aligned.

## [0.21.4] - 2026-12-30

- Support Antigravity edits that contain multiple replacements in one file. Match every change in both argument copies and the ordered diffs before granting a single use.
- Split migration of forms into server handling, browser interaction, Lua tests, SQL tests and browser journeys. Ask for missing tests before locking the draft for repair.
- Prevent an absent test plan from being treated as a successful check of a timed contact form in a fresh multi-page import.

## [0.21.3] - 2026-12-30

- Give Antigravity a focused repair brief with the failed route, browser step, previous edits and obstructing controls. Keep earlier layout findings when a later click fails.
- Require unique navigation targets, usable touch areas and checks for delayed forms. Allow a new import to narrow an ambiguous local link selector with an ID while preserving the destination and assertions. Existing tests stay locked.
- Let owners configure up to five automatic repairs. The default remains two.

## [0.21.2] - 2026-12-30

- Fix Chrome form submissions in the isolated preview when Studio and Live share a parent domain. Keep cookies separate by Studio session across navigation, JavaScript, HTMX and WebSocket requests.
- Preserve partitioned cookies for cross-site previews, explicit credential opt-outs and the existing CSRF checks.
- End existing invited connections on revocation or expiry and check the invitation before serving a draft.
- Guide migration repairs to address small tap targets and obscured form controls at mobile widths.

## [0.21.1] - 2026-12-30

- Keep draft sign-in and form protection working for JavaScript and HTMX requests in the isolated Cloudron preview. Explicit cookie opt-outs remain in effect.
- Give larger browser test suites more time on each database, up to five minutes per run.
- Refresh the result while checks are running, including after a temporary connection failure. Repair requests are never repeated automatically.
- Move Data & Mail into a dedicated view, consolidate shared layout styles and separate Studio routes for accounts, secrets, email, operations, workspace files and Git.

## [0.21.0] - 2026-12-30

- Restrict database and mail administration to Studio administrators. Keep editor changes in Preview, isolate standalone login from incoming proxy headers, and harden the runtime and project file boundaries.
- Import larger sites in stages with Antigravity. Check expected pages independently of generated journeys, identify incomplete writes, and group layout failures across screen sizes for repair.
- Keep app routes and form submissions in the Cloudron draft. Show a coming soon page across an unpublished public site and keep private rehearsals private.
- Review data changes before publication, browse Preview and Live accounts separately, and see captured Preview messages in the mail log. Full code-and-data restores require Instant Live.
- Improve Studio navigation, keyboard controls, settings, migration progress and confirmation dialogs. Cloudron now reserves a 1.5 GiB memory limit for browser and database checks.

## [0.20.0] - 2026-12-30

- **Cloudron now requires two hostnames.** Use a fresh main location for Studio and Cloudron sign-in. Set the public address under **Live site domain**. Plan both locations before upgrading. Studio refuses to start with a missing or shared hostname.
- Separate Studio, visitor and draft sessions. Private visitor sign-in uses a one-time handoff. Studio sign-out revokes the user's active sessions, including draft access. Sign in again after a restart.
- Show a self-contained ALOHA coming soon page on fresh public installations until setup or publication. Draft editing stays available.
- Align Data & Mail, History and Site & Access on wide and narrow screens. See both addresses in settings and browse tables in a sidebar on desktop.
- Keep standalone installation on one configured origin. Retry temporary guest image download failures and verify the pinned images.

## [0.19.1] - 2026-12-30

- Save edits to agent-created read-only project files through an atomic replacement and restore the original bytes when a check fails.
- Separate HTTPS frame cookies from direct preview sessions so Chrome sends the matching CSRF cookie when a form is submitted. Match preview personas with the Lua session cookie.
- Tell the migration agent how to split long browser journeys and size full-screen access forms.
- Let Antigravity apply a matching file diff when the original text contains CSS comments, escapes or URLs. Studio continues to check the project path and blocks inconsistent edit requests.
- Keep following a long publication through proxy timeouts. Studio submits the selected rows once and checks progress until the server returns the result.

## [0.19.0] - 2026-12-30

- Fix permission denied when launching agy and other managed tools on fresh installations. Existing tool directories are repaired during startup.
- Data & Mail shows the actual live database, including PostgreSQL, alongside the SQLite draft. Search, filter, edit and transfer CSV files in either view.
- Rehearse publication on a private copy of the SQLite database or a temporary PostgreSQL server. Review schema changes, block detected data loss and select individual preview rows for new tables. No rows are selected automatically.
- Give managed agents the live schema without records. Support PostgreSQL table initialization in Lapis and run browser journeys on both engines.
- Restrict administrator handoffs, strengthen identity checks, bound logs and reduce writes for anonymous Insights. Existing visitor SSO handoffs may require signing in again. Local Studio terminals can connect on WebKit without an external network.

## [0.18.3] - 2026-12-30

- Keep local form redirects inside the private preview behind HTTPS proxies. External destinations and Studio routes receive no draft grant.
- Reuse source comparisons when retesting and repairing the same retained import. Distinguish page overflow from a broken mobile table.
- Skip empty connected ACP saves, keep following active checks after a proxy timeout and clarify how imported forms should handle missing SQLite values.

## [0.18.2] - 2026-12-30

- Use native file tools for connected Antigravity edits. Declining one terminal command can leave the session open for project file changes.
- Stop a clean migration when the agent has only left the uploaded assets. Avoid misleading progress, unnecessary repair attempts and empty versions.
- Keep the selected article route when the previous preview finishes loading late.
- Allow a short SQLite writer to finish before reading preview tables after a mail event.

## [0.18.1] - 2026-12-29

- Browse preview tables separately from live records under Data & Mail. Check synthetic imports immediately after transfer. Improve checks for protected pages and accept valid binary media with embedded signature bytes.
- Restrict editor access, separate draft scripts from Studio and tighten guest, mail and provider boundaries. Existing owners retain access. For new Cloudron installations configure an allowed owner or use an administrator group.
- Protect draft workflows, improve restore and database handling, cap proxy traffic and release inactive runtime slots. Automatic healing starts off for new sites.
- Load terminals on demand, improve keyboard navigation, preserve unsaved edits and recover from blocked browser storage.
- Verify Linux tests and a read-only container before publishing a release. See the [operations guide](https://patattzel.github.io/ALOHA-Studio/operations.html).

## [0.18.0] - 2026-12-29

- Explore self-hosted Insights with whole-site coverage, exclusions, goals, ordered funnels, comparison dates, optional device and source groups and configurable retention. Counting starts off. Existing selections stay in place. Try sample data without enabling collection.
- Give the agent current configuration facts for privacy notices. Send aggregate statistics for experiments or a draft improvement only on request.
- Review schema-only manifests and rehearse typed test rows separately in a private SQLite preview. Reimports skip identical rows and roll back on conflicts.
- Follow a running chat or migration in a read-only live terminal. See activity categories, recognised project files, checks and repairs.
- Preserve mobile table scrolling, footer spacing, inherited headings, spam trap labels, in-place video consent and structured data shapes. Rebuild supported local CSS and handle ZIPs up to 32 MiB. Review protected pages with synthetic data only.

## [0.17.7] - 2026-12-29

- Forward the server-generated migration plan to the Firefox checker through the isolated launcher.
- Require confirmation of the compared route count and put it first in the report. An earlier green report could miss empty JSON-LD elements. Check older imports before publishing.
- Guide agents to emit valid structured data in Lapis templates. Show more specific repair reasons for structured data and visual layout failures.

## [0.17.6] - 2026-12-29

- Scope SQL fixtures to the row under test after browser form submissions.
- Keep a matching failed migration available as an unpublished Safe Preview draft after repairable release checks.
- Inventory JSON-LD across shared Astro layouts, page graphs and breadcrumb components. Compare supported routes in Firefox.
- Preserve responsive navigation, breadcrumb separators, table structure and offscreen spam controls in faithful imports.
- Show automatic repair attempts, reasons and the current validation phase in migration progress.

## [0.17.5] - 2026-12-29

- Let the agent name a new Studio project from the imported brand after draft checks pass. Keep custom project names and offer an opt-out.
- Generate a local stylesheet for supported Tailwind ZIP projects without running uploaded configuration or scripts.
- Preserve repeated responsive layout classes and table and form styles in the migration brief.

## [0.17.4] - 2026-12-29

- Check visible text and elements even when responsive navigation hides an earlier copy.
- Follow the first visible copy of a repeated plain local link in browser journeys. Keep ambiguous button clicks and other action selectors strict.
- Cover responsive navigation, hidden-only assertions and ambiguous actions in Firefox regression tests.

## [0.17.3] - 2026-12-29

- Recognise direct references to literal Astro links and supported video players during import.
- Review watch links and click-to-load players separately. Preserve SRF video identifiers without importing arbitrary query strings.
- Wait for the interactive shell to exit before removing its test directory.

## [0.17.2] - 2026-12-29

- Match the original site by default on ZIP import. Pass responsive styles, spacing, borders and shadows to the agent and check for added boxes and accent bars on the first draft.
- Let Antigravity continue writing a research report or article while it makes progress. The writing step now stops after ten minutes without activity and explains when no draft was saved.
- Keep the preview address in sync when opening a journal article or receiving a new article draft.
- Stabilise the Firefox chat recovery test by waiting for the simulated lost response before reloading.

## [0.17.1] - 2026-12-29

- Accept an unambiguous JSON code block from the research writer and explain invalid responses without suggesting an account problem.
- Improve PDF source labels using the first page. Keep editorial notes separate from the public article in the writer instructions.
- Carry local social image references and page metadata into faithful migration briefs. Review the resulting titles, canonical URLs and sharing cards in Preview.

## [0.17.0] - 2026-12-29

- Research public web pages and text PDFs in Chat. Read the source list, create a checked blog draft with a local cover and review changes to cited pages. Schedule weekly or monthly work.
- Count views of selected public paths with optional first-party Insights. Ask for suggestions or prepare one change as a draft. Counting is off by default.
- Give new sites a project-specific design direction. Review search and sharing metadata, edit static text in Preview and read Markdown in Chat. Preserve the visual identity of faithful imports.

## [0.16.4] - 2026-12-29

- Review external HTTPS links alongside ZIP media. Preserve resource labels and destinations, and optionally use a local copy of Inter Latin when a project names the font without supplying it.
- Preserve empty select prompts and test real choices with the new select step. Configure an optional contact notice after local storage. Preview captures notices without sending visitor details.
- Stage approved files before the agent edits the draft. Follow long migrations with live phases and elapsed time, including after reconnecting or reopening Import site in the same tab.

## [0.16.3] - 2026-12-29

- Import original images, fonts, audio and video from a project ZIP. Review the selection and local file paths before building. Studio verifies the selected assets and saves them with the generated views in one draft checkpoint.
- Choose **Match the original site closely** to preserve the layout, wording, navigation and branding without an interview. The guided interview remains available for redesigns.
- Extract more page and design details from Astro templates, Tailwind themes, CSS backgrounds and responsive images. Review the draft for missing assets, dynamic content and integrations before publishing.

## [0.16.2] - 2026-12-28

- Give agy a focused chat request for small edits to one identifiable template or stylesheet. Studio sends numbered lines and the attached references, applies a bounded proposal and runs the usual checks.
- Let agy ask for a full workspace session when it needs more context. Stop on invalid proposals or concurrent edits. Keep the existing publishing settings.
- Open **Show steps** to see the focused response time and the time spent checking and saving.

## [0.16.1] - 2026-12-28

- Attach design references in Chat. Pick files, drop them into the composer or paste a screenshot. Review and remove files before sending.
- Preserve the conversation context when a reload interrupts the first acknowledgement.
- See elapsed time, agent activity, reported plan steps, typical past duration and pending checks in Chat. Preview distinguishes an active edit from a saved version.
- Keep active agy and ACP chat sessions running past two minutes. After ten minutes of silence, valid changes from a clean workspace can be saved as an unfinished draft, including in Instant Live.

## [0.16.0] - 2026-12-28

- Start in Chat. Describe a change, attach an element from the preview and refine the result in follow-up messages. Open Terminal when you need a command line.
- See the publishing setting before sending a request. Changing who can visit the site preserves the publishing setting.
- Verify the actual draft when a late filesystem notification arrives during checks. Creating a starter or migrating a site can proceed when the checked files are unchanged.
- Track long chat requests and migration builds by ID. Check progress after a connection problem without resubmitting the task.
- Run automated edits without repeated interactive prompts, including full workspace runs in isolated guests. Interactive terminals, account sign-in and review controls remain available.

## [0.15.0] - 2026-12-28

- Rebuild an existing website from a public URL or a ZIP export. Inspect the extracted text, navigation and styles before giving a migration brief to an agent. Studio leaves source scripts and installers inactive.
- Choose a local interview or opt in to **Grill me with AI** for follow-up questions. Copy the brief to another agent or build a draft with publishing set to review mode.
- Follow the [migration guide](https://patattzel.github.io/ALOHA-Studio/migrate.html) and [Riverfest video](https://patattzel.github.io/ALOHA-Studio/videos.html) with a downloadable sample ZIP and five real agy prompts.
- Adopt the orange geometric A across Studio, its favicon, the Cloudron catalog and the documentation.

## [0.14.3] - 2026-12-28

- After you approve a guest edit, Studio refreshes the preview and schedules a checked version in History even when the filesystem sends no change events. Existing review and publishing controls still apply.
- Wait for the first visibility assertion in a UI journey before measuring controls and layout. This prevents false warnings while an app such as Atlas loads data.
- Add regression checks for automatic guest checkpoints with the file watcher disabled, preservation of the live version and all 18 Atlas controls.

## [0.14.2] - 2026-12-28

- Extend automatic focus and explicit line ranges to Codex, Claude Code, Gemini CLI and OpenCode in isolated sessions. Use `--explain` to preview the scope without a model call.
- Add Atlas Festival Operations, a German-language starter with a simulated festival map, crew assignments, a programme and an exportable journal. Choose Only me for a private demo.
- Test CLI dispatch, bounded replies and escalation in the guest, plus dispatch conflicts, CSRF protection, persistence and mobile navigation in Firefox.

## [0.14.1] - 2026-12-28

- Keep focused Antigravity edits small in long stylesheets. A distant shared selector can supply context without pulling the intervening rules into the edit.
- Show why `agy-auto` switches to the full workspace. Distinguish ambiguous input and size limits from an explicit request by the model.
- Test focused selection, similarly named classes, shared rules, ambiguous regions and the combined source budget in a Debian guest.

## [0.14.0] - 2026-12-28

- Run `agy-auto` in an isolated Antigravity guest. Describe the task and let the agent decide whether a focused excerpt is enough. Review the changes before applying them to your draft.
- Install Studio with Docker Compose or directly on a dedicated Ubuntu 24.04 server. Standalone builds use one local owner, separate Linux service accounts and persistent storage. Cloudron keeps its existing sign-in and update path.
- Open the [installation guides and videos](https://patattzel.github.io/ALOHA-Studio/) for setup, the first project and isolated sessions.
- Show the guest terminal welcome message once, handle visually hidden labels in mobile checks and preserve SQLite write access after standalone restarts.

## [0.13.2] - 2026-12-28

- Run `agy-quick` in an isolated Antigravity session for a focused edit. Select a file and line range, then inspect the result in Review changes.
- Reduce Antigravity guest RAM from 256 to 224 MiB with compressed in-memory swap for bursts. Optionally close any isolated CLI on successful import to free memory for browser checks.
- Batch guest file reads and remove Base64 overhead from reviews. Validate byte lengths, source limits and malformed responses in regression tests.

## [0.13.1] - 2026-12-28

- Use only a complete sign-in link for the active CLI in an isolated terminal. Earlier API diagnostics no longer take precedence over the provider login page.
- Remove the sign-in banner when the isolated shell prompt returns. Cover the full sequence in browser and regression tests.

## [0.13.0] - 2026-12-28

- Choose Antigravity, Claude Code, Codex, Gemini CLI or OpenCode in **Isolate** for a disposable Debian session. Each CLI uses a fresh login, its own network allowlist and a copy of the draft.
- Review additions and edits before applying them. Studio checks the approved contents, rejects conflicting changes and requires Safe publishing or a held live version.
- Download and verify only the selected ARM64 CLI, keep a single interactive guest and discard the session after 15 minutes without input. Connected shells and offline experiments remain available.

## [0.12.0] - 2026-12-27

- Open a temporary Alpine shell from Studio or use `aloha-agent sandbox` for offline LuaJIT and SQLite experiments. Each guest gets a source copy, no account home, no network and no live database.
- Let direct API agents ask for one bounded offline inspection before proposing structured edits. Reject conflicting and protected file changes before writing. Signed-in CLI sessions still use the connected shell.
- Run optional Lua and SQL release tests against disposable data in a local Unkernel guest when remote Kernbox is not configured. Keep configured remote checks mandatory.
- Start guests on demand, reclaim idle sessions and serialize Cloudron Firefox runs to reduce peak memory.

## [0.11.2] - 2026-12-27

- Preserve existing preview data while restoring write access for Studio and the preview worker when older SQLite WAL or SHM files have incompatible permissions.
- Exercise an upgrade with existing data, mixed file ownership and writes by both processes in the read-only Cloudron container.

## [0.11.1] - 2026-12-27

- Check OpenResty readiness over HTTP and recover a missing or stale preview socket after restarts. Concurrent preview requests share one recovery attempt and a preview failure leaves the live worker in service.
- Refresh the selected preview route after edits even when the homepage is broken. Separate draft check results from preview availability and show how to retry in Studio and `aloha-ui`.
- Respect interactive permission prompts in the Antigravity, Claude and Gemini quick launchers. Confirm destructive restores with the exact snapshot scope, prevent duplicate submissions and support Escape in workspace drawers.

## [0.11.0] - 2026-12-22

- Scheduled jobs registered via `aloha.cron` now run automatically on schedule against the live worker with persistent run history, manual execution, and removal in Data & Mail → Ops.
- Receive rate-limited owner email alerts via Cloudron Mail on auto-rollbacks, daily AI budget limits, cron failures, and inbound mail webhook failures.
- Store host-scoped external API keys (`{{SECRET:NAME}}`) in Site & Access; keys are injected only by the control plane for matching allowed hosts and never exposed to app code. The Lua SDK (`v0.2.0`) also adds `aloha.http.has_secret`, `aloha.db.migrate`, `aloha.csv`, and `aloha.ical`.
- Time Machine snapshots now include `uploads/` alongside SQLite or PostgreSQL (`pg_dump`/`pg_restore`), release checks test migrations against an isolated live-DB copy, and Data & Mail → Ops adds 1-click Live→Preview DB sync.
- Live apps now support unbuffered Server-Sent Events (`text/event-stream`) and WebSocket upgrades through the ALOHA router.
- Collaborate safely with graded Studio roles (`admin`, `editor`, `viewer`), revocable time- and use-limited invite links for Studio and Live sites (`Invite only` access mode), a mobile/desktop pending-approval banner, durable restart-safe agent jobs, a Preview persona switcher (`Guest`/`Member`/`Admin`), and optional HTTPS Git remote sync.

## [0.10.1] - 2026-12-20

- Studio refreshes the review result after a connection interruption or a return from the background on a phone. See the current step and elapsed time in the guard log.
- Antigravity reviews now finish promptly when the CLI reports a completed turn but stays open. Studio treats interrupted or incomplete responses as failures and answers permission requests with string IDs.
- Automatic code reviews focus on the saved changes. Expand long lists of recommendations from successful release checks to see the details.

## [0.10.0] - 2026-12-20

- Start a fresh CLI session to use the shared agent notebook. Inspect or remove notes in Project memory & limits. Your instructions stay separate and take priority.
- See what changed and why in History. Earlier terminal saves show file changes even when the original reason is unavailable.
- Local agents can inspect errors, acknowledge individual occurrences with verification notes and test drafts with disposable data. Use `aloha-agent` in Studio or configure the optional local MCP server. No extra API key is required.
- Review possible unused SQLite tables and broken references in Data & Mail. Removing a table requires an authorized Studio user to confirm its name. Studio rechecks the data and takes a database snapshot first.

## [0.9.0] - 2026-12-19

- See preview changes sooner. Studio groups terminal writes and waits for a pause before checking a version. Publication still requires the full checks.
- Start a new agy, Gemini, Claude Code, Codex or OpenCode session to pick up the native ALOHA guide. Existing projects keep their instructions. Agents can read project notes with `aloha-context` and run a focused phone and desktop check with `aloha-ui --quick /` or `aloha-ui --flow 1`.
- Release checks verify disposable SQLite integrity and foreign keys. Automatic standard login checks also verify rejection of an invalid synthetic password.
- Site health shows the review outcome and version. Read the answer in the Self-Healing Log. CLI command lists and other protocol messages stay out of replies.

## [0.8.0] - 2026-12-19

- Test a draft next to Publish and open the report beside your terminal. On phones, switch between Terminal, Preview and Tests at the bottom of the workspace.
- Studio checks AI and terminal edits automatically, including changes that arrive during another check. A broken preview can still produce a diagnostic. Failed checks leave your public site online.
- Choose Fix with AI for a failing draft. Studio checks the repair again and respects Safe Preview and live holds. Automatic terminal repairs now require an explicit opt-in in Site & Access, independent of runtime self-healing. Re-enable them there if needed.
- Compare Live and Draft screenshots on your phone. Connected AI providers may receive test screenshots and consume account quota. Local browser tests need neither Kernbox nor a model API key.

## [0.7.0] - 2026-12-19

- Compare a draft with the published app in Site & Access → Quality report. Local Firefox checks record six widths, synthetic form and login checks, visual changes, accessibility hints and load timings. Existing apps work without Kernbox.
- Keep owner notes and automatically observed project context across edits and model changes in Project memory & limits. Set daily AI runs, retry limits and optional protection for existing workflows.
- Connect MCP clients with a revocable Studio token. Repairs require explicit opt-in and a held live version. Connected AI accounts can still run without a model API key.
- Isolate preview health from Cloudron restart decisions, keep local redirects in the test sandbox and replace verified SQLite snapshots atomically during a full restore.
- The first comparison replays the last publication with synthetic data. Reports and images persist in private Studio storage. When an AI account is selected, its provider also receives comparison images. Review static content and back up before updating.

## [0.6.1] - 2026-12-19

- ALOHA Studio now publishes its Cloudron catalog from https://raw.githubusercontent.com/patattzel/ALOHA-Studio/main/CloudronVersions.json. The app ID is unchanged so existing installations can update in place.
- The Cloudron listing and setup guide now explain AI account sign-in, draft testing and how to keep a version live while editing. Documentation, source and logo links use the renamed repository.

## [0.6.0] - 2026-12-17

- Swipe vertically in the workspace and sign-in terminals on touch screens. Tap Copy to read a snapshot, select individual passages or copy all buffered text.
- Open Site & Access → CLI Manager to check and update Antigravity (agy), Claude Code, Codex, Gemini and OpenCode. Choose an exact npm version or a saved build, pin it, review update history or roll back.
- Studio checks installed tools daily. Automatic installation is opt-in for each CLI. Updates wait for active commands to finish and check startup before and after switching. Existing account files remain in the agent home.

## [0.5.0] - 2026-12-17

- Every candidate, including existing sites without a UI plan or Kernbox, runs local Firefox checks at six widths with disposable SQLite data. Checks cover clipping, overlap, touch targets, navigation and forms.
- A configured AI account receives synthetic screenshots for visual review. A failed review blocks release. AI edits can repair a draft twice and retest. Account limits apply.
- History can hold the current live version or publish and hold a tested checkpoint. Changing the live version leaves your draft and database snapshots alone. Releasing the hold resumes the configured behavior for future edits.
- Existing UI plans now run at six widths. Use {{width}} in unique fields and update any SQL assertions that assumed two executions.

## [0.4.2] - 2026-12-17

- On phones, switch between the full-width terminal and preview. Use the bottom navigation for Workspace, Data & Mail, History and Settings. The top-right menu opens the live site, theme switch, code editor and sign-out action.
- Larger touch controls, a mobile file picker, a screen-aware status panel and keyboard-aware sizing keep Studio usable on narrow displays.
- Shared starter layouts adapt to small screens. Existing app designs are preserved.

## [0.4.1] - 2026-12-17

- Safe Mode now accepts SQL split across fixed string literals in `db.query` and `db.select`. It still blocks concatenating variables into SQL, including simple aliases and parenthesized query variables.
- Failed saves and release checks report up to six locations at once. SQL errors include the query line, the concatenation line and a parameterized example for the person or agent repairing the draft.

## [0.4.0] - 2026-12-17

- Visitors stay on the last published version during edits. Studio checks the exact Git tree and switches live workers only after successful checks.
- Preview now uses separate SQLite data, uploads and sessions. Each release check starts with fresh test data. Existing production data stays in place.
- Sign in with ChatGPT through Codex, Claude through Claude Code or Google through Antigravity under **Site & Access → AI account**. Account runs use the provider's plan and stop if sign-in expires.
- Test forms and interactions in Firefox at mobile and desktop widths. Enable optional Kernbox runs for SQL and Lua checks in disposable VMs. AI edits can get two repair attempts before publication.
- New sites can start with a minimal page. Existing sites keep their designs, and agents can use app-specific styles.

## [0.3.4] - 2026-12-14

- **Auto-Resolve Errors & 1-Click "Mark Resolved":** Open and tripped error alerts now automatically clear when the Preview probe returns HTTP `< 500` after an edit, and both the Health Popover and **Heal Log** drawer now include a 1-click **Mark Resolved** button (`POST /api/errors/resolve`).
- **Instant CSS/JS Updates in Preview (No 10-Minute Cache):** Disabled `/static/` browser caching (`Cache-Control: no-store`) on `openresty-preview` so stylesheet and script edits appear immediately without manual cache-busting query params.

## [0.3.3] - 2026-12-14

- **Zero-500 Preview Auto-Reload Gate:** Before broadcasting `preview_reload` after file edits, Studio now probes `preview.sock` (`GET /`) and only refreshes the preview iframe when the app returns HTTP `< 500`, keeping the last working preview calmly visible while your AI CLI finishes multi-file edits.
- **Calm Auto-Retrying Preview Fallback:** If you manually reload while a file is mid-edit or broken, Studio replaces OpenResty's raw `500 Internal Server Error` page in Preview mode with a calm ALOHA card displaying the exact recent Lua/OpenResty error lines and auto-refreshing every 2 seconds until the route is valid again.

## [0.3.2] - 2026-12-14

- **Prevent Premature Auto-Rollback During Active CLI Edits:** Errors from the Studio Preview (`openresty-preview` / preview-authenticated requests) and errors occurring within 90 seconds of active workspace file edits are now recorded passively (`observeOnly`) in the **Heal Log** drawer without triggering destructive auto-rollback, so `agy` and other CLIs can finish multi-file edits uninterrupted. Also prevented concurrent overlapping self-heal attempts and increased preview auto-reload debounce to 900 ms.

## [0.3.1] - 2026-12-14

- **Compact Terminal Prompt:** Seeded `agent-home/.bashrc` and terminal `PS1` so the Kernbox shell displays a short, clean `aloha:repo$` prompt instead of the full container path.
- **Zero-500 Self-Verification Guard:** Upgraded `AGENTS.md` across all starter templates and added a 1-click **Zero-500 Verification Guard** starter skill in the Skills drawer (mandatory `luajit -bl`, `.etlua` compile check, live preview Unix-socket HTTP 200 smoke test, and automatic inspection of OpenResty `error.log`).
- **Single-URL Routing & Upgrade Fixes:** Scoped `express.json()` strictly to `/api` and `/auth` so raw `POST` bodies reach the live ALOHA app untouched, and automatically migrated `liveOriginUrl` to `CLOUDRON_APP_ORIGIN` on upgrades from `v0.2.x`.

## [0.3.0] - 2026-12-14

- **WordPress-Style Single-URL Architecture:** One Cloudron URL serves your live ALOHA website at `/` and the Cloudron-OIDC-protected ALOHA Studio Console at `/_studio` — no second `LIVE_DOMAIN` required.
- **Kernbox Persistent Background Linux CLI Workbench:** Replaced the web-chat sidebar with a persistent multi-tab `@xterm/xterm` Linux terminal running in the isolated `aloha-agent` (UID `2001`) sandbox. Background shells survive page reloads and tab switches with full scrollback replay, and persistent `~/.local/bin` + `NPM_CONFIG_PREFIX` let you install any CLI (`agy`, `claude`, `codex`, `gemini`, `opencode`, etc.).
- **Zero-Friction Autonomous CLI Launch & Auto-Configured `agy`:** Pre-seeds `~/.gemini/antigravity-cli/settings.json` (`"agentMode": "accept-edits"`) inside `aloha-agent` and launches Quick Action CLIs in sandbox-autonomous mode (`agy --dangerously-skip-permissions`, `claude --dangerously-skip-permissions`, `codex --full-auto`, `gemini --yolo`) so you aren't interrupted by constant confirmation prompts.
- **Drag & Drop / Paste Images & Click-to-Reference → Terminal:** Drop or paste screenshots directly onto the terminal (saved to `.aloha-context/uploads/` and injected as `@path`), or click **Pick Element** on the Live Preview to inject structured element references straight into the active shell. Live Preview reloads automatically whenever any CLI edits app files.
- **Self-Healing & Guard Activity Log Drawer:** Dedicated live log drawer (accessible from the topbar Health Pill and the Workbench bar) showing runtime errors, syntax gate checks, auto-rollbacks, live runner output, and 1-click **Fix in Shell** prompts.
- **Skills Manager & Calm Quick Start Guide Drawers:** Create, edit, and delete `.agents/skills/<slug>/SKILL.md` and `AGENTS.md` with 1-click ALOHA starter templates, plus a non-blocking Quick Start Guide.
- **Streamlined `Site & Access` Tab:** Removed cluttered API-key, adapter, model-tier, and budget-cap forms in favor of a calm, focused settings page (Access Control, Publishing Mode, Lua Safe Mode, Cloudron Mail, App Secrets Vault, and Standalone `.tar.gz` Export).

## [0.2.1] - 2026-12-14

- **Full Interactive `xterm.js` TUI Terminal:** Upgraded the Kernbox CLI Terminal modal from a plain `<pre>` buffer to a real `@xterm/xterm` + `@xterm/addon-fit` VT100/256-color terminal with direct keyboard input (`↑`/`↓`/`←`/`→`, `Enter`, `Space`, `Tab`, `Esc`, `Ctrl+C`), automatic PTY resize, and a quick-key navigation bar so full-screen CLI TUIs (`agy`, `claude`, `codex`, `gemini`, `opencode`) work seamlessly.
- **Accurate OAuth URL Detection:** Tightened `extractOAuthUrl` so Terms of Service and Privacy Policy links (such as `https://antigravity.google/terms`) are no longer falsely flagged as sign-in URLs.

## [0.2.0] - 2026-12-14

- **Google Antigravity CLI (`agy`) First-Class Support (Stage 1):** 1-click installation via official `install.sh --dir`, guided headless OAuth sign-in (`agy login --no-browser` URL + code dialog), live status check (`agy login --status`), and native `agy acp` agent execution using your Antigravity account.
- **Kernbox Interactive CLI Web-Terminal (Stage 2):** Built-in PTY terminal modal over authenticated Studio WebSocket with presets for `agy login`, `agy`, `claude`, `codex`, `gemini`, `opencode`, and sandboxed `bash`, plus automatic clickable OAuth URL detection.
- **3-User Credential Isolation:** Dedicated `aloha-agent` (UID/GID `2001`) with persistent `/app/data/agent-home` (`0700`) so personal CLI OAuth tokens survive container restarts/backups while remaining unreachable from both the live OpenResty app (`aloha-app`, UID `2000`) and isolated from Studio secrets (`cloudron`, UID `1000`).
- **Studio UI & ALOHA Craft Overhaul:** Warm tactile linen-and-ink palette inspired by André Staltz's calm, human-scale ALOHA philosophy; eliminated the 2280px preview horizontal blowout (tokens stripped from preview chrome + proper CSS Grid `minmax(0, 1fr)` containment), fixed topbar overflow/overlap at 1024px–1280px, fixed sign-in error wrapping, modal scroll bounds, and slider track styling.

## [0.1.0] - 2026-12-14

- Initial release of ALOHA Studio for Cloudron 10+ Community Apps.
- Dual-origin Cloudron architecture: Studio Control Plane (`httpPort: 3000` with OIDC) + Isolated Live/Preview Origin (`httpPorts.LIVE_DOMAIN: 3001`).
- 2-user `--read-only` container isolation (`cloudron` control plane vs `aloha-app` UID 2000 `--no-new-privs` runner).
- Turnkey `lua/aloha/*` SDK (`aloha.auth`, `aloha.db`, `aloha.mail`, `aloha.http`, `aloha.cron`, `aloha.storage`, `aloha.errors`) supporting complex multi-page login/RBAC apps on SQLite WAL or PostgreSQL 18.
- Pre-Serve Lua & Template Syntax/Security Gate (< 20 ms `luajit -bl`, LuaJIT bytecode block, Safe Mode checks) + Credential-Injecting LLM Proxy + SSRF proxy.
- Bring-Your-Own-CLI adapters (ACP, OpenCode, Claude Code, Codex, Gemini, Direct LLM / Ollama, Custom) + Encrypted AI Profile Export/Import.
- Code + SQLite Time Machine with 2-way restore (*Code Only* vs *Full incl. DB*), Self-Healing Watcher with Circuit Breaker, Post-Commit Auto-Review, and zero-cost ALOHA UI Kit Appearance Studio.
