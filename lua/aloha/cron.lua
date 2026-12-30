local bridge = require("aloha.bridge")
local util = require("aloha.util")

local M = {}

function M.register(name, schedule, path, opts)
  local job_name = util.trim(name)
  local cron_expr = util.trim(schedule)
  local job_path = util.trim(path)

  if job_name == "" then
    return nil, "aloha.cron.register requires a non-empty job name"
  end
  if cron_expr == "" then
    return nil, "aloha.cron.register requires a cron schedule expression"
  end
  if job_path == "" or job_path:sub(1, 1) ~= "/" then
    return nil, "aloha.cron.register requires a path starting with '/'"
  end

  opts = type(opts) == "table" and opts or {}
  return bridge.post("/internal/cron/register", {
    name = job_name,
    schedule = cron_expr,
    path = job_path,
    method = tostring(opts.method or "POST"):upper(),
    enabled = opts.enabled ~= false,
  })
end

function M.unregister(name)
  local job_name = util.trim(name)
  if job_name == "" then
    return nil, "aloha.cron.unregister requires a non-empty job name"
  end
  return bridge.post("/internal/cron/unregister", {
    name = job_name,
  })
end

function M.list()
  return bridge.get("/internal/cron/list")
end

function M.verify_request(self)
  local headers = self and self.req and self.req.headers

  local expected_cron = os.getenv("ALOHA_CRON_TOKEN") or ""

  if expected_cron == "" and not bridge.is_configured() then
    return false, "unauthorized"
  end

  local cron_hdr = (ngx and ngx.var and ngx.var.http_x_aloha_cron_token)
  if type(cron_hdr) ~= "string" or cron_hdr == "" then
    cron_hdr = util.header_value(headers, "x-aloha-cron-token")
  end
  if expected_cron ~= "" and type(cron_hdr) == "string" and cron_hdr ~= "" then
    if util.constant_time_equals(cron_hdr, expected_cron) then
      return true
    end
  end

  local bridge_hdr = (ngx and ngx.var and ngx.var.http_x_aloha_bridge_token)
  if type(bridge_hdr) ~= "string" or bridge_hdr == "" then
    bridge_hdr = util.header_value(headers, "x-aloha-bridge-token")
  end
  if bridge.verify_token(bridge_hdr) then return true end

  local auth_hdr = util.header_value(headers, "authorization")
  if type(auth_hdr) == "string" then
    local bearer = auth_hdr:match("^[Bb]earer%s+(.+)$")
    if type(bearer) == "string" and bearer ~= "" then
      if (expected_cron ~= "" and util.constant_time_equals(bearer, expected_cron))
        or bridge.verify_token(bearer)
      then
        return true
      end
    end
  end

  return false, "unauthorized"
end

return M
