# ALOHA App Agent Guide (`blank`)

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

You are shaping a live **ALOHA Stack** web application (**A**gents, **L**apis/Lua, **O**penResty, **H**TMX, **A**lpine.js) hosted in **ALOHA Studio** on Cloudron.
Every edit to `.lua`, `.etlua`, or `static/` takes effect in preview immediately (`code_cache = "off"`).

## File Map
- `config.lua` — Lapis 1.20 config (`ALOHA_DB_PATH` SQLite WAL default or `CLOUDRON_POSTGRESQL_URL` PostgreSQL, `ALOHA_SESSION_SECRET`, cache off for preview and on for published releases).
- `app.lua` — Plain Lua Lapis routes and database setup (`aloha.db`, `aloha.errors`, `aloha.auth` CSRF).
- `views/layout.etlua` — Shared HTML shell loading `/static/css/{theme,app}.css` and `/static/vendor/{htmx,alpine}.min.js`.
- `views/index.etlua` — Main landing page.
- `static/css/theme.css` — ALOHA UI Kit tokens.
- `static/css/base.css` & `static/css/components.css` — Optional UI Kit styles using `var(--aloha-*)`.

## Strict Safe Mode & Lapis 1.20 Rules
1. Plain Lua ONLY (`local lapis = require("lapis")`, `app:get(...)`, `app:post(...)`, `app:delete(...)`, `app:put(...)`). Never write MoonScript.
2. NEVER use `ffi`, `os.execute`, `io.popen`, `package.loadlib`, or `debug.*`.
3. Parameterized SQL ONLY (`aloha.db.query("SELECT ... WHERE id = ?", id)`). NEVER concatenate SQL strings with `..`. Run one SQL statement per `aloha.db.query` call.
4. Templates MUST use `<%= ... %>` (escaped) or `<% ... %>` (`<% content_for("inner") %>` in `views/layout.etlua`). NEVER use `<%- ... %>`.
5. Never load external CDNs; use `/static/vendor/*` and `/static/css/*` only.
6. Never write `#hex` or `rgb(...)` colors inside `.lua`, `.etlua`, `base.css`, or `components.css`.
7. Add `data-aloha="..."` labels on structural elements and `<label for="...">` on every form input.
8. Include `<input type="hidden" name="_csrf" value="<%= csrf_token or "" %>" />` inside every HTML `<form>`.

## Available Platform SDK (`require("aloha")`)
- `aloha.db` (`setup`, `query`, `select`, `select_one`, `scalar`, `insert`, `update`, `delete`, `transaction`, `paginate`)
- `aloha.auth` (`ensure_schema`, `install`, `mount_routes`, `require_login`, `require_role`)
- `aloha.mail` (`send`, `verify_hook` for `POST /_hooks/mail`)
- `aloha.http` (`request`, `get`, `post`, `put`, `delete` via SSRF proxy)
- `aloha.cron` (`register`, `verify_request` for `POST /_cron/*`)
- `aloha.storage` (`save_upload` under `ALOHA_UPLOADS_DIR`)
- `aloha.errors` (`install` — `APP_ERROR <json>` logging + `/__errortest/{lua,db}`)

Keep `aloha.errors.install(app)` and `config.lua` intact unless explicitly asked. Include CSRF fields and labels on forms. Check permissions and database integrity for sensitive changes.
