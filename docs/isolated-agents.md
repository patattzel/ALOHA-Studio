# Work with an isolated agent

Expand **Terminal** in **Chat**, then use **Isolate** when you want an agent to try an idea without writing to the working draft. You can compare its edits, bring them back or close the session. The regular CLI buttons still open connected tools with shared sign-in state and direct draft access. **Offline shell** is the small, network-free option for local experiments.

<Film id="isolate" title="Choose a guest and review changes · 30 s" />

## Start a session

1. Open **Isolate**, choose a CLI and check the download size and allowed destinations. Start the session. Only Studio administrators can use the terminal.
2. Wait for the `isolated /work` prompt. The first start downloads a pinned ARM64 package. Studio caches the verified tool for later sessions.
3. Run the sign-in command below. Follow the provider's instructions in your own browser. Studio offers a browser button for recognized sign-in links from the current command. Check the destination before signing in. The button disappears when you return to the shell. Keep codes and keys out of prompts, files and support messages. If a provider asks for a code, enter it only in the corresponding CLI prompt.
4. Start the CLI in `/work`. Try asking it to make one small CSS change. Exit the CLI back to the shell and choose **Review changes**. Keep the guest tab open until the review is complete.

| CLI | Sign in or configure | Start | Guest RAM |
| --- | --- | --- | ---: |
| Antigravity | `agy login --no-browser` | `agy` | 224 MiB |
| Claude Code | `claude auth login --claudeai` | `claude` | 384 MiB |
| Codex | `codex login --device-auth` | `codex` | 256 MiB |
| Gemini CLI | `gemini` | `gemini` | 384 MiB |
| OpenCode | `opencode auth login` | `opencode` | 384 MiB |

Each guest starts with a fresh home. Existing AI account connections, Studio tools, the host environment, the live database and uploads stay outside. Signing into the guest does not configure automatic reviews, repairs or the connected shell. The agent can use the credentials you provide inside this guest and may send source code to its provider. Use trusted CLI packages and remove secrets from source files. Provider policies, subscription eligibility and billing still apply. Some providers require an API key or device login. A redirect to a localhost callback in your browser cannot reach the guest.

## Let your agent choose the scope

Studio installs two helpers in the guest for your selected provider.

| Guest | Automatic | Explicit range |
| --- | --- | --- |
| Antigravity | `agy-auto` | `agy-quick` |
| Codex | `codex-auto` | `codex-quick` |
| Claude Code | `claude-auto` | `claude-quick` |
| Gemini CLI | `gemini-auto` | `gemini-quick` |
| OpenCode | `opencode-auto` | `opencode-quick` |

Preview the selection with `codex-auto --explain 'Style .shift-card in static/css/components.css'` or the equivalent command for your guest. This runs the local selector without invoking the CLI, sending the task or editing files. The model may still request more context during the actual run.

For example, in an Antigravity guest, sign in and run `agy-auto`. At **Task**, describe the outcome. You can also pass one quoted instruction.

```sh
agy-auto 'Improve the contrast of .shift-card in static/css/components.css'
```

Use a path or selector from your app. If Studio can locate one small file or a bounded CSS excerpt, it asks the agent whether that context is enough. The agent can return replacement text or request a full run. The full run receives your original task in `/work`. Ambiguous tasks go straight to a full run. An escalation may take two model runs and incur additional usage. A malformed reply stops the edit.

From 0.14.1, a request about one class or ID in a large stylesheet can use just its consecutive rules, including states such as `:hover`. For example, if `.toggle` and `.toggle:hover` are at the top and a shared `.lang, .toggle` rule sets touch sizes near the bottom, the focused edit replaces only the first two rules. The shared rule goes into the prompt as read-only context. It counts toward the same combined limit of 120 lines and 8 KiB. Up to eight shared rules can be included. A similarly named selector such as `.toggle-icon` does not count as a match.

Look for **Focused edit** with the file and line range. **Using regular agy** includes the reason. Multiple separate definitions, unsupported selectors or excessive context can cause a direct full run. **Agent requested more context** means the model saw the excerpt and asked for the workspace. If the task involves changing a shared rule, use the regular CLI or let the agent request the full workspace.

### How automatic runs handle permissions

Sign in once per guest before using the helper. After you submit your task, even a full `-auto` run uses a single non-interactive command with closed input. The helper returns to the prompt when the command finishes. Full runs have a ten-minute limit. You can still open the plain CLI for an interactive conversation.

| Guest | Full automatic run |
| --- | --- |
| Antigravity | Print mode with `accept-edits` and slash-command expansion disabled |
| Claude Code | Print mode with `acceptEdits`. Other requests that need confirmation are denied |
| Codex | Ephemeral `exec` in the `workspace-write` sandbox |
| Gemini CLI | Headless prompt with `auto_edit` |
| OpenCode | `run --pure` with the client's permission policy |

