local util = require("aloha.util")

local M = {}

local DEFAULT_MAX_BYTES = 10 * 1024 * 1024

function M.uploads_dir()
  local dir = os.getenv("ALOHA_UPLOADS_DIR")
  if not dir or util.trim(dir) == "" then
    dir = "uploads"
  end
  return (dir:gsub("/+$", ""))
end

function M.sanitize_filename(filename)
  local raw = tostring(filename or "")
  raw = raw:gsub("[%z\1-\31\127]", "")
  local base = raw:match("([^/\\]+)$") or raw
  base = base:gsub("^%.+", "")
  base = base:gsub("%.+", ".")
  base = base:gsub("[^%w%._%-]", "_")
  base = base:gsub("_+", "_")

  local stem, ext = base:match("^(.+)(%.[^%.]+)$")
  if not stem then
    stem = base
    ext = ""
  end

  stem = stem:gsub("^[_%.%-]+", ""):gsub("[_%.%-]+$", "")
  if stem == "" then
    stem = "upload"
  end
  if #stem > 80 then
    stem = stem:sub(1, 80)
  end

  ext = ext:lower():gsub("[^%.%w]", "")
  if #ext > 16 then
    ext = ext:sub(1, 16)
  end
  if ext == "." then
    ext = ""
  end

  return stem .. ext
end

local function sanitize_relative_path(rel_path)
  if type(rel_path) ~= "string" then
    return nil, "invalid file path"
  end
  local trimmed = util.trim(rel_path)
  if trimmed == "" or trimmed:sub(1, 1) == "/" or trimmed:sub(1, 1) == "\\" then
    return nil, "absolute paths are not allowed"
  end
  if trimmed:find("..", 1, true) or trimmed:find("\0", 1, true) then
    return nil, "path traversal is not allowed"
  end
  local segments = {}
  for seg in trimmed:gmatch("[^/\\]+") do
    if seg == "" or seg == "." or seg == ".." or not seg:match("^[%w%._%-]+$") then
      return nil, "invalid path segment"
    end
    segments[#segments + 1] = seg
  end
  if #segments == 0 then
    return nil, "empty relative path"
  end
  return table.concat(segments, "/")
end

function M.resolve_path(rel_path)
  local clean_rel, err = sanitize_relative_path(rel_path)
  if not clean_rel then
    return nil, err
  end
  return M.uploads_dir() .. "/" .. clean_rel, clean_rel
end

function M.save_upload(file_or_opts, maybe_opts)
  local filename, content, content_type, opts
  if type(file_or_opts) == "table" then
    opts = type(maybe_opts) == "table" and maybe_opts or file_or_opts
    filename = file_or_opts.filename or file_or_opts.name or "upload.bin"
    content = file_or_opts.content or file_or_opts.data
    content_type = file_or_opts["content-type"] or file_or_opts.content_type or "application/octet-stream"
  elseif type(file_or_opts) == "string" then
    filename = file_or_opts
    if type(maybe_opts) == "string" then
      content = maybe_opts
      opts = {}
    elseif type(maybe_opts) == "table" then
      content = maybe_opts.content or maybe_opts.data
      content_type = maybe_opts["content-type"] or maybe_opts.content_type or "application/octet-stream"
      opts = maybe_opts
    else
      opts = {}
    end
  else
    return nil, "aloha.storage.save_upload expects an upload table or filename"
  end

  if type(content) ~= "string" then
    return nil, "aloha.storage.save_upload requires string file content"
  end

  local max_bytes = tonumber(opts and opts.max_bytes) or DEFAULT_MAX_BYTES
  if #content > max_bytes then
    return nil, "file exceeds maximum allowed size"
  end

  local safe_name = M.sanitize_filename(filename)
  local prefix = os.date("!%Y%m%d_%H%M%S") .. "_" .. util.random_hex(6)
  local stored_name = prefix .. "_" .. safe_name

  local rel_path = stored_name
  if opts and opts.subdir and util.trim(opts.subdir) ~= "" then
    local sub = util.trim(opts.subdir)
    if #sub > 80 or not sub:match("^[%w_%-]+$") then return nil, "invalid upload subdirectory" end
    local lfs = require("lfs")
    local dir = M.uploads_dir() .. "/" .. sub
    if not lfs.symlinkattributes(dir) then lfs.mkdir(dir) end
    if lfs.symlinkattributes(dir, "mode") ~= "directory" then
      return nil, "could not create upload subdirectory"
    end
    rel_path = sub .. "/" .. stored_name
  end

  local full_path, clean_rel = M.resolve_path(rel_path)
  if not full_path then
    return nil, clean_rel
  end

  local fh, open_err = io.open(full_path, "wb")
  if not fh then
    return nil, "failed to open upload destination: " .. tostring(open_err)
  end
  local ok_write, write_err = fh:write(content)
  fh:close()
  if not ok_write then
    return nil, "failed to write upload: " .. tostring(write_err)
  end

  return {
    filename = stored_name,
    original_name = tostring(filename),
    safe_name = safe_name,
    content_type = tostring(content_type or "application/octet-stream"),
    size = #content,
    path = full_path,
    relative_path = clean_rel,
  }
end

function M.read_file(rel_path)
  local full_path, err = M.resolve_path(rel_path)
  if not full_path then
    return nil, err
  end
  local fh, open_err = io.open(full_path, "rb")
  if not fh then
    return nil, open_err
  end
  local data = fh:read("*a")
  fh:close()
  return data
end

function M.delete_file(rel_path)
  local full_path, err = M.resolve_path(rel_path)
  if not full_path then
    return nil, err
  end
  return os.remove(full_path)
end

return M
