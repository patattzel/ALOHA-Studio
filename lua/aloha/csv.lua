local M = {}

local function escape_cell(val, sanitize_formulas)
  local s = val == nil and "" or tostring(val)
  if sanitize_formulas ~= false then
    if s:match("^[=+%-%@\t\r]") and not s:match("^%-[0-9]+%.?[0-9]*$") then
      s = "'" .. s
    end
  end
  if s:find('[",\r\n]') then
    return '"' .. s:gsub('"', '""') .. '"'
  end
  return s
end

function M.encode(columns, rows, opts)
  if type(columns) ~= "table" then
    return nil, "aloha.csv.encode requires a columns table"
  end
  opts = type(opts) == "table" and opts or {}
  local lines = {}
  local header = {}
  for i = 1, #columns do
    header[i] = escape_cell(columns[i], opts.sanitize_formulas)
  end
  lines[1] = table.concat(header, ",")

  if type(rows) == "table" then
    for r = 1, #rows do
      local row = rows[r]
      local cells = {}
      for c = 1, #columns do
        local key = columns[c]
        local val = type(row) == "table" and (row[key] ~= nil and row[key] or row[c]) or ""
        cells[c] = escape_cell(val, opts.sanitize_formulas)
      end
      lines[#lines + 1] = table.concat(cells, ",")
    end
  end
  return table.concat(lines, "\r\n") .. "\r\n"
end

function M.parse(text)
  if type(text) ~= "string" then
    return nil, "aloha.csv.parse requires a string"
  end
  local rows = {}
  local row = {}
  local field = {}
  local in_quotes = false
  local i = 1
  local len = #text

  while i <= len do
    local ch = text:sub(i, i)
    if in_quotes then
      if ch == '"' then
        if text:sub(i + 1, i + 1) == '"' then
          field[#field + 1] = '"'
          i = i + 2
        else
          in_quotes = false
          i = i + 1
        end
      else
        field[#field + 1] = ch
        i = i + 1
      end
    else
      if ch == '"' then
        in_quotes = true
        i = i + 1
      elseif ch == "," then
        row[#row + 1] = table.concat(field)
        field = {}
        i = i + 1
      elseif ch == "\r" then
        if text:sub(i + 1, i + 1) == "\n" then
          i = i + 2
        else
          i = i + 1
        end
        row[#row + 1] = table.concat(field)
        rows[#rows + 1] = row
        row = {}
        field = {}
      elseif ch == "\n" then
        row[#row + 1] = table.concat(field)
        rows[#rows + 1] = row
        row = {}
        field = {}
        i = i + 1
      else
        field[#field + 1] = ch
        i = i + 1
      end
    end
  end

  if #field > 0 or #row > 0 then
    row[#row + 1] = table.concat(field)
    rows[#rows + 1] = row
  end

  local non_empty = {}
  for r = 1, #rows do
    local has_val = false
    for c = 1, #rows[r] do
      if rows[r][c] ~= "" then
        has_val = true
        break
      end
    end
    if has_val then
      non_empty[#non_empty + 1] = rows[r]
    end
  end
  return non_empty
end

return M
