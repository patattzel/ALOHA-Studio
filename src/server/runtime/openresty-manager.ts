import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { clearStaleSocket, probeUnixHealth } from "./service-health.js";
import { EventEmitter } from "node:events";
import {
  chmodSync,
  constants,
  existsSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  closeSync,
  statSync,
  writeFileSync
} from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import type { RuntimeBackend, RuntimeServiceSpec } from "./launcher.js";

export interface OpenRestyInstanceConfig {
  id: RuntimeServiceSpec["id"];
  socketPath: string;
  runtimeDir: string;
  appRoot: string;
  luaSdkDir: string;
  dbPath: string;
  uploadsDir: string;
  bridgeSocketPath: string;
  bridgeToken: string;
  cronToken: string;
  sessionSecret: string;
  siteName: string;
  safeMode: boolean;
  codeCache: "on" | "off";
  postgresUrl?: string;
  liveOriginUrl?: string;
}

export interface ParsedAppError {
  source: "nginx" | "lua";
  route: string;
  statusCode: number;
  errorClass: string;
  message: string;
}

const maxRuntimeLogBytes = 4 * 1024 * 1024;

// nginx writes with O_APPEND. Truncate an oversized log in place so workers
// keep writing to the same inode even on a small, long-running /run tmpfs.
export function readRuntimeLog(path: string, previous: number) {
  const fd = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid?.()) return;
    const rotate = st.size >= maxRuntimeLogBytes;
    const offset = previous > st.size ? 0 : previous;
    const start = rotate ? Math.max(offset, st.size - 64 * 1024) : offset;
    const buf = Buffer.alloc(Math.min(64 * 1024, st.size - start));
    const size = readSync(fd, buf, 0, buf.length, start);
    if (rotate) ftruncateSync(fd, 0);
    return { offset: rotate ? 0 : start + size, text: buf.toString("utf8", 0, size) };
  } finally {
    closeSync(fd);
  }
}

export function findOpenRestyBinary(): string {
  const candidates = [
    process.env.OPENRESTY_BIN,
    "/usr/local/openresty/bin/openresty",
    "/usr/bin/openresty"
  ].filter(Boolean) as string[];

  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  try {
    return execFileSync("which", ["openresty"], { encoding: "utf8" }).trim();
  } catch {
    return "openresty";
  }
}

