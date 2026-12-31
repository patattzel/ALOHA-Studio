# Offline Linux in ALOHA Studio

Can you try a SQL query without touching your site’s database? Yes. Open **Workspace → Chat → Terminal → Offline shell** as an administrator.

At the `offline` prompt, run

```sh
sqlite3 :memory: 'SELECT 6 * 7'
```

You should see `42`. The database lives only for that command.

Studio copies the draft to `/work` in a fresh Alpine Linux guest with no network. Use synthetic data. **Closing the guest or leaving it idle for five minutes discards your work.** Long jobs also stop.

| To do this | Choose |
| --- | --- |
| Keep the guest running while you switch tabs | **Connected shell** |
| Take a fresh copy of the draft | **Restart** |
| Discard the guest | **×** on the Offline tab |
| Let an agent propose changes | Close Offline, then choose [Isolate](isolated-agents.md) |

## Working with an agent

Ask a connected CLI to run this command and report the guest’s exit code. A passing check returns `0`.

```sh
aloha-agent sandbox 'luajit -e "assert(6 * 7 == 42)"'
```

**Only that command runs offline.** The connected agent retains its network, logins and direct draft access. Keep permission prompts enabled.

::: details Local tools and API agents

Each command gets a disposable guest. Read `exitCode` even when the tool succeeds. The JSON response also includes `stdout` and `stderr`.

Local `aloha-agent mcp` offers the same `sandbox` tool over stdio with one `command` argument. The remote MCP endpoint omits it. No container socket, separate service or access token is needed.

Direct API agents can request one offline inspection per generation for a user task or repair. Studio treats the excerpt as untrusted. The final model call counts towards usage. Automatic post-save API reviews lack this tool. The guest gets no model credentials.

Studio checks paths and conflicts before applying structured file changes. Normal validation, tests, history and publishing settings apply.
:::

## What reaches the guest

The guest gets a filtered copy of source files. Databases, uploads, private directories, hidden paths, links and vendor dependencies stay out. **Remove secrets from source code yourself.**

::: details Source files and release tests

Shells and agent inspections receive eligible Lua, EtLua, HTML, CSS, JavaScript, SQL, Markdown and SVG files plus `project-notes.json` and `ui-checks.json`. Imported SVG media stay out.

For release tests, add `tests/kernbox.lua` or `tests/kernbox.sql`. A separate guest gets a frozen app and the disposable SQLite fixture from UI checks. Tests run locally by default. A configured [remote Kernbox](aloha-review.md#automated-kernbox-release-checks) remains mandatory.

Preview, migrations, Git, publishing and Firefox stay outside the guest. The migration copy can contain real data. The guest has no direct host workspace mount. Studio, Node and the kernel runtime remain trusted components.
:::

## Memory and limits

Only the administrator who started the guest can reconnect after a reload. Connected shells remain shared among administrators.

::: details Time, memory and size limits

| Work | Guest RAM | Limit |
| --- | ---: | --- |
| Interactive shell | 64 MiB | Five minutes without input |
| Agent inspection | 64 MiB | 20 seconds, 64 KiB combined output |
| Local release test | 128 MiB | 45 seconds, 64 KiB combined output |

- Shell copies allow 512 files and 4 MiB. Local CLI commands allow 480 characters. Release bundles allow 16 MiB for source and fixture together.
- One interactive guest and one background job can run at once. A second background request fails while busy. Cloudron runs Firefox checks one at a time across test and agent accounts.
- Run `uname -m` to check the ARM64 architecture. Host binaries and a full OpenResty service may need another environment.
- Studio starts a process on demand and stops it after use. Node, Wasm compilation, file copies and browser checks need extra memory. These limits cannot prevent every resource exhaustion problem.
:::
