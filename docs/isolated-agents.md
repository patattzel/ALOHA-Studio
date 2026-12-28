# Work with an isolated agent

Use **Isolate** in the Studio terminal when you want an agent to try an idea without writing to the working draft. You can compare its edits, bring them back or close the session. The regular CLI buttons still open connected tools with shared sign-in state and direct draft access. **Offline shell** is the small, network-free option for local experiments.

## Start a session

1. Open **Isolate**, choose a CLI and check the download size and allowed destinations. Start the session. Only Studio administrators can use the terminal.
2. Wait for the `isolated /work` prompt. The first start downloads a pinned ARM64 package. Studio caches the verified tool for later sessions.
3. Run the sign-in command below. Follow the provider's instructions in your own browser. Studio offers a browser button for recognized sign-in links from the current command. Check the destination before signing in. The button disappears when you return to the shell. Keep codes and keys out of prompts, files and support messages. If a provider asks for a code, enter it only in the corresponding CLI prompt.
4. Start the CLI in `/work`. Try asking it to make one small CSS change. Exit the CLI back to the shell and choose **Review changes**. Keep the guest tab open until the review is complete.

| CLI | Sign in or configure | Start | Guest RAM |
| --- | --- | --- | ---: |
| Antigravity | `agy login --no-browser` | `agy` | 256 MiB |
| Claude Code | `claude auth login --claudeai` | `claude` | 384 MiB |
| Codex | `codex login --device-auth` | `codex` | 256 MiB |
| Gemini CLI | `gemini` | `gemini` | 384 MiB |
| OpenCode | `opencode auth login` | `opencode` | 384 MiB |

Each guest starts with a fresh home. Existing AI account connections, Studio tools, the host environment, the live database and uploads stay outside. Signing into the guest does not configure automatic reviews, repairs or the connected shell. The agent can use the credentials you provide inside this guest and may send source code to its provider. Use trusted CLI packages and remove secrets from source files. Provider policies, subscription eligibility and billing still apply. Some providers require an API key or device login. A redirect to a localhost callback in your browser cannot reach the guest.

## Review and test

**Review changes** shows the original files alongside the exact proposed text. Read it before choosing **Apply to draft**. If you edit the guest again, cancel and reopen the review. The old proposal stays frozen. Only added or changed regular UTF-8 Lua, EtLua, HTML, CSS and JavaScript files are eligible. Studio ignores deletions, links, hidden paths, notes and database files. Move schema changes and test fixtures through normal Studio review separately.

Studio enforces source limits, the safe-mode code gate and conflict checks before writing. Up to 64 edits and 2 MiB of proposed text are accepted per review. A concurrent change to a target file stops the import. If Turbo is on, hold a published version in History or select Safe publishing first. After applying, inspect Preview, run **Test draft** and use the normal History controls to publish. Studio never asks the guest to deploy the site.

**Back to Shell** changes tabs and leaves the guest running. Only its initiating administrator can reconnect. Close the isolated tab with ×, type `exit` in the shell or restart to discard the home, temporary sign-in and unapplied work. Sessions also expire after 15 minutes without input, including during a long model response. A provider-side authorization can outlive the guest. Use the provider's own controls to revoke it.

## Network and resources

- A separate process boots Unkernel Debian on demand. Studio provides a filtered [source snapshot](offline.md#what-reaches-the-guest) and mounts one read-only tool directory. The host downloads approved packages from the npm registry or Google storage and verifies SHA-512 before extraction. Installation scripts never run.
- The selected profile permits TCP port 443 with matching TLS SNI for the exact names shown in the picker. Studio resolves an approved name and connects to a public IPv4 address. The filter cannot inspect encrypted content. OpenCode is limited to the listed API endpoints. Arbitrary browsing, plugin downloads, additional providers and some nested sandbox features may fail. Studio never falls back to the connected shell.
- The offline and isolated terminals share one interactive slot. The RAM figures above refer to the guest only. Budget for Node, compilation, the app, browser checks and filesystem cache as well. The first download is about 74–162 MiB depending on the CLI. Repeated startups reuse the extracted package. The Studio data directory must have enough free space for both the archive and extracted files.
- The terminal uses an in-memory scrollback during the session. Keep access to your Studio administrator account private. Studio, its runtime, the browser and the chosen CLI are trusted components. Isolation cannot make untrusted code or a compromised administrator safe.
