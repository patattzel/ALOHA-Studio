import { confirmDialog } from "./layers.js";
import type {
  AgentJobSummary,
  AppSecretSummary,
  CronJobSummary,
  CronRunSummary,
  GitRemoteSummary,
  InviteSummary,
  OriginIsolationStatus,
  OwnerAlertConfig,
  PendingApprovalSummary,
  SiteConfig,
  StudioRole,
  StudioRoleAssignment
} from "../shared/types.js";
import { studioApi as api } from "./api.js";

function esc(raw: unknown): string {
  return String(raw ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function shortTime(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function renderCronRuns(runs: CronRunSummary[]) {
  return `            ${
              runs.length > 0
                ? `
              <div class="card-pad" style="border-top:1px solid var(--border);">
                <div class="field-label" style="margin-bottom:8px;">Recent runs</div>
                <div class="ops-log-list">
                  ${runs
                    .slice(0, 12)
                    .map(
                      (r) => `
                    <div class="ops-log-row" data-run-id="${esc(r.id)}">
                      <span class="pill ${r.ok ? "pill-success" : "pill-danger"}">${r.ok ? `HTTP ${r.statusCode}` : r.statusCode ? `HTTP ${r.statusCode}` : "Error"}</span>
                      <span class="mono">${esc(r.jobName)}</span>
                      <span class="ops-muted">${esc(r.trigger)}, ${r.durationMs}ms, ${esc(shortTime(r.startedAt))}</span>
                      ${r.errorMessage ? `<span class="ops-err">${esc(r.errorMessage)}</span>` : ""}
                    </div>
                  `
                    )
                    .join("")}
                </div>
              </div>
            `
                : ""
            }
`;
}

export function updateCronRun(run: CronRunSummary) {
  const host = document.getElementById("ops-recent-runs");
  if (!host) return;
  const added = document.createElement("div");
  added.innerHTML = renderCronRuns([run]);
  const list = host.querySelector(".ops-log-list");
  if (!list) host.replaceChildren(...added.childNodes);
  else {
    for (const row of list.querySelectorAll<HTMLElement>("[data-run-id]")) {
      if (row.dataset.runId === run.id) row.remove();
    }
    list.prepend(added.querySelector(".ops-log-row")!);
    while (list.childElementCount > 12) list.lastElementChild!.remove();
  }
  for (const cell of document.querySelectorAll<HTMLElement>("[data-cron-last]")) {
    if (cell.dataset.cronLast === run.jobName) cell.textContent = shortTime(run.startedAt);
  }
}

export interface OpsPanelCallbacks {
  notify: (msg: string, tone?: "info" | "success" | "error") => void;
  onConfigUpdated?: (cfg: SiteConfig) => void;
  onPreviewReload?: () => void;
}

export async function mountOpsSubtab(
  host: HTMLElement,
  role: StudioRole,
  callbacks: OpsPanelCallbacks
): Promise<void> {
  const isAdmin = role === "admin";
  host.innerHTML = `<div class="card card-pad"><p class="card-desc">Loading operational status…</p></div>`;

  const render = async () => {
    try {
      const obs = await api.getObservability();
      const jobs: CronJobSummary[] = obs.cronJobs ?? [];
      const runs: CronRunSummary[] = obs.cronRuns ?? [];
      const agentJobs: AgentJobSummary[] = obs.agentJobs ?? [];

      host.innerHTML = `
        <div class="ops-stack">
          <section class="card card-pad" id="ops-preview-sync-card">
            <div class="ops-card-head">
              <div>
                <h2 class="card-title">Preview Database Sync &amp; Runtime</h2>
                <p class="card-desc">
                  ${obs.postgresConfigured
                    ? "Live uses <strong>PostgreSQL</strong>. Inspect live records under Tables. Preview uses separate SQLite data. Release checks rehearse the live schema in a temporary PostgreSQL cluster."
                    : "Live and Preview use separate <strong>SQLite</strong> databases. Syncing replaces the preview database and removes your draft rows. Use schema only to keep live records private."}
                </p>
              </div>
              <span class="pill pill-accent">
                ${obs.originIsolation.mode === "dual-origin" ? "Dual-Origin" : "Single-URL"}
              </span>
            </div>
            ${
              isAdmin && !obs.postgresConfigured
                ? `
              <div class="ops-btn-row">
                <button id="btn-sync-preview-schema" type="button" class="btn">Sync Live Schema → Preview</button>
                <button id="btn-sync-preview-full" type="button" class="btn">Copy Live Data → Preview</button>
              </div>
            `
                : ""
            }
          </section>

          <section class="card" id="ops-cron-card">
            <div class="card-header">
              <div>
                <h2 class="card-title">Scheduled Jobs</h2>
                <p class="card-desc">Active jobs registered by your app are executed automatically on schedule against the live worker.</p>
              </div>
              <span class="pill">${jobs.length} job${jobs.length === 1 ? "" : "s"}</span>
            </div>
            ${
              jobs.length === 0
                ? `<div class="empty-state">No scheduled jobs registered yet. Ask in Chat to schedule a task.</div>`
                : `
              <div class="data-table-wrap">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>Job</th>
                      <th>Schedule</th>
                      <th>Route</th>
                      <th>Last Run</th>
                      ${isAdmin ? "<th>Actions</th>" : ""}
                    </tr>
                  </thead>
                  <tbody>
                    ${jobs
                      .map(
                        (j) => `
                      <tr>
                        <td class="mono">${esc(j.name)}</td>
                        <td><span class="pill mono">${esc(j.schedule)}</span></td>
                        <td class="mono">${esc(j.path)}</td>
                        <td data-cron-last="${esc(j.name)}">${esc(shortTime(j.lastRunAt))}</td>
                        ${
                          isAdmin
                            ? `
                          <td class="ops-inline-actions">
                            <button type="button" class="btn btn-sm" data-cron-run="${esc(j.name)}">Run now</button>
                            <button type="button" class="btn btn-sm btn-danger" data-cron-del="${esc(j.name)}">Remove</button>
                          </td>
                        `
                            : ""
                        }
                      </tr>
                    `
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
            `
            }
            <div id="ops-recent-runs">${renderCronRuns(runs)}</div>
          </section>

          <section class="card" id="ops-jobs-card">
            <div class="card-header">
              <div>
                <h2 class="card-title">Agent tasks</h2>
                <p class="card-desc">Check the progress of tasks, including those interrupted by a restart.</p>
              </div>
              <span class="pill">${agentJobs.length} recorded</span>
            </div>
            ${
              agentJobs.length === 0
                ? `<div class="empty-state">No managed agent jobs recorded yet.</div>`
                : `
              <div class="ops-log-list card-pad">
                ${agentJobs
                  .slice(0, 15)
                  .map(
                    (j) => `
                  <div class="ops-log-row">
                    <span class="pill ${j.status === "completed" ? "pill-success" : j.status === "failed" || j.status === "interrupted" ? "pill-danger" : "pill-warning"}">${esc(j.status)}</span>
                    <span class="mono">${esc(j.trigger)}</span>
                    <span class="ops-truncate">${esc(j.promptPreview || j.id)}</span>
                    <span class="ops-muted">${esc(shortTime(j.createdAt))}</span>
                  </div>
                `
                  )
                  .join("")}
              </div>
            `
            }
          </section>
        </div>
      `;

      host.querySelector("#btn-sync-preview-schema")?.addEventListener("click", async () => {
        try {
          const res = await api.syncLiveToPreview("schema_only");
          callbacks.notify(`Synced ${res.tablesCopied} table schema(s) into Preview.`, "success");
          callbacks.onPreviewReload?.();
        } catch (err) {
          callbacks.notify(err instanceof Error ? err.message : "Sync failed", "error");
        }
      });

      host.querySelector("#btn-sync-preview-full")?.addEventListener("click", async () => {
        if (!await confirmDialog("Replace Preview with live SQLite records? Draft code and tools could read personal data. All current preview rows will be lost.")) return;
        try {
          const res = await api.syncLiveToPreview("full");
          callbacks.notify(`Copied live data (${res.tablesCopied} table(s)) into Preview.`, "success");
          callbacks.onPreviewReload?.();
        } catch (err) {
          callbacks.notify(err instanceof Error ? err.message : "Sync failed", "error");
        }
      });

      host.querySelectorAll<HTMLButtonElement>("[data-cron-run]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const name = btn.dataset.cronRun!;
          btn.disabled = true;
          try {
            await api.runCronJob(name);
            callbacks.notify(`Executed cron job '${name}'.`, "success");
            await render();
          } catch (err) {
            callbacks.notify(err instanceof Error ? err.message : "Cron run failed", "error");
            btn.disabled = false;
          }
        });
      });

      host.querySelectorAll<HTMLButtonElement>("[data-cron-del]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const name = btn.dataset.cronDel!;
          try {
            if (!await confirmDialog("Delete the scheduled job “"+name+"”? It will stop running.")) return;
            await api.deleteCronJob(name);
            callbacks.notify(`Removed cron job '${name}'.`, "info");
            await render();
          } catch (err) {
            callbacks.notify(err instanceof Error ? err.message : "Remove failed", "error");
          }
        });
      });
    } catch (err) {
      host.innerHTML = `<div class="card card-pad"><p class="ops-err">${esc(err instanceof Error ? err.message : "Failed to load ops data")}</p></div>`;
    }
  };

  await render();
}

