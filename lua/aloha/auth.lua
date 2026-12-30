local db = require("aloha.db")
local bridge = require("aloha.bridge")
local mail = require("aloha.mail")
local util = require("aloha.util")

local M = {}

local DEFAULT_SESSION_TTL = 7 * 24 * 60 * 60 -- 7 days
local RESET_TOKEN_TTL = 60 * 60 -- 1 hour
local MAGIC_TOKEN_TTL = 15 * 60 -- 15 minutes

local schema_ready = false
local pending_schema = false

local function configured_secret(value)
  return type(value) == "string" and util.trim(value) ~= "" and value ~= "please-change-me"
end

local function get_secret(opts)
  if opts and configured_secret(opts.secret) then
    return opts.secret
  end
  local env_secret = os.getenv("ALOHA_SESSION_SECRET")
  if configured_secret(env_secret) then
    return env_secret
  end
  error("Configure ALOHA_SESSION_SECRET before enabling authentication")
end

local function sanitize_user(row)
  if type(row) ~= "table" then
    return nil
  end
  return {
    id = tonumber(row.id),
    email = row.email,
    display_name = row.display_name or "",
    role = row.role or "member",
    email_verified = tonumber(row.email_verified) or 0,
    disabled = tonumber(row.disabled) or 0,
    created_at = row.created_at,
    last_login_at = row.last_login_at,
    auth_source = row.auth_source or "session",
  }
end

local function create_schema_statements()
  if db.is_postgres() then
    db.query([[
      CREATE TABLE IF NOT EXISTS _aloha_users (
        id SERIAL PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'member',
        email_verified INTEGER NOT NULL DEFAULT 0,
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        last_login_at TEXT
      )
    ]])
    db.query([[
      CREATE TABLE IF NOT EXISTS _aloha_sessions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES _aloha_users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        csrf_token TEXT NOT NULL,
        expires_at BIGINT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT
      )
    ]])
    db.query([[
      CREATE TABLE IF NOT EXISTS _aloha_auth_tokens (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES _aloha_users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        purpose TEXT NOT NULL,
        expires_at BIGINT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      )
    ]])
  else
    db.query([[
      CREATE TABLE IF NOT EXISTS _aloha_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL DEFAULT '',
        password_hash TEXT NOT NULL DEFAULT '',
        role TEXT NOT NULL DEFAULT 'member',
        email_verified INTEGER NOT NULL DEFAULT 0,
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        last_login_at TEXT
      )
    ]])
    db.query([[
      CREATE TABLE IF NOT EXISTS _aloha_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES _aloha_users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        csrf_token TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT
      )
    ]])
    db.query([[
      CREATE TABLE IF NOT EXISTS _aloha_auth_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES _aloha_users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        purpose TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      )
    ]])
  end

  db.query("CREATE INDEX IF NOT EXISTS idx_aloha_sessions_token_hash ON _aloha_sessions(token_hash)")
  db.query("CREATE INDEX IF NOT EXISTS idx_aloha_sessions_user_id ON _aloha_sessions(user_id)")
  db.query("CREATE INDEX IF NOT EXISTS idx_aloha_auth_tokens_hash ON _aloha_auth_tokens(token_hash)")
  db.query("CREATE INDEX IF NOT EXISTS idx_aloha_users_email ON _aloha_users(email)")
end

function M.ensure_schema()
  if schema_ready then return true end
  db.setup()
  if ngx and ngx.get_phase and ngx.get_phase() == "init" and db.is_postgres() then
    pending_schema = true
    return true
  end
  create_schema_statements()
  schema_ready = true
  pending_schema = false
  return true
end

local function ensure_schema_if_pending()
  if pending_schema and not (ngx and ngx.get_phase and ngx.get_phase() == "init") then
    create_schema_statements()
    schema_ready = true
    pending_schema = false
  end
end

function M.random_token(n_bytes)
  local bytes = math.max(16, math.floor(tonumber(n_bytes) or 32))
  if bridge.is_configured() then
    local res, err = bridge.post("/internal/crypto/random-token", { bytes = bytes })
    if res and type(res.token) == "string" and res.token ~= "" then
      return res.token
    end
    return nil, err or "bridge random-token failed"
  end
  return util.random_hex(bytes)
end

local function pbkdf2_hash(password, salt_hex, iterations)
  local kdf = require("openssl.kdf")
  local salt = salt_hex or util.random_hex(16)
  local iter = iterations or 100000
  local derived = kdf.derive({
    type = "PBKDF2",
    md = "sha256",
    pass = tostring(password),
    salt = salt,
    iter = iter,
    outlen = 32,
  })
  return "pbkdf2-sha256$" .. tostring(iter) .. "$" .. salt .. "$" .. util.to_hex(derived)
end

local function pbkdf2_verify(password, stored_hash)
  local iter_s, salt, expected_hex = stored_hash:match("^pbkdf2%-sha256%$(%d+)%$([^$]+)%$([0-9a-fA-F]+)$")
  if not iter_s or not salt or not expected_hex then
    return false
  end
  local computed = pbkdf2_hash(password, salt, tonumber(iter_s))
  return util.constant_time_equals(computed, stored_hash)
end

function M.hash_password(password)
  if type(password) ~= "string" or password == "" then
    return nil, "password must be a non-empty string"
  end
  if bridge.is_configured() then
    local res, err = bridge.post("/internal/crypto/hash-password", { password = password })
    if res then
      local hash = res.hash or res.password_hash or res.passwordHash
      if type(hash) == "string" and hash ~= "" then
        return hash
      end
    end
    return nil, err or "bridge hash-password failed"
  end
  return pbkdf2_hash(password)
end

function M.verify_password(password, stored_hash)
  if type(password) ~= "string" or password == "" or type(stored_hash) ~= "string" or stored_hash == "" then
    return false
  end
  if stored_hash:match("^pbkdf2%-sha256%$") then
    return pbkdf2_verify(password, stored_hash)
  end
  if bridge.is_configured() then
    local res, err = bridge.post("/internal/crypto/verify-password", {
      password = password,
      hash = stored_hash,
    })
    if not res then
      return false, err
    end
    if res.valid ~= nil then
      return res.valid == true
    end
    if res.verified ~= nil then
      return res.verified == true
    end
    if res.match ~= nil then
      return res.match == true
    end
    return false
  end
  return false, "bridge unavailable for scrypt password verification"
