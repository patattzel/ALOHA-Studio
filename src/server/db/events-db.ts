import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type {
  ActivityCard,
  AgentJobSummary,
  AppSecretSummary,
  ChatMessageRecord,
  CronRunSummary,
  ErrorEventRecord,
  InviteSummary,
  MailLogRecord,
  PendingApprovalSummary,
  SelectedElementContext,
  SiteConfig,
  StudioRole,
  StudioRoleAssignment
} from "../../shared/types.js";

export interface AgentRunRecord {
  id: string;
  adapter: string;
  provider: string;
  model: string;
  trigger: string;
  status: "running" | "completed" | "failed" | "blocked" | "interrupted";
  rawLog: string;
  costUsd: number;
  startedAt: string;
  finishedAt: string | null;
}

export interface CronJobRecord {
  name: string;
  schedule: string;
  path: string;
  lastRunAt: string | null;
  createdAt: string;
}

export type CronRunRecord = CronRunSummary;

export class EventsDb {
  private readonly db: DatabaseSync;

  constructor(readonly dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS insight_daily (
        day TEXT NOT NULL, path TEXT NOT NULL, bucket TEXT NOT NULL, views INTEGER NOT NULL,
        PRIMARY KEY (day, path, bucket)
      ) WITHOUT ROWID;

      CREATE TABLE IF NOT EXISTS kv_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        selected_element_json TEXT,
        run_id TEXT,
        cost_usd REAL NOT NULL DEFAULT 0,
        commit_sha TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS activity_cards (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT,
        timestamp TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_runs (
        id TEXT PRIMARY KEY,
        adapter TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        trigger TEXT NOT NULL,
        status TEXT NOT NULL,
        raw_log TEXT NOT NULL DEFAULT '',
        cost_usd REAL NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS budget_ledger (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        cost_usd REAL NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS error_events (
        id TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL,
        route TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        error_class TEXT NOT NULL,
        message TEXT NOT NULL,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        window_started_at TEXT NOT NULL,
        circuit_state TEXT NOT NULL DEFAULT 'open',
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        last_healed_at TEXT
      );

      CREATE TABLE IF NOT EXISTS mail_logs (
        id TEXT PRIMARY KEY,
        direction TEXT NOT NULL,
        from_address TEXT NOT NULL,
        to_address TEXT NOT NULL,
        subject TEXT NOT NULL,
        body_preview TEXT NOT NULL,
        status TEXT NOT NULL,
        error_message TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cron_jobs (
        name TEXT PRIMARY KEY,
        schedule TEXT NOT NULL,
        path TEXT NOT NULL,
        last_run_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cron_runs (
        id TEXT PRIMARY KEY,
        job_name TEXT NOT NULL,
        path TEXT NOT NULL,
        trigger TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        ok INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        response_preview TEXT NOT NULL DEFAULT '',
        error_message TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_jobs (
        id TEXT PRIMARY KEY,
        request_id TEXT UNIQUE,
        trigger TEXT NOT NULL,
        prompt_preview TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 1,
        error_message TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS pending_approvals (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        resolved_at TEXT,
        resolved_by TEXT
      );

      CREATE TABLE IF NOT EXISTS invites (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        scope TEXT NOT NULL,
        role TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        max_uses INTEGER NOT NULL DEFAULT 1,
        used_count INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL,
        created_by TEXT NOT NULL DEFAULT 'owner'
      );

      CREATE TABLE IF NOT EXISTS studio_roles (
        subject TEXT NOT NULL,
        kind TEXT NOT NULL,
        role TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (subject, kind)
      );

      CREATE TABLE IF NOT EXISTS app_secret_policies (
        name TEXT PRIMARY KEY,
        allowed_hosts_json TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_invites ON invites(scope,created_at);
      CREATE INDEX IF NOT EXISTS idx_chat_messages ON chat_messages(created_at);
      CREATE INDEX IF NOT EXISTS idx_activity_cards ON activity_cards(timestamp);
      CREATE INDEX IF NOT EXISTS idx_agent_runs ON agent_runs(started_at);
      CREATE INDEX IF NOT EXISTS idx_budget_ledger ON budget_ledger(created_at,cost_usd);
      CREATE INDEX IF NOT EXISTS idx_error_events ON error_events(last_seen_at);
      CREATE INDEX IF NOT EXISTS idx_mail_logs ON mail_logs(created_at);
      CREATE INDEX IF NOT EXISTS idx_cron_runs ON cron_runs(started_at);
    `);
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('mail_logs') WHERE name='environment'").get()) {
      // Before separate preview logging, only live messages were persisted.
      this.db.exec("ALTER TABLE mail_logs ADD COLUMN environment TEXT NOT NULL DEFAULT 'live'");
    }
    this.maintain();
  }

  private readonly cache = new Map<string,unknown>();
  private readonly logs = new Map<string,string>();
  private readonly views = new Map<string, { day: string; path: string; bucket: string; amount: number }>();
  private viewTimer?: NodeJS.Timeout;
  private flushTimer?:NodeJS.Timeout;
  private readonly housekeeping=setInterval(()=>this.maintain(),86400000).unref();
  private maintain(){
    // Keep history, chat, invoices and drafts. Only retire operational diagnostics.
    try{
      this.db.exec("UPDATE agent_runs SET raw_log='' WHERE raw_log<>'' AND finished_at<strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days'); DELETE FROM activity_cards WHERE timestamp<strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'); DELETE FROM mail_logs WHERE created_at<strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days'); PRAGMA wal_checkpoint(PASSIVE)");
    }catch{console.warn("Diagnostic retention deferred")}
  }

  close(): void {
    clearInterval(this.housekeeping);
    for (const watchers of this.inviteWatchers.values()) for (const end of watchers) end();
    clearTimeout(this.flushTimer);
    clearTimeout(this.viewTimer);
    try { this.flushViews(); }
    finally {
      try { this.flushLogs(); }
      finally { this.db.close(); }
    }
  }

  // One aggregate per path, UTC day and category. No event-level log.
  recordView(day: string, path: string, buckets: string[], amount = 1) {
    for (const bucket of buckets) {
      const key = [day, path, bucket].join("\0");
      const prev = this.views.get(key);
      if (prev) prev.amount+=amount;
      else if (this.views.size < 8192) this.views.set(key, { day, path, bucket, amount });
    }
    if (!this.viewTimer) this.viewTimer = setTimeout(() => {
      this.viewTimer = undefined;
      try { this.flushViews(); }
      catch { console.warn("Insight counts deferred until the next write"); }
    }, 500).unref();
  }

  // Coalesce page hits outside the request path. Reads, policy changes and
  // shutdown always drain this buffer before touching the stored aggregates.
  private flushViews() {
    if (!this.views.size) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const upsert = this.db.prepare(`INSERT INTO insight_daily(day,path,bucket,views) VALUES (?,?,?,?)
        ON CONFLICT(day,path,bucket) DO UPDATE SET views=views+excluded.views`);
      for (const {day, path, bucket, amount} of this.views.values()) upsert.run(day, path, bucket, amount);
      this.db.exec("COMMIT");
      this.views.clear();
    } catch (error) {
      if (this.db.isTransaction !== false) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  addViews(day: string, path: string, buckets: string[], amount = 1) {
    const sql = buckets.map(() => "(?,?,?,?)").join(",");
    this.db.prepare(`INSERT INTO insight_daily(day,path,bucket,views) VALUES ${sql}
      ON CONFLICT(day,path,bucket) DO UPDATE SET views=views+excluded.views`)
      .run(...buckets.flatMap(bucket => [day, path, bucket, amount]));
  }

  trimViews(before: string) {
    this.flushViews();
    this.db.prepare("DELETE FROM insight_daily WHERE day < ?").run(before);
  }

  saveCounting(settings: {paths: string[]; breakdowns: boolean; funnels: {id:string}[]}, before: string,
      legacy: Record<string, Record<string, number>> = {}) {
    this.flushViews();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const [day, counts] of Object.entries(legacy))
        for (const [path, n] of Object.entries(counts))
          if (n > 0 && settings.paths.includes(path)) this.addViews(day, path, ["views"], n);
      this.trimViews(before);
      this.db.prepare(`DELETE FROM insight_daily WHERE path NOT IN (SELECT value FROM json_each(?)) OR (?=0 AND (bucket LIKE 'device:%' OR bucket LIKE 'source:%'))
        OR (bucket LIKE 'step:%' AND substr(bucket,6) NOT IN (SELECT value FROM json_each(?)))`)
        .run(JSON.stringify(settings.paths), Number(settings.breakdowns), JSON.stringify(settings.funnels.map(f => f.id)));
      this.setSetting("page_counts_v1", {...settings, counts: {}});
      this.db.exec("COMMIT");
    } catch (error) {
      if (this.db.isTransaction !== false) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  viewRows(from: string, to: string, path: string) {
    this.flushViews();
    return this.db.prepare("SELECT day,path,bucket,views FROM insight_daily WHERE day BETWEEN ? AND ? AND (?='' OR path=?) ORDER BY day")
      .iterate(from,to,path,path) as Iterable<{day:string; path:string; bucket:string; views:number}>;
  }

  private policyVersion = 0;
  get countingRevision() { return this.policyVersion; }

  getSettings<T>(prefix:string,keys:string[]):Map<string,T> {
    const values = new Map<string,T>();
    const rows = this.db.prepare("SELECT key,value FROM kv_settings WHERE key IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(keys.map(key=>prefix+key)));
    for (const {key,value} of rows) {
      try { values.set(String(key).slice(prefix.length),JSON.parse(String(value))); }
      catch { /* Match getSetting for unreadable history entries. */ }
    }
    return values;
  }

  getSetting<T>(key: string): T | null {
    const cached=key==="site_config" || key==="page_counts_v1";
    if(cached && this.cache.has(key))return structuredClone(this.cache.get(key)) as T|null;
    const row = this.db
      .prepare("SELECT value FROM kv_settings WHERE key = ?")
      .get(key) as { value: string } | undefined;
    try {
      const result = row ? JSON.parse(row.value) as T : null;
      if(cached)this.cache.set(key,structuredClone(result));
      return result;
    } catch {
      return null;
    }
  }

  setSetting(key: string, value: unknown): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO kv_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(value), now);
    if (key==="page_counts_v1") this.policyVersion++;
    this.cache.delete(key);
  }

  getSiteConfig(): SiteConfig | null {
    return this.getSetting<SiteConfig>("site_config");
  }

  saveSiteConfig(config: SiteConfig): void {
    this.setSetting("site_config", config);
  }

  addChatMessage(msg: {
    id?: string;
    role: ChatMessageRecord["role"];
    content: string;
    selectedElement?: SelectedElementContext | null;
    runId?: string | null;
    costUsd?: number;
    commitSha?: string | null;
  }): ChatMessageRecord {
    const record: ChatMessageRecord = {
      id: msg.id ?? randomUUID(),
      role: msg.role,
      content: msg.content,
      selectedElement: msg.selectedElement ?? null,
      runId: msg.runId ?? null,
      costUsd: msg.costUsd ?? 0,
      commitSha: msg.commitSha ?? null,
      createdAt: new Date().toISOString()
    };
    this.db
      .prepare(
        `INSERT INTO chat_messages
         (id, role, content, selected_element_json, run_id, cost_usd, commit_sha, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.role,
        record.content,
        record.selectedElement ? JSON.stringify(record.selectedElement) : null,
        record.runId ?? null,
        record.costUsd ?? 0,
        record.commitSha ?? null,
        record.createdAt
      );
    return record;
  }

  listChatMessages(limit = 100): ChatMessageRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, role, content, selected_element_json, run_id, cost_usd, commit_sha, created_at
         FROM (SELECT rowid AS seq, * FROM chat_messages ORDER BY rowid DESC LIMIT ?)
         ORDER BY seq ASC`
      )
      .all(limit) as Array<{
      id: string;
      role: ChatMessageRecord["role"];
      content: string;
      selected_element_json: string | null;
      run_id: string | null;
      cost_usd: number;
      commit_sha: string | null;
      created_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      role: row.role,
      content: row.content,
      selectedElement: row.selected_element_json
        ? (JSON.parse(row.selected_element_json) as SelectedElementContext)
        : null,
      runId: row.run_id,
      costUsd: row.cost_usd,
      commitSha: row.commit_sha,
      createdAt: row.created_at
    }));
  }

  addActivityCard(card: Omit<ActivityCard, "id" | "timestamp"> & { id?: string; timestamp?: string }): ActivityCard {
    const full: ActivityCard = {
      id: card.id ?? randomUUID(),
      runId: card.runId,
      kind: card.kind,
      title: card.title,
      detail: card.detail,
      timestamp: card.timestamp ?? new Date().toISOString()
    };
    this.db
      .prepare(
        `INSERT INTO activity_cards (id, run_id, kind, title, detail, timestamp)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(full.id, full.runId, full.kind, full.title, full.detail ?? null, full.timestamp);
    return full;
  }

  listActivityCards(limit = 120): ActivityCard[] {
    const rows = this.db
      .prepare(
        `SELECT id, run_id, kind, title, detail, timestamp
         FROM activity_cards
         ORDER BY timestamp DESC
         LIMIT ?`
      )
      .all(limit) as Array<{
      id: string;
      run_id: string;
      kind: ActivityCard["kind"];
      title: string;
      detail: string | null;
      timestamp: string;
    }>;

    return rows.reverse().map((row) => ({
      id: row.id,
      runId: row.run_id,
      kind: row.kind,
      title: row.title,
      detail: row.detail ?? undefined,
      timestamp: row.timestamp
    }));
  }

  createAgentRun(run: {
    id?: string;
    adapter: string;
    provider: string;
    model: string;
    trigger: string;
  }): AgentRunRecord {
    const record: AgentRunRecord = {
      id: run.id ?? randomUUID(),
      adapter: run.adapter,
      provider: run.provider,
      model: run.model,
      trigger: run.trigger,
      status: "running",
      rawLog: "",
      costUsd: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null
    };
    this.db
      .prepare(
        `INSERT INTO agent_runs (id, adapter, provider, model, trigger, status, raw_log, cost_usd, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.adapter,
        record.provider,
        record.model,
        record.trigger,
        record.status,
        record.rawLog,
        record.costUsd,
        record.startedAt,
        record.finishedAt
      );
    return record;
  }

  appendAgentRunLog(runId:string,chunk:string):void {
    this.logs.set(runId,((this.logs.get(runId)??"")+chunk).slice(-32000));
    if(!this.flushTimer)this.flushTimer=setTimeout(()=>{
      this.flushTimer=undefined;
      try{this.flushLogs()}catch{console.warn("Agent diagnostics flush deferred")}
    },100).unref();
  }

  private flushLogs(){
    if(!this.logs.size)return;
    const statement=this.db.prepare("UPDATE agent_runs SET raw_log=substr(raw_log || ?,-32000) WHERE id=?");
    for(const [id,chunk] of this.logs){statement.run(chunk,id);this.logs.delete(id)}
  }

  finishAgentRun(runId: string, status: AgentRunRecord["status"], costUsd: number): void {
    this.flushLogs();
    this.db
      .prepare("UPDATE agent_runs SET status = ?, cost_usd = ?, finished_at = ? WHERE id = ?")
      .run(status, costUsd, new Date().toISOString(), runId);
  }

  typicalSeconds(adapter:string, provider:string, model:string): number | undefined {
    const rows = this.db.prepare(
      "SELECT started_at, finished_at FROM agent_runs WHERE trigger = 'user-prompt' AND status = 'completed' AND adapter = ? AND provider = ? AND model = ? ORDER BY started_at DESC LIMIT 10"
    ).all(adapter, provider, model) as {started_at:string;finished_at:string}[];
    const seconds = rows.map(r => (Date.parse(r.finished_at)-Date.parse(r.started_at))/1000)
      .filter(s => s>0).sort((a,b)=>a-b);
    const mid = Math.floor(seconds.length/2);
    if (seconds.length >= 3) return Math.max(1, Math.round((seconds[mid]+seconds[seconds.length-1-mid])/2));
  }

  listRecentAgentRuns(limit = 20): AgentRunRecord[] {
    this.flushLogs();
    const rows = this.db
      .prepare(
        `SELECT id, adapter, provider, model, trigger, status, raw_log, cost_usd, started_at, finished_at
         FROM agent_runs
         ORDER BY started_at DESC
         LIMIT ?`
      )
      .all(limit) as Array<{
      id: string;
      adapter: string;
      provider: string;
      model: string;
      trigger: string;
      status: AgentRunRecord["status"];
      raw_log: string;
      cost_usd: number;
      started_at: string;
      finished_at: string | null;
    }>;

    return rows.map((row) => ({
      id: row.id,
      adapter: row.adapter,
      provider: row.provider,
      model: row.model,
      trigger: row.trigger,
      status: row.status,
      rawLog: row.raw_log,
      costUsd: row.cost_usd,
      startedAt: row.started_at,
      finishedAt: row.finished_at
    }));
  }

  recordUsage(runId: string, provider: string, model: string, costUsd: number): void {
    if (!Number.isFinite(costUsd) || costUsd <= 0) return;
    this.db
      .prepare(
        `INSERT INTO budget_ledger (id, run_id, provider, model, cost_usd, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(randomUUID(), runId, provider, model, costUsd, new Date().toISOString());
  }

  getBudgetSummary(dailyCapUsd: number): {
    todayUsd: number;
    dailyCapUsd: number;
    totalUsd: number;
    runCountToday: number;
  } {
    const dayPrefix = new Date().toISOString().slice(0, 10);
    const tomorrow=new Date(Date.parse(dayPrefix)+86400000).toISOString().slice(0,10);
    const todayRow = this.db
      .prepare("SELECT COALESCE(SUM(cost_usd), 0) AS total FROM budget_ledger WHERE created_at >= ? AND created_at < ?")
      .get(dayPrefix,tomorrow) as { total: number };
    const totalRow = this.db
      .prepare("SELECT COALESCE(SUM(cost_usd), 0) AS total FROM budget_ledger")
      .get() as { total: number };
    const runsRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM agent_runs WHERE started_at >= ? AND started_at < ?")
      .get(dayPrefix,tomorrow) as { cnt: number };

    return {
      todayUsd: Math.round((todayRow?.total ?? 0) * 10000) / 10000,
      dailyCapUsd,
      totalUsd: Math.round((totalRow?.total ?? 0) * 10000) / 10000,
      runCountToday: runsRow?.cnt ?? 0
    };
  }

  upsertErrorEvent(input: {
    fingerprint: string;
    source: ErrorEventRecord["source"];
    route: string;
    statusCode: number;
    errorClass: string;
    message: string;
  }): { record: ErrorEventRecord; windowReset: boolean } {
    const now = new Date();
    let nowIso = now.toISOString();
    const existing = this.db
      .prepare("SELECT * FROM error_events WHERE fingerprint = ?")
      .get(input.fingerprint) as {
      id: string;
      fingerprint: string;
      source: ErrorEventRecord["source"];
      route: string;
      status_code: number;
      error_class: string;
      message: string;
      attempt_count: number;
      window_started_at: string;
      circuit_state: ErrorEventRecord["circuitState"];
      first_seen_at: string;
      last_seen_at: string;
      last_healed_at: string | null;
    } | undefined;

    if (!existing) {
      const id = randomUUID();
      this.db
        .prepare(
          `INSERT INTO error_events
           (id, fingerprint, source, route, status_code, error_class, message, attempt_count, window_started_at, circuit_state, first_seen_at, last_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 'open', ?, ?)`
        )
        .run(
          id,
          input.fingerprint,
          input.source,
          input.route,
          input.statusCode,
          input.errorClass,
          input.message,
          nowIso,
          nowIso,
          nowIso
        );
      return {
        windowReset: false,
        record: {
          id,
          fingerprint: input.fingerprint,
          source: input.source,
          route: input.route,
          statusCode: input.statusCode,
          errorClass: input.errorClass,
          message: input.message,
          attemptCount: 0,
          circuitState: "open",
          lastSeenAt: nowIso
        }
      };
    }

    // An acknowledgement must never cover a later report in the same millisecond.
    if (nowIso <= existing.last_seen_at) nowIso = new Date(Date.parse(existing.last_seen_at) + 1).toISOString();
    const windowAgeMs = now.getTime() - Date.parse(existing.window_started_at);
    const expired = existing.circuit_state !== "tripped" && windowAgeMs > 15 * 60_000;
    const nextAttemptCount = expired ? 0 : existing.attempt_count;
    const nextWindowStart = expired ? nowIso : existing.window_started_at;
    const nextState: ErrorEventRecord["circuitState"] =
      existing.circuit_state === "tripped" ? "tripped" : "open";

    this.db
      .prepare(
        `UPDATE error_events
         SET source = ?, route = ?, status_code = ?, error_class = ?, message = ?,
             attempt_count = ?, window_started_at = ?, circuit_state = ?, last_seen_at = ?
         WHERE fingerprint = ?`
      )
      .run(
        input.source,
        input.route,
        input.statusCode,
        input.errorClass,
        input.message,
        nextAttemptCount,
        nextWindowStart,
        nextState,
        nowIso,
        input.fingerprint
      );

    return {
      windowReset: expired,
      record: {
        id: existing.id,
        fingerprint: existing.fingerprint,
        source: input.source,
        route: input.route,
        statusCode: input.statusCode,
        errorClass: input.errorClass,
        message: input.message,
        attemptCount: nextAttemptCount,
        circuitState: nextState,
        lastSeenAt: nowIso
      }
    };
  }

  updateErrorCircuit(
    fingerprint: string,
    update: { attemptCount?: number; circuitState?: ErrorEventRecord["circuitState"]; lastHealedAt?: string }
  ): void {
    const existing = this.db
      .prepare("SELECT attempt_count, circuit_state, last_healed_at FROM error_events WHERE fingerprint = ?")
      .get(fingerprint) as
      | { attempt_count: number; circuit_state: string; last_healed_at: string | null }
      | undefined;
    if (!existing) return;
    this.db
      .prepare(
        `UPDATE error_events
         SET attempt_count = ?, circuit_state = ?, last_healed_at = ?
         WHERE fingerprint = ?`
      )
      .run(
        update.attemptCount ?? existing.attempt_count,
        update.circuitState ?? existing.circuit_state,
        update.lastHealedAt ?? existing.last_healed_at,
        fingerprint
      );
  }

  resetTrippedCircuits(): void {
    this.db
      .prepare(
        `UPDATE error_events
         SET circuit_state = 'healed', attempt_count = 0
         WHERE circuit_state IN ('open', 'healing', 'tripped')`
      )
      .run();
  }

  acknowledgeError(fingerprint: string, lastSeen: string, evidence: string) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = this.db.prepare("UPDATE error_events SET circuit_state='acknowledged' WHERE fingerprint=? AND last_seen_at=? AND circuit_state='open'")
        .run(fingerprint, lastSeen);
      if (!result.changes) throw Error("Issue changed or protected. Refresh status first.");
      const card = this.addActivityCard({runId:fingerprint,kind:"review",title:"Agent acknowledged an error",detail:fingerprint + ", " + evidence});
      this.db.exec("COMMIT");
      return card;
    } catch (err) {
      if (this.db.isTransaction !== false) this.db.exec("ROLLBACK");
      throw err;
    }
  }

  listErrorEvents(limit = 50, openOnly = false): ErrorEventRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, fingerprint, source, route, status_code, error_class, message, attempt_count, circuit_state, last_seen_at
         FROM error_events
         WHERE (? = 0 OR circuit_state IN ('open','healing','tripped'))
         ORDER BY last_seen_at DESC
         LIMIT ?`
      )
      .all(openOnly ? 1 : 0, limit) as Array<{
      id: string;
      fingerprint: string;
      source: ErrorEventRecord["source"];
      route: string;
      status_code: number;
      error_class: string;
      message: string;
      attempt_count: number;
      circuit_state: ErrorEventRecord["circuitState"];
      last_seen_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      fingerprint: row.fingerprint,
      source: row.source,
      route: row.route,
      statusCode: row.status_code,
      errorClass: row.error_class,
      message: row.message,
      attemptCount: row.attempt_count,
      circuitState: row.circuit_state,
      lastSeenAt: row.last_seen_at
    }));
  }

  addMailLog(entry: Omit<MailLogRecord, "id" | "createdAt"> & { id?: string }): MailLogRecord {
    const record: MailLogRecord = {
      environment: entry.environment ?? "live",
      id: entry.id ?? randomUUID(),
      direction: entry.direction,
      fromAddress: entry.fromAddress,
      toAddress: entry.toAddress,
      subject: entry.subject,
      bodyPreview: entry.bodyPreview.slice(0, 2000),
      status: entry.status,
      errorMessage: entry.errorMessage ?? null,
      createdAt: new Date().toISOString()
    };
    this.db
      .prepare(
        `INSERT INTO mail_logs (id, environment, direction, from_address, to_address, subject, body_preview, status, error_message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.environment!,
        record.direction,
        record.fromAddress,
        record.toAddress,
        record.subject,
        record.bodyPreview,
        record.status,
        record.errorMessage ?? null,
        record.createdAt
      );
    return record;
  }

  listMailLogs(limit = 100): MailLogRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, environment, direction, from_address, to_address, subject, body_preview, status, error_message, created_at
         FROM mail_logs
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(limit) as Array<{
      id: string;
      environment: "preview" | "live";
      direction: MailLogRecord["direction"];
      from_address: string;
      to_address: string;
      subject: string;
      body_preview: string;
      status: MailLogRecord["status"];
      error_message: string | null;
      created_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      environment: row.environment,
      direction: row.direction,
      fromAddress: row.from_address,
      toAddress: row.to_address,
      subject: row.subject,
      bodyPreview: row.body_preview,
      status: row.status,
      errorMessage: row.error_message,
      createdAt: row.created_at
    }));
  }

  upsertCronJob(name: string, schedule: string, path: string): CronJobRecord {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO cron_jobs (name, schedule, path, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET schedule = excluded.schedule, path = excluded.path`
      )
      .run(name, schedule, path, now);
    const row = this.db.prepare("SELECT * FROM cron_jobs WHERE name = ?").get(name) as {
      name: string;
      schedule: string;
      path: string;
      last_run_at: string | null;
      created_at: string;
    };
    return {
      name: row.name,
      schedule: row.schedule,
      path: row.path,
      lastRunAt: row.last_run_at,
      createdAt: row.created_at
    };
  }

  markCronJobRan(name: string): void {
    this.db
      .prepare("UPDATE cron_jobs SET last_run_at = ? WHERE name = ?")
      .run(new Date().toISOString(), name);
  }

  markCronJobRun(name: string): void {
    this.markCronJobRan(name);
  }

  deleteCronJob(name: string): boolean {
    const res = this.db.prepare("DELETE FROM cron_jobs WHERE name = ?").run(name);
    return Number(res.changes) > 0;
  }

  listCronJobs(): CronJobRecord[] {
    const rows = this.db
      .prepare("SELECT name, schedule, path, last_run_at, created_at FROM cron_jobs ORDER BY name ASC")
      .all() as Array<{
      name: string;
      schedule: string;
      path: string;
      last_run_at: string | null;
      created_at: string;
    }>;
    return rows.map((row) => ({
      name: row.name,
      schedule: row.schedule,
      path: row.path,
      lastRunAt: row.last_run_at,
      createdAt: row.created_at
    }));
  }

  addCronRun(entry: Omit<CronRunRecord, "id"> & { id?: string }): CronRunRecord {
    const record: CronRunRecord = {
      id: entry.id ?? randomUUID(),
      jobName: entry.jobName,
      path: entry.path,
      trigger: entry.trigger,
      statusCode: entry.statusCode,
      ok: entry.ok,
      durationMs: entry.durationMs,
      responsePreview: entry.responsePreview.slice(0, 500),
      errorMessage: entry.errorMessage ?? null,
      startedAt: entry.startedAt,
      finishedAt: entry.finishedAt
    };
    this.db
      .prepare(
        `INSERT INTO cron_runs (id, job_name, path, trigger, status_code, ok, duration_ms, response_preview, error_message, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.jobName,
        record.path,
        record.trigger,
        record.statusCode,
        record.ok ? 1 : 0,
        record.durationMs,
        record.responsePreview,
        record.errorMessage,
        record.startedAt,
        record.finishedAt
      );
    // Keep bounded history (last 200 runs)
    this.db
      .prepare(
        `DELETE FROM cron_runs WHERE id NOT IN (SELECT id FROM cron_runs ORDER BY started_at DESC LIMIT 200)`
      )
      .run();
    return record;
  }

  listCronRuns(limit = 50): CronRunRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, job_name, path, trigger, status_code, ok, duration_ms, response_preview, error_message, started_at, finished_at
         FROM cron_runs ORDER BY started_at DESC LIMIT ?`
      )
      .all(limit) as Array<{
      id: string;
      job_name: string;
      path: string;
      trigger: "scheduled" | "manual";
      status_code: number;
      ok: number;
      duration_ms: number;
      response_preview: string;
      error_message: string | null;
      started_at: string;
      finished_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      jobName: r.job_name,
      path: r.path,
      trigger: r.trigger,
      statusCode: r.status_code,
      ok: r.ok === 1,
      durationMs: r.duration_ms,
      responsePreview: r.response_preview,
      errorMessage: r.error_message,
      startedAt: r.started_at,
      finishedAt: r.finished_at
    }));
  }

  // --- Persistent Agent Job Queue & Crash Recovery ---

  enqueueAgentJob(input: {
    id?: string;
    requestId?: string | null;
    trigger: string;
    promptPreview: string;
  }): { job: AgentJobSummary; deduplicated: boolean } {
    const reqId = input.requestId?.trim() || null;
    if (reqId) {
      const existing = this.getAgentJobByRequestId(reqId);
      if (existing) {
        return { job: existing, deduplicated: true };
      }
    }
    const now = new Date().toISOString();
    const job: AgentJobSummary = {
      id: input.id ?? randomUUID(),
      requestId: reqId,
      trigger: input.trigger,
      promptPreview: input.promptPreview.replace(/\s+/g, " ").trim().slice(0, 240),
      status: "queued",
      attempts: 1,
      errorMessage: null,
      createdAt: now,
      startedAt: null,
      finishedAt: null
    };
    this.db
      .prepare(
        `INSERT INTO agent_jobs (id, request_id, trigger, prompt_preview, status, attempts, error_message, created_at, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(job.id, job.requestId, job.trigger, job.promptPreview, job.status, job.attempts, null, job.createdAt, null, null);
    return { job, deduplicated: false };
  }

  getAgentJobByRequestId(requestId: string): AgentJobSummary | null {
    const r = this.db
      .prepare(
        `SELECT id, request_id, trigger, prompt_preview, status, attempts, error_message, created_at, started_at, finished_at
         FROM agent_jobs WHERE request_id = ?`
      )
      .get(requestId) as
      | {
          id: string;
          request_id: string | null;
          trigger: string;
          prompt_preview: string;
          status: AgentJobSummary["status"];
          attempts: number;
          error_message: string | null;
          created_at: string;
          started_at: string | null;
          finished_at: string | null;
        }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      requestId: r.request_id,
      trigger: r.trigger,
      promptPreview: r.prompt_preview,
      status: r.status,
      attempts: r.attempts,
      errorMessage: r.error_message,
      createdAt: r.created_at,
      startedAt: r.started_at,
      finishedAt: r.finished_at
    };
  }

  updateAgentJobStatus(id: string, status: AgentJobSummary["status"], errorMessage?: string | null): void {
    const now = new Date().toISOString();
    if (status === "running") {
      this.db
        .prepare("UPDATE agent_jobs SET status = ?, started_at = COALESCE(started_at, ?) WHERE id = ?")
        .run(status, now, id);
    } else if (status === "completed" || status === "failed" || status === "interrupted") {
      this.db
        .prepare("UPDATE agent_jobs SET status = ?, error_message = ?, finished_at = ? WHERE id = ?")
        .run(status, errorMessage ?? null, now, id);
    } else {
      this.db
        .prepare("UPDATE agent_jobs SET status = ?, error_message = ? WHERE id = ?")
        .run(status, errorMessage ?? null, id);
    }
  }

  listAgentJobs(limit = 40): AgentJobSummary[] {
    const rows = this.db
      .prepare(
        `SELECT id, request_id, trigger, prompt_preview, status, attempts, error_message, created_at, started_at, finished_at
         FROM agent_jobs ORDER BY created_at DESC LIMIT ?`
      )
      .all(limit) as Array<{
      id: string;
      request_id: string | null;
      trigger: string;
      prompt_preview: string;
      status: AgentJobSummary["status"];
      attempts: number;
      error_message: string | null;
      created_at: string;
      started_at: string | null;
      finished_at: string | null;
    }>;
    return rows.map((r) => ({
      id: r.id,
      requestId: r.request_id,
      trigger: r.trigger,
      promptPreview: r.prompt_preview,
      status: r.status,
      attempts: r.attempts,
      errorMessage: r.error_message,
      createdAt: r.created_at,
      startedAt: r.started_at,
      finishedAt: r.finished_at
    }));
  }

  recoverInterruptedRuns(): { interruptedRuns: number; interruptedJobs: number } {
    const now = new Date().toISOString();
    const r1 = this.db
      .prepare("UPDATE agent_runs SET status = 'failed', finished_at = ? WHERE status = 'running'")
      .run(now);
    const r2 = this.db
      .prepare(
        "UPDATE agent_jobs SET status = 'interrupted', error_message = COALESCE(error_message, 'Studio restarted before completion'), finished_at = ? WHERE status IN ('running', 'queued', 'awaiting_approval')"
      )
      .run(now);
    const r3 = this.db
      .prepare(
        "UPDATE pending_approvals SET status = 'expired', resolved_at = ? WHERE status = 'pending'"
      )
      .run(now);
    void r3;
    return {
      interruptedRuns: Number(r1.changes),
      interruptedJobs: Number(r2.changes)
    };
  }

  // --- Mobile Approval Gate ---

  createPendingApproval(input: {
    kind: PendingApprovalSummary["kind"];
    title: string;
    detail: string;
    ttlMs?: number;
  }): PendingApprovalSummary {
    const now = Date.now();
    const ttl = Math.max(5_000, Math.min(30 * 60 * 1000, input.ttlMs ?? 5 * 60 * 1000));
    const rec: PendingApprovalSummary = {
      id: randomUUID(),
      kind: input.kind,
      title: input.title.slice(0, 160),
      detail: input.detail.slice(0, 800),
      status: "pending",
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttl).toISOString(),
      resolvedAt: null,
      resolvedBy: null
    };
    this.db
      .prepare(
        `INSERT INTO pending_approvals (id, kind, title, detail, status, created_at, expires_at, resolved_at, resolved_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`
      )
      .run(rec.id, rec.kind, rec.title, rec.detail, rec.status, rec.createdAt, rec.expiresAt);
    return rec;
  }

  listPendingApprovals(includeResolved = false, limit = 30): PendingApprovalSummary[] {
    const now = new Date().toISOString();
    const rows = this.db
      .prepare(
        `SELECT id, kind, title, detail,
           CASE WHEN status='pending' AND expires_at<=? THEN 'expired' ELSE status END AS status,
           created_at, expires_at, CASE WHEN status='pending' AND expires_at<=? THEN expires_at ELSE resolved_at END AS resolved_at, resolved_by
         FROM pending_approvals
         WHERE (? = 1 OR (status = 'pending' AND expires_at>?))
         ORDER BY created_at DESC LIMIT ?`
      )
      .all(now,now,includeResolved ? 1 : 0,now,limit) as Array<{
      id: string;
      kind: PendingApprovalSummary["kind"];
      title: string;
      detail: string;
      status: PendingApprovalSummary["status"];
      created_at: string;
      expires_at: string;
      resolved_at: string | null;
      resolved_by: string | null;
    }>;
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      detail: r.detail,
      status: r.status,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      resolvedAt: r.resolved_at,
      resolvedBy: r.resolved_by
    }));
  }

  resolvePendingApproval(
    id: string,
    decision: "approved" | "rejected" | "expired",
    resolvedBy: string
  ): PendingApprovalSummary | null {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE pending_approvals SET status = CASE WHEN expires_at<=? THEN 'expired' ELSE ? END,
         resolved_at = ?, resolved_by = CASE WHEN expires_at<=? THEN 'timeout' ELSE ? END
         WHERE id = ? AND status = 'pending' `
      )
      .run(now,decision,now,now,resolvedBy,id);
    const r = this.db
      .prepare(
        `SELECT id, kind, title, detail, status, created_at, expires_at, resolved_at, resolved_by
         FROM pending_approvals WHERE id = ?`
      )
      .get(id) as
      | {
          id: string;
          kind: PendingApprovalSummary["kind"];
          title: string;
          detail: string;
          status: PendingApprovalSummary["status"];
          created_at: string;
          expires_at: string;
          resolved_at: string | null;
          resolved_by: string | null;
        }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      kind: r.kind,
      title: r.title,
      detail: r.detail,
      status: r.status,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      resolvedAt: r.resolved_at,
      resolvedBy: r.resolved_by
    };
  }

  // --- Invite Links (Studio & Live App) ---

  private hashInviteToken(token: string): string {
    return createHash("sha256").update(token, "utf8").digest("hex");
  }

  createInvite(input: {
    scope: "studio" | "live";
    role: string;
    label?: string;
    maxUses?: number;
    ttlSeconds?: number;
    createdBy?: string;
  }): { invite: InviteSummary; token: string } {
    const token = randomBytes(24).toString("base64url");
    const tokenHash = this.hashInviteToken(token);
    const now = Date.now();
    // Bounded 1 minute to 90 days (default 7 days)
    const ttlSec = Math.max(60, Math.min(90 * 24 * 3600, Math.floor(input.ttlSeconds ?? 7 * 24 * 3600)));
    const maxUses = Math.max(1, Math.min(1000, Math.floor(input.maxUses ?? 1)));
    const invite: InviteSummary = {
      id: randomUUID(),
      scope: input.scope,
      role: input.role,
      label: (input.label ?? "").trim().slice(0, 80),
      maxUses,
      usedCount: 0,
      expiresAt: new Date(now + ttlSec * 1000).toISOString(),
      revokedAt: null,
      createdAt: new Date(now).toISOString(),
      createdBy: (input.createdBy ?? "owner").slice(0, 80)
    };
    this.db
      .prepare(
        `INSERT INTO invites (id, token_hash, scope, role, label, max_uses, used_count, expires_at, revoked_at, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?)`
      )
      .run(
        invite.id,
        tokenHash,
        invite.scope,
        invite.role,
        invite.label,
        invite.maxUses,
        invite.expiresAt,
        invite.createdAt,
        invite.createdBy
      );
    return { invite, token };
  }

  redeemInvite(token: string, expectedScope: "studio" | "live"): { ok: true; invite: InviteSummary } | { ok: false; reason: string } {
    const tokenHash = this.hashInviteToken(token);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(
          `SELECT id, scope, role, label, max_uses, used_count, expires_at, revoked_at, created_at, created_by
           FROM invites WHERE token_hash = ?`
        )
        .get(tokenHash) as
        | {
            id: string;
            scope: "studio" | "live";
            role: string;
            label: string;
            max_uses: number;
            used_count: number;
            expires_at: string;
            revoked_at: string | null;
            created_at: string;
            created_by: string;
          }
        | undefined;
      if (!row || row.scope !== expectedScope) {
        if (this.db.isTransaction !== false) this.db.exec("ROLLBACK");
        return { ok: false, reason: "Invalid invite link" };
      }
      if (row.revoked_at) {
        if (this.db.isTransaction !== false) this.db.exec("ROLLBACK");
        return { ok: false, reason: "This invite link has been revoked" };
      }
      if (new Date(row.expires_at).getTime() <= Date.now()) {
        if (this.db.isTransaction !== false) this.db.exec("ROLLBACK");
        return { ok: false, reason: "This invite link has expired" };
      }
      if (row.used_count >= row.max_uses) {
        if (this.db.isTransaction !== false) this.db.exec("ROLLBACK");
        return { ok: false, reason: "This invite link has reached its usage limit" };
      }
      this.db.prepare("UPDATE invites SET used_count = used_count + 1 WHERE id = ?").run(row.id);
      this.db.exec("COMMIT");
      return {
        ok: true,
        invite: {
          id: row.id,
          scope: row.scope,
          role: row.role,
          label: row.label,
          maxUses: row.max_uses,
          usedCount: row.used_count + 1,
          expiresAt: row.expires_at,
          revokedAt: row.revoked_at,
          createdAt: row.created_at,
          createdBy: row.created_by
        }
      };
    } catch (err) {
      if (this.db.isTransaction !== false) this.db.exec("ROLLBACK");
      throw err;
    }
  }

  getInviteById(id:string,scope:"studio"|"live") {
    return this.db.prepare("SELECT id,expires_at AS expiresAt,revoked_at AS revokedAt FROM invites WHERE id=? AND scope=?")
      .get(id,scope) as {id:string;expiresAt:string;revokedAt:string|null}|undefined;
  }

  listInvites(scope?: "studio" | "live"): InviteSummary[] {
    const rows = (scope
      ? this.db
          .prepare(
            `SELECT id, scope, role, label, max_uses, used_count, expires_at, revoked_at, created_at, created_by
             FROM invites WHERE scope = ? ORDER BY created_at DESC LIMIT 100`
          )
          .all(scope)
      : this.db
          .prepare(
            `SELECT id, scope, role, label, max_uses, used_count, expires_at, revoked_at, created_at, created_by
             FROM invites ORDER BY created_at DESC LIMIT 100`
          )
          .all()) as Array<{
      id: string;
      scope: "studio" | "live";
      role: string;
      label: string;
      max_uses: number;
      used_count: number;
      expires_at: string;
      revoked_at: string | null;
      created_at: string;
      created_by: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      scope: r.scope,
      role: r.role,
      label: r.label,
      maxUses: r.max_uses,
      usedCount: r.used_count,
      expiresAt: r.expires_at,
      revokedAt: r.revoked_at,
      createdAt: r.created_at,
      createdBy: r.created_by
    }));
  }

  // Long-lived connections outlive their HTTP authorization check. Share
  // revocation across Studio and the app router, and remove timers on close.
  private readonly inviteWatchers = new Map<string, Set<() => void>>();

  watchInvite(id: string, scope: "studio" | "live", disconnect: () => void) {
    const invite = this.getInviteById(id, scope);
    const expires = invite && !invite.revokedAt ? Date.parse(invite.expiresAt) : 0;
    if (!(expires > Date.now())) {
      disconnect();
      return () => {};
    }
    const watchers = this.inviteWatchers.get(id) ?? new Set<() => void>();
    this.inviteWatchers.set(id, watchers);
    let timer: NodeJS.Timeout;
    const remove = () => {
      clearTimeout(timer);
      if (watchers.delete(end) && !watchers.size) this.inviteWatchers.delete(id);
    };
    const end = () => { remove(); disconnect(); };
    const schedule = () => {
      const delay = expires - Date.now();
      if (delay <= 0) return end();
      timer = setTimeout(schedule, Math.min(delay, 2_147_483_647)).unref();
    };
    watchers.add(end);
    schedule();
    return remove;
  }

  revokeInvite(id: string): boolean {
    const res = this.db
      .prepare("UPDATE invites SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?")
      .run(new Date().toISOString(), id);
    for (const end of this.inviteWatchers.get(id) ?? []) end();
    return Number(res.changes) > 0;
  }

  // --- Graded Studio Role Assignments ---

  listStudioRoles(): StudioRoleAssignment[] {
    const rows = this.db
      .prepare("SELECT subject, kind, role, updated_at FROM studio_roles ORDER BY kind ASC, subject ASC")
      .all() as Array<{
      subject: string;
      kind: "user" | "group";
      role: StudioRole;
      updated_at: string;
    }>;
    return rows.map((r) => ({
      subject: r.subject,
      kind: r.kind,
      role: r.role,
      updatedAt: r.updated_at
    }));
  }

  upsertStudioRole(subject: string, kind: "user" | "group", role: StudioRole): StudioRoleAssignment {
    const cleanSubject = subject.trim().toLowerCase();
    if (!cleanSubject || cleanSubject.length > 120) {
      throw new Error("Subject must be a non-empty username, email, or group name");
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO studio_roles (subject, kind, role, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(subject, kind) DO UPDATE SET role = excluded.role, updated_at = excluded.updated_at`
      )
      .run(cleanSubject, kind, role, now);
    return { subject: cleanSubject, kind, role, updatedAt: now };
  }

  deleteStudioRole(subject: string, kind: "user" | "group"): boolean {
    const res = this.db
      .prepare("DELETE FROM studio_roles WHERE subject = ? AND kind = ?")
      .run(subject.trim().toLowerCase(), kind);
    return Number(res.changes) > 0;
  }

  // --- App Secret Policies (Host-Scoped Credential Injection for aloha.http) ---

  listAppSecretPolicies(): Array<{ name: string; allowedHosts: string[]; description: string; updatedAt: string }> {
    const rows = this.db
      .prepare("SELECT name, allowed_hosts_json, description, updated_at FROM app_secret_policies ORDER BY name ASC")
      .all() as Array<{
      name: string;
      allowed_hosts_json: string;
      description: string;
      updated_at: string;
    }>;
    return rows.map((r) => ({
      name: r.name,
      allowedHosts: JSON.parse(r.allowed_hosts_json) as string[],
      description: r.description,
      updatedAt: r.updated_at
    }));
  }

  getAppSecretPolicy(name: string): { name: string; allowedHosts: string[]; description: string; updatedAt: string } | null {
    const r = this.db
      .prepare("SELECT name, allowed_hosts_json, description, updated_at FROM app_secret_policies WHERE name = ?")
      .get(name) as
      | { name: string; allowed_hosts_json: string; description: string; updated_at: string }
      | undefined;
    if (!r) return null;
    return {
      name: r.name,
      allowedHosts: JSON.parse(r.allowed_hosts_json) as string[],
      description: r.description,
      updatedAt: r.updated_at
    };
  }

  upsertAppSecretPolicy(name: string, allowedHosts: string[], description = ""): AppSecretSummary {
    const cleanName = name.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(cleanName)) {
      throw new Error("App secret name must match ^[A-Z][A-Z0-9_]{1,63}$ (e.g. STRIPE_KEY)");
    }
    const cleanHosts = Array.from(
      new Set(
        allowedHosts
          .map((h) => h.trim().toLowerCase())
          .filter((h) => h.length > 0 && h !== "*" && !h.includes("/") && !h.includes("://"))
      )
    );
    if (cleanHosts.length === 0) {
      throw new Error("At least one specific allowed target host is required (e.g. api.stripe.com)");
    }
    for (const h of cleanHosts) {
      if (!/^(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::\d{1,5})?$/.test(h) &&
          !/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(h)) {
        throw new Error(`Invalid allowed host pattern: ${h}`);
      }
    }
    const now = new Date().toISOString();
    const cleanDesc = description.trim().slice(0, 160);
    this.db
      .prepare(
        `INSERT INTO app_secret_policies (name, allowed_hosts_json, description, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(name) DO UPDATE SET allowed_hosts_json = excluded.allowed_hosts_json, description = excluded.description, updated_at = excluded.updated_at`
      )
      .run(cleanName, JSON.stringify(cleanHosts), cleanDesc, now);
    return { name: cleanName, allowedHosts: cleanHosts, description: cleanDesc, configured: true, updatedAt: now };
  }

  deleteAppSecretPolicy(name: string): boolean {
    const res = this.db.prepare("DELETE FROM app_secret_policies WHERE name = ?").run(name.trim().toUpperCase());
    return Number(res.changes) > 0;
  }
}
