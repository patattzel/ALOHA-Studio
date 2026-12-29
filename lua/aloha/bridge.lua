local cjson = require("cjson.safe")
local util = require("aloha.util")

local M = {}

local function get_socket_path(opts)
  if opts and opts.socket_path and opts.socket_path ~= "" then
    return opts.socket_path
  end
  local env_path = os.getenv("ALOHA_BRIDGE_SOCKET")
  if env_path and env_path ~= "" then
    return env_path
  end
  return nil
end

local function get_bridge_token(opts)
  if opts and opts.token ~= nil then
    return opts.token
  end
  return os.getenv("ALOHA_BRIDGE_TOKEN") or ""
end

function M.is_configured()
  return get_socket_path() ~= nil
end

function M.token()
  return os.getenv("ALOHA_BRIDGE_TOKEN") or ""
end

function M.verify_token(provided)
  local expected = M.token()
  if expected == "" or type(provided) ~= "string" or provided == "" then
    return false
  end
  return util.constant_time_equals(provided, expected)
end

local function strip_cr(line)
  if type(line) ~= "string" then
    return line
  end
  return (line:gsub("\r$", ""))
end

local function read_line(sock)
  local line, err, partial = sock:receive("*l")
  if line ~= nil then
    return strip_cr(line), nil
  end
  if partial and partial ~= "" and err == "closed" then
    return strip_cr(partial), nil
  end
  return nil, err
end

