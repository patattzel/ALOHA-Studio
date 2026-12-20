import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type {
  ActivityCard,
  ChatMessageRecord,
  ErrorEventRecord,
  MailLogRecord,
  SelectedElementContext,
  SiteConfig
} from "../../shared/types.js";

export interface AgentRunRecord {
  id: string;
  adapter: string;
  provider: string;
  model: string;
  trigger: string;
  status: "running" | "completed" | "failed" | "blocked";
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

export class EventsDb {
  private readonly db: DatabaseSync;

  constructor(readonly dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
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
    `);
  }

  close(): void {
    this.db.close();
  }

  getSetting<T>(key: string): T | null {
    const row = this.db
      .prepare("SELECT value FROM kv_settings WHERE key = ?")
      .get(key) as { value: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value) as T;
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
         FROM chat_messages
         ORDER BY created_at ASC
         LIMIT ?`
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

  appendAgentRunLog(runId: string, chunk: string): void {
    const row = this.db
      .prepare("SELECT raw_log FROM agent_runs WHERE id = ?")
      .get(runId) as { raw_log: string } | undefined;
    if (!row) return;
    const combined = (row.raw_log + chunk).slice(-32_000);
    this.db.prepare("UPDATE agent_runs SET raw_log = ? WHERE id = ?").run(combined, runId);
  }

  finishAgentRun(runId: string, status: AgentRunRecord["status"], costUsd: number): void {
    this.db
      .prepare("UPDATE agent_runs SET status = ?, cost_usd = ?, finished_at = ? WHERE id = ?")
      .run(status, costUsd, new Date().toISOString(), runId);
  }

  listRecentAgentRuns(limit = 20): AgentRunRecord[] {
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
    const todayRow = this.db
      .prepare("SELECT COALESCE(SUM(cost_usd), 0) AS total FROM budget_ledger WHERE created_at LIKE ?")
      .get(`${dayPrefix}%`) as { total: number };
    const totalRow = this.db
      .prepare("SELECT COALESCE(SUM(cost_usd), 0) AS total FROM budget_ledger")
      .get() as { total: number };
    const runsRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM agent_runs WHERE started_at LIKE ?")
      .get(`${dayPrefix}%`) as { cnt: number };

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
      const card = this.addActivityCard({runId:fingerprint,kind:"review",title:"Agent acknowledged an error",detail:fingerprint + " · " + evidence});
      this.db.exec("COMMIT");
      return card;
    } catch (err) {
      this.db.exec("ROLLBACK");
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
        `INSERT INTO mail_logs (id, direction, from_address, to_address, subject, body_preview, status, error_message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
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
        `SELECT id, direction, from_address, to_address, subject, body_preview, status, error_message, created_at
         FROM mail_logs
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(limit) as Array<{
      id: string;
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
}