end

function M.check_rate_limit(self_or_key, action_or_limit, subject_or_window, opts)
  if not bridge.is_configured() then
    return false, 60
  end
  local key, action_str, ip, sub, limit, window_seconds
  if type(self_or_key) == "string" then
    key = self_or_key
    action_str = key:match("^([^:]+)") or "rate_limit"
    ip = ""
    sub = ""
    if type(action_or_limit) == "table" then
      limit = tonumber(action_or_limit.limit) or 10
      window_seconds = tonumber(action_or_limit.window_seconds) or 900
    else
      limit = tonumber(action_or_limit) or 10
      window_seconds = tonumber(subject_or_window) or 900
    end
  else
    opts = opts or {}
    ip = util.client_ip(self_or_key)
    sub = util.trim(subject_or_window or ""):lower()
    action_str = tostring(action_or_limit or "auth")
    key = action_str .. ":" .. tostring(ip) .. ":" .. sub
    limit = tonumber(opts.limit) or 10
    window_seconds = tonumber(opts.window_seconds) or 900
  end
  local res, err = bridge.post("/internal/auth/rate-limit", {
    key = key,
    action = action_str,
    ip = ip,
    subject = sub,
    limit = limit,
    windowSeconds = window_seconds,
  })
  if not res then
    if ngx and ngx.log and ngx.WARN then
      ngx.log(ngx.WARN, "aloha.auth rate-limit check failed: " .. tostring(err))
    end
    return false, 60
  end
  if res.allowed ~= true then
    if tonumber(res.retryAfterMs) then
      return false, math.max(1, math.ceil(tonumber(res.retryAfterMs) / 1000))
    end
    return false, tonumber(res.retry_after or res.retryAfter) or 60
  end
  return true
end

local function sign_csrf_token(nonce, secret)
  local sig = util.hmac_sha256_hex(secret, "csrf:" .. tostring(nonce))
  return tostring(nonce) .. "." .. sig
end

local function verify_signed_csrf_token(token, secret)
  if type(token) ~= "string" or token == "" then
    return false
  end
  local nonce, sig = token:match("^([%w_%-]+)%.([0-9a-fA-F]+)$")
  if not nonce or not sig then
    return false
  end
  local expected = util.hmac_sha256_hex(secret, "csrf:" .. nonce)
  return util.constant_time_equals(sig:lower(), expected)
end

function M.find_user_by_email(email)
  local norm = util.trim(email):lower()
  if norm == "" then
    return nil
  end
  return db.select_one(
    "SELECT id, email, display_name, password_hash, role, email_verified, disabled, created_at, last_login_at FROM _aloha_users WHERE email = ?",
    norm
  )
end

function M.find_user_by_id(id)
  local uid = tonumber(id)
  if not uid then
    return nil
  end
  local row = db.select_one(
    "SELECT id, email, display_name, role, email_verified, disabled, created_at, last_login_at FROM _aloha_users WHERE id = ?",
    uid
  )
  return sanitize_user(row)
end

function M.list_users()
  return db.query(
    "SELECT id, email, display_name, role, email_verified, disabled, created_at, last_login_at FROM _aloha_users ORDER BY id ASC"
  )
end

function M.create_user(params)
  M.ensure_schema()
  local email = util.trim(params and params.email):lower()
  local password = params and params.password or ""
  local display_name = util.trim(params and params.display_name)
  if display_name == "" and email ~= "" then
    display_name = email:match("^([^@]+)") or "Member"
  end

  if not email:match("^[^%s@]+@[^%s@]+%.[^%s@]+$") then
    return nil, "Please enter a valid email address."
  end
  if #password < 8 then
    return nil, "Password must be at least 8 characters long."
  end

  local password_hash, herr = M.hash_password(password)
  if not password_hash then
    return nil, herr or "Could not secure password."
  end

  local now_iso = util.utc_now_iso()
  local created, cerr = db.transaction(function()
    local existing = M.find_user_by_email(email)
    if existing then
      return nil, "An account with this email already exists."
    end
    local count = tonumber(db.scalar("SELECT COUNT(*) AS cnt FROM _aloha_users")) or 0
    local role = (params and params.role) or (count == 0 and "admin" or "member")
    local res = db.insert("_aloha_users", {
      email = email,
      display_name = display_name,
      password_hash = password_hash,
      role = role,
      email_verified = (params and params.email_verified) and 1 or 0,
      disabled = 0,
      created_at = now_iso,
    }, "id")
    local new_id = res and res[1] and res[1].id
    return M.find_user_by_id(new_id)
  end)

  return created, cerr
end

function M.create_session(self, user_id, opts)
  opts = opts or {}
  local ttl = tonumber(opts.session_ttl) or DEFAULT_SESSION_TTL
  local raw_sid, err1 = M.random_token(32)
  if not raw_sid then
    return nil, err1
  end
  local csrf_tok, err2 = M.random_token(24)
  if not csrf_tok then
    return nil, err2
  end
  local token_hash = util.sha256_hex(raw_sid)
  local now = os.time()
  local now_iso = util.utc_now_iso(now)
  local expires_at = now + ttl

  db.insert("_aloha_sessions", {
    user_id = tonumber(user_id),
    token_hash = token_hash,
    csrf_token = csrf_tok,
    expires_at = expires_at,
    created_at = now_iso,
    last_seen_at = now_iso,
  })

  if self and self.cookies then
    self.cookies.aloha_app_sid = raw_sid
    self.csrf_token = csrf_tok
  end

  return {
    sid = raw_sid,
    csrf_token = csrf_tok,
    expires_at = expires_at,
  }
end

function M.revoke_user_sessions(user_id)
  local uid = tonumber(user_id)
  if not uid then
    return 0
  end
  local res = db.delete("_aloha_sessions", { user_id = uid })
  return res and res.affected_rows or 0
end

