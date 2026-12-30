local cjson = require("cjson.safe")
local bit = require("bit")

local M = {}

local html_entities = {
  ["&"] = "&amp;",
  ["<"] = "&lt;",
  [">"] = "&gt;",
  ['"'] = "&quot;",
  ["'"] = "&#039;",
}

function M.escape_html(val)
  if val == nil then
    return ""
  end
  return (tostring(val):gsub("[&<>\"']", html_entities))
end

function M.trim(val)
  if val == nil then
    return ""
  end
  local s = tostring(val)
  if #s > 256 then
    return (s:gsub("^%s+", ""):gsub("%s+$", ""))
  end
  return (s:match("^%s*(.-)%s*$")) or ""
end

function M.is_empty(val)
  return val == nil or M.trim(val) == ""
end

function M.slugify(val)
  local s = M.trim(val):lower()
  s = s:gsub("[%s_]+", "-")
  s = s:gsub("[^%w%-]+", "")
  s = s:gsub("%-+", "-")
  s = s:gsub("^%-+", ""):gsub("%-+$", "")
  return s
end

function M.utc_now_iso(ts)
  return os.date("!%Y-%m-%dT%H:%M:%SZ", ts)
end

local hex_chars = {}
for byte = 0, 255 do hex_chars[string.char(byte)] = string.format("%02x", byte) end

function M.to_hex(bin)
  if type(bin) ~= "string" then
    return ""
  end
  return (bin:gsub(".", hex_chars))
end

