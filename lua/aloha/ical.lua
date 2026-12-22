local M = {}

local function escape_text(val)
  local s = tostring(val or "")
  s = s:gsub("\\", "\\\\")
  s = s:gsub("\r\n", "\\n")
  s = s:gsub("\n", "\\n")
  s = s:gsub("\r", "")
  s = s:gsub(";", "\\;")
  s = s:gsub(",", "\\,")
  return s
end

local function format_utc(val)
  if type(val) == "number" then
    return os.date("!%Y%m%dT%H%M%SZ", math.floor(val))
  end
  local s = tostring(val or "")
  if s:match("^%d%d%d%d%d%d%d%dT%d%d%d%d%d%dZ?$") then
    return s:sub(-1) == "Z" and s or (s .. "Z")
  end
  local y, m, d, H, Mi, S = s:match("^(%d%d%d%d)%-(%d%d)%-(%d%d)[T ](%d%d):(%d%d):?(%d*)")
  if y then
    return string.format("%s%s%sT%s%s%sZ", y, m, d, H, Mi, (S ~= "" and S or "00"))
  end
  local dy, dm, dd = s:match("^(%d%d%d%d)%-(%d%d)%-(%d%d)$")
  if dy then
    return string.format("%s%s%s", dy, dm, dd)
  end
  return os.date("!%Y%m%dT%H%M%SZ")
end

function M.calendar(opts)
  opts = type(opts) == "table" and opts or {}
  local prodid = opts.prodid or "-//ALOHA Studio//Calendar//EN"
  local name = opts.name or "ALOHA Calendar"
  local events = type(opts.events) == "table" and opts.events or {}
  local lines = {
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:" .. escape_text(prodid),
    "CALSCALE:GREGORIAN",
    "X-WR-CALNAME:" .. escape_text(name),
  }

  local stamp = os.date("!%Y%m%dT%H%M%SZ")
  for i = 1, #events do
    local ev = events[i]
    if type(ev) == "table" then
      local uid = tostring(ev.uid or ("event-" .. tostring(i) .. "@aloha.local")):gsub("[\r\n]", "")
      local dtstart = format_utc(ev.start_at or ev.dtstart)
      local dtend = ev.end_at or ev.dtend
      lines[#lines + 1] = "BEGIN:VEVENT"
      lines[#lines + 1] = "UID:" .. uid
      lines[#lines + 1] = "DTSTAMP:" .. stamp
      if #dtstart == 8 then
        lines[#lines + 1] = "DTSTART;VALUE=DATE:" .. dtstart
      else
        lines[#lines + 1] = "DTSTART:" .. dtstart
      end
      if dtend then
        local formatted_end = format_utc(dtend)
        if #formatted_end == 8 then
          lines[#lines + 1] = "DTEND;VALUE=DATE:" .. formatted_end
        else
          lines[#lines + 1] = "DTEND:" .. formatted_end
        end
      end
      lines[#lines + 1] = "SUMMARY:" .. escape_text(ev.summary or ev.title or "Event")
      if ev.description and ev.description ~= "" then
        lines[#lines + 1] = "DESCRIPTION:" .. escape_text(ev.description)
      end
      if ev.location and ev.location ~= "" then
        lines[#lines + 1] = "LOCATION:" .. escape_text(ev.location)
      end
      if ev.url and ev.url ~= "" then
        lines[#lines + 1] = "URL:" .. tostring(ev.url):gsub("[\r\n]", "")
      end
      lines[#lines + 1] = "END:VEVENT"
    end
  end

  lines[#lines + 1] = "END:VCALENDAR"
  return table.concat(lines, "\r\n") .. "\r\n"
end

return M
