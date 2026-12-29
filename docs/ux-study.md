# UX Study — ALOHA Studio for Non-Programmers on Cloudron

> Historical design proposal. See the [current architecture](architecture.md) for the single-origin Cloudron deployment and [the user guide](../README.md) for available controls.

---

## 1. Guiding Principle: “Canva & Notion Simplicity — Powered by ALOHA”

Non-programmers do not want to operate a software engineering IDE. They want to **describe, shape, and safely run their own web app**.

All underlying engineering mechanics (OpenResty, Lapis, Lua, HTMX, Git, CLI JSON streams, SQLite WAL, Nginx logs, OIDC headers) stay **invisible by default** — and are available on demand behind a discreet **Expert Mode** toggle.

### Vocabulary Translation Table (Engineering → Plain Language)

| Never Show in Standard UI | Use in ALOHA Studio Instead |
| --- | --- |
| `Git Commit` / `SHA` / `Checkout` | **Saved Version** / **Time Machine** / **Restore** |
| `Branch` / `Staging` | **Draft** / **Preview** |
| `Deploy` / `Symlink Switch` | **Publish** (or *Instant Live*) |
| `SQLite` / `PostgreSQL` / `Schema` | **Data** / **Tables** |
| `OpenResty 500` / `Lua Stacktrace` | **Small issue detected — AI is fixing it…** |
| `Post-Commit Auto-Review` | **Automatic Security Check** |
| `CLI Stdout` / `NDJSON Tool Calls` | **Activity Cards** (*“Created signup form”*, *“Updated colors”*) |
| `OIDC` / `RBAC` / `ACL` | **Who can open this site?** (*Only me / My Cloudron team / Password / Public*) |
| `SMTP / IMAP / sendmail / recvmail` | **Send & Receive Email** (`club@example.com`) |
| `LLM Tokens / Rate Limit` | **AI Assistant & Daily Budget (e.g. \$1.00 / day)** |

---

## 2. Personas & Core Fears

1. **Anna (Non-Technical Creator — Club Organizer / SMB / Family)**
   - *Goal:* Build a volunteer schedule with email confirmations and CSV export in 15 minutes.
   - *Core fears & UX mitigations:*
     1. **“Will I break something permanently?”** → *2-Way Time Machine* (Code + DB snapshots) + *Preview before Publish* + Cloudron daily backups.
     2. **“Is my site actually safe for visitors?”** → *Cloudron Access Switch* + visible *Automatic Security Check* + calm green *Health Pill*.
     3. **“Could AI costs spiral out of control?”** → *Daily Budget Cap* + transparent per-prompt cost badge (`~$0.03`).
2. **Marco (Self-Hoster / Cloudron Admin)**
   - *Goal:* Deploy multiple ALOHA sites on his Cloudron using his preferred CLI (`claude`, `codex`, `gemini`, `opencode`) without repeating setup or losing control.
   - *Core needs:* **1-Click Expert Mode** (Lua code, `AGENTS.md`, Git diff, raw CLI stream) + **5-second AI Profile Import** across Cloudron installations.

---

## 3. Information Architecture (Radically Reduced to 4 Tabs)

Instead of dense sidebars and developer toolbars, the Studio uses a **calm topbar + exactly 4 primary tabs**:

```mermaid
flowchart LR
    Topbar["Topbar: Site Name · Health Pill · Preview/Live Status · Publish Button · Expert Mode"]
    Topbar --> T1["1. Design (Default)\nSplit-Screen: Chat + Live Preview + Click-to-Edit"]
    Topbar --> T2["2. Data & Mail\nAirtable-style Table Inspector + CSV + Cloudron Mail Log"]
    Topbar --> T3["3. Time Machine\nVisual History + 2-Way Restore (Code vs. Code + Data)"]
    Topbar --> T4["4. Share & AI\nAccess Control · Safe/Turbo Mode · LLM CLI & Budget · Export"]
```

### Permanent Topbar Elements
1. **Site Identity & Live Link:** Site name + clickable live URL (`club.example.com ↗`).
2. **Health Pill:**
   - 🟢 **All good** *(0 errors · security checked)*
   - 🟡 **Checking / Self-healing…** *(clickable for live plain-language progress)*
   - 🔴 **Auto-rolled back** *(Circuit Breaker triggered — clear explanation + “Fix together in chat” CTA)*
3. **Publish Control:**
   - **Safe Mode (default for shared/public sites):** Pending count badge + primary **Publish** button.
   - **Turbo-ALOHA Mode (default for private sites):** Subtle **⚡ Instant Live** pill.
4. **Expert Mode Toggle (`</>`):** Unobtrusive right-aligned toggle revealing `app.lua`, `AGENTS.md`, Git history, and raw CLI streams.

---

## 4. Five End-to-End User Journeys

### Journey 1: First-Run Onboarding (0 → Running App in < 90 Seconds)
Replaces Staltz’s CLI interview (`ALOHA.md`) with a guided 3-step modal:

```mermaid
flowchart TD
    S1["Step 1: Connect Your AI CLI\n• Pick OpenCode / Claude Code / Codex / Gemini / ACP\n• API key, subscription OAuth login, or 1-click AI Profile Import"]
    S2["Step 2: Describe Your Idea\n• Free-text prompt OR starter templates (Volunteer Plan, Budget, Mail Tickets)\n• Choose audience (Only me / Team / Public) & optional Cloudron Mail"]
    S3["Step 3: Instant Live Build\n• Split-Screen opens immediately\n• Plain-language activity cards stream progress\n• Clickable live app appears on the right in ~20–40 seconds"]
    S1 --> S2 --> S3
```

