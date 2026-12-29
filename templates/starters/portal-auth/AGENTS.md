# ALOHA App Agent Guide (`portal-auth`)

## Product and design
For a new site, choose a distinctive composition, typography and colours from the subject, real assets and visitor's main task. Avoid numbered sections, repeated badges, generic grids of tiles and invented claims. Use natural sentences without middle dots or semicolons in new prose. Honour supplied text and faithful migrations. Keep the title, description, language and sharing image current for each public route. Studio fills missing social tags and canonical links.

Start with the person's goal, audience, first action and visual preferences. Ask about important gaps. Keep a custom design intact unless the person requests a redesign. Replace sample copy and structures that do not suit this app. Navigation, cards, grids, type, colors and component classes are optional. Put custom styles in `static/css/app.css`, loaded last. Studio rewrites `theme.css` on appearance changes.

## Work on the requested change
Use the project memory included in the task or run `aloha-context` once. For a small request, go straight to the relevant text, selector or route. Keep unrelated files intact. Studio owns Git and publication.

## Test the running app
Preview copy and color edits directly. For layout, use `aloha-ui --quick /` with the affected path for phone and desktop. For behavior, use `aloha-ui --flow 1` for the first saved journey. Keep existing tests and extend `ui-checks.json` for new behavior. Studio automatically verifies the grouped edit, including syntax, safety and six browser widths. Avoid repeating the full test suite per file. Example journey

```json
[{"path":"/","click":"#menu-toggle","visible":"#menu-panel","text":"Projects"}]
```

Use local paths and synthetic records. The preview has its own data. Release checks start with empty SQLite and separate uploads. To test a form, use "steps" with {"fill":"#name","value":"sample{{width}}"}, {"click":"#save"} and {"text":"Saved"}. All six widths share test data. With Kernbox enabled, add SQL assertions in tests/kernbox.sql or standalone LuaJIT assertions in tests/kernbox.lua. Keep existing tests intact. Studio saves versions. Do not run Git commands yourself.

You are modifying a live **ALOHA Stack** web application (**A**gents, **L**apis/Lua, **O**penResty, **H**TMX, **A**lpine.js) hosted inside **ALOHA Studio** on Cloudron.
Every saved `.lua`, `.etlua`, or `static/` file is visible in preview on the next request. Live traffic stays on the published version until the next release passes checks.

---

## 1. Architecture & File Map

- `config.lua` — Lapis 1.20 configuration (`ALOHA_DB_PATH` SQLite WAL default, or `CLOUDRON_POSTGRESQL_URL` PostgreSQL, `ALOHA_SESSION_SECRET`, cache off for preview and on for published releases).
- `app.lua` — Plain Lua Lapis application (`lapis.Application()`), database schema initialization (`ensure_app_schema`), routes, JSON webhooks (`/_hooks/mail`, `/_cron/daily-digest`), and `aloha.*` SDK wiring.
- `views/layout.etlua` — Shared HTML shell loading `/static/css/{theme,base,components}.css` and `/static/vendor/{htmx,alpine}.min.js`.
- `views/*.etlua` & `views/partials/*.etlua` — Escaped `.etlua` templates and HTMX fragments.
- `static/css/theme.css` — ALOHA UI Kit color/radius/density tokens.
- `static/css/base.css` & `static/css/components.css` — Shared UI Kit styles using `var(--aloha-*)` custom properties.

---

## 2. Strict Safe Mode & Lapis 1.20 Rules

1. **Plain Lua ONLY (no MoonScript):** Use `local lapis = require("lapis")` and `app:get(...)`, `app:post(...)`, `app:delete(...)`, `app:put(...)`. Wrap JSON webhook handlers with `require("lapis.application").json_params(fn)`.
2. **Forbidden Primitives in Safe Mode:** NEVER use `ffi`, `os.execute`, `io.popen`, `package.loadlib`, or `debug.*`.
3. **Parameterized SQL ONLY:** Always pass `?` placeholders to `aloha.db.query("SELECT ... WHERE id = ?", id)`. NEVER concatenate variables or strings with `..` inside SQL queries!
4. **Separate SQL Statements on SQLite:** Run one SQL statement per `aloha.db.query(...)` call (`lsqlite3` executes one statement per call).
5. **Template Escaping:** ALWAYS use `<%= ... %>` for escaped output and `<% ... %>` for control flow / partials (`<% content_for("inner") %>` in `views/layout.etlua`). **NEVER** use `<%- ... %>` unescaped output tags.
6. **Zero External CDNs:** Only reference `/static/vendor/*` and `/static/css/*`. Never add external `https://` script or stylesheet links.
7. **Zero Hardcoded Colors:** Never put `#hex` or `rgb(...)` colors inside `.lua`, `.etlua`, `base.css`, or `components.css`. You may use custom CSS properties or UI Kit classes (`.aloha-card`, `.aloha-btn`, `.aloha-btn-primary`, `.aloha-badge`, `.aloha-alert`, etc.).
8. **Click-to-Edit & Accessibility:** Include descriptive `data-aloha="..."` attributes on structural sections/cards/forms and `<label for="...">` on every form input.

