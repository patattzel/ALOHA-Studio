# Welcome to ALOHA Studio

Your live app is at `/`. Open `/_studio` and sign in with Cloudron to edit it.

1. Choose **Site & Access → AI account** to sign in with ChatGPT, Claude or Google Antigravity. The connection is shared with users who have Studio access. Your provider's plan limits apply.
2. Type your request in **Chat**. Use the paperclip for images, PDF pages and text references. The line below the message shows when changes go live. On a fresh site, **Browse templates** opens the starter picker. To rebuild an existing site, choose [Import site](https://patattzel.github.io/ALOHA-Studio/migrate.html), inspect a public URL or ZIP you have permission to use, and review the brief before building a draft.
3. Try **Test draft**. The preview has its own data and uploads. Each release check starts with fresh SQLite. Firefox checks six widths automatically. Add `ui-checks.json` for specific workflows. A selected AI account receives screenshots of test pages, including static content, for visual review. Keep test data synthetic.
4. In Safe mode, click **Publish** when ready. Turbo releases successful changes automatically. If checks fail, the previous version stays live.
5. Before a large edit, choose **History → Hold live version**. If checks fail, choose **Fix with AI**. Choose **Publish & hold** to switch to a checked version while keeping your draft and current database. **Release hold** resumes normal publishing for future edits.
6. Open **Site & Access → CLI Manager** to update individual tools, pin a version or enable automatic updates.
7. Choose **View report** in the workspace or **Tests** on your phone to compare the latest check with the published version. Use **Site & Access → Project memory & limits** to record decisions and set a daily limit. Keep secrets out of project notes. Connected AI accounts may receive both draft and baseline screenshots.
8. Expand **Terminal** in Chat and start a new CLI session to use the [shared notebook and local agent tools](https://github.com/patattzel/ALOHA-Studio/blob/v0.16.1/docs/quality.md#local-tools-for-studio-agents) without an extra token. Optional [remote MCP setup and access controls](https://github.com/patattzel/ALOHA-Studio/blob/v0.16.1/docs/quality.md#connect-an-mcp-client) are available under **Connect an MCP client**.
9. On a phone, swipe inside the terminal to scroll. Tap **Copy** to select text or copy the full buffer. Keep login codes private.

Use [**Isolate**](https://github.com/patattzel/ALOHA-Studio/blob/v0.16.1/docs/isolated-agents.md) to choose a CLI in a temporary Debian session with separate sign-in and reviewed edits. Run `agy-auto`, `codex-auto`, `claude-auto`, `gemini-auto` or `opencode-auto` in the matching guest. Add `--explain` before the quoted task for a local scope check. The agent can request a full workspace run when a focused edit needs more context. Use `agy-quick` to select specific lines. You can close the guest on successful import to release memory. The regular agent buttons still have direct draft access.

Use **Offline shell** for temporary experiments. Agent CLIs can run `aloha-agent sandbox "luajit -v"`. Lua and SQL fixture tests run locally by default. [Remote Kernbox checks are optional](https://github.com/patattzel/ALOHA-Studio/blob/v0.16.1/docs/aloha-review.md#automated-kernbox-release-checks) and use a separate Kernbox token.