Provider rules still apply. A blocked operation can fail or leave partial work. Review the result before retrying. Studio never answers every permission request with yes. Focused mode limits the prompt and shares the same guest. **Review changes** and **Apply to draft** remain separate steps. Your site's publishing setting still governs release.

## Quick edits by line range

Use `agy-quick` when you know which lines to change. Sign in as above, locate the relevant lines and adjust the example to match your draft.

```sh
grep -n -A 6 'button:hover' static/css/components.css
agy-quick static/css/components.css 31:36 'Give keyboard focus the same colour as hover. Preserve focus outlines.'
```

Paths start at `/work`. Use a relative path and an inclusive, one-based range. Select up to 120 lines (8 KiB) of UTF-8 text with LF endings in a Lua, EtLua, CSS, HTML, JS or MJS file. Keep the instruction under 2 KiB. The helper makes one CLI invocation with low reasoning effort, a four-minute print timeout and no background server. It supplies the selected text, path and task in the prompt and asks for replacement text without tool calls. The CLI still has its normal guest permissions and may make several provider requests. No model is forced.

The helper checks the reply format and size (16 KiB), compares the file with its starting copy and inserts the returned lines in the guest. Review the full file before applying. If the reply fails validation, check the selection or use plain `agy`. Use the regular agent for tasks that need project context, tools, tests or multiple files.

## Review and test

**Review changes** shows the original files alongside the exact proposed text. Read it before choosing **Apply to draft**. If you edit the guest again, cancel and reopen the review. The old proposal stays frozen. Only added or changed regular UTF-8 Lua, EtLua, HTML, CSS and JavaScript files are eligible. Studio ignores deletions, links, hidden paths, notes and database files. Move schema changes and test fixtures through normal Studio review separately.

Studio enforces source limits, the safe-mode code gate and conflict checks before writing. Up to 64 edits and 2 MiB of proposed text are accepted per review. A concurrent change to a target file stops the import. If Turbo is on, hold a published version in History or select Safe publishing first. After applying, inspect Preview, run **Test draft** and use the normal History controls to publish. Studio never asks the guest to deploy the site.

From 0.14.3, an approved import schedules a preview refresh and a checked terminal checkpoint even when the filesystem sends no notifications. Allow a few seconds for edits to settle and wait for the checks to finish. Verify the new version in **History** before publishing. On 0.14.2, if a successful import is missing from History, open the imported file in **Code**, verify its contents, and use **Save & Validate**. Check the resulting version before switching live traffic.

Select **Close guest after applying** to release guest memory before browser checks and discard the temporary login and any unapplied edits. This is off by default. If the import fails, the guest stays available for corrections until it expires.

**Connected shell** changes tabs and leaves the guest running. Only its initiating administrator can reconnect. Close the isolated tab with ×, type `exit` in the shell or restart to discard the home, temporary sign-in and unapplied work. Sessions also expire after 15 minutes without input, including during a long model response. A provider-side authorization can outlive the guest. Use the provider's own controls to revoke it.

## Network and resources

- A separate process boots Unkernel Debian on demand. Studio provides a filtered [source snapshot](offline.md#what-reaches-the-guest) and mounts one read-only tool directory. The host downloads approved packages from the npm registry or Google storage and verifies SHA-512 before extraction. Installation scripts never run.
- The selected profile permits TCP port 443 with matching TLS SNI for the exact names shown in the picker. Studio resolves an approved name and connects to a public IPv4 address. The filter cannot inspect encrypted content. OpenCode is limited to the listed API endpoints. Arbitrary browsing, plugin downloads, additional providers and some nested sandbox features may fail. Studio never falls back to the connected shell.
- The offline and isolated terminals share one interactive slot. Before starting an isolated CLI, Studio checks that available memory covers guest RAM plus 160 MiB. If capacity is low, wait for active checks to finish or raise the app memory limit. This check cannot predict later memory spikes. The RAM figures above refer to the guest only. Budget for Node, compilation, the app, browser checks and filesystem cache as well. The first download is about 74–162 MiB depending on the CLI. Repeated startups reuse the extracted package. The Studio data directory must have enough free space for both the archive and extracted files.
- Antigravity can compress cold pages into up to 64 MiB of logical zram swap inside its 224 MiB RAM budget. This costs CPU under pressure. No swap file is saved. Other CLI budgets are unchanged.
- Review batches file reads in Linux and sends raw bytes with length headers. Studio validates the frame and the 512-file, 4 MiB input limits before accepting the proposal. Run `node --import tsx --test test/guest.test.ts` after preparing the guest assets. The quick-edit test runs a simulated CLI inside Debian without a provider login.
- The terminal uses an in-memory scrollback during the session. Keep access to your Studio administrator account private. Studio, its runtime, the browser and the chosen CLI are trusted components. Isolation cannot make untrusted code or a compromised administrator safe.
