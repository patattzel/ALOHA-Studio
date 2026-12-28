local config = require("lapis.config")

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

local function random_ephemeral_secret()
  if type(_G._aloha_ephemeral_secret) == "string" and _G._aloha_ephemeral_secret ~= "" then
    return _G._aloha_ephemeral_secret
  end
  local hex = nil
  local f = io.open("/dev/urandom", "rb")
  if f then
    local bytes = f:read(32)
    f:close()
    if type(bytes) == "string" and #bytes == 32 then
      hex = (bytes:gsub(".", function(c)
        return string.format("%02x", string.byte(c))
      end))
    end
  end
  if not hex or hex == "" then
    local ok_util, util = pcall(require, "aloha.util")
    if ok_util and util and type(util.random_hex) == "function" then
      local ok_rand, res = pcall(util.random_hex, 32)
      if ok_rand and type(res) == "string" and #res >= 64 then
        hex = res
      end
    end
  end
  if not hex or hex == "" then
    math.randomseed(os.time() + math.floor((os.clock() or 0) * 1000000))
    local t = {}
    for i = 1, 32 do
      t[i] = string.format("%02x", math.random(0, 255))
    end
    hex = table.concat(t)
  end
  _G._aloha_ephemeral_secret = hex
  return hex
end

local function resolve_session_secret()
  local env_secret = os.getenv("ALOHA_SESSION_SECRET")
  if type(env_secret) == "string" and env_secret ~= "" then
    return env_secret
  end
  return random_ephemeral_secret()
end

local pg_conf = parse_postgres_url(os.getenv("CLOUDRON_POSTGRESQL_URL"))
local sqlite_conf = nil
if not pg_conf then
  local db_path = os.getenv("ALOHA_DB_PATH")
  if not db_path or db_path == "" then
    db_path = "data/app.db"
  end
  sqlite_conf = {
    database = db_path,
  }
end

config({ "development", "production" }, {
  server = "nginx",
  code_cache = "off",
  num_workers = "1",
  port = os.getenv("PORT") or "8080",
  secret = resolve_session_secret(),
  session_name = "aloha_lapis_session",
  logging = {
    queries = os.getenv("ALOHA_LOG_QUERIES") == "1",
    requests = true,
  },
  sqlite = sqlite_conf,
  postgres = pg_conf,
})
