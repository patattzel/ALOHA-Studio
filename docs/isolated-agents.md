# Work with an isolated agent

Want to see what an agent would change before it touches your draft? Give it one small CSS task on a temporary copy.

<GuideMap name="isolate" />

As an administrator, open **Workspace → Chat → Terminal → Isolate**. The regular **Connected shell** has direct draft access and shares sign-ins.

**Check the source first.** The agent can send code to its provider. Remove secrets and review **Allowed HTTPS destinations** before starting.

<Film id="isolate" title="Choose a guest and review changes" />

## Start a session

1. Close the [Offline shell](offline.md) if you tried it in the film. Studio runs one interactive guest at a time.
2. Pick **Antigravity**, check the download size and select **Start session**.
3. At `isolated /work`, run `agy login --no-browser`. Check the destination before signing in. Enter any code only at the matching CLI prompt.
4. Ask for one change.

```sh
agy-auto 'Add a .club-event rule in events.css with 1rem padding.'
```

Keep the tab open until you review the result. **15 minutes without input** ends the session, even during a long response.

::: details Sign-in commands and guest memory

| CLI | Sign in | Start | RAM |
| --- | --- | --- | ---: |
| Antigravity | `agy login --no-browser` | `agy` | 224 MiB |
| Claude Code | `claude auth login --claudeai` | `claude` | 384 MiB |
| Codex | `codex login --device-auth` | `codex` | 256 MiB |
| Gemini CLI | `gemini` | `gemini` | 384 MiB |
| OpenCode | `opencode auth login` | `opencode` | 384 MiB |

Each guest starts with an empty home. Studio accounts, host settings, uploads and the live database stay outside. Signing in here leaves connected tools, reviews and repairs unchanged.

Studio offers a browser button for recognised sign-in links from the current command. A browser redirect to localhost cannot reach the guest. Some providers require device login or an API key. Keep credentials out of prompts, files and support messages. The CLI can use credentials you provide in the guest. Provider policies and charges apply.
:::

## Review and test

1. Return to the guest prompt and choose **Review changes**. Compare each file. If you edit again, cancel and reopen the review to see the new version.
2. If **Instant Live** is on, choose **History → Hold live version** or switch to **Settings → Site → Safe Preview → Publish**. Reopen the review.
3. Choose **Apply to draft**. Wait for the checks, try phone and desktop widths, and run **Test draft**. Verify the version in **History** before publishing.

::: details Which files can I apply?

Studio accepts up to 64 edits and 2 MiB of proposed text. Only new or changed regular UTF-8 Lua, EtLua, HTML, CSS and JavaScript files qualify. Deletions, links, hidden paths, notes and databases stay out. Handle schemas and test fixtures separately.

Studio checks source limits, safe-mode rules and conflicts. If a target changed in the draft, the import stops. The guest stays available for corrections until it expires.
:::

::: details Close the guest and discard its login

**Connected shell** switches tabs. Only the administrator who started the guest can reconnect. Terminal scrollback stays in memory.

Choose **Close guest after applying** to free memory before browser checks. This is off by default. Closing the tab with ×, running `exit` or restarting discards the guest login and unapplied work. Revoke any remaining authorisation with the provider.
:::

## Let your agent choose the scope

Add `-auto` to the CLI name. To see which files Studio would select without sending a request or editing anything, try

```sh
agy-auto --explain 'Improve contrast for .shift-card in static/css/components.css'
```

::: details When a small edit needs the whole project

Use a path or selector from your site. With no argument, `agy-auto` prompts for a task. The same helpers work with `codex`, `claude`, `gemini` and `opencode`.

- **Focused edit** shows the file and line range. Studio sends one small file or a CSS excerpt. Consecutive rules like `.toggle` and `.toggle:hover` can be edited together.
- Up to eight shared rules like `.lang, .toggle` can supply read-only context. They count towards the combined 120-line, 8 KiB limit. A different selector like `.toggle-icon` does not match.
- **Using regular agy** explains why the task needs the workspace. Ambiguous selectors, separate definitions or too much context can trigger a full run.
- **Agent requested more context** means the model saw the excerpt first. Studio sends the original task again in `/work`. Both runs can count towards usage. Malformed replies stop the edit.

A focused prompt limits the supplied text. The CLI still runs in the same guest.
:::

### How automatic runs handle permissions

Full runs close input and stop after ten minutes. Review any partial changes before retrying. Start the plain CLI for interactive approvals.

::: details Permissions by provider

| Guest | Full automatic run |
| --- | --- |
| Antigravity | Print mode with `accept-edits` and slash commands disabled |
| Claude Code | Print mode with `acceptEdits`. Other confirmations are denied |
| Codex | Ephemeral `exec` with `workspace-write` |
| Gemini CLI | Headless prompt with `auto_edit` |
| OpenCode | `run --pure` with the client's permission policy |

A provider can block an operation. Studio does not grant blanket approval.
:::

## Quick edits by line range

Know the exact lines? Use `agy-quick` with a path relative to `/work`.

::: details Select and replace a few lines

Check the line numbers in your copy before running the second command.

```sh
grep -n -A 6 'button:hover' static/css/components.css
agy-quick static/css/components.css 31:36 'Give keyboard focus the same colour as hover. Preserve focus outlines.'
```

Ranges start at 1 and include both endpoints. Select up to 120 lines and 8 KiB of UTF-8 text with LF endings. Supported files include Lua, EtLua, CSS, HTML, JS and MJS. Keep instructions under 2 KiB.

The helper asks for replacement text without tools. Antigravity uses low reasoning effort, a four-minute print timeout and no background server. One CLI invocation can make several provider requests.

Studio checks the reply format, the 16 KiB response limit and whether the original file changed. Review the full result. For multiple files, tests or tools, use the plain CLI.
:::

## Network and resources

The guest can reach only the listed HTTPS destinations. The provider can still read what the CLI sends.

::: details Network, package verification and memory limits

- Studio starts Unkernel Debian in a separate process with a [filtered source copy](offline.md#what-reaches-the-guest) and a read-only tool directory. The host checks pinned ARM64 archives from npm or Google storage against SHA-512, skips install scripts and caches the extracted package.
- Studio permits TCP port 443 with matching TLS SNI for exact approved hosts resolved to public IPv4 addresses. It cannot inspect encrypted content. Browsing, plugins, extra providers and nested sandboxes may fail. Studio never switches to the connected shell automatically.
- Allow 74–162 MiB for the first download plus space for extraction. Startup requires guest RAM plus 160 MiB available. Leave extra room for Node, compilation, browser checks and caches. Wait for checks to finish or increase the memory limit if needed.
- Antigravity can compress up to 64 MiB of logical swap in RAM within its 224 MiB budget. Compression uses CPU and writes no swap file.
- Studio validates the review data and enforces 512 files and 4 MiB of input. With guest assets installed, run `node --import tsx --test test/guest.test.ts` to exercise a simulated CLI without provider access.

Trust matters. Protect the administrator account and use trusted CLI packages, Studio, runtime and browser versions.
:::