export function renderApprovalBannerHtml(approvals: PendingApprovalSummary[], role: StudioRole): string {
  const pending = approvals.filter((a) => a.status === "pending");
  if (pending.length === 0) return "";
  const isAdmin = role === "admin";
  return `
    <div class="approval-banner" id="approval-banner" role="region" aria-label="Pending approvals">
      ${pending
        .slice(0, 3)
        .map(
          (a) => `
        <div class="approval-item" data-approval-id="${esc(a.id)}">
          <div class="approval-copy">
            <strong>Approval needed: ${esc(a.title)}</strong>
            ${a.detail ? `<span>${esc(a.detail)}</span>` : ""}
          </div>
          ${
            isAdmin
              ? `
            <div class="approval-actions">
              <button type="button" class="btn btn-sm btn-primary" data-approval-decide="approved" data-approval-target="${esc(a.id)}">Approve</button>
              <button type="button" class="btn btn-sm btn-danger" data-approval-decide="rejected" data-approval-target="${esc(a.id)}">Reject</button>
            </div>
          `
              : `<span class="pill pill-warning">Waiting for Studio admin</span>`
          }
        </div>
      `
        )
        .join("")}
    </div>
  `;
}

export function bindApprovalBanner(
  root: HTMLElement,
  onUpdated: (approvals: PendingApprovalSummary[]) => void,
  notify: (msg: string, tone?: "info" | "success" | "error") => void
): void {
  root.querySelectorAll<HTMLButtonElement>("[data-approval-decide]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.approvalTarget!;
      const decision = btn.dataset.approvalDecide === "approved" ? "approved" : "rejected";
      btn.disabled = true;
      try {
        const res = await api.resolveApproval(id, decision);
        onUpdated(res.approvals);
        notify(`Request ${decision}.`, decision === "approved" ? "success" : "info");
      } catch (err) {
        notify(err instanceof Error ? err.message : "Failed to update approval", "error");
        btn.disabled = false;
      }
    });
  });
}

