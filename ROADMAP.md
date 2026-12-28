# Roadmap

## Current milestone · 0.12

[Offline Linux](docs/offline.md) provides bounded experiment and fixture execution in Studio. Before 1.0, the remaining work includes testing [isolated CLI sessions](docs/isolated-agents.md) with every supported provider account, extending ownership controls to connected terminals, sustained memory and recovery testing, and additional review of the shared browser origin. Earlier milestones below are historical plans. See [architecture](docs/architecture.md) for the current topology.

## Phase 0 · Concept, Architecture & UX Study (Completed)

- Standardized on **1 Site = 1 Cloudron Installation** (granular Cloudron backup/restore/clone, dedicated `sendmail`/`recvmail`, dedicated DB, container-level isolation).
- Defined defense-in-depth security architecture: Dual-Origin `httpPorts`, 2-user `--read-only` isolation (`cloudron` vs `aloha-app`), Credential-Injecting LLM Proxy, SSRF proxy, and < 20 ms Pre-Serve Lua Gate.
- Completed non-programmer UX study ([`docs/ux-study.md`](docs/ux-study.md)), interactive prototype ([`docs/ux-prototype.html`](docs/ux-prototype.html)), and zero-build design system ([`docs/design-system.md`](docs/design-system.md)).

---

## Phase 1 · Core Cloudron 10+ MVP (Completed)

- **Cloudron Packaging Foundation:** `Dockerfile` on `cloudron/base:6.0.1` (OpenResty + Lapis 1.20 + `lsqlite3` + `etlua` + `pgmoon` + Node.js 24 LTS + `zstd` + OpenCode + pre-created `aloha-app` UID 2000), `CloudronManifest.json`, `start.sh`, CI/Release workflows, and `scripts/cloudron-versions.mjs`.
- **2-User Privilege Separation & Dual-Origin Routing:** Isolated `LauncherDaemon` (`/run/aloha/launcher.sock`) + `AppRouter` (`httpPorts` port `3001`) + `StudioServer` (`httpPort` `3000` with Cloudron OIDC).
- **Security & Proxy Boundaries:** AES-256-GCM Secret Vault (HKDF-SHA256 + Encrypted AI Profile Export/Import), Credential-Injecting LLM Proxy with daily spend caps, numeric IPv4/IPv6 SSRF outbound proxy, and < 20 ms `luajit -bl` Pre-Serve Gate blocking LuaJIT bytecode & Safe Mode primitives.
- **Bring-Your-Own-CLI Layer:** ACP JSON-RPC stdio client, headless CLI adapters (OpenCode, Claude Code, Codex, Gemini, Custom) with `/app/data/tools/` 1-click installer, plus built-in Direct Provider / Ollama structured agent.
- **Studio UI v1 & Code + DB Time Machine:** Onboarding wizard, Split-Screen Studio, Audit-Git commits with model/cost trailers, atomic `VACUUM INTO` + `zstd` DB snapshots, and 2-way restore (*Code Only* vs *Full incl. Data*).

---

## Phase 2 · Autonomous ALOHA Loops, Complex Apps & UX Polish (Completed)

- **Turnkey Complex Multi-Page Sites & Auth (`lua/aloha/*`):** `aloha.auth` (registration, `scrypt` password hashing, HTTP-only revocable sessions, CSRF protection, password resets, magic links, `admin`/`member` RBAC), `aloha.mail`, `aloha.http`, `aloha.cron`, `aloha.storage`, and Flagship *Member & Project Portal* (`portal-auth`) starter template.
- **Hardened Self-Healing Watcher & Auto-Reviewer:** Unified `APP_ERROR <json>` ingestion, browser `POST /__errors` forwarding, fingerprint deduplication, 3-attempt/15-minute Circuit Breaker with automatic `code_only` rollback, and `[auto-review]` loop.
- **Zero-Cost Appearance ("Aussehen") Studio & Click-to-Edit:** 5 ALOHA UI Kit presets updating `theme.css` at €0 cost + origin-verified hover/click preview inspector.
- **Data, Users & Mail Inspector:** Airtable-style SQLite table explorer + inline editing + CSV import/export, `_aloha_users` admin manager, and Cloudron `sendmail` / `recvmail` (`/_hooks/mail`) activity monitor.
- **Expert Mode Drawer & Standalone Export:** Code editor with live Pre-Serve Gate feedback, commit diff inspector, raw CLI stream logs, and 1-click runnable `.tar.gz` standalone bundle export.

---

## Phase 3 · Future Enhancements

- **Native Cloudron PostgreSQL 18 Migrations & `pg_dump` Snapshots:** Automatic migration helper and `pg_dump -Fc` snapshot integration when optional Cloudron `postgresql` addon is attached alongside SQLite WAL.
- **Optional `unkernel` Wasm-Linux `RuntimeBackend`:** Implement `RuntimeBackend` atop WebAssembly JSPI sandboxes for multi-tenant/untrusted preview workloads.
- **Cloudron App Store Submission & Live Deployment Drills:** Automated multi-arch GHCR publishing to `CloudronVersions.json` and Cloudron staging clone verification.
