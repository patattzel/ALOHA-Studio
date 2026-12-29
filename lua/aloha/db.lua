local lapis_config = require("lapis.config")
local base_db = require("lapis.db.base")
local cjson = require("cjson.safe")

local unpack = unpack or table.unpack

local M = {
  NULL = base_db.NULL,
  TRUE = base_db.TRUE,
  FALSE = base_db.FALSE,
  raw = base_db.raw,
  is_raw = base_db.is_raw,
  list = base_db.list,
  is_list = base_db.is_list,
  clause = base_db.clause,
  is_clause = base_db.is_clause,
  format_date = base_db.format_date,
}

local setup_done = false
local pending_setup = false
local fallback_tx_depth = 0

local function url_decode(str)
  if type(str) ~= "string" then
    return ""
  end
  return (str:gsub("%%(%x%x)", function(hex)
    return string.char(tonumber(hex, 16))
  end))
end

local function parse_postgres_url(url)
  if type(url) ~= "string" or url == "" then
    return nil
  end
  local rest = url:match("^postgres[ql]*://(.+)$")
  if not rest then
    return nil
  end
  local auth_part, host_db = rest:match("^(.+)@([^@]+)$")
  local user, password
  if auth_part then
    user, password = auth_part:match("^([^:]*):(.*)$")
    if not user then
      user = auth_part
      password = ""
    end
    user = url_decode(user)
    password = url_decode(password)
  else
    host_db = rest
    user = "postgres"
    password = ""
  end
  local host_port, raw_db = host_db:match("^([^/]+)/(.+)$")
  if not host_port or not raw_db then
    return nil
  end
  local db_part = raw_db:match("^([^?#]+)")
  if not db_part or db_part == "" then
    return nil
  end
  local host, port_str = host_port:match("^(%[[^%]]+%]):(%d+)$")
  if not host then
    host, port_str = host_port:match("^([^:]+):(%d+)$")
  end
  if not host then
    host = host_port
    port_str = "5432"
  end
  return {
    host = host,
    port = tonumber(port_str) or 5432,
    user = user,
    password = password,
    database = db_part,
  }
end

local function ensure_config_defaults()
  local cfg = lapis_config.get()
  local pg_url = os.getenv("CLOUDRON_POSTGRESQL_URL")
  if pg_url and pg_url ~= "" then
    if not cfg.postgres then
      local parsed = parse_postgres_url(pg_url)
      if parsed then
        cfg.postgres = parsed
        cfg.sqlite = nil
      end
    end
  elseif not cfg.postgres and not cfg.mysql and not cfg.sqlite then
    local db_path = os.getenv("ALOHA_DB_PATH")
    if not db_path or db_path == "" then
      db_path = "data/app.db"
    end
    cfg.sqlite = {
      database = db_path,
    }
  end
  return cfg
end

function M.is_sqlite()
  local pg_url = os.getenv("CLOUDRON_POSTGRESQL_URL")
  if pg_url and pg_url ~= "" then
    return false
  end
  local cfg = ensure_config_defaults()
  return cfg.postgres == nil and cfg.mysql == nil
end

function M.is_postgres()
  return not M.is_sqlite()
end

function M.dialect()
  if M.is_postgres() then
    return "postgres"
  end
  return "sqlite"
end

local function get_backend()
  ensure_config_defaults()
  return require("lapis.db")
end

local function apply_setup(backend)
  if M.is_sqlite() and backend.__type == "sqlite" then
    backend.query("PRAGMA busy_timeout = 5000")
    backend.query("PRAGMA foreign_keys = ON")
    pcall(backend.query, "PRAGMA journal_mode = WAL")
  end
  setup_done = true
  pending_setup = false
end

local function ensure_ready()
  local backend = get_backend()
  if pending_setup and not (ngx and ngx.get_phase and ngx.get_phase() == "init") then
    apply_setup(backend)
  end
  return backend
end

function M.setup()
  ensure_config_defaults()
  if ngx and ngx.get_phase and ngx.get_phase() == "init" and M.is_postgres() then
    pending_setup = true
    return true
  end
  local backend = get_backend()
  apply_setup(backend)
  return true
end

function M.reset_setup_state()
  setup_done = false
  pending_setup = false
end

function M.backend()
  return ensure_ready()
end

function M.escape_identifier(ident)
  return ensure_ready().escape_identifier(ident)
end

function M.escape_literal(val)
  return ensure_ready().escape_literal(val)
end

function M.interpolate_query(str, ...)
  return ensure_ready().interpolate_query(str, ...)
end

function M.encode_values(t, buffer)
  return ensure_ready().encode_values(t, buffer)
end

function M.encode_assigns(t, buffer)
  return ensure_ready().encode_assigns(t, buffer)
end

function M.encode_clause(t, buffer)
  return ensure_ready().encode_clause(t, buffer)
end

function M.query(sql, ...)
  local backend = ensure_ready()
  return backend.query(sql, ...)
end

function M.select(sql, ...)
  local backend = ensure_ready()
  return backend.select(sql, ...)
end

function M.insert(tbl, values, opts, ...)
  local backend = ensure_ready()
  return backend.insert(tbl, values, opts, ...)
end

function M.update(tbl, values, cond, ...)
  local backend = ensure_ready()
  return backend.update(tbl, values, cond, ...)
end

function M.delete(tbl, cond, ...)
  local backend = ensure_ready()
  return backend.delete(tbl, cond, ...)
end

function M.truncate(...)
  local backend = ensure_ready()
  return backend.truncate(...)
end

local function run_select_or_query(backend, sql, ...)
  if type(sql) ~= "string" then
    error("aloha.db: SQL must be a string")
  end
  if sql:match("^%s*[sS][eE][lL][eE][cC][tT]%s")
    or sql:match("^%s*[wW][iI][tT][hH]%s")
    or sql:match("^%s*[pP][rR][aA][gG][mM][aA]%s")
  then
    return backend.query(sql, ...)
  end
  return backend.select(sql, ...)
