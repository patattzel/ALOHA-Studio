local lapis = require("lapis")
local app_helpers = require("lapis.application")
local aloha = require("aloha")

local json_params = app_helpers.json_params
local db = aloha.db
local auth = aloha.auth
local mail = aloha.mail
local cron = aloha.cron
local util = aloha.util

local app = lapis.Application()
app:enable("etlua")
app.layout = "layout"

local SITE_NAME = os.getenv("ALOHA_SITE_NAME") or "ALOHA Workspace"

db.setup()
aloha.errors.install(app)
auth.ensure_schema()
auth.install(app, {
  site_name = SITE_NAME,
  after_login_path = "/dashboard",
})
auth.mount_routes(app, {
  site_name = SITE_NAME,
  after_login_path = "/dashboard",
})

local app_schema_ready = false
local app_schema_pending = false

local function run_app_schema()
  if db.is_postgres() then
    db.query([[
      CREATE TABLE IF NOT EXISTS projects (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        owner_id INTEGER NOT NULL REFERENCES _aloha_users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL
      )
    ]])
    db.query([[
      CREATE TABLE IF NOT EXISTS project_tasks (
        id SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER REFERENCES _aloha_users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
      )
    ]])
    db.query([[
      CREATE TABLE IF NOT EXISTS announcements (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        author_id INTEGER REFERENCES _aloha_users(id) ON DELETE SET NULL,
        source TEXT NOT NULL DEFAULT 'admin',
        is_public INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      )
    ]])
  else
    db.query([[
      CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        owner_id INTEGER NOT NULL REFERENCES _aloha_users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL
      )
    ]])
    db.query([[
      CREATE TABLE IF NOT EXISTS project_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        done INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER REFERENCES _aloha_users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL
      )
    ]])
    db.query([[
      CREATE TABLE IF NOT EXISTS announcements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        author_id INTEGER REFERENCES _aloha_users(id) ON DELETE SET NULL,
        source TEXT NOT NULL DEFAULT 'admin',
        is_public INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      )
    ]])
  end

  db.query("CREATE INDEX IF NOT EXISTS idx_projects_owner_id ON projects(owner_id)")
  db.query("CREATE INDEX IF NOT EXISTS idx_project_tasks_project_id ON project_tasks(project_id)")
  db.query("CREATE INDEX IF NOT EXISTS idx_announcements_public ON announcements(is_public)")

  local count = tonumber(db.scalar("SELECT COUNT(*) AS cnt FROM announcements")) or 0
  if count == 0 then
    db.insert("announcements", {
      title = "Welcome to " .. SITE_NAME,
      body = "Your ALOHA portal is ready. Create an account (the first user becomes Admin) to manage projects, tasks, and team updates.",
      source = "admin",
      is_public = 1,
      created_at = util.utc_now_iso(),
    })
  end

  app_schema_ready = true
  app_schema_pending = false
end

local function ensure_app_schema()
  if app_schema_ready then
    return
  end
  if ngx and ngx.get_phase and ngx.get_phase() == "init" and db.is_postgres() then
    app_schema_pending = true
    return
  end
  run_app_schema()
end

ensure_app_schema()

app:before_filter(function(self)
  if app_schema_pending and not (ngx and ngx.get_phase and ngx.get_phase() == "init") then
    run_app_schema()
  end
  self.site_name = SITE_NAME
  self.current_path = (self.req and self.req.parsed_url and self.req.parsed_url.path) or "/"
end)

local function can_access_project(user, project)
  if not user or not project then
    return false
  end
  return tonumber(project.owner_id) == tonumber(user.id) or user.role == "admin"
end

local function load_project_with_counts(project_id)
  return db.select_one([[
    SELECT
      p.id,
      p.name,
      p.description,
      p.status,
      p.owner_id,
      p.created_at,
      COUNT(t.id) AS total_tasks,
      COALESCE(SUM(CASE WHEN t.done = 0 THEN 1 ELSE 0 END), 0) AS open_tasks
    FROM projects p
    LEFT JOIN project_tasks t ON t.project_id = p.id
    WHERE p.id = ?
    GROUP BY p.id, p.name, p.description, p.status, p.owner_id, p.created_at
  ]], project_id)