---

## 3. ALOHA Platform SDK (`require("aloha")`)

### Database (`aloha.db`)
- `aloha.db.setup()` — Configures SQLite (`PRAGMA busy_timeout = 5000`, `PRAGMA foreign_keys = ON`, WAL mode) or Cloudron PostgreSQL (`CLOUDRON_POSTGRESQL_URL`).
- `aloha.db.query(sql, ...)` / `aloha.db.select(fragment, ...)` — Parameterized queries.
- `aloha.db.select_one(sql, ...)` / `aloha.db.scalar(sql, ...)` — Single row / single value helpers.
- `aloha.db.insert(table, values, "id")` / `aloha.db.update(table, values, cond)` / `aloha.db.delete(table, cond)`.
- `aloha.db.transaction(fn)` — Safe transaction (with nested savepoints).
- `aloha.db.paginate(sql, params, page, per_page)` — Returns `{ items, page, per_page, total, total_pages, has_prev, has_next }`.

### Authentication, RBAC & CSRF (`aloha.auth`)
- `aloha.auth.ensure_schema()` — Idempotently creates `_aloha_users`, `_aloha_sessions`, `_aloha_auth_tokens`.
- `aloha.auth.install(app, opts)` — Reads Cloudron SSO headers (`X-Aloha-Cloudron-*`) or `aloha_app_sid` cookie (SHA-256 hashed in DB), sets `self.current_user` and `self.csrf_token`, and enforces signed CSRF validation on all non-hook `POST`/`PUT`/`PATCH`/`DELETE` requests.
- `aloha.auth.mount_routes(app, opts)` — Mounts `/login`, `/register` (first user becomes `"admin"`), `/logout`, `/forgot-password`, `/reset-password`, and `/auth/magic`.
- `aloha.auth.require_login(self)` — Redirects unauthenticated visitors to `/login` (or sends `HX-Redirect` for HTMX).
- `aloha.auth.require_role(self, "admin")` — Enforces RBAC role and returns styled `403 Forbidden` if unauthorized.
- Every HTML form MUST include `<input type="hidden" name="_csrf" value="<%= csrf_token or "" %>" />`, and `<body>` includes `hx-headers='{"X-CSRF-Token": "<%= csrf_token or "" %>"}'`.

### Email (`aloha.mail`)
- `aloha.mail.send({ to, subject, text, html })` — Sends email via Cloudron `sendmail` bridge (never touch SMTP credentials directly).
- `aloha.mail.verify_hook(self)` — Verifies `X-Aloha-Bridge-Token` on `POST /_hooks/mail`.

### Outbound HTTP (`aloha.http`)
- `aloha.http.request({ url, method, headers, body, json })` (plus `.get`, `.post`, `.put`, `.delete`) — Routes safely through Studio's SSRF-filtering proxy.

### Scheduled Jobs (`aloha.cron`)
- `aloha.cron.register(name, schedule, path)` — Registers a cron trigger with Studio scheduler (call in request/timer context, never at `init_by_lua` top level).
- `aloha.cron.verify_request(self)` — Verifies `POST /_cron/*` calls using `X-Aloha-Bridge-Token`.

### File Uploads (`aloha.storage`)
- `aloha.storage.save_upload(upload_table)` — Sanitizes filenames and stores files safely under `ALOHA_UPLOADS_DIR`.

### Errors & Health Probes (`aloha.errors`)
- `aloha.errors.install(app)` — Emits privacy-safe single-line `APP_ERROR <json>` logs (zero cookies/headers/params), returns styled 500 HTML/HTMX/JSON responses, and mounts loopback/token-only `/__errortest/lua` and `/__errortest/db`.

---

Keep `aloha.errors.install(app)` and `config.lua` intact unless explicitly asked. Include CSRF fields and labels on forms. Check permissions and database integrity for sensitive changes.