export function generateNginxConf(cfg: OpenRestyInstanceConfig, standaloneExport = false): string {
  const appRoot = resolve(cfg.appRoot);
  const sdkDir = resolve(cfg.luaSdkDir);
  const luaPath = [
    `${sdkDir}/?.lua`,
    `${sdkDir}/?/init.lua`,
    `${appRoot}/?.lua`,
    `${appRoot}/?/init.lua`,
    "/usr/local/openresty/site/lualib/?.lua",
    "/usr/local/openresty/site/lualib/?/init.lua",
    "/usr/local/openresty/lualib/?.lua",
    "/usr/local/openresty/lualib/?/init.lua",
    "/usr/local/share/lua/5.1/?.lua",
    "/usr/local/share/lua/5.1/?/init.lua",
    ";;"
  ].join(";");

  const luaCpath = [
    "/usr/local/openresty/site/lualib/?.so",
    "/usr/local/openresty/lualib/?.so",
    "/usr/local/lib/lua/5.1/?.so",
    "/usr/lib/x86_64-linux-gnu/lua/5.1/?.so",
    "/usr/lib/aarch64-linux-gnu/lua/5.1/?.so",
    "/usr/lib/lua/5.1/?.so"
  ].join(";");

  const safeModeLuaBlock = `
    if os.getenv("ALOHA_SAFE_MODE") == "1" and not _G.__aloha_sandboxed then
      _G.__aloha_sandboxed = true
      local orig_debug = debug
      local dbg_getinfo = orig_debug and orig_debug.getinfo
      local dbg_traceback = orig_debug and orig_debug.traceback
      local dbg_getupvalue = orig_debug and orig_debug.getupvalue
      local dbg_setupvalue = orig_debug and orig_debug.setupvalue
      local dbg_upvaluejoin = orig_debug and orig_debug.upvaluejoin
      local orig_require = require
      local orig_package = package
      local orig_getenv = os.getenv
      local orig_open = io.open
      local orig_error, orig_type = error, type
      local sdk = ${JSON.stringify("@" + sdkDir + "/aloha/")}
      local config = ${JSON.stringify("@" + appRoot + "/config.lua")}
      local function caller_source()
        local caller = dbg_getinfo(3, "S")
        return caller and caller.source or ""
      end
      local function framework(src)
        return src:find("^@/usr/local/share/lua/5%.1/") or src:find("^@/usr/local/openresty/")
      end
      local function blocked()
        orig_error("Blocked in ALOHA Safe Mode")
      end
      local public_env = { ALOHA_SITE_NAME=true, ALOHA_LIVE_ORIGIN=true, ALOHA_SAFE_MODE=true,
        ALOHA_TRUST_ROUTER_HEADERS=true, LAPIS_ENVIRONMENT=true, ALOHA_UPLOADS_DIR=true,
        ALOHA_DB_PATH=true, ALOHA_LOG_QUERIES=true, PORT=true }
      os.getenv = function(name)
        local src = caller_source()
        if public_env[name] or (src == sdk.."bridge.lua" and (name == "ALOHA_BRIDGE_SOCKET" or name == "ALOHA_BRIDGE_TOKEN"))
          or (src == sdk.."cron.lua" and name == "ALOHA_CRON_TOKEN")
          or ((src == sdk.."auth.lua" or src == config) and name == "ALOHA_SESSION_SECRET")
          or ((src == sdk.."db.lua" or src == config) and name == "CLOUDRON_POSTGRESQL_URL") then
          return orig_getenv(name)
        end
        return nil
      end
      io.open = function(path, mode)
        local src = caller_source()
        if src ~= sdk.."storage.lua" and not framework(src) then return blocked() end
        if orig_type(path) ~= "string" or path:find("^/proc/") or path:find("^/sys/") or path:find("/%.%./") then return blocked() end
        return orig_open(path, mode)
      end
      io.input, io.output, io.lines, io.tmpfile = blocked, blocked, blocked, blocked
      os.remove, os.rename, os.exit = blocked, blocked, blocked

      -- Preserve cosocket methods and yielding while preventing callers from
      -- obtaining the raw socket or changing the connection destination.
      local bridge = orig_getenv("ALOHA_BRIDGE_SOCKET") or ""
      local pg_url = orig_getenv("CLOUDRON_POSTGRESQL_URL") or ""
      local authority = (pg_url:match("^postgres[ql]*://([^/]+)") or ""):gsub("^.*@", "")
      local pg_host, pg_port = authority:match("^(.-):(%d+)$")
      pg_host, pg_port = pg_host or authority, tonumber(pg_port) or 5432
      if ngx and ngx.socket and ngx.socket.tcp then
        local tcp = ngx.socket.tcp
        ngx.socket.udp, ngx.socket.connect = blocked, blocked
        ngx.socket.tcp = function()
          local real = tcp()
          local proxy = {}
          function proxy:connect(host, port, ...)
            if bridge ~= "" and host == "unix:"..bridge and port == nil then
              return real:connect(host)
            end
            if pg_host ~= "" and host == pg_host and tonumber(port) == pg_port then
              return real:connect(host, pg_port)
            end
            return blocked()
          end
          for _, key in ipairs({"send","receive","receiveany","receiveuntil","settimeout","settimeouts",
            "setkeepalive","getreusedtimes","close","sslhandshake","shutdown"}) do
            local method = real[key]
            if method then proxy[key] = function(_, ...) return method(real, ...) end end
          end
          return proxy
        end
      end
      local orig_loadstring = loadstring
      local orig_load = load
      local cached_ffi = package.loaded.ffi or orig_require("ffi")
      local cached_jit = package.loaded.jit
      package.loaded.ffi = nil
      package.preload.ffi = nil
      package.loaded.jit = nil
      package.preload.jit = nil

      local function assert_trusted_debug_caller()
        local caller = dbg_getinfo and dbg_getinfo(3, "S")
        local src = caller and tostring(caller.source or "") or ""
        if not src:find("^@/usr/local/share/lua/5%.1/")
           and not src:find("^@/usr/local/openresty/") then
          error("Blocked in ALOHA Safe Mode: debug upvalue access is disabled")
        end
      end

      os.execute = function() error("Blocked in ALOHA Safe Mode: os.execute is disabled") end
      io.popen = function() error("Blocked in ALOHA Safe Mode: io.popen is disabled") end
      loadfile = function() error("Blocked in ALOHA Safe Mode: loadfile is disabled") end
      dofile = function() error("Blocked in ALOHA Safe Mode: dofile is disabled") end
      package.loadlib = function() error("Blocked in ALOHA Safe Mode: package.loadlib is disabled") end
      local locked_cpath = package.cpath
      local locked_path = package.path
      local lua_loader = package.loaders[2]
      -- The yielding PostgreSQL bootstrap must load app.lua outside require.
      _G.__aloha_app_loader = function()
        orig_package.path = locked_path
        return lua_loader("app")
      end
      local backslash = string.char(92)
      if type(package.loaders) == "table" then
        local orig_loader3 = package.loaders[3]
        local orig_loader4 = package.loaders[4]
        if orig_loader3 then
          package.loaders[3] = function(mod)
            local m = tostring(mod or "")
            if m:find("/", 1, true) or m:find(backslash, 1, true) or m:find("..", 1, true) then
              return "\\n\\tBlocked in ALOHA Safe Mode"
            end
            orig_package.cpath = locked_cpath
            return orig_loader3(m)
          end
        end
        if orig_loader4 then
          package.loaders[4] = function(mod)
            local m = tostring(mod or "")
            if m:find("/", 1, true) or m:find(backslash, 1, true) or m:find("..", 1, true) then
              return "\\n\\tBlocked in ALOHA Safe Mode"
            end
            orig_package.cpath = locked_cpath
            return orig_loader4(m)
          end
        end
      end

      local function sanitize_chunkname(chunk, chunkname)
        local caller = dbg_getinfo and dbg_getinfo(3, "S")
        local src = caller and tostring(caller.source or "") or ""
        local is_lapis_clone = src == "@/usr/local/share/lua/5.1/lapis/util/functions.lua"
        if type(chunk) == "string" and chunk:sub(1, 1) == "\\27" then
          if not is_lapis_clone then
            error("Blocked in ALOHA Safe Mode: raw Lua bytecode loading is disabled")
          end
          return chunkname
        end
        if type(chunkname) == "string" and (chunkname:sub(1, 1) == "@" or chunkname:find("/usr/local/", 1, true)) then
          return "=[aloha-sandbox]"
        end
        return chunkname or "=[aloha-sandbox]"
      end

      if orig_loadstring then
        _G.loadstring = function(chunk, chunkname)
          return orig_loadstring(chunk, sanitize_chunkname(chunk, chunkname))
        end
      end
      if orig_load then
        _G.load = function(ld, source, mode, env)
          if type(ld) == "string" then
            return orig_load(ld, sanitize_chunkname(ld, source), mode, env)
          end
          return orig_load(ld, sanitize_chunkname(nil, source), "t", env)
        end
      end

      _G.require = function(mod)
        if orig_type(mod) ~= "string" or mod:find("%c") or mod:find("..",1,true) or mod:find(backslash,1,true)
           or mod:find("^/") or mod:find("//",1,true) or mod:find("^%.") then return blocked() end
        local mod_s = mod:gsub("/", ".")
        if mod_s:find("..",1,true) or mod_s:find("%.$") then return blocked() end
        if mod_s == "loadkit" then
          if caller_source() ~= "@/usr/local/share/lua/5.1/lapis/features/etlua.lua" then return blocked() end
          local loadkit = orig_require("loadkit")
          orig_package.loaded.loadkit = nil
          return loadkit
        end
        -- Lapis parses URLs via socket.url. It only needs a module table
        -- for the parser and timing functions, never a LuaSocket transport.
        if mod_s == "socket" then
          local src = caller_source()
          if framework(src) or src:match("/socket/url%.lua$") then
            return { gettime=ngx.now, sleep=ngx.sleep }
          end
          return blocked()
        end
        if mod_s == "ffi" or mod_s:match("^ffi%.") or (mod_s ~= "socket.url" and mod_s:match("^socket%."))
           or mod_s == "posix" or mod_s:match("^posix%.")
           or mod_s == "jit"
           or mod_s:match("^jit%.")
           or mod_s == "ngx.pipe" or mod_s:match("^ngx%.pipe%.")
           or mod_s == "ngx.process" or mod_s:match("^ngx%.process%.")
           or mod_s == "resty.shell" or mod_s:match("^resty%.shell%.") then
          local caller = dbg_getinfo and dbg_getinfo(2, "S")
          local src = caller and tostring(caller.source or "") or ""
          if not src:find("^@/usr/local/openresty/") then
            orig_error("Blocked in ALOHA Safe Mode: restricted module access is disabled: " .. mod_s)
          end
          if mod_s == "ffi" then return cached_ffi end
          if mod_s == "jit" then return cached_jit end
        end
        orig_package.path, orig_package.cpath = locked_path, locked_cpath
        local res = orig_require(mod_s)
        orig_package.loaded.ffi = nil
        return res
      end

      local trusted_debug = {
        getinfo = dbg_getinfo,
        getupvalue = dbg_getupvalue and function(...)
          assert_trusted_debug_caller()
          return dbg_getupvalue(...)
        end or nil,
        setupvalue = dbg_setupvalue and function(...)
          assert_trusted_debug_caller()
          return dbg_setupvalue(...)
        end or nil,
        upvaluejoin = dbg_upvaluejoin and function(...)
          assert_trusted_debug_caller()
          return dbg_upvaluejoin(...)
        end or nil,
      }
      -- Lapis clones functions internally. Only framework chunks can access
      -- the debug operations it needs, including through require("debug").
      _G.debug = setmetatable({traceback=dbg_traceback}, {
        __index = function(_, key)
          if framework(caller_source()) then return trusted_debug[key] end
        end, __metatable=false
      })
      orig_package.loaded.debug = _G.debug
      -- Give application code no reference to the native searchers or path.
      local public_package = { loaded=orig_package.loaded, config=orig_package.config, seeall=orig_package.seeall }
      local safe_package = setmetatable({}, {
        __index = function(_, key)
          -- Only the bundled Loadkit can install the Etlua template loader.
          if caller_source() == "@/usr/local/share/lua/5.1/loadkit.lua" then
            if key == "path" then return ${JSON.stringify(appRoot + "/?.lua;" + appRoot + "/?/init.lua")} end
            if key == "loaders" then return orig_package.loaders end
          end
          return public_package[key]
        end,
        __newindex = blocked, __metatable=false
      })
      orig_package.loaded.package = safe_package
      _G.package = safe_package
    end
  `;

  return `worker_processes 1;
daemon off;
pid ${cfg.runtimeDir}/nginx.pid;
error_log ${cfg.runtimeDir}/logs/error.log error;

env ALOHA_DB_PATH;
env ALOHA_BRIDGE_SOCKET;
env ALOHA_BRIDGE_TOKEN;
env ALOHA_CRON_TOKEN;
env ALOHA_SESSION_SECRET;
env ALOHA_SAFE_MODE;
env ALOHA_SITE_NAME;
env ALOHA_UPLOADS_DIR;
env ALOHA_LIVE_ORIGIN;
${standaloneExport ? "" : "env ALOHA_TRUST_ROUTER_HEADERS;"}
env CLOUDRON_POSTGRESQL_URL;
env LAPIS_ENVIRONMENT;

events {
  worker_connections 512;
}

http {
  include /usr/local/openresty/nginx/conf/mime.types;
  default_type application/octet-stream;
  sendfile on;
  server_tokens off;
  client_max_body_size 10m;

  access_log off;
  client_body_temp_path ${cfg.runtimeDir}/client_body_temp;
  proxy_temp_path ${cfg.runtimeDir}/proxy_temp;
  fastcgi_temp_path ${cfg.runtimeDir}/fastcgi_temp;
  uwsgi_temp_path ${cfg.runtimeDir}/uwsgi_temp;
  scgi_temp_path ${cfg.runtimeDir}/scgi_temp;

  lua_code_cache ${cfg.codeCache};
  lua_package_path "${luaPath}";
  lua_package_cpath "${luaCpath}";

  ${cfg.codeCache === "on" ? `init_by_lua_block {
    ${safeModeLuaBlock}
  }` : "# Uncached request VMs inherit package.path from the parent. Sandbox each in content_by_lua."}

  server {
    listen ${standaloneExport ? "8080" : "unix:" + cfg.socketPath};
    charset utf-8;
    ${standaloneExport ? `rewrite_by_lua_block {
      for name in pairs(ngx.req.get_headers(0)) do
        if name:lower():gsub("_", "-"):find("^x%-aloha%-") then ngx.req.clear_header(name) end
      end
    }` : ""}

    location /static/ {
      alias ${appRoot}/static/;
      disable_symlinks on from=${appRoot};
      access_log off;
      ${cfg.codeCache === "off" ? 'expires off;\n      add_header Cache-Control "no-store, no-cache, must-revalidate" always;' : "expires 10m;"}
    }

    location /uploads/ {
      alias ${resolve(cfg.uploadsDir)}/;
      disable_symlinks on from=${resolve(cfg.uploadsDir)};
      access_log off;
      add_header Content-Disposition "attachment";
      add_header X-Content-Type-Options "nosniff";
    }

    location /__aloha_internal_health {
      access_log off;
      default_type application/json;
      return 200 '{"ok":true}';
    }

    location / {
      default_type text/html;
      content_by_lua_block {
        ${safeModeLuaBlock}
        -- pgmoon uses yielding cosockets. LuaJIT cannot yield from the C
        -- require() frame while app.lua sets up its tables. Invoke the same
        -- Lua loader directly, once per worker, before Lapis builds its router.
        local pg = ${standaloneExport ? "true" : cfg.postgresUrl ? "true" : "false"}
        if pg and not package.loaded.app then
          local deadline = ngx.now() + 10
          while package.loaded.__aloha_loading_app do
            if ngx.now() > deadline then error("App initialization timeout") end
            ngx.sleep(0.01)
          end
          if not package.loaded.app then
            local loader = _G.__aloha_app_loader and _G.__aloha_app_loader() or package.loaders[2]("app")
            if type(loader) ~= "function" then error("Missing app.lua") end
            package.loaded.__aloha_loading_app = true
            local ok, app = pcall(loader, "app")
            package.loaded.__aloha_loading_app = nil
            if not ok then error(app) end
            package.loaded.app = app
          end
        end
        require("lapis").serve("app")
      }
    }
  }
}
`;
}

