import type { AppUserSummary, MailLogRecord, StudioBootstrapPayload } from "../shared/types.js";
import { studioApi, type TableSource } from "./api.js";
import { createTableBrowser } from "./data-tables.js";
import { renderMailSubtabHtml, renderUsersSubtabHtml, userMatches, type UserList } from "./data-views.js";
import { escapeHtml } from "./html.js";
import { icon } from "./icons.js";
import { bindTabs, confirmDialog } from "./layers.js";
import { mountOpsSubtab } from "./ops-and-access.js";
import { bindAction } from "./settings.js";

type DataSubTab = "users" | "tables" | "mail" | "ops";

export type DataDialog =
  | { kind: "create_user" }
  | { kind: "reset_password"; user: AppUserSummary }
  | { kind: "delete_user"; user: AppUserSummary }
  | { kind: "test_mail" }
  | { kind: "simulate_inbound_mail" };

interface DataActions {
  getBootstrap: () => StudioBootstrapPayload | null;
  active: () => boolean;
  isStudioAdmin: () => boolean;
  canEdit: () => boolean;
  reloadPreviewIframe: () => void;
  renderMainBody: () => void;
  addToast: (message: string, kind: "success" | "info" | "danger") => void;
  setDialog: (dialog: DataDialog | null) => void;
  bindModalClose: () => void;
  showInsights: () => void;
}