local function resolve_cloudron_sso(self, opts)
  if os.getenv("ALOHA_TRUST_ROUTER_HEADERS") ~= "1" then return nil end
  local headers = self.req and self.req.headers
  local sso_email = util.header_value(headers, "x-aloha-cloudron-email")
  if type(sso_email) ~= "string" or util.trim(sso_email) == "" then
    return nil
  end
  local email = util.trim(sso_email):lower()
  local sso_user = util.trim(util.header_value(headers, "x-aloha-cloudron-user") or "")
  local sso_name = util.trim(util.header_value(headers, "x-aloha-cloudron-name") or "")
  local sso_role = util.trim(util.header_value(headers, "x-aloha-cloudron-role") or ""):lower()

  local display_name = sso_name ~= "" and sso_name or (sso_user ~= "" and sso_user or (email:match("^([^@]+)") or "Member"))

  if not schema_ready then
    M.ensure_schema()
  end

  local user = db.transaction(function()
    local existing = M.find_user_by_email(email)
    local now_iso = util.utc_now_iso()
    if existing then
      if tonumber(existing.disabled) == 1 then
        return { _disabled = true }
      end
      local updates = {}
      if tostring(existing.last_login_at):sub(1, 16) ~= now_iso:sub(1, 16) then
        updates.last_login_at = now_iso
      end
      if sso_name ~= "" and existing.display_name ~= sso_name then
        updates.display_name = sso_name
      end
      if sso_role == "admin" and existing.role ~= "admin" then
        updates.role = "admin"
      elseif sso_role == "member" and existing.role ~= "member" then
        updates.role = "member"
      end
      if not next(updates) then
        local current = sanitize_user(existing)
        current.auth_source = "cloudron_sso"
        return current
      end
      db.update("_aloha_users", updates, { id = existing.id })
      local refreshed = M.find_user_by_id(existing.id)
      if refreshed then
        refreshed.auth_source = "cloudron_sso"
      end
      return refreshed
    end

    local total = tonumber(db.scalar("SELECT COUNT(*) AS cnt FROM _aloha_users")) or 0
    local role = "member"
    if sso_role == "admin" then
      role = "admin"
    elseif sso_role ~= "member" and total == 0 then
      role = "admin"
    end
    local res = db.insert("_aloha_users", {
      email = email,
      display_name = display_name,
      password_hash = "",
      role = role,
      email_verified = 1,
      disabled = 0,
      created_at = now_iso,
      last_login_at = now_iso,
    }, "id")
    local new_id = res and res[1] and res[1].id
    local created = M.find_user_by_id(new_id)
    if created then
      created.auth_source = "cloudron_sso"
    end
    return created
  end)

  if user and user._disabled then
    return nil
  end
  return user
end

local function resolve_cookie_session(self)
  local raw_sid = self.cookies and self.cookies.aloha_app_sid
  if type(raw_sid) ~= "string" or raw_sid == "" then
    return nil, nil
  end

  local token_hash = util.sha256_hex(raw_sid)
  local now = os.time()

  local ok, row = pcall(db.select_one, [[
    SELECT
      s.id AS session_id,
      s.csrf_token AS session_csrf_token,
      s.expires_at AS session_expires_at,
      u.id AS id,
      u.email AS email,
      u.display_name AS display_name,
      u.role AS role,
      u.email_verified AS email_verified,
      u.disabled AS disabled,
      u.created_at AS created_at,
      u.last_login_at AS last_login_at
    FROM _aloha_sessions s
    INNER JOIN _aloha_users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0
  ]], token_hash, now)

  if not ok or type(row) ~= "table" then
    return nil, nil
  end

  local user = sanitize_user(row)
  user.auth_source = "session"
  local session = {
    id = tonumber(row.session_id),
    csrf_token = row.session_csrf_token,
    expires_at = tonumber(row.session_expires_at),
  }
  return user, session
end