export class OpenRestyManager extends EventEmitter {
  private readonly configs = new Map<RuntimeServiceSpec["id"], OpenRestyInstanceConfig>();
  private readonly resolvedPg = new Map<RuntimeServiceSpec["id"], string>();
  private readonly logOffsets = new Map<string, number>();
  private pollTimer: NodeJS.Timeout | null = null;
  private readonly openrestyBin: string;

  constructor(private readonly backend: RuntimeBackend,
      private readonly resolveHost: (host:string) => Promise<{ address:string; family:number }> = lookup) {
    super();
    this.openrestyBin = findOpenRestyBinary();
  }

  private ensureRuntimeDirs(cfg: OpenRestyInstanceConfig): void {
    const dirs = [
      cfg.runtimeDir,
      join(cfg.runtimeDir, "logs"),
      join(cfg.runtimeDir, "client_body_temp"),
      join(cfg.runtimeDir, "proxy_temp"),
      join(cfg.runtimeDir, "fastcgi_temp"),
      join(cfg.runtimeDir, "uwsgi_temp"),
      join(cfg.runtimeDir, "scgi_temp")
    ];
    for (const dir of dirs) {
      mkdirSync(dir, { recursive: true, mode: 0o2770 });
      try {
        chmodSync(dir, 0o2770);
      } catch {
        // ignore if owned by root/other
      }
    }
    const errLog = join(cfg.runtimeDir, "logs", "error.log");
    const fd = openSync(errLog, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o660);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid?.()) throw Error("Unsafe OpenResty error log");
      if (!this.logOffsets.has(errLog)) this.logOffsets.set(errLog, st.size);
    } finally { closeSync(fd); }
  }

  private previewOperation?: Promise<void>;
  private retryAfter = 0;

  // Serialize configuration changes. Simultaneous health checks and page loads
  // share the current result instead of racing a second restart.
  private queuePreview(operation: () => Promise<void>): Promise<void> {
    const job = (this.previewOperation ?? Promise.resolve()).then(operation, operation).finally(() => {
      if (this.previewOperation === job) this.previewOperation = undefined;
    });
    this.previewOperation = job;
    return job;
  }

  async ensurePreview(): Promise<boolean> {
    try {
      await (this.previewOperation ?? this.queuePreview(async () => {
        const cfg = this.configs.get("openresty-preview");
        if (!cfg) throw Error("Preview not configured");
        if (await probeUnixHealth(cfg.socketPath)) return;
        if (Date.now() < this.retryAfter) throw Error("Waiting to retry preview");
        try {
          await this.applyConfig(cfg);
        } catch (error) {
          this.retryAfter = Date.now() + 3000;
          console.warn("Preview recovery failed. Check the OpenResty preview error log.");
          throw error;
        }
      }));
      return true;
    } catch {
      return false;
    }
  }

  async startOrReload(cfg: OpenRestyInstanceConfig): Promise<void> {
    if (cfg.id === "openresty-preview") return this.queuePreview(() => this.applyConfig(cfg));
    return this.applyConfig(cfg);
  }

  private async applyConfig(cfg: OpenRestyInstanceConfig): Promise<void> {
    const previous = this.configs.get(cfg.id);
    this.configs.set(cfg.id, cfg);
    this.ensureRuntimeDirs(cfg);
    mkdirSync(cfg.uploadsDir, { recursive: true, mode: 0o2770 });

    const confPath = join(cfg.runtimeDir, "nginx.conf");
    const nextConf = generateNginxConf(cfg);
    const prevConf = existsSync(confPath) ? readFileSync(confPath, "utf8") : null;
    writeFileSync(confPath, nextConf, { encoding: "utf8", mode: 0o640 });

    const status = await this.backend.getServiceStatus(cfg.id);
    let running = status.running;
    if (cfg.id === "openresty-preview") {
      if (running && !await probeUnixHealth(cfg.socketPath)) {
        await this.backend.stopService(cfg.id);
        running = false;
      }
      if (!running) await clearStaleSocket(cfg.socketPath);
    }
    // The Cloudron add-on uses a service name. Nginx cosockets do not
    // consult the container's hosts file or libc resolver on their own.
    let postgresUrl = cfg.postgresUrl ?? "";
    if (postgresUrl) {
      const address = new URL(postgresUrl);
      if (!isIP(address.hostname.replace(/^\[|\]$/g, ""))) {
        const resolved = await this.resolveHost(address.hostname);
        address.hostname = resolved.family === 6 ? "[" + resolved.address + "]" : resolved.address;
        postgresUrl = address.href;
      }
    }
    if (running && this.resolvedPg.get(cfg.id) === postgresUrl && prevConf === nextConf && previous &&
        (Object.keys(cfg) as Array<keyof OpenRestyInstanceConfig>).every(key => previous[key] === cfg[key]) &&
        (Object.keys(previous) as Array<keyof OpenRestyInstanceConfig>).every(key => previous[key] === cfg[key])) {
      // With lua_code_cache off, Lapis/Lua changes take effect on the next request without HUP.
      if (cfg.codeCache === "on") {
        const oldWorkers = status.pid ? this.listChildPids(status.pid) : [];
        await this.backend.signalService(cfg.id, "HUP");
        await this.waitForWorkerRollover(status.pid, oldWorkers, 1500);
      }
      return;
    }

    const env: Record<string, string> = {
      ALOHA_TRUST_ROUTER_HEADERS: "1",
      ALOHA_DB_PATH: cfg.dbPath,
      ALOHA_BRIDGE_SOCKET: cfg.bridgeSocketPath,
      ALOHA_BRIDGE_TOKEN: cfg.bridgeToken,
      ALOHA_CRON_TOKEN: cfg.cronToken,
      ALOHA_SESSION_SECRET: cfg.sessionSecret,
      ALOHA_SAFE_MODE: cfg.safeMode ? "1" : "0",
      ALOHA_SITE_NAME: cfg.siteName,
      ALOHA_UPLOADS_DIR: cfg.uploadsDir,
      ALOHA_LIVE_ORIGIN: cfg.liveOriginUrl ?? "",
      CLOUDRON_POSTGRESQL_URL: postgresUrl,
      LAPIS_ENVIRONMENT: "production"
    };

    await this.backend.startService({
      id: cfg.id,
      command: this.openrestyBin,
      args: ["-p", cfg.runtimeDir, "-c", confPath],
      cwd: cfg.appRoot,
      env
    });

    this.resolvedPg.set(cfg.id, postgresUrl);
    await this.waitForSocket(cfg.socketPath, 5000);
    this.startErrorLogTailer();
  }

  async reloadCodeOrConfig(id: RuntimeServiceSpec["id"]): Promise<void> {
    const cfg = this.configs.get(id);
    if (!cfg) return;
    await this.startOrReload(cfg);
  }

  async restart(id: RuntimeServiceSpec["id"]): Promise<void> {
    const cfg = this.configs.get(id);
    if (!cfg) return;
    await this.backend.stopService(id);
    await this.startOrReload(cfg);
  }

  async stop(id: RuntimeServiceSpec["id"]): Promise<void> {
    await this.backend.stopService(id);
    const cfg = this.configs.get(id);
    if (cfg) this.logOffsets.delete(join(cfg.runtimeDir, "logs", "error.log"));
    this.configs.delete(id);
    this.resolvedPg.delete(id);
  }

  async stopAll(): Promise<void> {
    await this.previewOperation?.catch(() => undefined);
    this.configs.clear();
    this.resolvedPg.clear();
    this.logOffsets.clear();
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    await this.backend.shutdown();
  }

  private async waitForSocket(socketPath: string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await probeUnixHealth(socketPath)) {
        try {
          chmodSync(socketPath, 0o660);
        } catch {
          // ignore if unowned
        }
        return;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    // Check error log tail for diagnosis
    const anyCfg = [...this.configs.values()].find((c) => c.socketPath === socketPath);
    let errDetail = "";
    if (anyCfg) {
      const errLog = join(anyCfg.runtimeDir, "logs", "error.log");
      try {
        const fd = openSync(errLog, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const stat = fstatSync(fd);
          if (stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid?.()) {
            const tail = Buffer.alloc(4096);
            const n = readSync(fd, tail, 0, tail.length, Math.max(0, stat.size - tail.length));
            errDetail = tail.toString("utf8", 0, n).split("\n")
              .map(line => parseOpenRestyErrorLine(line)?.message).filter(Boolean).slice(-1).join("");
          }
        } finally { closeSync(fd); }
      } catch { /* Untrusted log unavailable. Preserve the original timeout. */ }
    }
    throw new Error(`OpenResty socket ${socketPath} did not answer within ${timeoutMs}ms. ${errDetail}`);
  }

  private listChildPids(masterPid: number): number[] {
    const children: number[] = [];
    try {
      for (const entry of readdirSync("/proc")) {
        if (!/^\d+$/.test(entry)) continue;
        try {
          const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
          const closeParen = stat.lastIndexOf(")");
          if (closeParen === -1) continue;
          const rest = stat.slice(closeParen + 2).split(" ");
          const ppid = Number.parseInt(rest[1] ?? "", 10);
          if (ppid === masterPid) {
            children.push(Number.parseInt(entry, 10));
          }
        } catch {
          // process exited or unreadable
        }
      }
    } catch {
      // /proc unavailable
    }
    return children;
  }

  private async waitForWorkerRollover(
    masterPid: number | null,
    oldWorkers: number[],
    timeoutMs: number
  ): Promise<void> {
    if (!masterPid || oldWorkers.length === 0) {
      await new Promise((r) => setTimeout(r, 250));
      return;
    }
    const oldSet = new Set(oldWorkers);
    const deadline = Date.now() + timeoutMs;
    await new Promise((r) => setTimeout(r, 30));
    while (Date.now() < deadline) {
      const current = this.listChildPids(masterPid);
      const hasNewWorker = current.some((pid) => !oldSet.has(pid));
      const allOldExited = current.every((pid) => !oldSet.has(pid));
      if (hasNewWorker && allOldExited) {
        return;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  private startErrorLogTailer(): void {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      for (const cfg of this.configs.values()) {
        const logPath = join(cfg.runtimeDir, "logs", "error.log");
        this.pollErrorLogFile(logPath, cfg.id);
      }
    }, 500);
    this.pollTimer.unref?.();
  }

  private pollErrorLogFile(logPath: string, instanceId: OpenRestyInstanceConfig["id"]): void {
    try {
      const st = statSync(logPath);
      const prevOffset = this.logOffsets.get(logPath) ?? 0;
      if (st.size === prevOffset && st.size < maxRuntimeLogBytes) return;
      const log = readRuntimeLog(logPath, prevOffset);
      if (!log) return;
      this.logOffsets.set(logPath, log.offset);
      for (const line of log.text.split(/\r?\n/)) {
        const parsed = parseOpenRestyErrorLine(line);
        if (parsed) {
          this.emit("app_error", { ...parsed, instanceId });
        }
      }
    } catch {
      // ignore transient log read errors
    }
  }
}

