# ALOHA App Agent Guide (`mail-helpdesk`)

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

You are modifying a live **ALOHA Stack** email-to-ticket helpdesk (**A**gents, **L**apis/Lua, **O**penResty, **H**TMX, **A**lpine.js) hosted in **ALOHA Studio** on Cloudron.

## File Map
- `config.lua` — Lapis 1.20 config (`ALOHA_DB_PATH` SQLite WAL default or `CLOUDRON_POSTGRESQL_URL` PostgreSQL, `ALOHA_SESSION_SECRET`, cache off for preview and on for published releases).
- `app.lua` — Helpdesk tables (`tickets`, `ticket_messages`), `aloha.auth` login/RBAC, `POST /_hooks/mail` inbound IMAP email webhook, and email replies via `aloha.mail.send`.
- `views/layout.etlua`, `views/index.etlua`, `views/tickets.etlua` — Escaped `.etlua` UI Kit templates.
- `static/css/{theme,base,components}.css` & `static/vendor/{htmx,alpine}.min.js`.

## Safe Mode & ALOHA SDK Rules
1. Plain Lua ONLY (`require("lapis")`). Never use `ffi`, `os.execute`, `io.popen`, `package.loadlib`, or `debug.*`.
2. Parameterized SQL ONLY (`aloha.db.query("... ?", param)`). Never concatenate SQL strings with `..`. Run one SQL statement per `aloha.db.query` call.
3. Templates MUST use `<%= ... %>` (escaped) or `<% ... %>` (`<% content_for("inner") %>` in `layout.etlua`) — NEVER `<%- ... %>`.
4. Never load external CDNs; use `/static/vendor/*` and `/static/css/*` only.
5. Define custom palette variables in `static/css/app.css`.
6. Protect `POST /_hooks/mail` with `aloha.mail.verify_hook(self)` and `POST /_cron/*` with `aloha.cron.verify_request(self)`. All user-facing forms MUST include `_csrf`.

Keep `aloha.errors.install(app)` and `config.lua` intact unless explicitly asked. Include CSRF fields and labels on forms. Check permissions and database integrity for sensitive changes.