end

local function query_user_projects(user_id, q, status_filter)
  local has_q = q ~= ""
  local pattern = "%" .. q .. "%"
  local has_status = (status_filter == "active" or status_filter == "archived")

  if has_q and has_status then
    return db.query([[
      SELECT
        p.id, p.name, p.description, p.status, p.owner_id, p.created_at,
        COUNT(t.id) AS total_tasks,
        COALESCE(SUM(CASE WHEN t.done = 0 THEN 1 ELSE 0 END), 0) AS open_tasks
      FROM projects p
      LEFT JOIN project_tasks t ON t.project_id = p.id
      WHERE p.owner_id = ? AND p.status = ? AND (LOWER(p.name) LIKE LOWER(?) OR LOWER(p.description) LIKE LOWER(?))
      GROUP BY p.id, p.name, p.description, p.status, p.owner_id, p.created_at
      ORDER BY p.id DESC
    ]], user_id, status_filter, pattern, pattern)
  elseif has_q then
    return db.query([[
      SELECT
        p.id, p.name, p.description, p.status, p.owner_id, p.created_at,
        COUNT(t.id) AS total_tasks,
        COALESCE(SUM(CASE WHEN t.done = 0 THEN 1 ELSE 0 END), 0) AS open_tasks
      FROM projects p
      LEFT JOIN project_tasks t ON t.project_id = p.id
      WHERE p.owner_id = ? AND (LOWER(p.name) LIKE LOWER(?) OR LOWER(p.description) LIKE LOWER(?))
      GROUP BY p.id, p.name, p.description, p.status, p.owner_id, p.created_at
      ORDER BY p.id DESC
    ]], user_id, pattern, pattern)
  elseif has_status then
    return db.query([[
      SELECT
        p.id, p.name, p.description, p.status, p.owner_id, p.created_at,
        COUNT(t.id) AS total_tasks,
        COALESCE(SUM(CASE WHEN t.done = 0 THEN 1 ELSE 0 END), 0) AS open_tasks
      FROM projects p
      LEFT JOIN project_tasks t ON t.project_id = p.id
      WHERE p.owner_id = ? AND p.status = ?
      GROUP BY p.id, p.name, p.description, p.status, p.owner_id, p.created_at
      ORDER BY p.id DESC
    ]], user_id, status_filter)
  else
    return db.query([[
      SELECT
        p.id, p.name, p.description, p.status, p.owner_id, p.created_at,
        COUNT(t.id) AS total_tasks,
        COALESCE(SUM(CASE WHEN t.done = 0 THEN 1 ELSE 0 END), 0) AS open_tasks
      FROM projects p
      LEFT JOIN project_tasks t ON t.project_id = p.id
      WHERE p.owner_id = ?
      GROUP BY p.id, p.name, p.description, p.status, p.owner_id, p.created_at
      ORDER BY p.id DESC
    ]], user_id)
  end
end

app:get("/", function(self)
  self.page_title = "Home"
  self.announcements = db.query([[
    SELECT id, title, body, source, created_at
    FROM announcements
    WHERE is_public = 1
    ORDER BY id DESC
    LIMIT 5
  ]])
  self.project_count = tonumber(db.scalar("SELECT COUNT(*) FROM projects")) or 0
  self.member_count = tonumber(db.scalar("SELECT COUNT(*) FROM _aloha_users WHERE disabled = 0")) or 0
  return { render = "index" }
end)

app:get("/health", function(self)
  local ok = db.scalar("SELECT 1")
  return {
    json = {
      ok = tonumber(ok) == 1,
      dialect = db.dialect(),
    },
  }
end)