### Journey 2: Iterative Design (Split-Screen + Click-to-Edit)
- **Left Pane (~40%): Conversational Chat & Activity Cards**
  - Translates ACP / headless JSON stream events into crisp cards (*“Created shifts table”*, *“Added live filter”*, *“Security check passed ✓”*).
  - **Context Chips above composer:** Clicking an element in the preview pins a removable chip (`[🎯 Button "Sign up now" ×]`), passing its route, CSS selector, and HTML snippet directly to the agent.
  - **Quick Follow-Up Chips:** Contextual suggestions (*“Adjust colors”*, *“Add email confirmation”*, *“Add CSV export”*).
- **Right Pane (~60%): Real Interactive Live Preview**
  - Draft in a sandboxed iframe with desktop and mobile viewport switchers. See [current browser boundaries](architecture.md#browser-boundaries).
  - **🎯 Click-to-Edit Mode:** Hover highlights sections with human-readable labels (*“Header”*, *“Search bar”*, *“Signup form”*); clicking pins it straight into the chat composer.

### Journey 3: Designing Trust for Autonomous Self-Healing & Auto-Review
Autonomous background agents can feel unsettling to non-programmers unless they are **transparent, calm, and reversible**:
1. **Quiet reassurance:** Post-commit security checks appear as a compact confirmation line (*“🛡️ Automatic security check passed — 1 input filter hardened · Details”*).
2. **Visible & reversible self-healing:** When a runtime or browser error (`POST /__errors`) is automatically healed, it shows up cleanly in both the Health Pill and Time Machine (*“🩺 Self-healed at 14:22: Fixed empty date crash during export · [Inspect] [Undo]”*).
3. **Honest Circuit Breaker:** After 3 unsuccessful heal attempts, the system automatically rolls back to the last healthy version and explains calmly: *“Automatic repair could not resolve this issue. Your site is safely running on the 14:10 version. Click here to fix it together in chat.”*

### Journey 4: Time Machine (Versioning Without Git Anxiety)
- Visual timeline grouped by *Today / Yesterday / Older* with clear origin badges:
  - 💬 **Your request** (titled with the user’s actual prompt!)
  - 🛡️ **Security check** (`[auto-review]`)
  - 🩺 **Self-healing** (`[self-heal]`)
  - 🚀 **Currently live for visitors**
- **Explicit 2-Way Restore Dialog** (eliminates accidental data loss):
  1. **Restore Design & Features Only (Recommended)** — Keeps all user-submitted database entries intact.
  2. **Full Rollback (Including Data Snapshot)** — Atomically restores both code and the database state from that exact moment.
- Displays a quiet reminder that **Cloudron’s automated full backup** runs independently on top.

### Journey 5: Data, Cloudron Mail & Sharing
- **Data & Mail Tab:**
  - Automatically renders the app’s SQLite/PostgreSQL tables in an easy spreadsheet view (search, add/edit rows, **CSV export/import**).
  - Shows **Cloudron Mail activity** (`sendmail` deliveries & `recvmail` incoming messages processed by `/_hooks/mail`) with a 1-click **Send test email** button.
- **Share & AI Tab:**
  - 4 large access cards (*Only me*, *Cloudron Team*, *Password*, *Public*) with context-aware publishing mode defaults.
  - **Bring-Your-Own-CLI switcher** + **2-tier model selector** (*Strong model for building* vs. *Fast/cheap or local Ollama model for security checks & self-healing*) + **Daily Budget slider** + **1-click Encrypted AI Profile Copy**.
  - **Zero Lock-in Export:** Download the entire standalone ALOHA app (code + database + `Dockerfile`) as a ZIP anytime.

---

## 5. Mobile & Tablet Adaptation

- Below `768px`, the split-screen collapses into a clean segmented control: **`[ 💬 Chat | 👁️ Live App ]`** with an unread dot on *Live App* whenever an update finishes.
- Tapping an element in *Click-to-Edit* mode on mobile automatically switches back to the *Chat* tab with the selected element chip attached.

---

## 6. Deliberate Anti-Patterns (What We Exclude)

- ❌ **No VS Code clone as the default screen:** File trees, terminal panes, and git graphs stay strictly inside **Expert Mode**.
- ❌ **No Git jargon in standard flows:** No “merge”, “HEAD”, “rebase”, or raw diffs.
- ❌ **No raw stacktraces in user chat:** Errors are summarized in plain language with one-click repair or automatic rollback.
- ❌ **No hidden AI spend:** Live daily cost vs. budget cap is always visible.
- ❌ **No single-vendor lock-in:** Users can switch CLIs mid-project anytime because `AGENTS.md`, the app folder, and Audit-Git are 100% CLI-agnostic.

---

## 7. Interactive Prototype

Open [`docs/ux-prototype.html`](ux-prototype.html) directly in any modern browser to click through all four tabs, the 3-step onboarding wizard, Click-to-Edit element selection, live self-healing simulation, 2-way Time Machine restore, and Expert Mode.