function M.from_hex(hex)
  if type(hex) ~= "string" or (#hex % 2) ~= 0 then
    return nil
  end
  local ok = true
  local out = hex:gsub("..", function(pair)
    local n = tonumber(pair, 16)
    if not n then
      ok = false
      return ""
    end
    return string.char(n)
  end)
  if not ok then
    return nil
  end
  return out
end

function M.base64_encode(str)
  if ngx and ngx.encode_base64 then
    return ngx.encode_base64(str)
  end
  local mime = require("mime")
  return (mime.b64(str))
end

function M.base64_decode(str)
  if ngx and ngx.decode_base64 then
    return ngx.decode_base64(str)
  end
  local mime = require("mime")
  return (mime.unb64(str))
end

function M.base64url_encode(str)
  local b64 = M.base64_encode(str)
  if not b64 then
    return nil
  end
  return (b64:gsub("%+", "-"):gsub("/", "_"):gsub("=", ""))
end

function M.base64url_decode(str)
  if type(str) ~= "string" then
    return nil
  end
  local b64 = str:gsub("-", "+"):gsub("_", "/")
  local rem = #b64 % 4
  if rem == 2 then
    b64 = b64 .. "=="
  elseif rem == 3 then
    b64 = b64 .. "="
  elseif rem == 1 then
    return nil
  end
  return M.base64_decode(b64)
end

local ok_resty, resty_sha256 = pcall(require, "resty.sha256")
local ok_str, resty_string = pcall(require, "resty.string")

function M.sha256_bin(input)
  local str = tostring(input or "")
  if ok_resty and resty_sha256 then
    local sha = resty_sha256:new()
    if sha and sha:update(str) then
      local digest = sha:final()
      if digest then
        return digest
      end
    end
  end
  local digest_mod = require("openssl.digest")
  local ctx = digest_mod.new("sha256")
  return ctx:final(str)
end

function M.sha256_hex(input)
  local digest = M.sha256_bin(input)
  if ok_str and resty_string and resty_string.to_hex then return resty_string.to_hex(digest) end
  return M.to_hex(digest)
end

function M.hmac_sha256_bin(secret, message)
  local hmac_mod = require("openssl.hmac")
  local ctx = hmac_mod.new(tostring(secret or ""), "sha256")
  return ctx:final(tostring(message or ""))
end

function M.hmac_sha256_hex(secret, message)
  return M.to_hex(M.hmac_sha256_bin(secret, message))
end

function M.random_bytes(n)
  local count = math.max(1, math.floor(tonumber(n) or 32))
  local rand_mod = require("openssl.rand")
  return rand_mod.bytes(count)
end

function M.random_hex(n_bytes)
  return M.to_hex(M.random_bytes(n_bytes or 32))
end

function M.constant_time_equals(a, b)
  if type(a) ~= "string" or type(b) ~= "string" then
    return false
  end
  local len_a = #a
  local len_b = #b
  local diff = bit.bxor(len_a, len_b)
  local max_len = len_a > len_b and len_a or len_b
  for i = 1, max_len do
    local ba = i <= len_a and string.byte(a, i) or 0
    local bb = i <= len_b and string.byte(b, i) or 0
    diff = bit.bor(diff, bit.bxor(ba, bb))
  end
  return diff == 0
end

function M.json_encode(val)
  return cjson.encode(val)
end

function M.json_decode(str)
  if type(str) ~= "string" or str == "" then
    return nil, "empty json"
  end
  return cjson.decode(str)
end

function M.safe_redirect_path(target, fallback)
  local default_path = fallback or "/"
  if type(target) ~= "string" then
    return default_path
  end
  if target:find("[%c]") or target:find("\\", 1, true) then
    return default_path
  end
  local trimmed = M.trim(target)
  if trimmed == "" then
    return default_path
  end
  if trimmed:sub(1, 1) ~= "/" then
    return default_path
  end
  if trimmed:sub(1, 2) == "//" then
    return default_path
  end
  return trimmed
end

function M.header_value(headers, name)
  if type(headers) ~= "table" or type(name) ~= "string" then
    return nil
  end
  local direct = headers[name]
  if direct ~= nil then
    return type(direct) == "table" and direct[1] or direct
  end
  local lower = name:lower()
  local v = headers[lower]
  if v ~= nil then
    return type(v) == "table" and v[1] or v
  end
  local underscored = lower:gsub("%-", "_")
  v = headers[underscored]
  if v ~= nil then
    return type(v) == "table" and v[1] or v
  end
  for k, val in pairs(headers) do
    if type(k) == "string" and k:lower() == lower then
      return type(val) == "table" and val[1] or val
    end
  end
  return nil
end

function M.is_htmx(req_or_self)
  local req = req_or_self and (req_or_self.req or req_or_self)
  local headers = req and req.headers
  local val = M.header_value(headers, "hx-request")
  return type(val) == "string" and val:lower() == "true"
end

function M.accepts_json(req_or_self)
  local req = req_or_self and (req_or_self.req or req_or_self)
  local headers = req and req.headers
  local accept = M.header_value(headers, "accept")
  return type(accept) == "string" and accept:lower():find("application/json", 1, true) ~= nil
end

function M.client_ip(req_or_self)
  local req = req_or_self and (req_or_self.req or req_or_self)
  local headers = req and req.headers
  local aloha_ip = os.getenv("ALOHA_TRUST_ROUTER_HEADERS") == "1" and M.header_value(headers, "x-aloha-client-ip")
  if type(aloha_ip) == "string" then
    local trimmed = M.trim(aloha_ip)
    if trimmed ~= "" and not trimmed:find("[%c%s,]") then
      return trimmed
    end
  end
  if ngx and ngx.var and ngx.var.remote_addr and ngx.var.remote_addr ~= "" then
    return ngx.var.remote_addr
  end
  if req and req.remote_addr and req.remote_addr ~= "" then
    return req.remote_addr
  end
  return "127.0.0.1"
end

function M.external_base_url()
  -- Never construct password-reset links from request headers.
  local origin = M.trim(os.getenv("ALOHA_LIVE_ORIGIN")):gsub("/+$", "")
  if not origin:match("^https?://[A-Za-z0-9%.%-:%[%]]+$") then
    error("Configure ALOHA_LIVE_ORIGIN before sending login links")
  end
  return origin
end

return M
