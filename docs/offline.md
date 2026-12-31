# Offline Linux in ALOHA Studio

As a Studio administrator, open **Workspace → Chat → Terminal → Offline shell**. Wait for the **offline** prompt before running the commands below. For an agent that can contact a provider and offer changes for review, use [Isolate](isolated-agents.md).

Studio copies the current draft to `/work` in a fresh Alpine Linux guest. You can create files, run LuaJIT and try SQL on a blank SQLite database. Select **Connected shell** to resume your connected terminal. Select the × on the Offline tab to discard it. **Restart** takes a new copy. Switching tabs leaves the existing copy in place.

```sh
uname -m
luajit -e 'print(6 * 7)'
sqlite3 :memory: 'SELECT 42'
```

Each example calculation should return `42`. Your changes stay in the guest until the shell exits or goes five minutes without terminal input. Long-running jobs also end at the timeout. The tab can reattach across a browser reload. Only the administrator who started the offline shell can reconnect to that running guest. Connected shells remain shared among Studio administrators. Only use synthetic data.

## Working with an agent

From a connected CLI such as agy, Claude Code, Gemini, Codex or OpenCode, ask the agent to try a calculation with the local tool. For example, ask it to run this command and report the exit code.

```sh
aloha-agent sandbox 'luajit -e "assert(6 * 7 == 42)"'
```

Each command gets a separate disposable guest. The JSON response contains `exitCode`, `stdout` and `stderr`. Check the guest exit code even when the tool call succeeds. The local stdio MCP server exposes the same `sandbox` tool with one `command` argument. This tool is unavailable on the remote MCP endpoint. No separate service, container socket or personal access token is needed.

**Connected CLI sessions still run as the agent OS user.** They have their usual network access, sign-in state and write access to the draft. Sending a particular command to the guest isolates that command. A connected agent can still choose other commands. Use trusted CLIs, keep permission prompts enabled and review requests before granting access.

Direct API agents can request one offline inspection per generation for a user task or a repair. Studio passes back a limited excerpt as untrusted output. The final model call counts towards usage limits. Automatic post-save API reviews do not receive this tool. The guest receives no model credentials. Studio applies structured file changes after checking paths and detecting changes to their targets since the snapshot. The normal validation, test, history and publishing rules still apply.

## What reaches the guest

- **Shell and agent inspections** receive a filtered source copy. Supported text files include Lua, EtLua, HTML, CSS, JavaScript, SQL, Markdown, SVG, `project-notes.json` and `ui-checks.json`. Studio omits hidden paths, private directories, vendor dependencies, links, database files and uploads. Keep secrets out of source code. File filters cannot detect embedded credentials.
- **Release tests** use a different guest. Add `tests/kernbox.lua` or `tests/kernbox.sql` to test a frozen app and the disposable SQLite fixture created by the UI checks. A local guest runs these tests by default. A configured [remote Kernbox](aloha-review.md#automated-kernbox-release-checks) remains mandatory. Studio never silently switches a required remote check to local execution.
- **Preview, migrations, Git, publication and Firefox** stay outside the guest. The test fixture is distinct from both the interactive preview and the migration copy. The latter may contain real data. The guest has no direct host workspace mount or network backend. As with any local execution engine, the kernel runtime, Node process and Studio are part of the trusted computing base.

## Memory and limits

| Work | Guest memory | Lifetime |
| --- | ---: | --- |
| Interactive shell | 64 MiB | One shell per installation, five minutes without input |
| Agent inspection | 64 MiB | Up to 20 seconds, 64 KiB combined output |
| Local release test | 128 MiB | Up to 45 seconds, 64 KiB combined output |

The memory column covers guest RAM. Node, Wasm compilation, file copies and browser checks consume additional host memory. Studio starts no idle VM. Each kernel has its own process which exits after use. One background job may run alongside the interactive shell. A second background request fails visibly while the slot is occupied. Cloudron serializes Firefox checks across test and agent accounts.

Shell snapshots are capped at 512 files and 4 MiB. The local CLI accepts commands up to 480 characters. The release bundle limits source and fixture data to 16 MiB. The guest is a small ARM64 environment, so a host binary or a complete OpenResty service may need a different environment. Do not use these limits as a guarantee against denial of service.