local function is_csrf_exempt(path, opts)
  if type(path) ~= "string" then
    return false
  end
  if path:match("^/_hooks/") or path:match("^/_cron/") or path == "/__errors" or path:match("^/__errortest/") then
    return true
  end
  if opts and type(opts.csrf_exempt_paths) == "table" then
    for _, exempt in ipairs(opts.csrf_exempt_paths) do
      if path == exempt or (exempt:sub(-1) == "*" and path:sub(1, #exempt - 1) == exempt:sub(1, -2)) then
        return true
      end
    end
  end
  return false
end

local function render_auth_shell(opts)
  local site_name = util.escape_html(opts.site_name or os.getenv("ALOHA_SITE_NAME") or "ALOHA App")
  local page_title = util.escape_html(opts.title or site_name)
  local csrf_escaped = util.escape_html(opts.csrf_token or "")
  local body_html = opts.body_html or ""

  local parts = {
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="UTF-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    "  <title>" .. page_title .. " · " .. site_name .. "</title>",
    '  <link rel="stylesheet" href="/static/css/theme.css" />',
    '  <link rel="stylesheet" href="/static/css/base.css" />',
    '  <link rel="stylesheet" href="/static/css/components.css" />',
    '  <script src="/static/vendor/htmx.min.js" defer></script>',
    '  <script src="/static/vendor/alpine.min.js" defer></script>',
    "</head>",
    '<body hx-headers=\'{"X-CSRF-Token": "' .. csrf_escaped .. '"}\'>',
    '  <header class="aloha-nav" data-aloha="Navigation Bar">',
    '    <div class="aloha-shell aloha-nav-inner">',
    '      <a href="/" class="aloha-brand">',
    '        <span class="aloha-avatar" aria-hidden="true">' .. util.escape_html((opts.site_name or os.getenv("ALOHA_SITE_NAME") or "A"):sub(1, 1):upper()) .. "</span>",
    "        <span>" .. site_name .. "</span>",
    "      </a>",
    '      <nav class="aloha-nav-links" aria-label="Authentication navigation">',
    '        <a href="/">Home</a>',
    '        <a href="/login">Sign In</a>',
    '        <a href="/register" class="aloha-btn aloha-btn-primary aloha-btn-sm">Create Account</a>',
    "      </nav>",
    "    </div>",
    "  </header>",
    '  <main class="aloha-auth-shell" data-aloha="Auth Workspace">',
    body_html,
    "  </main>",
    "</body>",
    "</html>",
  }
  return table.concat(parts, "\n")
end

local function render_alert_html(kind, message)
  if not message or message == "" then
    return ""
  end
  local cls = "aloha-alert-info"
  if kind == "danger" or kind == "error" then
    cls = "aloha-alert-danger"
  elseif kind == "success" then
    cls = "aloha-alert-success"
  elseif kind == "warning" then
    cls = "aloha-alert-warning"
  end
  return '<div class="aloha-alert ' .. cls .. '" role="alert" data-aloha="Status Alert">' .. util.escape_html(message) .. "</div>"
end

local function render_csrf_error_response(self)
  if util.accepts_json(self) then
    return {
      status = 403,
      layout = false,
      json = { error = "Forbidden: invalid or missing CSRF token", status = 403 },
    }
  end
  if util.is_htmx(self) then
    return {
      status = 403,
      layout = false,
      content_type = "text/html; charset=utf-8",
      '<div class="aloha-alert aloha-alert-danger" role="alert" data-aloha="CSRF Error">Your session token expired or was invalid. Please reload the page and try again.</div>',
    }
  end
  local card = table.concat({
    '<section class="aloha-card aloha-auth-card" data-aloha="CSRF Verification Card">',
    '  <div class="aloha-stack">',
    '    <span class="aloha-badge aloha-badge-danger">HTTP 403</span>',
    "    <h1>Security check failed</h1>",
    '    <p class="aloha-muted">This request was missing a valid security token (CSRF). Please go back, refresh the page, and submit the form again.</p>',
    '    <div class="aloha-row">',
    '      <a href="/login" class="aloha-btn aloha-btn-primary">Back to Sign In</a>',
    '      <a href="/" class="aloha-btn aloha-btn-ghost">Home</a>',
    "    </div>",
    "  </div>",
    "</section>",
  }, "\n")
  return {
    status = 403,
    layout = false,
    content_type = "text/html; charset=utf-8",
    render_auth_shell({
      title = "Security Check Failed",
      csrf_token = self.csrf_token or "",
      body_html = card,
    }),
  }
end

local function render_forbidden_response(self, required_role)
  if util.accepts_json(self) then
    return {
      status = 403,
      layout = false,
      json = {
        error = "Forbidden",
        required_role = required_role,
        status = 403,
      },
    }
  end
  if util.is_htmx(self) then
    return {
      status = 403,
      layout = false,
      content_type = "text/html; charset=utf-8",
      '<div class="aloha-alert aloha-alert-danger" role="alert" data-aloha="Access Denied Notice">You do not have permission to access this area.</div>',
    }
  end
  local role_text = required_role and ("Requires the <strong>" .. util.escape_html(tostring(required_role)) .. "</strong> role.") or "You do not have permission to view this page."
  local card = table.concat({
    '<section class="aloha-card aloha-auth-card" data-aloha="Access Denied Card">',
    '  <div class="aloha-stack">',
    '    <span class="aloha-badge aloha-badge-danger">HTTP 403</span>',
    "    <h1>Access denied</h1>",
    '    <p class="aloha-muted">' .. role_text .. "</p>",
    '    <div class="aloha-row">',
    '      <a href="/dashboard" class="aloha-btn aloha-btn-primary">Go to Dashboard</a>',
    '      <a href="/" class="aloha-btn aloha-btn-ghost">Home</a>',
    "    </div>",
    "  </div>",
    "</section>",
  }, "\n")
  return {
    status = 403,
    layout = false,
    content_type = "text/html; charset=utf-8",
    render_auth_shell({
      title = "Access Denied",
      csrf_token = self.csrf_token or "",
      body_html = card,
    }),
  }
end

function M.install(app, opts)
  if not app then
    error("aloha.auth.install requires a Lapis Application instance")
  end
  opts = type(opts) == "table" and opts or {}

  if app._aloha_auth_installed then
    return app
  end
  local secret = get_secret(opts)
  app._aloha_auth_installed = true
  app._aloha_auth_opts = opts
  local session_ttl = tonumber(opts.session_ttl) or DEFAULT_SESSION_TTL

  app.cookie_attributes = function(req, name, value)
    local headers = req and req.req and req.req.headers
    local proto = (os.getenv("ALOHA_TRUST_ROUTER_HEADERS") == "1" and util.header_value(headers, "x-aloha-external-proto"))
      or ((os.getenv("ALOHA_LIVE_ORIGIN") or ""):match("^(https?)://"))
      or (req and req.req and req.req.scheme)
      or (ngx and ngx.var and ngx.var.scheme)
    local first_proto = type(proto) == "string" and proto:lower():match("^%s*([^,%s]+)") or ""
    local is_https = first_proto == "https"

    local parts = { "Path=/", "HttpOnly", "SameSite=Lax" }
    if is_https then
      parts[#parts + 1] = "Secure"
    end
    if value == "" or value == false then
      parts[#parts + 1] = "Max-Age=0"
      parts[#parts + 1] = "Expires=Thu, 01 Jan 1970 00:00:00 GMT"
    elseif name == "aloha_app_sid" then
      parts[#parts + 1] = "Max-Age=" .. tostring(session_ttl)
    end
    return table.concat(parts, "; ")
  end

  app:before_filter(function(self)
    ensure_schema_if_pending()

    local user = resolve_cloudron_sso(self, opts)
    local session = nil
    if not user then
      user, session = resolve_cookie_session(self)
    end

    self.current_user = user
    self.current_session = session

    if session and type(session.csrf_token) == "string" and session.csrf_token ~= "" then
      self.csrf_token = session.csrf_token
    else
      local cookie_csrf = self.cookies and self.cookies.aloha_csrf
      if verify_signed_csrf_token(cookie_csrf, secret) then
        self.csrf_token = cookie_csrf
      else
        local method = (self.req and self.req.method or "GET"):upper()
        if method == "GET" or method == "HEAD" or method == "OPTIONS" then
          local nonce = util.random_hex(24)
          local signed = sign_csrf_token(nonce, secret)
          self.cookies.aloha_csrf = signed
          self.csrf_token = signed
        else
          self.csrf_token = nil
        end
      end
    end

    local method = (self.req and self.req.method or "GET"):upper()
    if method == "POST" or method == "PUT" or method == "PATCH" or method == "DELETE" then
      local path = (self.req and self.req.parsed_url and self.req.parsed_url.path) or "/"
      if not is_csrf_exempt(path, opts) then
        local submitted = (self.params and self.params._csrf)
          or util.header_value(self.req and self.req.headers, "x-csrf-token")
        if type(self.csrf_token) ~= "string"
          or self.csrf_token == ""
          or type(submitted) ~= "string"
          or not util.constant_time_equals(submitted, self.csrf_token)
        then
          self:write(render_csrf_error_response(self))
          return
        end
      end
    end
  end)

  return app
end

local function check_require_login(self, opts)
  if self.current_user then
    return nil
  end
  local login_path = (opts and opts.login_path)
    or (self.app and self.app._aloha_auth_opts and self.app._aloha_auth_opts.login_path)
    or "/login"

  if util.is_htmx(self) then
    return {
      status = 200,
      layout = false,
      headers = {
        ["HX-Redirect"] = login_path,
      },
      "",
    }
  end

  if util.accepts_json(self) then
    return {
      status = 401,
      layout = false,
      json = { error = "Authentication required", status = 401 },
    }
  end

  return {
    redirect_to = login_path,
    status = 302,
  }
end

function M.require_login(self_or_fn, opts)
  if type(self_or_fn) == "function" then
    local handler = self_or_fn
    return function(self)
      local denied = check_require_login(self, opts)
      if denied then
        return denied
      end
      return handler(self)
    end
  end
  return check_require_login(self_or_fn, opts)
end

local function role_matches(user_role, required)
  if type(required) == "table" then
    for _, r in ipairs(required) do
      if user_role == r then
        return true
      end
    end
    return false
  end
  return user_role == required
end

function M.require_role(self_or_role, role_or_fn)
  if type(self_or_role) == "string" or (type(self_or_role) == "table" and type(role_or_fn) == "function") then
    local required = self_or_role
    local handler = role_or_fn
    return function(self)
      local denied = M.require_role(self, required)
      if denied then
        return denied
      end
      return handler(self)
    end
  end

  local self = self_or_role
  local role = role_or_fn
  local login_denied = check_require_login(self)
  if login_denied then
    return login_denied
  end
  if not role_matches(self.current_user.role, role) then
    local label = type(role) == "table" and table.concat(role, ", ") or tostring(role)
    return render_forbidden_response(self, label)
  end
  return nil
end

local function render_login_page(self, opts, alert_kind, alert_msg, email_val, status_code)
  local next_path = util.safe_redirect_path(self.params and self.params.next, "")
  local alert_html = render_alert_html(alert_kind, alert_msg)
  local next_input = next_path ~= "" and ('<input type="hidden" name="next" value="' .. util.escape_html(next_path) .. '" />') or ""

  local body_html = table.concat({
    '<section class="aloha-card aloha-auth-card" data-aloha="Sign-In Card">',
    '  <div class="aloha-stack">',
    "    <div>",
    "      <h1>Sign in</h1>",
    '      <p class="aloha-muted">Enter your email and password to continue.</p>',
    "    </div>",
    alert_html,
    '    <form method="post" action="/login" class="aloha-stack" data-aloha="Sign-In Form">',
    '      <input type="hidden" name="_csrf" value="' .. util.escape_html(self.csrf_token or "") .. '" />',
    next_input,
    '      <div class="aloha-field">',
    '        <label for="login-email">Email address</label>',
    '        <input id="login-email" name="email" type="email" autocomplete="email" required value="' .. util.escape_html(email_val or "") .. '" placeholder="you@example.com" />',
    "      </div>",
    '      <div class="aloha-field">',
    '        <div class="aloha-between">',
    '          <label for="login-password">Password</label>',
    '          <a href="/forgot-password" class="aloha-help">Forgot password?</a>',
    "        </div>",
    '        <input id="login-password" name="password" type="password" autocomplete="current-password" required placeholder="••••••••" />',
    "      </div>",
    '      <button type="submit" class="aloha-btn aloha-btn-primary">Sign In</button>',
    "    </form>",
    '    <hr class="aloha-divider" />',
    '    <div class="aloha-stack aloha-stack-sm">',
    '      <a href="/auth/magic" class="aloha-btn aloha-btn-ghost">Sign in with a Magic Email Link</a>',
    '      <p class="aloha-help">New here? <a href="/register">Create an account</a></p>',
    "    </div>",
    "  </div>",
    "</section>",
  }, "\n")

  return {
    status = status_code or 200,
    layout = false,
    content_type = "text/html; charset=utf-8",
    render_auth_shell({
      title = "Sign In",
      site_name = opts.site_name,
      csrf_token = self.csrf_token or "",
      body_html = body_html,
    }),
  }
end

local function render_register_page(self, opts, alert_kind, alert_msg, name_val, email_val, status_code)
  local alert_html = render_alert_html(alert_kind, alert_msg)
  local body_html = table.concat({
    '<section class="aloha-card aloha-auth-card" data-aloha="Create Account Card">',
    '  <div class="aloha-stack">',
    "    <div>",
    "      <h1>Create account</h1>",
    '      <p class="aloha-muted">The first registered user becomes the site administrator.</p>',
    "    </div>",
    alert_html,
    '    <form method="post" action="/register" class="aloha-stack" data-aloha="Registration Form">',
    '      <input type="hidden" name="_csrf" value="' .. util.escape_html(self.csrf_token or "") .. '" />',
    '      <div class="aloha-field">',
    '        <label for="register-name">Display name</label>',
    '        <input id="register-name" name="display_name" type="text" autocomplete="name" required value="' .. util.escape_html(name_val or "") .. '" placeholder="Alex Rivera" />',
    "      </div>",
    '      <div class="aloha-field">',
    '        <label for="register-email">Email address</label>',
    '        <input id="register-email" name="email" type="email" autocomplete="email" required value="' .. util.escape_html(email_val or "") .. '" placeholder="you@example.com" />',
    "      </div>",
    '      <div class="aloha-field">',
    '        <label for="register-password">Password</label>',
    '        <input id="register-password" name="password" type="password" autocomplete="new-password" minlength="8" required placeholder="At least 8 characters" />',
    '        <span class="aloha-help">Use at least 8 characters.</span>',
    "      </div>",
    '      <button type="submit" class="aloha-btn aloha-btn-primary">Create Account</button>',
    "    </form>",
    '    <p class="aloha-help">Already have an account? <a href="/login">Sign in</a></p>',
    "  </div>",
    "</section>",
  }, "\n")

  return {
    status = status_code or 200,
    layout = false,
    content_type = "text/html; charset=utf-8",
    render_auth_shell({
      title = "Create Account",
      site_name = opts.site_name,
      csrf_token = self.csrf_token or "",
      body_html = body_html,
    }),
  }
end

local function render_forgot_page(self, opts, alert_kind, alert_msg, email_val, status_code)
  local alert_html = render_alert_html(alert_kind, alert_msg)
  local body_html = table.concat({
    '<section class="aloha-card aloha-auth-card" data-aloha="Forgot Password Card">',
    '  <div class="aloha-stack">',
    "    <div>",
    "      <h1>Reset your password</h1>",
    '      <p class="aloha-muted">Enter your email address and we will send a one-time reset link.</p>',
    "    </div>",
    alert_html,
    '    <form method="post" action="/forgot-password" class="aloha-stack" data-aloha="Forgot Password Form">',
    '      <input type="hidden" name="_csrf" value="' .. util.escape_html(self.csrf_token or "") .. '" />',
    '      <div class="aloha-field">',
    '        <label for="forgot-email">Email address</label>',
    '        <input id="forgot-email" name="email" type="email" autocomplete="email" required value="' .. util.escape_html(email_val or "") .. '" placeholder="you@example.com" />',
    "      </div>",
    '      <button type="submit" class="aloha-btn aloha-btn-primary">Send Reset Link</button>',
    "    </form>",
    '    <p class="aloha-help"><a href="/login">Back to Sign In</a></p>',
    "  </div>",
    "</section>",
  }, "\n")

  return {
    status = status_code or 200,
    layout = false,
    content_type = "text/html; charset=utf-8",
    render_auth_shell({
      title = "Forgot Password",
      site_name = opts.site_name,
      csrf_token = self.csrf_token or "",
      body_html = body_html,
    }),
  }
end

local function render_reset_page(self, opts, token_val, alert_kind, alert_msg, invalid_token, status_code)
  local alert_html = render_alert_html(alert_kind, alert_msg)
  local form_html
  if invalid_token then
    form_html = table.concat({
      '<div class="aloha-row">',
      '  <a href="/forgot-password" class="aloha-btn aloha-btn-primary">Request a New Link</a>',
      '  <a href="/login" class="aloha-btn aloha-btn-ghost">Back to Sign In</a>',
      "</div>",
    }, "\n")
  else
    form_html = table.concat({
      '<form method="post" action="/reset-password" class="aloha-stack" data-aloha="Reset Password Form">',
      '  <input type="hidden" name="_csrf" value="' .. util.escape_html(self.csrf_token or "") .. '" />',
      '  <input type="hidden" name="token" value="' .. util.escape_html(token_val or "") .. '" />',
      '  <div class="aloha-field">',
      '    <label for="reset-password">New password</label>',
      '    <input id="reset-password" name="password" type="password" autocomplete="new-password" minlength="8" required placeholder="At least 8 characters" />',
      "  </div>",
      '  <div class="aloha-field">',
      '    <label for="reset-confirm">Confirm new password</label>',
      '    <input id="reset-confirm" name="password_confirm" type="password" autocomplete="new-password" minlength="8" required placeholder="Repeat your new password" />',
      "  </div>",
      '  <button type="submit" class="aloha-btn aloha-btn-primary">Update Password</button>',
      "</form>",
    }, "\n")
  end

  local body_html = table.concat({
    '<section class="aloha-card aloha-auth-card" data-aloha="Reset Password Card">',
    '  <div class="aloha-stack">',
    "    <div>",
    "      <h1>Choose a new password</h1>",
    '      <p class="aloha-muted">Updating your password signs out all existing sessions.</p>',
    "    </div>",
    alert_html,
    form_html,
    "  </div>",
    "</section>",
  }, "\n")

  return {
    status = status_code or 200,
    layout = false,
    content_type = "text/html; charset=utf-8",
    render_auth_shell({
      title = "Reset Password",
      site_name = opts.site_name,
      csrf_token = self.csrf_token or "",
      body_html = body_html,
    }),
  }
end

local function render_magic_page(self, opts, alert_kind, alert_msg, email_val, status_code)
  local alert_html = render_alert_html(alert_kind, alert_msg)
  local body_html = table.concat({
    '<section class="aloha-card aloha-auth-card" data-aloha="Magic Link Card">',
    '  <div class="aloha-stack">',
    "    <div>",
    "      <h1>Magic email sign-in</h1>",
    '      <p class="aloha-muted">Receive a one-time link by email — no password needed.</p>',
    "    </div>",
    alert_html,
    '    <form method="post" action="/auth/magic" class="aloha-stack" data-aloha="Magic Link Form">',
    '      <input type="hidden" name="_csrf" value="' .. util.escape_html(self.csrf_token or "") .. '" />',
    '      <div class="aloha-field">',
    '        <label for="magic-email">Email address</label>',
    '        <input id="magic-email" name="email" type="email" autocomplete="email" required value="' .. util.escape_html(email_val or "") .. '" placeholder="you@example.com" />',
    "      </div>",
    '      <button type="submit" class="aloha-btn aloha-btn-primary">Send Magic Link</button>',
    "    </form>",
    '    <p class="aloha-help"><a href="/login">Sign in with password instead</a></p>',
    "  </div>",
    "</section>",
  }, "\n")

  return {
    status = status_code or 200,
    layout = false,
    content_type = "text/html; charset=utf-8",
    render_auth_shell({
      title = "Magic Sign-In",
      site_name = opts.site_name,
      csrf_token = self.csrf_token or "",
      body_html = body_html,
    }),
  }
end

local function render_magic_confirm_page(self, opts, raw_token, user)
  local email_hint = user and user.email and util.escape_html(user.email) or "your account"
  local body_html = table.concat({
    '<section class="aloha-card aloha-auth-card" data-aloha="Magic Link Confirm Card">',
    '  <div class="aloha-stack">',
    "    <div>",
    "      <h1>Confirm sign-in</h1>",
    '      <p class="aloha-muted">Continue signing in as <strong>' .. email_hint .. "</strong>.</p>",
    "    </div>",
    '    <form method="post" action="/auth/magic/consume" class="aloha-stack" data-aloha="Magic Link Confirm Form">',
    '      <input type="hidden" name="_csrf" value="' .. util.escape_html(self.csrf_token or "") .. '" />',
    '      <input type="hidden" name="token" value="' .. util.escape_html(raw_token or "") .. '" />',
    '      <button type="submit" class="aloha-btn aloha-btn-primary">Sign in to Account</button>',
    "    </form>",
    '    <p class="aloha-help"><a href="/login">Back to Sign In</a></p>',
    "  </div>",
    "</section>",
  }, "\n")

  return {
    status = 200,
    layout = false,
    content_type = "text/html; charset=utf-8",
    render_auth_shell({
      title = "Confirm Magic Sign-In",
      site_name = opts.site_name,
      csrf_token = self.csrf_token or "",
      body_html = body_html,
    }),
  }
end

local function issue_auth_token(user_id, purpose, ttl_seconds)
  local raw_token, err = M.random_token(32)
  if not raw_token then
    return nil, err
  end
  local now = os.time()
  db.insert("_aloha_auth_tokens", {
    user_id = tonumber(user_id),
    token_hash = util.sha256_hex(raw_token),
    purpose = purpose,
    expires_at = now + ttl_seconds,
    created_at = util.utc_now_iso(now),
  })
  return raw_token
end

local function find_valid_auth_token(raw_token, purpose)
  if type(raw_token) ~= "string" or raw_token == "" then
    return nil
  end
  local token_hash = util.sha256_hex(raw_token)
  local now = os.time()
  return db.select_one(
    "SELECT id, user_id, purpose, expires_at, used_at FROM _aloha_auth_tokens WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?",
    token_hash,
    purpose,
    now
  )
end

function M.mount_routes(app, opts)
  opts = type(opts) == "table" and opts or {}
  M.ensure_schema()
  M.install(app, opts)

  local after_login = opts.after_login_path or "/dashboard"
  local after_logout = opts.after_logout_path or "/login"
  local site_name = opts.site_name or os.getenv("ALOHA_SITE_NAME") or "ALOHA App"

  app:get("/login", function(self)
    if self.current_user then
      return { redirect_to = after_login, status = 302 }
    end
    local alert_kind, alert_msg
    if self.params.reset == "1" then
      alert_kind = "success"
      alert_msg = "Your password has been updated. Please sign in with your new password."
    elseif self.params.logged_out == "1" then
      alert_kind = "info"
      alert_msg = "You have been signed out."
    end
    return render_login_page(self, opts, alert_kind, alert_msg, "", 200)
  end)

  app:post("/login", function(self)
    local email = util.trim(self.params.email):lower()
    local password = self.params.password or ""

    if email == "" or password == "" then
      return render_login_page(self, opts, "danger", "Please enter both your email address and password.", email, 400)
    end

    local allowed = M.check_rate_limit(self, "login", email, { limit = 10, window_seconds = 900 })
    if not allowed then
      return render_login_page(self, opts, "warning", "Too many sign-in attempts. Please wait a few minutes and try again.", email, 429)
    end

    local user = M.find_user_by_email(email)
    if not user or tonumber(user.disabled) == 1 or user.password_hash == "" then
      -- Perform the same bounded bridge work for unknown and disabled accounts.
      M.verify_password(password, "scrypt$16384$8$1$" .. string.rep("0", 32) .. "$" .. string.rep("0", 128))
      return render_login_page(self, opts, "danger", "Invalid email or password.", email, 401)
    end

    local ok_pw = M.verify_password(password, user.password_hash)
    if not ok_pw then
      return render_login_page(self, opts, "danger", "Invalid email or password.", email, 401)
    end

    local sess, serr = M.create_session(self, user.id, opts)
    if not sess then
      return render_login_page(self, opts, "danger", "Could not create session: " .. tostring(serr), email, 500)
    end

    db.update("_aloha_users", { last_login_at = util.utc_now_iso() }, { id = user.id })

    local target = util.safe_redirect_path(self.params.next, after_login)
    return { redirect_to = target, status = 302 }
  end)

  app:get("/register", function(self)
    if self.current_user then
      return { redirect_to = after_login, status = 302 }
    end
    return render_register_page(self, opts, nil, nil, "", "", 200)
  end)

  app:post("/register", function(self)
    local display_name = util.trim(self.params.display_name)
    local email = util.trim(self.params.email):lower()
    local password = self.params.password or ""

    local allowed = M.check_rate_limit(self, "register", email, { limit = 8, window_seconds = 900 })
    if not allowed then
      return render_register_page(self, opts, "warning", "Too many registration attempts. Please try again later.", display_name, email, 429)
    end

    if self.params.password_confirm ~= nil and self.params.password_confirm ~= password then
      return render_register_page(self, opts, "danger", "Passwords do not match.", display_name, email, 400)
    end

    local user, err = M.create_user({
      email = email,
      display_name = display_name,
      password = password,
    })
    if not user then
      local status = (err and err:find("already exists", 1, true)) and 409 or 400
      return render_register_page(self, opts, "danger", err or "Could not create account.", display_name, email, status)
    end

    local sess, serr = M.create_session(self, user.id, opts)
    if not sess then
      return render_register_page(self, opts, "danger", "Account created, but session creation failed: " .. tostring(serr), display_name, email, 500)
    end

    db.update("_aloha_users", { last_login_at = util.utc_now_iso() }, { id = user.id })
    return { redirect_to = opts.after_register_path or after_login, status = 302 }
  end)

  app:post("/logout", function(self)
    local raw_sid = self.cookies and self.cookies.aloha_app_sid
    if type(raw_sid) == "string" and raw_sid ~= "" then
      db.delete("_aloha_sessions", { token_hash = util.sha256_hex(raw_sid) })
    end
    if self.cookies then
      self.cookies.aloha_app_sid = ""
    end
    self.current_user = nil
    self.current_session = nil

    if util.is_htmx(self) then
      return {
        status = 200,
        layout = false,
        headers = { ["HX-Redirect"] = after_logout },
        "",
      }
    end
    return { redirect_to = after_logout .. (after_logout == "/login" and "?logged_out=1" or ""), status = 302 }
  end)

  app:get("/forgot-password", function(self)
    return render_forgot_page(self, opts, nil, nil, "", 200)
  end)

  app:post("/forgot-password", function(self)
    local email = util.trim(self.params.email):lower()
    if not email:match("^[^%s@]+@[^%s@]+%.[^%s@]+$") then
      return render_forgot_page(self, opts, "danger", "Please enter a valid email address.", email, 400)
    end

    local allowed = M.check_rate_limit(self, "forgot_password", email, { limit = 5, window_seconds = 900 })
    if not allowed then
      return render_forgot_page(self, opts, "warning", "Too many reset requests. Please wait a few minutes before trying again.", email, 429)
    end

    local user = M.find_user_by_email(email)
    if user and tonumber(user.disabled) == 0 then
      local raw_token = issue_auth_token(user.id, "password_reset", RESET_TOKEN_TTL)
      if raw_token then
        local reset_url = util.external_base_url(self) .. "/reset-password?token=" .. raw_token
        pcall(mail.send, {
          to = user.email,
          subject = "Reset your password · " .. site_name,
          text = "Reset your password for " .. site_name .. " by opening this link within 1 hour:\n\n" .. reset_url,
          html = '<p>Reset your password for <strong>' .. util.escape_html(site_name) .. '</strong> by clicking the link below (valid for 1 hour):</p>'
            .. '<p><a href="' .. util.escape_html(reset_url) .. '">Reset Password</a></p>',
        })
      end
    end

    return render_forgot_page(
      self,
      opts,
      "success",
      "If an account exists for that email address, we have sent a password reset link.",
      "",
      200
    )
  end)

  app:get("/reset-password", function(self)
    local raw_token = util.trim(self.params.token)
    local tok = find_valid_auth_token(raw_token, "password_reset")
    if not tok then
      return render_reset_page(
        self,
        opts,
        "",
        "danger",
        "This password reset link is invalid or has expired.",
        true,
        400
      )
    end
    return render_reset_page(self, opts, raw_token, nil, nil, false, 200)
  end)

  app:post("/reset-password", function(self)
    local raw_token = util.trim(self.params.token)
    local password = self.params.password or ""
    local confirm = self.params.password_confirm

    local tok = find_valid_auth_token(raw_token, "password_reset")
    if not tok then
      return render_reset_page(
        self,
        opts,
        "",
        "danger",
        "This password reset link is invalid or has expired.",
        true,
        400
      )
    end

    if #password < 8 then
      return render_reset_page(self, opts, raw_token, "danger", "Password must be at least 8 characters long.", false, 400)
    end
    if confirm ~= nil and confirm ~= password then
      return render_reset_page(self, opts, raw_token, "danger", "Passwords do not match.", false, 400)
    end

    local new_hash, herr = M.hash_password(password)
    if not new_hash then
      return render_reset_page(self, opts, raw_token, "danger", herr or "Could not secure new password.", false, 500)
    end

    local now = os.time()
    local now_iso = util.utc_now_iso(now)
    local consumed = db.transaction(function()
      local upd = db.query(
        "UPDATE _aloha_auth_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ? RETURNING id",
        now_iso,
        tok.id,
        now
      )
      if type(upd) ~= "table" or #upd == 0 then
        return false
      end
      db.update("_aloha_users", {
        password_hash = new_hash,
        email_verified = 1,
      }, { id = tok.user_id })
      M.revoke_user_sessions(tok.user_id)
      return true
    end)

    if not consumed then
      return render_reset_page(self, opts, "", "danger", "This password reset link has already been used.", true, 400)
    end

    return { redirect_to = "/login?reset=1", status = 302 }
  end)

  app:get("/auth/magic", function(self)
    local raw_token = util.trim(self.params.token)
    if raw_token == "" then
      return render_magic_page(self, opts, nil, nil, "", 200)
    end

    local tok = find_valid_auth_token(raw_token, "magic_link")
    local user = tok and M.find_user_by_id(tok.user_id) or nil
    if not tok or not user or user.disabled == 1 then
      return render_magic_page(self, opts, "danger", "This magic sign-in link is invalid or has expired.", "", 400)
    end

    return render_magic_confirm_page(self, opts, raw_token, user)
  end)

  app:post("/auth/magic/consume", function(self)
    local raw_token = util.trim(self.params.token)
    if raw_token == "" then
      return render_magic_page(self, opts, "danger", "This magic sign-in link is invalid or has expired.", "", 400)
    end

    local tok = find_valid_auth_token(raw_token, "magic_link")
    if not tok then
      return render_magic_page(self, opts, "danger", "This magic sign-in link is invalid or has expired.", "", 400)
    end

    local now = os.time()
    local now_iso = util.utc_now_iso(now)
    local user = db.transaction(function()
      local u = M.find_user_by_id(tok.user_id)
      if not u or u.disabled == 1 then
        return nil
      end
      local upd = db.query(
        "UPDATE _aloha_auth_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ? RETURNING id",
        now_iso,
        tok.id,
        now
      )
      if type(upd) ~= "table" or #upd == 0 then
        return nil
      end
      db.update("_aloha_users", {
        email_verified = 1,
        last_login_at = now_iso,
      }, { id = u.id })
      return u
    end)

    if not user then
      return render_magic_page(self, opts, "danger", "This magic sign-in link has already been used or is invalid.", "", 400)
    end

    local sess, serr = M.create_session(self, user.id, opts)
    if not sess then
      return render_magic_page(self, opts, "danger", "Could not start session: " .. tostring(serr), "", 500)
    end

    return { redirect_to = after_login, status = 302 }
  end)

  app:post("/auth/magic", function(self)
    local email = util.trim(self.params.email):lower()
    if not email:match("^[^%s@]+@[^%s@]+%.[^%s@]+$") then
      return render_magic_page(self, opts, "danger", "Please enter a valid email address.", email, 400)
    end

    local allowed = M.check_rate_limit(self, "magic_link", email, { limit = 5, window_seconds = 900 })
    if not allowed then
      return render_magic_page(self, opts, "warning", "Too many magic link requests. Please wait a few minutes.", email, 429)
    end

    local user = M.find_user_by_email(email)
    if user and tonumber(user.disabled) == 0 then
      local raw_token = issue_auth_token(user.id, "magic_link", MAGIC_TOKEN_TTL)
      if raw_token then
        local magic_url = util.external_base_url(self) .. "/auth/magic?token=" .. raw_token
        pcall(mail.send, {
          to = user.email,
          subject = "Your sign-in link · " .. site_name,
          text = "Sign in to " .. site_name .. " with this one-time link (valid for 15 minutes):\n\n" .. magic_url,
          html = '<p>Sign in to <strong>' .. util.escape_html(site_name) .. '</strong> using this one-time link (valid for 15 minutes):</p>'
            .. '<p><a href="' .. util.escape_html(magic_url) .. '">Sign In Now</a></p>',
        })
      end
    end

    return render_magic_page(
      self,
      opts,
      "success",
      "If your email is registered, we have sent a one-time sign-in link.",
      "",
      200
    )
  end)

  return app
end

return M