end

function M.select_one(sql, ...)
  local backend = ensure_ready()
  local rows = run_select_or_query(backend, sql, ...)
  if type(rows) == "table" then
    return rows[1]
  end
  return nil
end

function M.scalar(sql, ...)
  local row = M.select_one(sql, ...)
  if type(row) ~= "table" then
    return nil
  end
  local _, val = next(row)
  if val == nil or val == cjson.null or (ngx and val == ngx.null) then
    return nil
  end
  return val
end

local function get_tx_depth()
  if ngx and ngx.ctx and not ngx._lapis_simulate then
    return ngx.ctx._aloha_tx_depth or 0
  end
  return fallback_tx_depth
end

local function set_tx_depth(depth)
  if ngx and ngx.ctx and not ngx._lapis_simulate then
    ngx.ctx._aloha_tx_depth = depth
  else
    fallback_tx_depth = depth
  end
end

local function pack_results(...)
  return { n = select("#", ...), ... }
end

function M.transaction(fn)
  if type(fn) ~= "function" then
    error("aloha.db.transaction expects a function")
  end
  local backend = ensure_ready()
  local depth = get_tx_depth()

  if depth == 0 then
    backend.query("BEGIN")
    set_tx_depth(1)
    local results = pack_results(pcall(fn))
    set_tx_depth(0)
    if results[1] then
      backend.query("COMMIT")
      return unpack(results, 2, results.n)
    else
      pcall(backend.query, "ROLLBACK")
      error(results[2], 0)
    end
  else
    local sp_name = "aloha_sp_" .. tostring(depth)
    local save_sql = table.concat({ "SAVEPOINT ", sp_name })
    local release_sql = table.concat({ "RELEASE SAVEPOINT ", sp_name })
    local rollback_sql = table.concat({ "ROLLBACK TO SAVEPOINT ", sp_name })
    backend.query(save_sql)
    set_tx_depth(depth + 1)
    local results = pack_results(pcall(fn))
    set_tx_depth(depth)
    if results[1] then
      backend.query(release_sql)
      return unpack(results, 2, results.n)
    else
      pcall(backend.query, rollback_sql)
      pcall(backend.query, release_sql)
      error(results[2], 0)
    end
  end
end

function M.paginate(sql, params, page, per_page)
  if type(sql) ~= "string" then
    error("aloha.db.paginate: sql must be a string")
  end
  local backend = ensure_ready()
  local bind_params = type(params) == "table" and params or {}
  local param_count = #bind_params

  local cur_page = math.max(1, math.floor(tonumber(page) or 1))
  local page_size = math.max(1, math.min(200, math.floor(tonumber(per_page) or 20)))
  local offset = (cur_page - 1) * page_size

  local clean_sql = sql:gsub(";%s*$", "")
  local full_sql
  if clean_sql:match("^%s*[sS][eE][lL][eE][cC][tT]%s") or clean_sql:match("^%s*[wW][iI][tT][hH]%s") then
    full_sql = clean_sql
  else
    full_sql = table.concat({ "SELECT ", clean_sql })
  end

  local count_sql = table.concat({ "SELECT COUNT(*) AS total FROM (", full_sql, ") AS _aloha_paginated" })
  local total = tonumber(M.scalar(count_sql, unpack(bind_params, 1, param_count))) or 0

  local page_sql = table.concat({ full_sql, " LIMIT ? OFFSET ?" })
  local all_params = {}
  for i = 1, param_count do
    all_params[i] = bind_params[i]
  end
  all_params[param_count + 1] = page_size
  all_params[param_count + 2] = offset

  local items = backend.query(page_sql, unpack(all_params, 1, param_count + 2))
  local total_pages = math.max(1, math.ceil(total / page_size))

  return {
    items = items or {},
    page = cur_page,
    per_page = page_size,
    total = total,
    total_pages = total_pages,
    has_prev = cur_page > 1,
    has_next = (cur_page * page_size) < total,
  }
end

function M.migrate(migrations)
  if type(migrations) ~= "table" then
    error("aloha.db.migrate expects an ordered list of migration tables")
  end
  local backend = ensure_ready()
  backend.query([[
    CREATE TABLE IF NOT EXISTS _aloha_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  ]])

  local applied = {}
  local existing = backend.query("SELECT id FROM _aloha_migrations") or {}
  for i = 1, #existing do
    if existing[i] and existing[i].id then
      applied[tostring(existing[i].id)] = true
    end
  end

  local ran = {}
  for i = 1, #migrations do
    local item = migrations[i]
    if type(item) ~= "table" or type(item.id) ~= "string" or item.id == "" then
      error("aloha.db.migrate: entry #" .. tostring(i) .. " requires a non-empty string 'id'")
    end
    if not applied[item.id] then
      M.transaction(function()
        if type(item.up) == "function" then
          item.up(M)
        elseif type(item.up) == "string" then
          backend.query(item.up)
        elseif type(item.up) == "table" then
          for s = 1, #item.up do
            if type(item.up[s]) == "string" and item.up[s] ~= "" then
              backend.query(item.up[s])
            end
          end
        else
          error("aloha.db.migrate: migration '" .. item.id .. "' requires 'up' (string, table of SQL strings, or function)")
        end
        backend.query(
          "INSERT INTO _aloha_migrations (id, applied_at) VALUES (?, ?)",
          item.id,
          os.date("!%Y-%m-%dT%H:%M:%SZ")
        )
      end)
      applied[item.id] = true
      ran[#ran + 1] = item.id
    end
  end

  return { applied = ran, total = #migrations }
end

return M
