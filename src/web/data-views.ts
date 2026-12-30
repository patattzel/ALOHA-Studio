import type { AppUserSummary, MailLogRecord, SiteConfig } from "../shared/types.js";
import type { TableSource } from "./api.js";
import { formatDateTime } from "./format.js";
import { escapeHtml } from "./html.js";
import { icon } from "./icons.js";

export interface UserList {
  dataLoading: boolean;
  hasAuthTables: boolean;
  users: AppUserSummary[];
  userSearch: string;
}

export function userMatches(user: AppUserSummary, query: string) {
  return !query || [user.email, user.display_name, user.role].some(value => value?.toLowerCase().includes(query));
}

export function renderUsersSubtabHtml(state: UserList, usersSource: TableSource, canEdit: boolean): string {
  const q = state.userSearch.trim().toLowerCase();
  const sourceName = usersSource === "live" ? "Live" : "Preview";
  const matches = (user: AppUserSummary) => userMatches(user, q);
  const hasMatches = state.users.some(matches);
  return `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Site users · ${sourceName}</h2>
          <p class="card-desc">${usersSource === "live" ? "Changes affect accounts on the published site." : "Changes affect only draft accounts."}</p>
          <div class="segmented" role="group" aria-label="Site user database">
            ${["live","preview"].map(source=>`<button type="button" data-users-source="${source}"
              class="seg-btn ${usersSource === source ? "is-active" : ""}" aria-pressed="${usersSource === source}"
              ${state.dataLoading ? "disabled" : ""}>${source==="live"?"Live":"Preview"}</button>`).join("")}
          </div>
        </div>
        <div class="toolbar-actions">
          <div class="search-box">
            ${icon("search", 14)}
            <input id="users-search-input" aria-label="Search users" class="input" type="search" value="${escapeHtml(state.userSearch)}" placeholder="Search name, email, role…" />
          </div>
          <button id="btn-open-create-user" ${canEdit && state.hasAuthTables ? "" : "disabled"} type="button" class="btn btn-primary">
            ${icon("plus", 14)}
            <span>Create User</span>
          </button>
        </div>
      </div>

      <div class="empty-state" id="no-users" role="status" ${hasMatches ? "hidden" : ""}>${state.dataLoading ? "Loading users…" : state.hasAuthTables ? "No users found." : "Site user accounts are unavailable on " + sourceName + "."}</div>
      <div class="data-table-wrap" id="users-table" ${hasMatches ? "" : "hidden"}>
          <table class="data-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Status</th>
                <th>Last Login</th>
                <th>Created</th>
                <th class="table-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${state.users
                .map(
                  (u) => `
                <tr ${matches(u) ? "" : "hidden"}>
                  <td>
                    <div class="table-emphasis">${escapeHtml(u.display_name || "Unnamed")}</div>
                    <div class="ui-caption">${escapeHtml(u.email)}</div>
                  </td>
                  <td>
                    <button type="button" ${canEdit ? "" : "disabled"} class="btn btn-sm ${u.role === "admin" ? "is-active" : ""}" data-toggle-user-role="${escapeHtml(u.id)}" title="Click to switch between Admin and Member">
                      ${icon("shield", 12)}
                      <span>${escapeHtml(u.role)}</span>
                    </button>
                  </td>
                  <td>
                    <button type="button" ${canEdit ? "" : "disabled"} class="btn btn-sm ${u.disabled ? "btn-danger" : ""}" data-toggle-user-disabled="${escapeHtml(u.id)}" title="Toggle enabled/disabled">
                      <span>${u.disabled ? "Disabled" : "Active"}</span>
                    </button>
                  </td>
                  <td class="timestamp">${escapeHtml(formatDateTime(u.last_login_at))}</td>
                  <td class="timestamp">${escapeHtml(formatDateTime(u.created_at))}</td>
                  <td class="table-actions">
                    <div class="user-actions">
                      <button type="button" class="btn btn-sm" ${canEdit ? "" : "disabled"} data-reset-user-pw="${escapeHtml(u.id)}">
                        ${icon("key", 12)}
                        <span>Reset Password</span>
                      </button>
                      <button type="button" class="btn btn-sm btn-danger" ${canEdit ? "" : "disabled"} data-delete-user="${escapeHtml(u.id)}" aria-label="Delete user ${escapeHtml(u.email)}">
                        ${icon("trash", 12)}
                      </button>
                    </div>
                  </td>
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        </div>
    </div>
  `;
}

export function renderMailSubtabHtml(config: SiteConfig, mailLogs: MailLogRecord[]): string {
  return `
    <div class="section-stack">
      <div class="ui-row ui-between mail-toolbar card card-pad">
        <div class="mail-settings">
          <div class="ui-row">
            <span class="card-title">Site mail</span>
            <span class="pill ${config.mailEnabled ? "pill-success" : ""}">${config.mailEnabled ? "Active" : "Local Log Only"}</span>
          </div>
          <div class="ui-note">
            From: <code class="mono">${escapeHtml(config.mailFrom || "not configured")}</code>,
            Inbox (${escapeHtml(config.mailTo || config.mailFrom || "site inbox")})
          </div>
        </div>
        <div class="action-group">
          <button id="btn-open-test-mail" type="button" class="btn">
            ${icon("send", 14)}
            <span>Send Test Email</span>
          </button>
          <button id="btn-open-sim-inbound" type="button" class="btn btn-primary">
            ${icon("mail", 14)}
            <span>Simulate Incoming Mail</span>
          </button>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Mail Activity Log</h2>
            <p class="card-desc">Preview messages stay here. Live delivery depends on your mail settings.</p>
          </div>
          <select id="mail-filter" aria-label="Filter mail by environment">
            <option value="all">All mail</option>
            <option value="preview">Preview</option>
            <option value="live">Live</option>
          </select>
        </div>
        ${
          mailLogs.length === 0
            ? `<div class="empty-state">No email activity recorded yet. Send a test email or simulate an incoming email above.</div>`
            : `
          <div class="empty-state" id="no-filtered-mail" hidden>No messages in this view.</div>
          <div class="mail-list">
            ${mailLogs
              .map((m) => {
                const statusClass =
                  m.status === "failed"
                    ? "pill-danger"
                    : m.status === "sent" || m.status === "hook_dispatched"
                      ? "pill-success"
                      : "pill-accent";
                return `
                <div class="mail-row" data-mail-environment="${m.environment === "preview" ? "preview" : "live"}">
                  <div class="mail-row-main">
                    <div class="ui-row mail-heading">
                      <span class="pill">${m.environment === "preview" ? "Preview" : "Live"}</span>
                      <span class="pill">${m.direction === "outbound" ? icon("send", 11) : icon("mail", 11)} ${escapeHtml(m.direction)}</span>
                      <span class="pill ${statusClass}">${escapeHtml(({hook_dispatched:"Delivered to app",logged_local:"Saved locally",received:"Received",sent:"Sent",failed:"Failed"})[m.status])}</span>
                      <span class="mail-subject">${escapeHtml(m.subject)}</span>
                    </div>
                    <div class="mail-addrs">${escapeHtml(m.fromAddress)} &rarr; ${escapeHtml(m.toAddress)}</div>
                    <div class="mail-preview">${escapeHtml(m.bodyPreview)}</div>
                    ${m.errorMessage ? `<div class="mail-error">${escapeHtml(m.errorMessage)}</div>` : ""}
                  </div>
                  <span class="ui-caption timestamp">${escapeHtml(formatDateTime(m.createdAt))}</span>
                </div>
              `;
              })
              .join("")}
          </div>
        `
        }
      </div>
    </div>
  `;
}