local function read_exact(sock, count)
  if count <= 0 then
    return ""
  end
  local chunks = {}
  local remaining = count
  while remaining > 0 do
    local data, err, partial = sock:receive(remaining)
    local got = data or partial
    if got and #got > 0 then
      chunks[#chunks + 1] = got
      remaining = remaining - #got
    else
      return nil, err or "unexpected eof"
    end
  end
  return table.concat(chunks)
end

local function read_to_eof(sock)
  local data, err, partial = sock:receive("*a")
  if data ~= nil then
    return data
  end
  if err == "closed" then
    return partial or ""
  end
  return nil, err or "unexpected read error"
end

local function read_chunked(sock)
  local parts = {}
  while true do
    local size_line, err = read_line(sock)
    if not size_line then
      return nil, err or "failed to read chunk size"
    end
    local hex_len = size_line:match("^%s*([0-9a-fA-F]+)")
    if not hex_len then
      return nil, "invalid chunk header: " .. tostring(size_line)
    end
    local chunk_len = tonumber(hex_len, 16)
    if chunk_len == 0 then
      while true do
        local trailer, terr = read_line(sock)
        if not trailer or trailer == "" then
          break
        end
        if terr then
          break
        end
      end
      break
    end
    local chunk, cerr = read_exact(sock, chunk_len)
    if not chunk then
      return nil, cerr or "failed to read chunk body"
    end
    parts[#parts + 1] = chunk
    local _, lerr = read_line(sock)
    if lerr and lerr ~= "closed" then
      return nil, lerr
    end
  end
  return table.concat(parts)
end

local function send_all(sock, data)
  local total = #data
  local offset = 1
  while offset <= total do
    local sent, err, last = sock:send(data, offset)
    if sent then
      offset = sent + 1
    elseif last and last >= offset then
      offset = last + 1
    else
      return nil, err or "send failed"
    end
  end
  return true
end

local function open_socket(socket_path, timeout_ms)
  if ngx and ngx.socket and ngx.socket.tcp and not ngx._lapis_simulate then
    local sock = ngx.socket.tcp()
    sock:settimeout(timeout_ms)
    local ok, err = sock:connect("unix:" .. socket_path)
    if not ok then
      return nil, "bridge connect failed: " .. tostring(err)
    end
    return sock, "ngx"
  end

  local ok_unix, unix_mod = pcall(require, "socket.unix")
  if not ok_unix or not unix_mod then
    return nil, "unix socket client unavailable (no ngx.socket.tcp or socket.unix)"
  end
  local sock = unix_mod()
  if not sock then
    return nil, "failed to create socket.unix handle"
  end
  sock:settimeout(timeout_ms / 1000)
  local ok, err = sock:connect(socket_path)
  if not ok then
    pcall(function() sock:close() end)
    return nil, "bridge connect failed: " .. tostring(err)
  end
  return sock, "luasocket"
end

function M.request(method, path, payload, opts)
  opts = opts or {}
  local socket_path = get_socket_path(opts)
  if not socket_path then
    return nil, "ALOHA_BRIDGE_SOCKET is not configured"
  end

  local http_method = tostring(method or "POST"):upper()
  local req_path = tostring(path or "/")
  if req_path:sub(1, 1) ~= "/" then
    req_path = "/" .. req_path
  end

  local body = ""
  if payload ~= nil then
    if type(payload) == "string" and opts.raw_body then
      body = payload
    else
      local encoded, jerr = cjson.encode(payload)
      if not encoded then
        return nil, "bridge json encode failed: " .. tostring(jerr)
      end
      body = encoded
    end
  end

  local token = get_bridge_token(opts)
  if not http_method:match("^[A-Z]+$") or req_path:find("[%s%c%z]") or
      type(token) ~= "string" or token:find("[%c%z]") then
    return nil, "invalid bridge request fields"
  end
  local pool = ngx and ngx.socket and ngx.socket.tcp and not ngx._lapis_simulate
  local req_lines = {
    http_method .. " " .. req_path .. " HTTP/1.1",
    "Host: localhost",
    "Accept: application/json",
    pool and "Connection: keep-alive" or "Connection: close",
  }
  if token ~= "" then
    req_lines[#req_lines + 1] = "X-Aloha-Bridge-Token: " .. token
  end
  if payload ~= nil or http_method == "POST" or http_method == "PUT" or http_method == "PATCH" then
    req_lines[#req_lines + 1] = "Content-Type: application/json"
    req_lines[#req_lines + 1] = "Content-Length: " .. tostring(#body)
  end
  req_lines[#req_lines + 1] = ""
  req_lines[#req_lines + 1] = body

  local raw_req = table.concat(req_lines, "\r\n")
  local timeout_ms = tonumber(opts.timeout_ms) or 5000

  local sock, mode_or_err = open_socket(socket_path, timeout_ms)
  if not sock then
    return nil, mode_or_err
  end

  local ok_send, send_err
  if mode_or_err == "ngx" then
    ok_send, send_err = sock:send(raw_req)
  else
    ok_send, send_err = send_all(sock, raw_req)
  end
  if not ok_send then
    pcall(function() sock:close() end)
    return nil, "bridge send failed: " .. tostring(send_err)
  end

  local status_line, sl_err = read_line(sock)
  if not status_line then
    pcall(function() sock:close() end)
    return nil, "bridge read status failed: " .. tostring(sl_err)
  end

  local status_code = tonumber(status_line:match("^HTTP/%d%.%d%s+(%d%d%d)"))
  if not status_code then
    pcall(function() sock:close() end)
    return nil, "bridge invalid HTTP status line: " .. tostring(status_line)
  end

  local resp_headers = {}
  while true do
    local line, herr = read_line(sock)
    if line == nil then
      pcall(function() sock:close() end)
      return nil, "bridge read headers failed: " .. tostring(herr)
    end
    if line == "" then
      break
    end
    local name, value = line:match("^([^:]+):%s*(.*)$")
    if name then
      resp_headers[name:lower()] = value
    end
  end

  local resp_body, body_err
  local te = resp_headers["transfer-encoding"]
  local cl = resp_headers["content-length"]
  if te and te:lower():find("chunked", 1, true) then
    resp_body, body_err = read_chunked(sock)
  elseif cl then
    local len = tonumber(cl)
    if len and len >= 0 then
      resp_body, body_err = read_exact(sock, len)
    else
      resp_body, body_err = read_to_eof(sock)
    end
  else
    resp_body, body_err = read_to_eof(sock)
  end

  local reusable = pool and sock.setkeepalive and resp_body ~= nil and cl and tonumber(cl) == #resp_body
    and not te and (resp_headers.connection or ""):lower() ~= "close"
  if not reusable or not sock:setkeepalive(3000, 8) then
    pcall(function() sock:close() end)
  end

  if resp_body == nil then
    return nil, "bridge read body failed: " .. tostring(body_err), status_code
  end

  local parsed = nil
  if resp_body ~= "" then
    local ct = resp_headers["content-type"] or ""
    if ct:lower():find("json", 1, true) or resp_body:match("^%s*[{[]") then
      parsed = cjson.decode(resp_body)
    end
  end

  if status_code >= 200 and status_code < 300 then
    if parsed ~= nil then
      return parsed, nil, status_code
    end
    return { raw = resp_body }, nil, status_code
  end

  local err_msg
  if type(parsed) == "table" then
    err_msg = parsed.error or parsed.message or parsed.detail
  end
  if not err_msg or err_msg == "" then
    err_msg = resp_body ~= "" and resp_body or ("bridge HTTP " .. tostring(status_code))
  end
  return nil, tostring(err_msg), status_code, parsed
end

function M.post(path, payload, opts)
  return M.request("POST", path, payload, opts)
end

function M.get(path, opts)
  return M.request("GET", path, nil, opts)
end

function M.call(path, payload, opts)
  return M.request("POST", path, payload, opts)
end

return M
