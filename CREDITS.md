# Credits & Inspiration

**ALOHA Studio for Cloudron** stands on the shoulders of pioneering ideas, open-source software, and self-hosting platforms.

---

## Core Concept Inspiration

### André Staltz (André Medeiros) — The ALOHA Stack
- **Essay:** [The ALOHA Stack](https://staltz.com/aloha-stack.html) *(© 2026 André Medeiros, CC BY-NC 4.0)*
- **Agent Specification:** [ALOHA.md](https://staltz.com/ALOHA.md)
- **What this project adapts:**
  - The **ALOHA** acronym and zero-build technology choice (**A**gents, **L**apis/Lua, **O**penResty, **H**TMX, **A**lpine.js) with `lua_code_cache off` for instant live updates.
  - Vendored, pinned frontend libraries (no npm, bundlers, or external CDNs for the built app).
  - Audit-only local Git commits annotated with agent/model metadata.
  - Dual autonomous safety loops: unified structured error logging (`APP_ERROR <json>` + browser `POST /__errors`) driving a serialized **self-healing watcher**, plus a **post-commit auto-reviewer** (`[auto-review]`).
  - Multi-agent coordination conventions (`AGENTS.md` and bounded coordination log).

*Note: ALOHA Studio is an independent community concept and is not affiliated with or endorsed by André Staltz.*

---

## Typefaces

[Inter](https://github.com/rsms/inter) by The Inter Project Authors. The optional Latin variable font comes from @fontsource-variable/inter 6.0.1 under the [SIL Open Font License 1.1](vendor/inter/OFL.txt). Keep the license with redistributed copies. Studio uses a Latin TrueType instance at weight 650 for locally generated social cards, derived from the same file with FontTools.

## Core Runtime & Web Stack

- **[OpenResty](https://openresty.org/)** (Yichun Zhang & contributors) — High-performance NGINX + LuaJIT 2.1 web platform enabling instant `lua_code_cache off` live editing with minimal memory footprint.
- **[Lapis](https://leafo.net/lapis/)** (Leaf Corcoran / `leafo`) — Lua web framework with built-in routing, HTML templating, CSRF/session helpers, `lapis simulate`, and native SQLite + PostgreSQL support.
- **[HTMX](https://htmx.org/)** (Carson Gross & Big Sky Software) — Hypermedia-driven interactivity without JavaScript build toolchains.
- **[Alpine.js](https://alpinejs.dev/)** (Caleb Porzio & contributors) — Lightweight declarative client-side interactivity vendored as a single static file.
- **[SQLite](https://www.sqlite.org/)** & **[PostgreSQL](https://www.postgresql.org/)** — Embedded WAL storage for zero-config apps and full relational/vector (`pgvector`) storage via Cloudron.

---

## Cloudron Platform & Packaging References

- **[Cloudron](https://www.cloudron.io/)** — Self-hosting platform providing per-app container isolation, automatic TLS, `CloudronVersions.json` Community Apps (Cloudron 10+), OIDC SSO, `sendmail`/`recvmail`, PostgreSQL 18, Scheduler, and native per-app backup/restore/cloning.
- **[Kernbox](https://github.com/patattzel/kernbox)** (`patattzel/kernbox`) — Reference Cloudron 10+ Community App patterns for Cloudron OIDC SSO, AES-256-GCM Secret Vault (HKDF-SHA256), SSRF-safe outbound proxy rules, and `CloudronVersions.json` publishing.
- **[KernDesk](https://github.com/patattzel/kerndesk)** (`patattzel/kerndesk`) — Reference Cloudron `--read-only` container privilege separation (`setpriv --no-new-privs`, isolated Unix sockets, native `/app/data` Cloudron backups).

---

## Agent Protocols & Coding CLI Ecosystem

ALOHA Studio is intentionally LLM- and vendor-agnostic and integrates with the open coding-agent ecosystem:

- **[Agent Client Protocol (ACP)](https://agentclientprotocol.com/)** (initiated by Zed Industries, co-developed with JetBrains & the open-source community) — Open JSON-RPC standard for structured agent communication.
- **[OpenCode](https://opencode.ai/)** — Open-source coding agent supporting 75+ model providers including OpenRouter, DeepSeek, Mistral, and self-hosted Ollama / LiteLLM.
- **[Claude Code](https://docs.anthropic.com/)**, **[OpenAI Codex CLI](https://github.com/openai/codex)**, **[Google Gemini CLI](https://github.com/google-gemini/gemini-cli)**, **[Goose](https://github.com/aaif-goose/goose)**, and other ACP/headless-compatible coding CLIs.