export function mountSiteOperationsCards(
  host: HTMLElement,
  opts: {
    config: SiteConfig;
    role: StudioRole;
    appSecrets: AppSecretSummary[];
    originIsolation?: OriginIsolationStatus;
  },
  callbacks: OpsPanelCallbacks
): void {
  const isAdmin = opts.role === "admin";
  const alerts: OwnerAlertConfig = opts.config.ownerAlerts ?? {
    enabled: false,
    email: opts.config.mailTo ?? "",
    onRollback: true,
    onBudgetCap: true,
    onCronFailure: true,
    onMailHookFailure: true
  };
  const iso = opts.originIsolation;

  host.innerHTML = `
    <div class="ops-stack">
      <details class="card card-pad ops-accordion" id="invites-panel">
        <summary class="card-title">Invite Links (Studio &amp; Live Site)</summary>
        <p class="card-desc">Share time-limited, revocable invite links with usage caps and scoped roles.</p>
        <div id="invites-body" class="ops-accordion-body">Loading invites…</div>
      </details>

      <details class="card card-pad ops-accordion" id="team-roles-panel">
        <summary class="card-title">Studio Team Roles &amp; Origin Security</summary>
        <p class="card-desc">Only invite trusted authors. Editors can change the draft. Connected terminals use the site’s AI accounts and require an administrator.</p>
        <div class="ops-security-note">
          <span class="pill pill-accent">
            ${iso?.mode === "dual-origin" ? "Two origins" : "Single-URL Mode"}
          </span>
          <span>${esc(iso?.note ?? "Studio runs on /_studio.")}</span>
        </div>
        <div id="roles-body" class="ops-accordion-body">Loading roles…</div>
      </details>

      <details class="card card-pad ops-accordion" id="app-secrets-panel">
        <summary class="card-title">Website connections by destination</summary>
        <p class="card-desc">Inject external API keys in the Control Plane using <code class="mono">{{SECRET:NAME}}</code> headers. Keys never enter app code and are strictly bound to allowed target hosts.</p>
        <div id="app-secrets-body" class="ops-accordion-body"></div>
      </details>

      <details class="card card-pad ops-accordion" id="owner-alerts-panel">
        <summary class="card-title">Owner Email Alerts</summary>
        <p class="card-desc">Receive proactive rate-limited alerts via Cloudron Mail on auto-rollbacks, budget limits, cron failures, or broken mail hooks.</p>
        <form id="owner-alerts-form" class="ops-form-stack">
          <label class="check-row">
            <input id="alert-enabled" type="checkbox" ${alerts.enabled ? "checked" : ""} ${isAdmin ? "" : "disabled"} />
            <span>Enable owner email alerts</span>
          </label>
          <label class="field">
            <span class="field-label">Alert Recipient Email</span>
            <input id="alert-email" class="input" type="email" value="${esc(alerts.email)}" placeholder="owner@example.com" ${isAdmin ? "" : "disabled"} />
          </label>
          <div class="ops-checks-grid">
            <label class="check-row"><input id="alert-rollback" type="checkbox" ${alerts.onRollback ? "checked" : ""} ${isAdmin ? "" : "disabled"} /><span>Auto-rollback / circuit breaker</span></label>
            <label class="check-row"><input id="alert-budget" type="checkbox" ${alerts.onBudgetCap ? "checked" : ""} ${isAdmin ? "" : "disabled"} /><span>Daily AI budget cap reached</span></label>
            <label class="check-row"><input id="alert-cron" type="checkbox" ${alerts.onCronFailure ? "checked" : ""} ${isAdmin ? "" : "disabled"} /><span>Scheduled job failure</span></label>
            <label class="check-row"><input id="alert-mail-hook" type="checkbox" ${alerts.onMailHookFailure ? "checked" : ""} ${isAdmin ? "" : "disabled"} /><span>Inbound mail hook failure</span></label>
          </div>
          ${
            isAdmin
              ? `
            <div class="ops-btn-row">
              <button type="submit" class="btn btn-primary">Save Alert Settings</button>
              <button type="button" id="btn-send-test-alert" class="btn">Send Test Alert</button>
            </div>
          `
              : ""
          }
        </form>
      </details>

      <details class="card card-pad ops-accordion" id="git-remote-panel">
        <summary class="card-title">Git Remote Sync (Optional)</summary>
        <p class="card-desc">Push checkpoints to or pull updates from an external HTTPS Git repository (GitHub, Gitea, Forgejo). Pulled code always passes Lua Gate and release checks.</p>
        <div id="git-remote-body" class="ops-accordion-body">Loading Git remote config…</div>
      </details>
    </div>
  `;

  // --- Owner Alerts ---
  host.querySelector<HTMLFormElement>("#owner-alerts-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form=e.currentTarget as HTMLFormElement;
    const button=form.querySelector<HTMLButtonElement>('[type="submit"]')!;
    if(button.disabled) return;
    button.disabled=true;
    const error=form.querySelector<HTMLElement>('[role="alert"]') ?? form.appendChild(document.createElement("p"));
    error.setAttribute("role","alert");
    error.textContent="";
    try {
      const res = await api.saveSettings({
        ownerAlerts: {
          enabled: (host.querySelector("#alert-enabled") as HTMLInputElement).checked,
          email: (host.querySelector("#alert-email") as HTMLInputElement).value.trim(),
          onRollback: (host.querySelector("#alert-rollback") as HTMLInputElement).checked,
          onBudgetCap: (host.querySelector("#alert-budget") as HTMLInputElement).checked,
          onCronFailure: (host.querySelector("#alert-cron") as HTMLInputElement).checked,
          onMailHookFailure: (host.querySelector("#alert-mail-hook") as HTMLInputElement).checked
        }
      });
      callbacks.onConfigUpdated?.(res.config);
      callbacks.notify("Owner alert settings saved.", "success");
    } catch (err) {
      error.textContent=err instanceof Error?err.message:"Could not save. Please retry.";
      callbacks.notify(err instanceof Error ? err.message : "Failed to save alerts", "error");
    } finally { button.disabled=false; }
  });

  host.querySelector("#btn-send-test-alert")?.addEventListener("click", async () => {
    try {
      await api.sendTestAlert();
      callbacks.notify("Test alert sent.", "success");
    } catch (err) {
      callbacks.notify(err instanceof Error ? err.message : "Test alert failed", "error");
    }
  });

  // --- App Secrets ---
  let currentAppSecrets = [...opts.appSecrets];
  const renderAppSecrets = () => {
    const body = host.querySelector("#app-secrets-body");
    if (!body) return;
    body.innerHTML = `
      ${
        isAdmin
          ? `
        <form id="app-secret-form" class="ops-form-stack">
          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">Secret Name</span>
              <input id="app-secret-name" class="input mono" type="text" placeholder="STRIPE_KEY" required />
            </label>
            <label class="field">
              <span class="field-label">Allowed Target Hosts (comma-separated)</span>
              <input id="app-secret-hosts" class="input mono" type="text" placeholder="api.stripe.com, *.stripe.com" required />
            </label>
          </div>
          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">Secret Value (write-only)</span>
              <input id="app-secret-value" class="input mono" type="password" placeholder="sk_live_…" autocomplete="off" required />
            </label>
            <label class="field">
              <span class="field-label">Description (optional)</span>
              <input id="app-secret-desc" class="input" type="text" placeholder="Payment API" />
            </label>
          </div>
          <div><button type="submit" class="btn btn-primary">Save App Secret</button></div>
        </form>
      `
          : ""
      }
      ${
        currentAppSecrets.length === 0
          ? `<p class="card-desc">No host-scoped app secrets configured yet.</p>`
          : `
        <div class="data-table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Placeholder</th><th>Allowed Hosts</th>${isAdmin ? "<th></th>" : ""}</tr>
            </thead>
            <tbody>
              ${currentAppSecrets
                .map(
                  (s) => `
                <tr>
                  <td class="mono">{{SECRET:${esc(s.name)}}}</td>
                  <td class="mono">${esc(s.allowedHosts.join(", "))}</td>
                  ${isAdmin ? `<td><button type="button" class="btn btn-sm btn-danger" data-del-app-secret="${esc(s.name)}">Delete</button></td>` : ""}
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      `
      }
    `;

    body.querySelector<HTMLFormElement>("#app-secret-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const form=e.currentTarget as HTMLFormElement;
      const button=form.querySelector<HTMLButtonElement>('[type="submit"]')!;
      if(button.disabled) return;
      button.disabled=true;
      const error=form.querySelector<HTMLElement>('[role="alert"]') ?? form.appendChild(document.createElement("p"));
      error.setAttribute("role","alert");
      error.textContent="";
      try {
        const name = (body.querySelector("#app-secret-name") as HTMLInputElement).value.trim().toUpperCase();
        const hostsRaw = (body.querySelector("#app-secret-hosts") as HTMLInputElement).value;
        const value = (body.querySelector("#app-secret-value") as HTMLInputElement).value;
        const description = (body.querySelector("#app-secret-desc") as HTMLInputElement).value.trim();
        const allowedHosts = hostsRaw.split(/[\s,]+/).map((h) => h.trim()).filter(Boolean);
        const res = await api.saveAppSecret({ name, value, allowedHosts, description });
        currentAppSecrets = res.appSecrets;
        renderAppSecrets();
        callbacks.notify(`Saved app secret ${name}.`, "success");
      } catch (err) {
        error.textContent=err instanceof Error?err.message:"Could not save. Please retry.";
        callbacks.notify(err instanceof Error ? err.message : "Could not save app secret", "error");
      } finally { button.disabled=false; }
    });

    body.querySelectorAll<HTMLButtonElement>("[data-del-app-secret]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          if (!await confirmDialog("Delete “"+btn.dataset.delAppSecret+"”? Website connections using this key may stop working.")) return;
          const res = await api.deleteAppSecret(btn.dataset.delAppSecret!);
          currentAppSecrets = res.appSecrets;
          renderAppSecrets();
          callbacks.notify("App secret removed.", "info");
        } catch (err) {
          callbacks.notify(err instanceof Error ? err.message : "Delete failed", "error");
        }
      });
    });
  };
  renderAppSecrets();

  // --- Invites (lazy-loaded when opened) ---
  let invitesLoaded = false;
  let lastCreatedUrl = "";
  const loadInvites = async () => {
    const body = host.querySelector("#invites-body");
    if (!body) return;
    if (!isAdmin) {
      body.innerHTML = `<p class="card-desc">Only Studio admins can manage invite links.</p>`;
      return;
    }
    try {
      const res = await api.getInvites();
      const invites: InviteSummary[] = res.invites;
      body.innerHTML = `
        <form id="invite-create-form" class="ops-form-stack">
          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">Target</span>
              <select id="invite-scope" class="select">
                <option value="live">Live Site (visitor access)</option>
                <option value="studio">ALOHA Studio (collaborator)</option>
              </select>
            </label>
            <label class="field">
              <span class="field-label">Role</span>
              <select id="invite-role" class="select">
                <option value="member">Member</option>
                <option value="viewer">Viewer</option>
                <option value="editor">Editor (Studio)</option>
                <option value="admin">Admin (Live App)</option>
              </select>
            </label>
          </div>
          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">Label (optional)</span>
              <input id="invite-label" class="input" type="text" placeholder="e.g. Board reviewers" />
            </label>
            <div class="ops-btn-row">
              <label class="field" style="flex:1;min-width:90px;">
                <span class="field-label">Max Uses</span>
                <input id="invite-max-uses" class="input" type="number" min="1" max="1000" value="5" />
              </label>
              <label class="field" style="flex:1;min-width:110px;">
                <span class="field-label">Expires In</span>
                <select id="invite-ttl" class="select">
                  <option value="3600">1 hour</option>
                  <option value="86400">24 hours</option>
                  <option value="604800" selected>7 days</option>
                  <option value="2592000">30 days</option>
                  <option value="7776000">90 days</option>
                </select>
              </label>
            </div>
          </div>
          <div><button type="submit" class="btn btn-primary">Create Invite Link</button></div>
        </form>
        ${
          lastCreatedUrl
            ? `
          <div class="ops-created-url" id="invite-created-box">
            <span class="field-label">New Invite Link (copy now — shown once)</span>
            <div class="ops-btn-row">
              <input id="invite-created-url" class="input mono" type="text" readonly value="${esc(lastCreatedUrl)}" />
              <button type="button" id="btn-copy-invite-url" class="btn btn-sm">Copy</button>
            </div>
          </div>
        `
            : ""
        }
        ${
          invites.length === 0
            ? `<p class="card-desc">No invite links created yet.</p>`
            : `
          <div class="data-table-wrap">
            <table class="data-table">
              <thead><tr><th>Scope</th><th>Role</th><th>Label</th><th>Uses</th><th>Status</th><th></th></tr></thead>
              <tbody>
                ${invites
                  .map((inv) => {
                    const expired = new Date(inv.expiresAt).getTime() <= Date.now();
                    const status = inv.revokedAt ? "Revoked" : expired ? "Expired" : inv.usedCount >= inv.maxUses ? "Used" : "Active";
                    return `
                    <tr>
                      <td><span class="pill">${esc(inv.scope)}</span></td>
                      <td class="mono">${esc(inv.role)}</td>
                      <td>${esc(inv.label || "—")}</td>
                      <td class="mono">${inv.usedCount}/${inv.maxUses}</td>
                      <td><span class="pill ${status === "Active" ? "pill-success" : "pill-danger"}">${status}</span></td>
                      <td>${!inv.revokedAt ? `<button type="button" class="btn btn-sm btn-danger" data-revoke-invite="${esc(inv.id)}">Revoke</button>` : ""}</td>
                    </tr>
                  `;
                  })
                  .join("")}
              </tbody>
            </table>
          </div>
        `
        }
      `;

      const scopeSel = body.querySelector<HTMLSelectElement>("#invite-scope");
      const roleSel = body.querySelector<HTMLSelectElement>("#invite-role");
      const syncRoleOptions = () => {
        if (!scopeSel || !roleSel) return;
        const isStudio = scopeSel.value === "studio";
        roleSel.innerHTML = isStudio
          ? `<option value="viewer">Viewer (read-only)</option><option value="editor">Editor (code &amp; preview)</option>`
          : `<option value="member">Member</option><option value="viewer">Viewer</option><option value="admin">Admin (Live App)</option>`;
      };
      syncRoleOptions();
      scopeSel?.addEventListener("change", syncRoleOptions);

      body.querySelector<HTMLFormElement>("#invite-create-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const form=e.currentTarget as HTMLFormElement;
        const button=form.querySelector<HTMLButtonElement>('[type="submit"]')!;
        if(button.disabled) return;
        button.disabled=true;
        const error=form.querySelector<HTMLElement>('[role="alert"]') ?? form.appendChild(document.createElement("p"));
        error.setAttribute("role","alert");
        error.textContent="";
        try {
          const scope = (body.querySelector("#invite-scope") as HTMLSelectElement).value as "studio" | "live";
          const role = (body.querySelector("#invite-role") as HTMLSelectElement).value;
          const label = (body.querySelector("#invite-label") as HTMLInputElement).value.trim();
          const maxUses = Number.parseInt((body.querySelector("#invite-max-uses") as HTMLInputElement).value, 10) || 1;
          const ttlSeconds = Number.parseInt((body.querySelector("#invite-ttl") as HTMLSelectElement).value, 10) || 604800;
          if (scope==="live" && opts.config.accessMode!=="invite" && !await confirmDialog("Live is not using invite access. This link will only grant access after you switch Live to Invite. Create it now?")) return;
          const created = await api.createInvite({ scope, role, label, maxUses, ttlSeconds });
          lastCreatedUrl = created.url;
          callbacks.notify("Invite link created.", "success");
          await loadInvites();
        } catch (err) {
          error.textContent=err instanceof Error?err.message:"Could not save. Please retry.";
          callbacks.notify(err instanceof Error ? err.message : "Could not create invite", "error");
        } finally { button.disabled=false; }
      });

      body.querySelector("#btn-copy-invite-url")?.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(lastCreatedUrl);
          callbacks.notify("Invite URL copied.", "success");
        } catch {
          body.querySelector<HTMLInputElement>("#invite-created-url")?.select();
          callbacks.notify("Copy the selected invite link manually.","info");
        }
      });

      body.querySelectorAll<HTMLButtonElement>("[data-revoke-invite]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            if (!await confirmDialog("Revoke this invite? The link will stop working immediately.")) return;
            await api.revokeInvite(btn.dataset.revokeInvite!);
            callbacks.notify("Invite revoked.", "info");
            await loadInvites();
          } catch (err) {
            callbacks.notify(err instanceof Error ? err.message : "Revoke failed", "error");
          }
        });
      });
    } catch (err) {
      body.innerHTML = `<p class="ops-err">${esc(err instanceof Error ? err.message : "Failed to load invites")}</p>`;
    }
  };

  host.querySelector<HTMLDetailsElement>("#invites-panel")?.addEventListener("toggle", (ev) => {
    if ((ev.currentTarget as HTMLDetailsElement).open && !invitesLoaded) {
      invitesLoaded = true;
      void loadInvites();
    }
  });

  // --- Studio Team Roles (lazy-loaded) ---
  let rolesLoaded = false;
  const loadRoles = async () => {
    const body = host.querySelector("#roles-body");
    if (!body) return;
    if (!isAdmin) {
      body.innerHTML = `<p class="card-desc">Your current role: <strong class="mono">${esc(opts.role)}</strong>.</p>`;
      return;
    }
    try {
      const res = await api.getRoles();
      const roles: StudioRoleAssignment[] = res.roles;
      body.innerHTML = `
        <form id="studio-role-form" class="ops-form-stack">
          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">Username, Email, or Group</span>
              <input id="role-subject" class="input" type="text" placeholder="anna@example.com or editors" required />
            </label>
            <div class="ops-btn-row">
              <label class="field" style="flex:1;min-width:95px;">
                <span class="field-label">Type</span>
                <select id="role-kind" class="select">
                  <option value="user">User</option>
                  <option value="group">Group</option>
                </select>
              </label>
              <label class="field" style="flex:1;min-width:105px;">
                <span class="field-label">Role</span>
                <select id="role-level" class="select">
                  <option value="viewer">Viewer</option>
                  <option value="editor">Editor</option>
                  <option value="admin">Admin</option>
                </select>
              </label>
            </div>
          </div>
          <div><button type="submit" class="btn btn-primary">Assign Role</button></div>
        </form>
        ${
          roles.length === 0
            ? `<p class="card-desc">No extra Studio role assignments yet (site owner and Cloudron admins have Admin access).</p>`
            : `
          <div class="data-table-wrap">
            <table class="data-table">
              <thead><tr><th>Subject</th><th>Type</th><th>Role</th><th></th></tr></thead>
              <tbody>
                ${roles
                  .map(
                    (r) => `
                  <tr>
                    <td class="mono">${esc(r.subject)}</td>
                    <td>${esc(r.kind)}</td>
                    <td><span class="pill">${esc(r.role)}</span></td>
                    <td><button type="button" class="btn btn-sm btn-danger" data-del-role="${esc(r.subject)}" data-del-role-kind="${esc(r.kind)}">Remove</button></td>
                  </tr>
                `
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        `
        }
      `;

      body.querySelector<HTMLFormElement>("#studio-role-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const form=e.currentTarget as HTMLFormElement;
        const button=form.querySelector<HTMLButtonElement>('[type="submit"]')!;
        if(button.disabled) return;
        button.disabled=true;
        const error=form.querySelector<HTMLElement>('[role="alert"]') ?? form.appendChild(document.createElement("p"));
        error.setAttribute("role","alert");
        error.textContent="";
        try {
          const subject = (body.querySelector("#role-subject") as HTMLInputElement).value.trim();
          const kind = (body.querySelector("#role-kind") as HTMLSelectElement).value as "user" | "group";
          const role = (body.querySelector("#role-level") as HTMLSelectElement).value as StudioRole;
          await api.saveRole({ subject, kind, role });
          callbacks.notify(`Assigned ${role} to ${subject}.`, "success");
          await loadRoles();
        } catch (err) {
          error.textContent=err instanceof Error?err.message:"Could not save. Please retry.";
          callbacks.notify(err instanceof Error ? err.message : "Could not save role", "error");
        } finally { button.disabled=false; }
      });

      body.querySelectorAll<HTMLButtonElement>("[data-del-role]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            if (!await confirmDialog("Remove the Studio role for “"+btn.dataset.delRole+"”?")) return;
            await api.deleteRole(btn.dataset.delRole!, btn.dataset.delRoleKind as "user" | "group");
            callbacks.notify("Role removed.", "info");
            await loadRoles();
          } catch (err) {
            callbacks.notify(err instanceof Error ? err.message : "Delete failed", "error");
          }
        });
      });
    } catch (err) {
      body.innerHTML = `<p class="ops-err">${esc(err instanceof Error ? err.message : "Failed to load roles")}</p>`;
    }
  };

  host.querySelector<HTMLDetailsElement>("#team-roles-panel")?.addEventListener("toggle", (ev) => {
    if ((ev.currentTarget as HTMLDetailsElement).open && !rolesLoaded) {
      rolesLoaded = true;
      void loadRoles();
    }
  });

  // --- Git Remote Sync (lazy-loaded) ---
  let gitLoaded = false;
  const loadGitRemote = async () => {
    const body = host.querySelector("#git-remote-body");
    if (!body) return;
    if (!isAdmin) {
      body.innerHTML = `<p class="card-desc">Only Studio admins can configure Git remote sync.</p>`;
      return;
    }
    try {
      const { remote }: { remote: GitRemoteSummary } = await api.getGitRemote();
      body.innerHTML = `
        <form id="git-remote-form" class="ops-form-stack">
          <div class="form-grid-2">
            <label class="field">
              <span class="field-label">HTTPS Remote URL</span>
              <input id="git-remote-url" class="input mono" type="url" value="${esc(remote.url)}" placeholder="https://github.com/you/my-aloha-app.git" />
            </label>
            <label class="field">
              <span class="field-label">Branch</span>
              <input id="git-remote-branch" class="input mono" type="text" value="${esc(remote.branch || "main")}" placeholder="main" />
            </label>
          </div>
          <label class="field">
            <span class="field-label">Access Token (${remote.hasToken ? "stored encrypted — leave blank to keep" : "optional for private repos"})</span>
            <input id="git-remote-token" class="input mono" type="password" placeholder="ghp_… / personal access token" autocomplete="off" />
          </label>
          <div class="ops-btn-row">
            <button type="submit" class="btn btn-primary">Save Remote</button>
            <button type="button" id="btn-git-push" class="btn" ${remote.url ? "" : "disabled"}>Push to Remote</button>
            <button type="button" id="btn-git-pull" class="btn" ${remote.url ? "" : "disabled"}>Pull into Draft</button>
          </div>
          ${
            remote.lastSyncMessage
              ? `<p class="card-desc">Last sync (${esc(shortTime(remote.lastSyncAt))}): <strong class="${remote.lastSyncStatus === "error" ? "ops-err" : ""}">${esc(remote.lastSyncMessage)}</strong></p>`
              : ""
          }
        </form>
      `;

      body.querySelector<HTMLFormElement>("#git-remote-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const form=e.currentTarget as HTMLFormElement;
        const button=form.querySelector<HTMLButtonElement>('[type="submit"]')!;
        if(button.disabled) return;
        button.disabled=true;
        const error=form.querySelector<HTMLElement>('[role="alert"]') ?? form.appendChild(document.createElement("p"));
        error.setAttribute("role","alert");
        error.textContent="";
        try {
          const url = (body.querySelector("#git-remote-url") as HTMLInputElement).value.trim();
          const branch = (body.querySelector("#git-remote-branch") as HTMLInputElement).value.trim() || "main";
          const token = (body.querySelector("#git-remote-token") as HTMLInputElement).value.trim();
          await api.saveGitRemote({ url, branch, enabled: Boolean(url), ...(token ? { token } : {}) });
          callbacks.notify("Git remote saved.", "success");
          await loadGitRemote();
        } catch (err) {
          error.textContent=err instanceof Error?err.message:"Could not save. Please retry.";
          callbacks.notify(err instanceof Error ? err.message : "Failed to save Git remote", "error");
        } finally { button.disabled=false; }
      });

      body.querySelector("#btn-git-push")?.addEventListener("click", async () => {
        try {
          await api.pushGitRemote();
          callbacks.notify("Pushed latest checkpoint to remote.", "success");
          await loadGitRemote();
        } catch (err) {
          callbacks.notify(err instanceof Error ? err.message : "Git push failed", "error");
          await loadGitRemote();
        }
      });

      body.querySelector("#btn-git-pull")?.addEventListener("click", async () => {
        try {
          const res = await api.pullGitRemote();
          callbacks.notify(res.changed ? "Pulled changes and ran checks into draft." : "Already up to date.", "success");
          callbacks.onPreviewReload?.();
          await loadGitRemote();
        } catch (err) {
          callbacks.notify(err instanceof Error ? err.message : "Git pull failed", "error");
          await loadGitRemote();
        }
      });
    } catch (err) {
      body.innerHTML = `<p class="ops-err">${esc(err instanceof Error ? err.message : "Failed to load Git remote")}</p>`;
    }
  };

  host.querySelector<HTMLDetailsElement>("#git-remote-panel")?.addEventListener("toggle", (ev) => {
    if ((ev.currentTarget as HTMLDetailsElement).open && !gitLoaded) {
      gitLoaded = true;
      void loadGitRemote();
    }
  });
}