app:get("/dashboard", function(self)
  local denied = auth.require_login(self)
  if denied then return denied end

  self.page_title = "Dashboard"
  local uid = self.current_user.id

  self.stats = {
    projects = tonumber(db.scalar("SELECT COUNT(*) FROM projects WHERE owner_id = ?", uid)) or 0,
    open_tasks = tonumber(db.scalar([[
      SELECT COUNT(*)
      FROM project_tasks t
      INNER JOIN projects p ON p.id = t.project_id
      WHERE p.owner_id = ? AND t.done = 0
    ]], uid)) or 0,
    done_tasks = tonumber(db.scalar([[
      SELECT COUNT(*)
      FROM project_tasks t
      INNER JOIN projects p ON p.id = t.project_id
      WHERE p.owner_id = ? AND t.done = 1
    ]], uid)) or 0,
    announcements = tonumber(db.scalar("SELECT COUNT(*) FROM announcements")) or 0,
  }

  self.recent_projects = db.query([[
    SELECT
      p.id, p.name, p.description, p.status, p.owner_id, p.created_at,
      COUNT(t.id) AS total_tasks,
      COALESCE(SUM(CASE WHEN t.done = 0 THEN 1 ELSE 0 END), 0) AS open_tasks
    FROM projects p
    LEFT JOIN project_tasks t ON t.project_id = p.id
    WHERE p.owner_id = ?
    GROUP BY p.id, p.name, p.description, p.status, p.owner_id, p.created_at
    ORDER BY p.id DESC
    LIMIT 6
  ]], uid)

  self.announcements = db.query([[
    SELECT id, title, body, source, is_public, created_at
    FROM announcements
    ORDER BY id DESC
    LIMIT 5
  ]])

  return { render = "dashboard" }
end)

