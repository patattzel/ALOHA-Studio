local app = require("lapis").Application()
local aloha = require("aloha")
local db = aloha.db
local json = require("cjson.safe")
app:enable("etlua")
db.setup()
aloha.errors.install(app)
aloha.auth.install(app, {site_name = "Atlas"})

local seed = {
  minutes = 1110,
  crews = {"Indigo", "Lima", "Sierra", "Nova", "Echo", "Kilo"},
  zones = {"Hauptbühne", "Food Market", "Westtor", "Rheinbühne", "Camping", "Osttor"},
  tickets = {
    {title="Lichtprobe vorziehen", zone=1, priority=2, crew=1, at=1085},
    {title="Mehr Becher an Bar 3", zone=2, priority=1, at=1097},
    {title="Nachschub für Bändchen", zone=3, priority=3, at=1108}
  },
  log = {{at=1080, text="Einlass geöffnet"}, {at=1085, text="Indigo übernimmt Lichtprobe"},
    {at=1097, text="Food Market benötigt Becher"}, {at=1108, text="Westtor meldet knappe Bändchen"}}
}
db.query("CREATE TABLE IF NOT EXISTS atlas_board (id INTEGER PRIMARY KEY, rev INTEGER NOT NULL, payload TEXT NOT NULL)")
db.query("INSERT INTO atlas_board VALUES (1, 0, ?) ON CONFLICT (id) DO NOTHING", json.encode(seed))

local function read()
  local row = db.query("SELECT rev, payload FROM atlas_board WHERE id = 1")[1]
  local board = assert(json.decode(row.payload))
  board.rev = tonumber(row.rev)
  return board
end

app:get("/", function() return { render="index", layout=false } end)
app:get("/health", function() return {json={ok=tonumber(db.scalar("SELECT 1")) == 1}} end)
app:get("/ops", function() return {json=read()} end)

local function fail(msg, status)
  return {status=status or 422, json={error=msg}}
end
local function number(n)
  if type(n) == "string" and n:match("^%d+$") then return tonumber(n) end
end
app:post("/ops", function(self)
  local p, b = self.params, read()
  local conflict = fail("Stand geändert. Bitte erneut prüfen.",409)
  if number(p.rev) ~= b.rev then return conflict end
  local item, note = b.tickets[number(p.ticket)]
  if p.action == "advance" and b.minutes < 1410 then
    b.minutes = b.minutes + 15
    note = "Simulation um 15 Minuten vorgestellt"
  elseif p.action == "create" then
    local z, priority = number(p.zone), number(p.priority)
    local title = type(p.title) == "string" and p.title:match("^%s*(.-)%s*$")
    if not (b.zones[z] and priority and priority >= 1 and priority <= 3 and title and
       #title >= 3 and #title <= 240 and not title:find("%c")) then
      return fail("Bitte Ort, Priorität und eine kurze Meldung angeben.")
    end
    if #b.tickets >= 200 then return fail("Demo-Limit erreicht.") end
    table.insert(b.tickets, {title=title,zone=z,priority=priority,at=b.minutes})
    note = b.zones[z].." · "..title
  elseif item and not item.done and p.action == "assign" and not item.crew then
    local crew = number(p.crew)
    if not b.crews[crew] then return fail("Bitte Team wählen.") end
    for _, t in ipairs(b.tickets) do
      if not t.done and t.crew == crew then return fail("Team bereits im Einsatz.") end
    end
    item.crew = crew
    note = b.crews[crew].." übernimmt · "..item.title
  elseif item and not item.done and item.crew and p.action == "close" then
    item.done = true
    note = "Erledigt · "..item.title
  else
    return fail("Aktion nicht verfügbar.")
  end
  table.insert(b.log, {at=b.minutes,text=note})
  local rows = db.query("UPDATE atlas_board SET rev = rev + 1, payload = ? WHERE id = 1 AND rev = ? RETURNING rev", json.encode(b), b.rev)
  if not rows[1] then return conflict end
  b.rev = b.rev + 1
  return {json=b}
end)
return app
