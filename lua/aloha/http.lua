local cjson = require("cjson.safe")
local bridge = require("aloha.bridge")
local util = require("aloha.util")

local M = {}

function M.request(opts_or_url, maybe_opts)
  local opts
  if type(opts_or_url) == "string" then
    opts = type(maybe_opts) == "table" and maybe_opts or {}
    opts.url = opts_or_url
  elseif type(opts_or_url) == "table" then
    opts = opts_or_url
  else
    return nil, "aloha.http.request requires an options table or URL string"
  end

  local url = util.trim(opts.url)
  if url == "" or not (url:match("^https?://")) then
    return nil, "aloha.http.request requires an http:// or https:// URL"
  end

  local method = tostring(opts.method or "GET"):upper()
  local headers = {}
  if type(opts.headers) == "table" then
    for k, v in pairs(opts.headers) do
      headers[tostring(k)] = tostring(v)
    end
  end

  local body = opts.body
  if body == nil and opts.json ~= nil then
    local encoded, err = cjson.encode(opts.json)
    if not encoded then
      return nil, "aloha.http.request json encode failed: " .. tostring(err)
    end
    body = encoded
    local has_ct = false
    for k in pairs(headers) do
      if k:lower() == "content-type" then
        has_ct = true
        break
      end
    end
    if not has_ct then
      headers["Content-Type"] = "application/json"
    end
  end

  local payload = {
    url = url,
    method = method,
    headers = headers,
    body = body ~= nil and tostring(body) or nil,
    timeoutMs = tonumber(opts.timeout_ms) or 15000,
    followRedirects = opts.follow_redirects ~= false,
  }

  local res, err, status_code = bridge.post("/internal/http/request", payload, {
    timeout_ms = (tonumber(opts.timeout_ms) or 15000) + 1000,
  })
  if not res then
    return nil, err, status_code
  end

  local out = {
    status = tonumber(res.status or res.statusCode) or 200,
    headers = type(res.headers) == "table" and res.headers or {},
    body = res.body ~= nil and tostring(res.body) or "",
    json = res.json,
  }

  if out.json == nil and out.body ~= "" then
    local ct = util.header_value(out.headers, "content-type") or ""
    if ct:lower():find("json", 1, true) or out.body:match("^%s*[{[]") then
      out.json = cjson.decode(out.body)
    end
  end

  return out
end

function M.get(url, opts)
  local req_opts = type(opts) == "table" and opts or {}
  req_opts.url = url
  req_opts.method = "GET"
  return M.request(req_opts)
end

function M.post(url, opts)
  local req_opts = type(opts) == "table" and opts or {}
  req_opts.url = url
  req_opts.method = "POST"
  return M.request(req_opts)
end

function M.put(url, opts)
  local req_opts = type(opts) == "table" and opts or {}
  req_opts.url = url
  req_opts.method = "PUT"
  return M.request(req_opts)
end

function M.delete(url, opts)
  local req_opts = type(opts) == "table" and opts or {}
  req_opts.url = url
  req_opts.method = "DELETE"
  return M.request(req_opts)
end

function M.has_secret(name)
  local clean = util.trim(name):upper()
  if clean == "" then
    return false
  end
  local res = bridge.post("/internal/http/has-secret", { name = clean })
  return type(res) == "table" and res.configured == true
end

return M