export function createDataTab({
  getBootstrap, active, isStudioAdmin, canEdit, reloadPreviewIframe,
  renderMainBody, addToast, setDialog, bindModalClose, showInsights
}: DataActions) {
  const state: UserList = { users: [], userSearch: "", hasAuthTables: false, dataLoading: false };
  let dataSubTab: DataSubTab = "users";
  let usersSource: TableSource = "live";
  let mailLogs: MailLogRecord[] = [];
  let mailFilter = "all";

  const tableBrowser = createTableBrowser({
    isStudioAdmin,
    canEdit,
    isPrivate: () => getBootstrap()?.config.accessMode === "only_me",
    active: () => active() && dataSubTab === "tables",
    render: renderMainBody,
    addToast
  });

  async function refresh(): Promise<void> {
    if (!isStudioAdmin() || state.dataLoading) return;
    state.dataLoading = true;
    const tables = tableBrowser.refresh();
    renderMainBody();
    try {
      const [users, mail] = await Promise.all([
        studioApi.listUsers(usersSource).catch(err => {
          addToast(err instanceof Error ? err.message : "Could not load site users.", "danger");
          return {users:[],hasAuthTables:false};
        }),
        getBootstrap()?.standalone ? null : studioApi.getMailFeed().catch(err => {
          addToast(err instanceof Error ? err.message : "Could not load mail.", "danger");
          return null;
        }),
        tables
      ]);
      state.users = users.users;
      state.hasAuthTables = users.hasAuthTables;
      if (!mail) return;
      mailLogs = mail.logs;
      const config = getBootstrap()?.config;
      if (config && mail.mailEnabled !== undefined) {
        config.mailEnabled = mail.mailEnabled;
        if (mail.mailFrom) config.mailFrom = mail.mailFrom;
        if (mail.mailTo) config.mailTo = mail.mailTo;
      }
    } catch (err) {
      state.users = [];
      state.hasAuthTables = false;
      mailLogs = [];
      addToast(err instanceof Error ? err.message : "Failed to load Users & Mail.", "danger");
      await tables;
    } finally {
      state.dataLoading = false;
      if (active()) renderMainBody();
    }
  }

  function render(main: HTMLElement): void {
    const b = getBootstrap();
    if (!b) return;

    main.innerHTML = `
      <div class="scroll-page">
        <div class="page-container">
          <div class="page-header">
            <div>
              <h1 class="page-title">${b.standalone ? "Data &amp; Users" : "Data &amp; Mail"}</h1>
              <p class="page-subtitle">Manage site users, databases and operations.</p>
            </div>
            <div class="ui-row data-controls">
              <button type="button" class="btn" id="data-insights">Insights</button>
              <div class="subtabs" role="tablist" aria-label="Data subsections">
                <button type="button" role="tab" class="subtab ${dataSubTab === "users" ? "is-active" : ""}" data-data-sub="users">
                  ${icon("users", 14)}
                  <span><span class="btn-label-desktop">Site </span>Users</span>
                  <span class="pill count-pill">${escapeHtml(state.users.length)}</span>
                </button>
                <button type="button" role="tab" class="subtab ${dataSubTab === "tables" ? "is-active" : ""}" data-data-sub="tables">
                  ${icon("table", 14)}
                  <span>Tables</span>
                  <span class="pill count-pill">${escapeHtml(tableBrowser.count())}</span>
                </button>
                <button type="button" role="tab" class="subtab ${dataSubTab === "mail" ? "is-active" : ""}" data-data-sub="mail" ${b.standalone ? "hidden" : ""}>
                  ${icon("mail", 14)}
                  <span><span class="btn-label-desktop">Cloudron </span>Mail</span>
                  <span class="pill count-pill">${escapeHtml(mailLogs.length)}</span>
                </button>
                <button type="button" role="tab" class="subtab ${dataSubTab === "ops" ? "is-active" : ""}" data-data-sub="ops">
                  ${icon("clock", 14)}
                  <span>Ops</span>
                </button>
              </div>
              <button id="btn-refresh-data" type="button" class="btn" aria-label="Refresh data" title="Refresh data" ${state.dataLoading ? "disabled" : ""}>
                ${icon("refresh", 14)}
              </button>
            </div>
          </div>

          <div id="data-content">
          ${
            dataSubTab === "users"
              ? renderUsersSubtabHtml(state, usersSource, canEdit())
              : dataSubTab === "tables"
                ? tableBrowser.html()
                : dataSubTab === "mail"
                  ? renderMailSubtabHtml(b.config, mailLogs)
                  : `<div id="ops-subtab-host"></div>`
          }
          </div>
        </div>
      </div>
    `;

    main.querySelectorAll<HTMLButtonElement>("[data-data-sub]").forEach((btn) => {
      btn.setAttribute("aria-selected", String(btn.dataset.dataSub === dataSubTab));
      btn.addEventListener("click", () => {
        dataSubTab = btn.dataset.dataSub as DataSubTab;
        if (dataSubTab === "tables") {
          void tableBrowser.show();
        } else {
          renderMainBody();
        }
      });
    });

    bindTabs(main.querySelector(".data-controls .subtabs")!,document.getElementById("data-content")!);
    document.getElementById("data-insights")!.onclick = showInsights;

    document.getElementById("btn-refresh-data")?.addEventListener("click", () => {
      if (dataSubTab === "ops") {
        renderMainBody();
        return;
      }
      void refresh();
    });

    if (dataSubTab === "users") bindUsersEvents(main);
    else if (dataSubTab === "tables") tableBrowser.bind(main);
    else if (dataSubTab === "mail") bindMailEvents();
    else {
      const opsHost = main.querySelector<HTMLElement>("#ops-subtab-host");
      if (opsHost) {
        void mountOpsSubtab(opsHost, b.user.role ?? "viewer", {
          notify: (msg, tone) => addToast(msg, tone === "error" ? "danger" : tone ?? "info"),
          onPreviewReload: () => reloadPreviewIframe()
        });
      }
    }
  }

  function bindUsersEvents(main: HTMLElement): void {
    const source = usersSource;
    for (const button of main.querySelectorAll<HTMLButtonElement>("[data-users-source]")) {
      button.onclick = () => {
        if (state.dataLoading || button.dataset.usersSource === source) return;
        usersSource = button.dataset.usersSource as TableSource;
        state.users = [];
        state.userSearch = "";
        state.hasAuthTables = false;
        void refresh();
      };
    }
    document.getElementById("users-search-input")?.addEventListener("input", (e) => {
      state.userSearch = (e.target as HTMLInputElement).value;
      const query = state.userSearch.trim().toLowerCase();
      let any = false;
      main.querySelectorAll<HTMLTableRowElement>("#users-table tbody tr").forEach((row, index) => {
        row.hidden = !userMatches(state.users[index], query);
        any ||= !row.hidden;
      });
      document.getElementById("users-table")!.hidden = !any;
      document.getElementById("no-users")!.hidden = any;
    });

    document.getElementById("btn-open-create-user")?.addEventListener("click", () => {
      setDialog({ kind: "create_user" });
    });

    main.querySelectorAll<HTMLButtonElement>("[data-toggle-user-role]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = Number(btn.dataset.toggleUserRole);
        const user = state.users.find((u) => u.id === id);
        if (!user) return;
        const nextRole = user.role === "admin" ? "member" : "admin";
        if (!await confirmDialog("Change " + user.email + " to " + nextRole + " on " + (source === "live"?"Live":"Preview") + "?")) return;
        btn.disabled = true;
        try {
          const res = await studioApi.updateUser({ id, role: nextRole }, source);
          if (source !== usersSource) return;
          if (res.users) state.users = res.users;
          else user.role = nextRole;
          addToast(`Updated ${user.email} to ${nextRole}.`, "success");
          renderMainBody();
        } catch (err) {
          addToast(err instanceof Error ? err.message : "Failed to update role.", "danger");
          btn.disabled = false;
        }
      });
    });

    main.querySelectorAll<HTMLButtonElement>("[data-toggle-user-disabled]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = Number(btn.dataset.toggleUserDisabled);
        const user = state.users.find((u) => u.id === id);
        if (!user) return;
        const nextDisabled = user.disabled ? 0 : 1;
        btn.disabled = true;
        try {
          const res = await studioApi.updateUser({ id, disabled: nextDisabled }, source);
          if (source !== usersSource) return;
          if (res.users) state.users = res.users;
          else user.disabled = nextDisabled;
          addToast(`${user.email} is now ${nextDisabled ? "disabled" : "active"}.`, "success");
          renderMainBody();
        } catch (err) {
          addToast(err instanceof Error ? err.message : "Failed to update user status.", "danger");
          btn.disabled = false;
        }
      });
    });

    main.querySelectorAll<HTMLButtonElement>("[data-reset-user-pw]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = Number(btn.dataset.resetUserPw);
        const user = state.users.find((u) => u.id === id);
        if (user) {
          setDialog({ kind: "reset_password", user });
        }
      });
    });

    main.querySelectorAll<HTMLButtonElement>("[data-delete-user]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = Number(btn.dataset.deleteUser);
        const user = state.users.find((u) => u.id === id);
        if (user) {
          setDialog({ kind: "delete_user", user });
        }
      });
    });
  }

  function bindMailEvents(): void {
    const filter = document.querySelector<HTMLSelectElement>("#mail-filter");
    if (filter) {
      filter.value = mailFilter;
      const apply = () => {
        mailFilter = filter.value;
        let visible = 0;
        for (const row of document.querySelectorAll<HTMLElement>("[data-mail-environment]")) {
          row.hidden = mailFilter !== "all" && row.dataset.mailEnvironment !== mailFilter;
          if (!row.hidden) visible++;
        }
        const empty = document.getElementById("no-filtered-mail");
        if (empty) empty.hidden = visible > 0;
      };
      filter.onchange = apply;
      apply();
    }
    document.getElementById("btn-open-test-mail")?.addEventListener("click", () => {
      setDialog({ kind: "test_mail" });
    });
    document.getElementById("btn-open-sim-inbound")?.addEventListener("click", () => {
      setDialog({ kind: "simulate_inbound_mail" });
    });
  }

  function renderDialog(root: HTMLElement, m: DataDialog) {
    if (m.kind === "create_user") {
      root.innerHTML = `
        <div id="modal-backdrop" class="modal-backdrop">
          <form id="create-user-form" class="modal-dialog" aria-label="Create Site User">
            <div class="modal-head">
              <h2 class="modal-title">Create Site User</h2>
              <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
            </div>
            <div class="modal-body">
              <label class="field">
                <span class="field-label">Display Name</span>
                <input id="cu-name" class="input" type="text" required placeholder="Anna Schmidt" />
              </label>
              <label class="field">
                <span class="field-label">Email</span>
                <input id="cu-email" class="input" type="email" required placeholder="anna@example.com" />
              </label>
              <label class="field">
                <span class="field-label">Role</span>
                <select id="cu-role" class="select">
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                </select>
              </label>
              <label class="field">
                <span class="field-label">Initial Password</span>
                <input id="cu-password" class="input" type="password" required minlength="8" placeholder="Minimum 8 characters" />
              </label>
            </div>
            <div class="modal-foot">
              <button id="btn-modal-cancel" type="button" class="btn">Cancel</button>
              <button type="submit" class="btn btn-primary">Create User</button>
            </div>
          </form>
        </div>
      `;
      bindModalClose();
      bindAction(document.getElementById("create-user-form"), async () => {
        const display_name = (document.getElementById("cu-name") as HTMLInputElement).value.trim();
        const email = (document.getElementById("cu-email") as HTMLInputElement).value.trim();
        const role = (document.getElementById("cu-role") as HTMLSelectElement).value as "admin" | "member";
        const password = (document.getElementById("cu-password") as HTMLInputElement).value;
        const res = await studioApi.createUser({ email, display_name, role, password },usersSource);
        if (res.users) state.users = res.users;
        else state.users = (await studioApi.listUsers(usersSource)).users;
        setDialog(null);
        renderMainBody();
        addToast(`Created user ${email}.`, "success");
      });
      return;
    }

    if (m.kind === "reset_password") {
      root.innerHTML = `
        <div id="modal-backdrop" class="modal-backdrop">
          <form id="reset-pw-form" class="modal-dialog" aria-label="Reset Password">
            <div class="modal-head">
              <h2 class="modal-title">Reset Password</h2>
              <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
            </div>
            <div class="modal-body">
              <div class="dialog-detail">Set a new password for <strong>${escapeHtml(m.user.email)}</strong>.</div>
              <label class="field">
                <span class="field-label">New Password</span>
                <input id="rp-password" class="input" type="password" required minlength="8" placeholder="Minimum 8 characters" />
              </label>
            </div>
            <div class="modal-foot">
              <button id="btn-modal-cancel" type="button" class="btn">Cancel</button>
              <button type="submit" class="btn btn-primary">Save Password</button>
            </div>
          </form>
        </div>
      `;
      bindModalClose();
      bindAction(document.getElementById("reset-pw-form"), async () => {
        const password = (document.getElementById("rp-password") as HTMLInputElement).value;
        await studioApi.updateUser({ id: m.user.id, password },usersSource);
        setDialog(null);
        addToast(`Password reset for ${m.user.email}.`, "success");
      });
      return;
    }

    if (m.kind === "delete_user") {
      root.innerHTML = `
        <div id="modal-backdrop" class="modal-backdrop">
          <div class="modal-dialog" aria-label="Delete User">
            <div class="modal-head">
              <h2 class="modal-title">Delete Site User?</h2>
              <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
            </div>
            <div class="modal-body">
              <div>Remove <strong>${escapeHtml(m.user.display_name)}</strong> (<span class="mono">${escapeHtml(m.user.email)}</span>) from ${usersSource === "live" ? "Live" : "Preview"}?</div>
            </div>
            <div class="modal-foot">
              <button id="btn-modal-cancel" type="button" class="btn">Cancel</button>
              <button id="btn-confirm-del-user" type="button" class="btn btn-danger">Delete User</button>
            </div>
          </div>
        </div>
      `;
      bindModalClose();
      bindAction(document.getElementById("btn-confirm-del-user"), async () => {
        const res = await studioApi.deleteUser(m.user.id,usersSource);
        if (res.users) state.users = res.users;
        else state.users = state.users.filter((u) => u.id !== m.user.id);
        setDialog(null);
        renderMainBody();
        addToast(`Deleted user ${m.user.email}.`, "info");
      });
      return;
    }

    if (m.kind === "test_mail") {
      const b = getBootstrap();
      const defaultTo = b?.user.email || b?.config.mailTo || b?.config.mailFrom || "";
      root.innerHTML = `
        <div id="modal-backdrop" class="modal-backdrop">
          <form id="test-mail-form" class="modal-dialog" aria-label="Send Test Email">
            <div class="modal-head">
              <h2 class="modal-title">Send Test Email</h2>
              <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
            </div>
            <div class="modal-body">
              <label class="field">
                <span class="field-label">Recipient</span>
                <input id="tm-to" class="input" type="email" value="${escapeHtml(defaultTo)}" placeholder="you@example.com" required />
              </label>
              <label class="field">
                <span class="field-label">Subject</span>
                <input id="tm-subject" class="input" type="text" value="ALOHA Studio Mail Test" required />
              </label>
              <label class="field">
                <span class="field-label">Message</span>
                <textarea id="tm-text" class="textarea" rows="3">Hello from ALOHA Studio! Cloudron outbound mail is connected.</textarea>
              </label>
            </div>
            <div class="modal-foot">
              <button id="btn-modal-cancel" type="button" class="btn">Cancel</button>
              <button type="submit" class="btn btn-primary">${icon("send", 13)} Send Email</button>
            </div>
          </form>
        </div>
      `;
      bindModalClose();
      bindAction(document.getElementById("test-mail-form"), async () => {
        const to = (document.getElementById("tm-to") as HTMLInputElement).value.trim();
        const subject = (document.getElementById("tm-subject") as HTMLInputElement).value.trim();
        const text = (document.getElementById("tm-text") as HTMLTextAreaElement).value;
        const res = await studioApi.sendTestMail({ to, subject, text });
        mailFilter = "live";
        if (res.logs) mailLogs = res.logs;
        else if (res.log) mailLogs = [res.log, ...mailLogs];
        setDialog(null);
        renderMainBody();
        addToast("Test email dispatched.", "success");
      });
      return;
    }

    if (m.kind === "simulate_inbound_mail") {
      const b = getBootstrap();
      const defaultTo = b?.config.mailTo || b?.config.mailFrom || "inbox@example.com";
      root.innerHTML = `
        <div id="modal-backdrop" class="modal-backdrop">
          <form id="sim-inbound-form" class="modal-dialog" aria-label="Simulate Incoming Email">
            <div class="modal-head">
              <h2 class="modal-title">Simulate Incoming Mail (<span class="mono">/_hooks/mail</span>)</h2>
              <button id="btn-modal-close" type="button" aria-label="Close dialog" class="btn btn-ghost btn-icon">${icon("x", 16)}</button>
            </div>
            <div class="modal-body">
              <label class="field">
                <span class="field-label">From Address</span>
                <input id="sim-from" class="input" type="email" value="member@example.com" required />
              </label>
              <label class="field">
                <span class="field-label">To Address</span>
                <input id="sim-to" class="input" type="email" value="${escapeHtml(defaultTo)}" required />
              </label>
              <label class="field">
                <span class="field-label">Subject</span>
                <input id="sim-subject" class="input" type="text" value="Question about Saturday setup" required />
              </label>
              <label class="field">
                <span class="field-label">Body</span>
                <textarea id="sim-text" class="textarea" rows="3" required>Hi team, can I join the early setup shift at 09:00?</textarea>
              </label>
            </div>
            <div class="modal-foot">
              <button id="btn-modal-cancel" type="button" class="btn">Cancel</button>
              <button type="submit" class="btn btn-primary">${icon("mail", 13)} Dispatch Webhook</button>
            </div>
          </form>
        </div>
      `;
      bindModalClose();
      bindAction(document.getElementById("sim-inbound-form"), async () => {
        const from = (document.getElementById("sim-from") as HTMLInputElement).value.trim();
        const to = (document.getElementById("sim-to") as HTMLInputElement).value.trim();
        const subject = (document.getElementById("sim-subject") as HTMLInputElement).value.trim();
        const text = (document.getElementById("sim-text") as HTMLTextAreaElement).value;
        const res = await studioApi.simulateInboundMail({ from, to, subject, text });
        mailFilter = "preview";
        if (res.logs) mailLogs = res.logs;
        else if (res.log) mailLogs = [res.log, ...mailLogs];
        setDialog(null);
        renderMainBody();
        addToast("Simulated incoming email dispatched to /_hooks/mail.", "success");
      });
      return;
    }
  }

  function receiveMail(mail: MailLogRecord) {
    mailLogs = [mail, ...mailLogs.filter(m => m.id !== mail.id)];
    if (active() && dataSubTab === "mail") renderMainBody();
  }

  return { render, refresh, renderDialog, receiveMail };
}