app:get("/projects", function(self)
  local denied = auth.require_login(self)
  if denied then return denied end

  self.page_title = "Projects"
  self.q = util.trim(self.params.q)
  self.status_filter = util.trim(self.params.status):lower()
  if self.status_filter ~= "active" and self.status_filter ~= "archived" then
    self.status_filter = "all"
  end

  self.projects = query_user_projects(self.current_user.id, self.q, self.status_filter)

  if util.is_htmx(self) and self.params.partial == "list" then
    if #self.projects == 0 then
      return {
        layout = false,
        content_type = "text/html; charset=utf-8",
        '<div class="aloha-empty" data-aloha="Empty Projects State"><h3>No matching projects</h3><p class="aloha-muted">Try another search or create a new project above.</p></div>',
      }
    end
    local out = {}
    for _, proj in ipairs(self.projects) do
      self.project = proj
      out[#out + 1] = require("views.partials.project_card")({ project = proj }):render_to_string()
    end
    self.project = nil
    return {
      layout = false,
      content_type = "text/html; charset=utf-8",
      table.concat(out, "\n"),
    }
  end

  return { render = "projects" }
end)

app:post("/projects", function(self)
  local denied = auth.require_login(self)
  if denied then return denied end

  local name = util.trim(self.params.name)
  local description = util.trim(self.params.description)

  if name == "" or #name > 120 then
    if util.is_htmx(self) then
      return {
        status = 422,
        layout = false,
        content_type = "text/html; charset=utf-8",
        headers = {
          ["HX-Retarget"] = "#projects-feedback",
          ["HX-Reswap"] = "innerHTML",
        },
        '<div class="aloha-alert aloha-alert-danger" role="alert">Please enter a project name (1 to 120 characters).</div>',
      }
    end
    self.page_title = "Projects"
    self.error_msg = "Please enter a project name (1 to 120 characters)."
    self.q = ""
    self.status_filter = "all"
    self.projects = query_user_projects(self.current_user.id, "", "all")
    return { status = 422, render = "projects" }
  end

  local res = db.insert("projects", {
    name = name,
    description = description,
    status = "active",
    owner_id = self.current_user.id,
    created_at = util.utc_now_iso(),
  }, "id")
  local new_id = res and res[1] and res[1].id

  if util.is_htmx(self) then
    self.project = load_project_with_counts(new_id)
    return {
      layout = false,
      headers = {
        ["HX-Trigger"] = "projectCreated",
      },
      render = "partials.project_card",
    }
  end

  return { redirect_to = "/projects/" .. tostring(new_id), status = 302 }
end)

app:get("/projects/:id", function(self)
  local denied = auth.require_login(self)
  if denied then return denied end

  local project_id = tonumber(self.params.id)
  if not project_id then
    return app.handle_404(self)
  end

  local project = load_project_with_counts(project_id)
  if not project then
    return app.handle_404(self)
  end
  if not can_access_project(self.current_user, project) then
    return {
      status = 403,
      layout = "layout",
      render = "project_detail",
    }
  end

  self.page_title = project.name
  self.project = project
  self.tasks = db.query([[
    SELECT id, project_id, title, done, created_by, created_at
    FROM project_tasks
    WHERE project_id = ?
    ORDER BY done ASC, id DESC
  ]], project_id)

  return { render = "project_detail" }
end)

app:post("/projects/:id/tasks", function(self)
  local denied = auth.require_login(self)
  if denied then return denied end

  local project_id = tonumber(self.params.id)
  if not project_id then
    return app.handle_404(self)
  end

  local project = db.select_one("SELECT id, name, owner_id FROM projects WHERE id = ?", project_id)
  if not project then
    return app.handle_404(self)
  end
  if not can_access_project(self.current_user, project) then
    return { status = 403, layout = false, json = { error = "Forbidden" } }
  end

  local title = util.trim(self.params.title)
  if title == "" or #title > 200 then
    if util.is_htmx(self) then
      return {
        status = 422,
        layout = false,
        content_type = "text/html; charset=utf-8",
        headers = {
          ["HX-Retarget"] = "#task-feedback",
          ["HX-Reswap"] = "innerHTML",
        },
        '<div class="aloha-alert aloha-alert-danger" role="alert">Task title is required (up to 200 characters).</div>',
      }
    end
    return { redirect_to = "/projects/" .. tostring(project_id), status = 302 }
  end

  local res = db.insert("project_tasks", {
    project_id = project_id,
    title = title,
    done = 0,
    created_by = self.current_user.id,
    created_at = util.utc_now_iso(),
  }, "id")
  local task_id = res and res[1] and res[1].id

  if util.is_htmx(self) then
    self.task = db.select_one(
      "SELECT id, project_id, title, done, created_by, created_at FROM project_tasks WHERE id = ?",
      task_id
    )
    return { layout = false, render = "partials.task_row" }
  end

  return { redirect_to = "/projects/" .. tostring(project_id), status = 302 }
end)

app:post("/tasks/:id/toggle", function(self)
  local denied = auth.require_login(self)
  if denied then return denied end

  local task_id = tonumber(self.params.id)
  if not task_id then
    return app.handle_404(self)
  end

  local task = db.select_one([[
    SELECT t.id, t.project_id, t.title, t.done, t.created_by, t.created_at, p.owner_id
    FROM project_tasks t
    INNER JOIN projects p ON p.id = t.project_id
    WHERE t.id = ?
  ]], task_id)
  if not task then
    return app.handle_404(self)
  end
  if not can_access_project(self.current_user, task) then
    return { status = 403, layout = false, json = { error = "Forbidden" } }
  end

  local next_done = (tonumber(task.done) == 1) and 0 or 1
  db.update("project_tasks", { done = next_done }, { id = task_id })

  if util.is_htmx(self) then
    task.done = next_done
    self.task = task
    return { layout = false, render = "partials.task_row" }
  end

  return { redirect_to = "/projects/" .. tostring(task.project_id), status = 302 }
end)

app:delete("/tasks/:id", function(self)
  local denied = auth.require_login(self)
  if denied then return denied end

  local task_id = tonumber(self.params.id)
  if not task_id then
    return app.handle_404(self)
  end

  local task = db.select_one([[
    SELECT t.id, t.project_id, p.owner_id
    FROM project_tasks t
    INNER JOIN projects p ON p.id = t.project_id
    WHERE t.id = ?
  ]], task_id)
  if not task then
    return app.handle_404(self)
  end
  if not can_access_project(self.current_user, task) then
    return { status = 403, layout = false, json = { error = "Forbidden" } }
  end

  db.delete("project_tasks", { id = task_id })

  if util.is_htmx(self) then
    return {
      status = 200,
      layout = false,
      content_type = "text/html; charset=utf-8",
      "",
    }
  end

  return { redirect_to = "/projects/" .. tostring(task.project_id), status = 302 }
end)

app:get("/profile", function(self)
  local denied = auth.require_login(self)
  if denied then return denied end

  self.page_title = "Profile"
  if self.params.saved == "1" then
    self.success_msg = "Your profile has been updated."
  end
  return { render = "profile" }
end)

app:post("/profile", function(self)
  local denied = auth.require_login(self)
  if denied then return denied end

  self.page_title = "Profile"
  local display_name = util.trim(self.params.display_name)
  if display_name == "" or #display_name > 100 then
    self.error_msg = "Display name must be between 1 and 100 characters."
    return { status = 422, render = "profile" }
  end

  db.update("_aloha_users", { display_name = display_name }, { id = self.current_user.id })
  self.current_user.display_name = display_name
  return { redirect_to = "/profile?saved=1", status = 302 }
end)

app:get("/admin", function(self)
  local denied = auth.require_role(self, "admin")
  if denied then return denied end

  self.page_title = "Admin Console"
  self.users = auth.list_users()
  self.announcements = db.query([[
    SELECT id, title, body, source, is_public, created_at
    FROM announcements
    ORDER BY id DESC
    LIMIT 15
  ]])
  self.totals = {
    users = #self.users,
    projects = tonumber(db.scalar("SELECT COUNT(*) FROM projects")) or 0,
    open_tasks = tonumber(db.scalar("SELECT COUNT(*) FROM project_tasks WHERE done = 0")) or 0,
  }
  if self.params.announced == "1" then
    self.success_msg = "Announcement published."
  elseif self.params.updated == "1" then
    self.success_msg = "User role updated."
  elseif self.params.cron_synced == "1" then
    self.success_msg = "Daily digest schedule synced with Studio scheduler."
  elseif self.params.err == "last_admin" then
    self.error_msg = "Cannot demote the last active administrator."
  end
  return { render = "admin" }
end)

app:post("/admin/announcements", function(self)
  local denied = auth.require_role(self, "admin")
  if denied then return denied end

  local title = util.trim(self.params.title)
  local body = util.trim(self.params.body)
  local is_public = (self.params.is_public == "1" or self.params.is_public == "on") and 1 or 0
  local send_email = (self.params.send_email == "1" or self.params.send_email == "on")

  if title == "" or body == "" then
    self.page_title = "Admin Console"
    self.error_msg = "Both title and message are required for an announcement."
    self.users = auth.list_users()
    self.announcements = db.query("SELECT id, title, body, source, is_public, created_at FROM announcements ORDER BY id DESC LIMIT 15")
    self.totals = {
      users = #self.users,
      projects = tonumber(db.scalar("SELECT COUNT(*) FROM projects")) or 0,
      open_tasks = tonumber(db.scalar("SELECT COUNT(*) FROM project_tasks WHERE done = 0")) or 0,
    }
    return { status = 422, render = "admin" }
  end

  db.insert("announcements", {
    title = title,
    body = body,
    author_id = self.current_user.id,
    source = "admin",
    is_public = is_public,
    created_at = util.utc_now_iso(),
  })

  if send_email then
    local recipients = db.query("SELECT email FROM _aloha_users WHERE disabled = 0")
    for _, row in ipairs(recipients or {}) do
      if row.email and row.email ~= "" then
        pcall(mail.send, {
          to = row.email,
          subject = "[" .. SITE_NAME .. "] " .. title,
          text = body,
          html = "<h2>" .. util.escape_html(title) .. "</h2><p>" .. util.escape_html(body) .. "</p>",
        })
      end
    end
  end

  return { redirect_to = "/admin?announced=1", status = 302 }
end)

app:post("/admin/users/:id/role", function(self)
  local denied = auth.require_role(self, "admin")
  if denied then return denied end

  local target_id = tonumber(self.params.id)
  local new_role = util.trim(self.params.role):lower()
  if not target_id or (new_role ~= "admin" and new_role ~= "member") then
    return { redirect_to = "/admin", status = 302 }
  end

  local target = auth.find_user_by_id(target_id)
  if not target then
    return app.handle_404(self)
  end

  if target.role == "admin" and new_role ~= "admin" then
    local admin_count = tonumber(db.scalar("SELECT COUNT(*) FROM _aloha_users WHERE role = 'admin' AND disabled = 0")) or 0
    if admin_count <= 1 then
      return { redirect_to = "/admin?err=last_admin", status = 302 }
    end
  end

  db.update("_aloha_users", { role = new_role }, { id = target_id })
  return { redirect_to = "/admin?updated=1", status = 302 }
end)

app:post("/admin/cron/sync", function(self)
  local denied = auth.require_role(self, "admin")
  if denied then return denied end

  pcall(cron.register, "daily-digest", "0 8 * * *", "/_cron/daily-digest")
  return { redirect_to = "/admin?cron_synced=1", status = 302 }
end)

app:post("/_hooks/mail", json_params(function(self)
  if not mail.verify_hook(self) then
    return { status = 403, layout = false, json = { error = "Forbidden" } }
  end

  local from_addr = util.trim(self.params.from or self.params.fromAddress or "mail@unknown")
  local subject = util.trim(self.params.subject)
  if subject == "" then
    subject = "Incoming message from " .. from_addr
  end
  local body = util.trim(self.params.text or self.params.body or self.params.bodyPreview or "")
  if body == "" then
    body = "(Empty message body)"
  end

  local title = "[Inbox] " .. subject
  local note_body = "From: " .. from_addr .. "\n\n" .. body

  local res = db.insert("announcements", {
    title = title,
    body = note_body,
    source = "mail",
    is_public = 0,
    created_at = util.utc_now_iso(),
  }, "id")

  return {
    status = 200,
    layout = false,
    json = {
      ok = true,
      announcement_id = res and res[1] and res[1].id,
    },
  }
end))

app:post("/_cron/daily-digest", json_params(function(self)
  if not cron.verify_request(self) then
    return { status = 403, layout = false, json = { error = "Forbidden" } }
  end

  local open_tasks = tonumber(db.scalar("SELECT COUNT(*) FROM project_tasks WHERE done = 0")) or 0
  local total_projects = tonumber(db.scalar("SELECT COUNT(*) FROM projects WHERE status = 'active'")) or 0
  local admins = db.query("SELECT email, display_name FROM _aloha_users WHERE role = 'admin' AND disabled = 0")

  local notified = 0
  local summary = string.format(
    "Daily Workspace Digest for %s:\n- Active projects: %d\n- Open tasks: %d",
    SITE_NAME,
    total_projects,
    open_tasks
  )

  for _, admin in ipairs(admins or {}) do
    if admin.email and admin.email ~= "" then
      local ok = pcall(mail.send, {
        to = admin.email,
        subject = "Daily Digest, " .. SITE_NAME,
        text = summary,
        html = "<p>" .. util.escape_html(summary):gsub("\n", "<br />") .. "</p>",
      })
      if ok then
        notified = notified + 1
      end
    end
  end

  return {
    status = 200,
    layout = false,
    json = {
      ok = true,
      active_projects = total_projects,
      open_tasks = open_tasks,
      admins_notified = notified,
    },
  }
end))

return app
