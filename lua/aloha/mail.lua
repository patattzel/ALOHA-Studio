local bridge = require("aloha.bridge")
local util = require("aloha.util")

local M = {}

function M.send(opts)
  if type(opts) ~= "table" then
    return nil, "aloha.mail.send requires an options table"
  end

  local to = opts.to
  if type(to) == "table" then
    local cleaned = {}
    for _, addr in ipairs(to) do
      local trimmed = util.trim(addr)
      if trimmed ~= "" then
        cleaned[#cleaned + 1] = trimmed
      end
    end
    if #cleaned == 0 then
      return nil, "aloha.mail.send requires a non-empty recipient (`to`)"
    end
    to = table.concat(cleaned, ", ")
  else
    to = util.trim(to)
    if to == "" then
      return nil, "aloha.mail.send requires a non-empty recipient (`to`)"
    end
  end

  local subject = util.trim(opts.subject)
  if subject == "" then
    return nil, "aloha.mail.send requires a non-empty `subject`"
  end

  local text = opts.text ~= nil and tostring(opts.text) or nil
  local html = opts.html ~= nil and tostring(opts.html) or nil
  if (not text or text == "") and (not html or html == "") then
    return nil, "aloha.mail.send requires `text` or `html` body"
  end

  local payload = {
    to = to,
    subject = subject,
    text = text,
    html = html,
  }

  if opts.from and util.trim(opts.from) ~= "" then
    payload.from = util.trim(opts.from)
  end
  if opts.reply_to and util.trim(opts.reply_to) ~= "" then
    payload.replyTo = util.trim(opts.reply_to)
  end
  if opts.cc and util.trim(opts.cc) ~= "" then
    payload.cc = util.trim(opts.cc)
  end
  if opts.bcc and util.trim(opts.bcc) ~= "" then
    payload.bcc = util.trim(opts.bcc)
  end
  if type(opts.headers) == "table" then
    payload.headers = opts.headers
  end
  if type(opts.attachments) == "table" then
    payload.attachments = opts.attachments
  end

  return bridge.post("/internal/mail/send", payload, {
    timeout_ms = opts.timeout_ms or 10000,
  })
end

-- A contact notice never contains visitor data or visitor-controlled headers.
function M.notify_contact(to)
  if type(to) ~= "string" or #to > 254 or to:find("%.%.")
    or not to:match("^[%w_+%.%-]+@[%w%-][%w%.%-]*%.[a-zA-Z][a-zA-Z]+$") then
    return nil, "Expected one notification address"
  end
  return M.send({
    to = to,
    subject = "New contact request",
    text = "A contact request was saved. Review it in the private Studio dashboard.",
  })
end

function M.verify_hook(self)
  local headers = self and self.req and self.req.headers
  local provided = (ngx and ngx.var and ngx.var.http_x_aloha_bridge_token)
    or util.header_value(headers, "x-aloha-bridge-token")
  if bridge.verify_token(provided) then
    return true
  end
  return false, "unauthorized"
end

return M