export function parseOpenRestyErrorLine(line: string): ParsedAppError | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  const jsonIdx = trimmed.indexOf("APP_ERROR ");
  if (jsonIdx !== -1) {
    const rawJson = trimmed.slice(jsonIdx + "APP_ERROR ".length).trim();
    try {
      // ngx.log appends request metadata after the JSON object.
      const payload = rawJson.split(/(?<=\}), (?:client|server|request|context):/, 1)[0];
      const parsed = JSON.parse(payload) as {
        route?: string;
        status?: number;
        error_class?: string;
        file?: string;
        line?: number;
      };
      const file = typeof parsed.file === "string" ? parsed.file.split("/").pop() : "";
      const location = file && /^[\w.-]+\.(?:et)?lua$/.test(file) ? file : "app.lua";
      return {
        source: "lua",
        route: typeof parsed.route === "string" ? parsed.route.split("?")[0] : "/",
        statusCode: typeof parsed.status === "number" ? parsed.status : 500,
        errorClass: typeof parsed.error_class === "string" ? parsed.error_class : "LuaHandlerError",
        message: `Lua exception at ${location}:${Number(parsed.line) || 0}`
      };
    } catch {
      // fall through
    }
  }

  if (trimmed.includes("[error]") || trimmed.includes("lua entry thread aborted")) {
    const reqMatch = trimmed.match(/request:\s*"[A-Z]+\s+([^"\s?]+)/);
    const route = reqMatch?.[1] || "/";
    if (route.startsWith("/__errortest/")) return null;
    const location = trimmed.match(/[\w.-]+\.(?:et)?lua:\d+/)?.[0];
    return {
      source: "nginx",
      route,
      statusCode: 500,
      errorClass: "OpenRestyRuntimeError",
      message: location ? `OpenResty error at ${location}` : "OpenResty runtime error"
    };
  }

  return null;
}
