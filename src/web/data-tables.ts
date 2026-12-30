import { confirmDialog } from "./layers.js";
import type { TableSchemaInfo } from "../shared/types.js";
import { requestJson, studioApi, type TableSource } from "./api.js";
import { escapeHtml, triggerBlobDownload } from "./html.js";
import { icon } from "./icons.js";
import { bindTransfer, previewTransfer } from "./table-transfer.js";

type TableReview = { name: string; rows: number; candidate: boolean; brokenLinks: number; references: string[] };
interface TableCallbacks {
  isStudioAdmin: () => boolean;
  canEdit: () => boolean;
  isPrivate: () => boolean;
  active: () => boolean;
  render: () => void;
  addToast: (message: string, kind: "success" | "danger") => void;
}

export function createTableBrowser({ isStudioAdmin, canEdit, isPrivate, active, render, addToast }: TableCallbacks) {
  const state = {
    dataLoading: false,
    tables: [] as TableSchemaInfo[],
    selectedTable: "",
    tableSearch: "",
    filterColumn: "",
    filterValue: "",
    tableRows: [] as Record<string, unknown>[],
    tableTotal: 0,
    editingRowPk: null as string | null,
    editingRowDraft: new Map<string, string|null>(),
  };
  let liveEngine = "";
  let liveUnavailable = false;
  let reviewedTables: TableReview[] | null = null;
  const pageSize = 100;
  let previewTables: TableSchemaInfo[] | null = null;
  let tableSource: TableSource = "live";
  let chosenSource = false;
  let tableOffset = 0;
  let tableRequest = 0;
  let tableLoading = false;
  let tableError = "";
  let transferReport = "";

  function currentTables() {
    return tableSource === "preview" ? (previewTables ?? []) : state.tables;
  }

  function selectTable(source: TableSource, requested = "") {
    ++tableRequest;
    tableSource = source;
    const list = currentTables();
    const preferred =
      list.find((t) => t.name === requested) ?? list.find((t) => !t.name.startsWith("_aloha_")) ?? list[0];
    state.selectedTable = preferred?.name ?? "";
    state.tableSearch = state.filterColumn = state.filterValue = "";
    tableOffset = 0;
    clearTableRows();
  }

  function clearTableRows() {
    tableError = "";
    tableLoading = false;
    state.tableRows = [];
    state.tableTotal = 0;
    state.editingRowPk = null;
    state.editingRowDraft.clear();
  }

  async function refresh(importedTable?: string) {
    if (importedTable === undefined) transferReport = "";
    state.dataLoading = true;
    const revision = ++tableRequest;
    clearTableRows();
    const admin = isStudioAdmin();
    const [live, preview, review] = await Promise.all([
      studioApi.listTables("live").catch(() => null),
      admin ? studioApi.listTables("preview").catch(() => null) : null,
      admin ? requestJson<TableReview[]>("/api/data/review").catch(() => null) : null,
    ]);
    if (revision !== tableRequest) return;
    reviewedTables = live?.engine === "sqlite" ? review : null;
    liveEngine = !live ? "" : live.engine === "postgres" ? "PostgreSQL" : "SQLite";
    liveUnavailable = !live;
    state.tables = live?.tables ?? [];
    previewTables = preview?.tables ?? null;
    const preferPreview = isPrivate() && (!preview || preview.tables.length > 0 || !state.tables.length);
    const source = !admin ? "live" : chosenSource ? tableSource : preferPreview ? "preview" : "live";
    if (importedTable || source !== tableSource || !currentTables().some((t) => t.name === state.selectedTable)) {
      selectTable(source, importedTable);
    }
    state.dataLoading = false;
    if (state.selectedTable && active()) await loadSelectedTableRows();
  }

  async function reload(importedTable?: string) {
    const done = refresh(importedTable);
    if (active()) render();
    await done;
    if (active()) render();
  }

  async function loadSelectedTableRows(): Promise<void> {
    if (!state.selectedTable) return;
    const revision = ++tableRequest;
    clearTableRows();
    tableLoading = true;
    try {
      const res = await studioApi.getTableRows(state.selectedTable, {
        source: tableSource,
        search: state.tableSearch || undefined,
        filterColumn: state.filterColumn,
        filterValue: state.filterValue,
        offset: tableOffset,
        limit: pageSize,
      });
      if (revision !== tableRequest) return;
      state.tableRows = res.rows;
      state.tableTotal = res.total;
    } catch (err) {
      if (revision !== tableRequest) return;
      tableError = err instanceof Error ? err.message : "Failed to load table rows.";
    } finally {
      if (revision === tableRequest) tableLoading = false;
    }
  }

  async function showTable(focus: string) {
    const loaded = loadSelectedTableRows();
    const revision = tableRequest;
    render();
    await loaded;
    if (revision !== tableRequest || !active()) return;
    render();
    document.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
  }

  function getSelectedTableSchema(): TableSchemaInfo | undefined {
    return currentTables().find((t) => t.name === state.selectedTable);
  }

  function getRowPk(schema: TableSchemaInfo, row: Record<string, unknown>) {
    if (!row) return null;
    const keys = schema.columns.filter((c) => c.pk);
    const pkCol =
      keys.length === 1 && !keys[0].protected
        ? keys[0].name
        : !keys.length && Object.hasOwn(row, "_aloha_rowid")
          ? "_aloha_rowid"
          : "";
    const pkVal = row[pkCol];
    return pkCol && (typeof pkVal === "number" || typeof pkVal === "string") ? { pkCol, pkVal } : null;
  }

  function renderTablesSubtabHtml(): string {
    const preview = tableSource === "preview";
    const writable = isStudioAdmin() && (preview || canEdit());
    const tables = currentTables();
    const reviewAvailable = !preview && liveEngine === "SQLite";
    const schema = getSelectedTableSchema();
    const cols = schema?.columns.filter((c) => c.name !== "_aloha_rowid") ?? [];
    const hasEditable = cols.some((c) => !c.pk && !c.generated && !c.protected);
    const allowRowActions = writable && !!schema && state.tableRows.some((row) => getRowPk(schema, row));
    const flagged = preview ? undefined : reviewedTables?.filter((t) => t.candidate || t.brokenLinks);
    const selected = isStudioAdmin() ? flagged?.find((t) => t.name === schema?.name) : undefined;

    return `
    <div class="table-browser">
      <div class="toolbar-row">
        ${
          isStudioAdmin()
            ? `
          <div class="subtabs" role="group" aria-label="Database">
            <button type="button" class="subtab ${preview ? "is-active" : ""}" data-table-source="preview" aria-pressed="${preview}" ${state.dataLoading ? "disabled" : ""}>Preview SQLite <span class="tabular">${previewTables?.length ?? "–"}</span></button>
            <button type="button" class="subtab ${!preview ? "is-active" : ""}" data-table-source="live" aria-pressed="${!preview}" ${state.dataLoading ? "disabled" : ""}>Live ${liveEngine} <span class="tabular">${liveUnavailable ? "–" : state.tables.length}</span></button>
          </div>`
            : ""
        }
        <p class="card-desc" role="status">${
          state.dataLoading
            ? "Loading tables…"
            : preview
              ? "Use sample data in Preview. You can select eligible rows when publishing."
              : liveUnavailable
                ? "Live database unavailable. Refresh to retry."
                : writable
                  ? `Changes to live ${liveEngine} data take effect immediately.`
                  : `You have read-only access to live ${liveEngine} data.`
        }</p>
      </div>
      ${
        state.dataLoading
          ? ""
          : `
      ${preview && isStudioAdmin() ? previewTransfer : ""}
      ${preview && transferReport ? `<p class="transfer-report" role="status">${escapeHtml(transferReport)}</p>` : ""}
      ${
        !reviewAvailable || !isStudioAdmin()
          ? ""
          : !flagged
            ? '<p class="card-desc">Data review unavailable.</p>'
            : flagged.length
              ? `
        <section class="card card-pad data-review">
          <strong>Review live data</strong>
          <p class="card-desc">These tables have broken links or no direct references in the live app and draft. Check dynamic queries, integrations and backups before removing anything.</p>
          ${flagged.map((t) => `<button type="button" class="btn btn-sm" data-select-table="${escapeHtml(t.name)}">${escapeHtml(t.name)}, ${t.rows} ${t.rows === 1 ? "row" : "rows"}, ${t.brokenLinks ? t.brokenLinks + " broken links" : "No reference found"}</button>`).join("")}
        </section>`
              : ""
      }
      <div class="table-pills">
        ${
          tables.length === 0
            ? `<span class="card-desc">${preview && !previewTables ? "Preview unavailable. Open the draft and refresh data." : preview ? "No preview tables yet. Open the draft or import sample tables." : liveUnavailable ? "" : `No live ${liveEngine} tables found.`}</span>`
            : tables
                .map(
                  (t) => `
              <button type="button" class="table-pill ${t.name === state.selectedTable ? "is-active" : ""}" aria-pressed="${t.name === state.selectedTable}" data-select-table="${escapeHtml(t.name)}">
                <span>${escapeHtml(t.name)}</span>
                <span class="tabular" style="opacity:0.75;">${escapeHtml(t.rowCount)}</span>
              </button>
            `,
                )
                .join("")
        }
      </div>

      ${
        schema
          ? `
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">${escapeHtml(schema.name)}</h2>
              ${selected?.candidate && selected.rows <= 2000 ? '<button id="review-cleanup" class="btn btn-sm" type="button">Review table removal</button>' : ""}
              <p class="card-desc tabular">${tableLoading || tableError ? "" : `${escapeHtml(state.tableTotal)} ${state.tableTotal === 1 ? "row" : "rows"}, `}${escapeHtml(cols.length)} ${cols.length === 1 ? "column" : "columns"}</p>
            </div>
            <div class="toolbar-actions">
              ${
                !writable
                  ? ""
                  : `<button id="btn-add-table-row" type="button" class="btn btn-primary">
                ${icon("plus", 14)}
                <span>Add Row</span>
              </button>
              <button id="btn-import-csv" type="button" class="btn">
                ${icon("upload", 14)}
                <span>Import CSV</span>
              </button>`
              }
              <button id="btn-export-csv" type="button" class="btn" title="Download all rows, including rows outside your search, up to 10,000 rows">
                ${icon("download", 14)}
                <span>Export CSV</span>
              </button>
            </div>
          </div>
          <form id="table-search-form" class="table-filters">
            <input id="table-search-input" class="input" type="search" maxlength="256" aria-label="Search rows" value="${escapeHtml(state.tableSearch)}" placeholder="Search rows…" />
            <select id="table-filter-column" class="select" aria-label="Exact match column">
              <option value="">No column filter</option>
              ${cols
                .filter((c) => !c.protected)
                .map(
                  (c) =>
                    `<option value="${escapeHtml(c.name)}" ${state.filterColumn === c.name ? "selected" : ""}>${escapeHtml(c.name)}</option>`,
                )
                .join("")}
            </select>
            <input id="table-filter-value" class="input" type="text" maxlength="256" aria-label="Exact value" placeholder="Equals…" value="${escapeHtml(state.filterValue)}" ${state.filterColumn ? "" : "hidden"} />
            <button class="btn" type="submit">Search</button>
            ${state.filterColumn || state.tableSearch ? '<button class="btn" type="reset">Clear</button>' : ""}
          </form>

          ${
            tableLoading
              ? '<p role="status" class="card-pad">Loading rows…</p>'
              : tableError
                ? `<p role="alert" class="card-pad">${escapeHtml(tableError)}</p>`
                : `
            <div class="data-table-wrap">
              <table class="data-table" aria-label="${preview ? "Preview" : "Live"} rows in ${escapeHtml(schema.name)}">
                <thead>
                  <tr>
                    ${cols
                      .map(
                        (c) => `
                      <th scope="col">
                        <span>${escapeHtml(c.name)}</span> <span class="column-type">${escapeHtml(c.type)}</span>
                        ${c.pk ? '<span class="pk-tag">Key</span>' : ""}
                      </th>
                    `,
                      )
                      .join("")}
                    ${!allowRowActions ? "" : '<th scope="col" style="text-align:right;">Actions</th>'}
                  </tr>
                </thead>
                <tbody>
                  ${state.tableRows
                    .map((row, idx) => {
                      const pk = getRowPk(schema, row);
                      const rowKey = pk ? `${pk.pkCol}:${String(pk.pkVal)}` : "";
                      const isEditing = writable && state.editingRowPk === rowKey;
                      return `
                      <tr>
                        ${cols
                          .map((c) => {
                            const rawVal = row[c.name];
                            const strVal = rawVal === null || rawVal === undefined ? "" : String(rawVal);
                            if (isEditing && !c.pk && !c.protected && !c.generated) {
                              const draftVal = state.editingRowDraft.has(c.name) ? state.editingRowDraft.get(c.name) : rawVal;
                              const empty=draftVal===null && !c.notnull;
                              return `<td><input class="inline-cell-input" aria-label="${escapeHtml(c.name)}" data-edit-col="${escapeHtml(c.name)}" value="${escapeHtml(draftVal)}" ${empty?"disabled":""}/>${c.notnull?"":`<label><input type="checkbox" data-clear-cell ${empty?"checked":""}/> No value</label>`}</td>`;
                            }
                            return `<td title="${escapeHtml(strVal)}">${rawVal === null || rawVal === undefined ? '<span style="color:var(--ink-faint);">No value</span>' : escapeHtml(strVal)}</td>`;
                          })
                          .join("")}
                        ${
                          !allowRowActions
                            ? ""
                            : !pk
                              ? "<td></td>"
                              : `<td style="text-align:right;">
                          ${
                            isEditing
                              ? `
                            <div style="display:inline-flex;gap:5px;">
                              <button type="button" class="btn btn-sm btn-primary" data-save-row="${escapeHtml(rowKey)}">${icon("check", 12)} Save</button>
                              <button type="button" class="btn btn-sm" data-cancel-row-edit="1">Cancel</button>
                            </div>
                          `
                              : `
                            <div style="display:inline-flex;gap:5px;">
                              <button type="button" class="btn btn-sm" ${hasEditable ? "" : "hidden"} data-start-row-edit="${escapeHtml(idx)}" aria-label="Edit row" title="Edit row">${icon("edit", 12)}</button>
                              <button type="button" class="btn btn-sm btn-danger" data-delete-row="${escapeHtml(idx)}" aria-label="Delete row" title="Delete row">${icon("trash", 12)}</button>
                            </div>
                          `
                          }
                        </td>`
                        }
                      </tr>
                    `;
                    })
                    .join("")}
                </tbody>
              </table>
            </div>
            ${!state.tableRows.length ? `<p class="empty-state">${state.tableSearch || state.filterColumn ? "No matching rows." : "No rows yet."}</p>` : ""}
            ${
              tableOffset || state.tableTotal > pageSize
                ? `
              <div class="toolbar-row card-pad">
                <button class="btn" type="button" data-page="-1" ${tableOffset ? "" : "disabled"}>Previous</button>
                <span class="tabular">${state.tableRows.length ? tableOffset + 1 : 0}–${state.tableRows.length ? tableOffset + state.tableRows.length : 0} of ${state.tableTotal}</span>
                <button class="btn" type="button" data-page="1" ${tableOffset + state.tableRows.length >= state.tableTotal ? "disabled" : ""}>Next</button>
              </div>`
                : ""
            }
          `
          }
        </div>
      `
          : ""
      }`
      }
    </div>
  `;
  }

  function bindTablesEvents(main: HTMLElement): void {
    main.querySelectorAll<HTMLButtonElement>("[data-table-source]").forEach((btn) => {
      btn.onclick = () => {
        const source = btn.dataset.tableSource === "preview" ? "preview" : "live";
        if (!isStudioAdmin() || state.dataLoading) return;
        chosenSource = true;
        if (source === tableSource) return;
        transferReport = "";
        selectTable(source, state.selectedTable);
        void showTable('[data-table-source][aria-pressed="true"]');
      };
    });
    main.querySelectorAll<HTMLButtonElement>("[data-select-table]").forEach((btn) => {
      btn.onclick = () => {
        selectTable(tableSource, btn.dataset.selectTable);
        void showTable('[data-select-table][aria-pressed="true"]');
      };
    });
    main.querySelectorAll<HTMLButtonElement>("[data-page]").forEach((btn) => {
      btn.onclick = () => {
        tableOffset = Math.max(0, tableOffset + Number(btn.dataset.page) * pageSize);
        void showTable("[data-page]:enabled");
      };
    });
    const column = main.querySelector<HTMLSelectElement>("#table-filter-column");
    const value = main.querySelector<HTMLInputElement>("#table-filter-value");
    if (column && value) {
      column.onchange = () => {
        value.hidden = !column.value;
        value.value = "";
        if (!value.hidden) value.focus();
      };
    }
    main.querySelector("#table-search-form")?.addEventListener("reset", (e) => {
      e.preventDefault();
      state.tableSearch = state.filterColumn = state.filterValue = "";
      tableOffset = 0;
      void showTable("#table-search-input");
    });
    main.querySelector("#table-search-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      tableOffset = 0;
      state.filterColumn = column?.value ?? "";
      state.filterValue = value?.value ?? "";
      state.tableSearch = main.querySelector<HTMLInputElement>("#table-search-input")!.value.trim();
      void showTable("#table-search-input");
    });
    if (tableSource === "preview") {
      bindTransfer(main, (name, summary) => {
        if (tableSource !== "preview" || !main.querySelector("#transfer-file")) {
          addToast("Imported into Preview. Refresh data to see the latest rows.", "success");
          return;
        }
        chosenSource = true;
        transferReport = summary;
        void reload(name);
      });
    }
    main.querySelector<HTMLButtonElement>("#review-cleanup")?.addEventListener("click", async () => {
      const name = state.selectedTable;
      if (!name) return;
      const post = (params: object) => ({ method: "POST", body: JSON.stringify(params) });
      try {
        const url = "/api/data/cleanup";
        const plan = await requestJson<TableReview & { revision: string }>(url, post({ name }));
        const confirmed = await confirmDialog(
          `Remove the live table “${name}” and ALL ${plan.rows} rows, including hidden or filtered rows? Studio will take a database snapshot first. Type the exact table name to confirm.`, name
        );
        if (!confirmed || tableSource !== "live" || name !== state.selectedTable) return;
        const result = await requestJson<{ snapshot: string }>(url, post({ name, revision: plan.revision, confirm:name }));
        if (source === tableSource && name === state.selectedTable) await reload();
        addToast("Removed table. Backup saved as " + result.snapshot, "success");
      } catch (err) {
        addToast(err instanceof Error ? err.message : "Cleanup failed.", "danger");
      }
    });
    const schema = getSelectedTableSchema();
    if (!schema) return;
    const source = tableSource;
    main.querySelector("#btn-add-table-row")?.addEventListener("click", () => openRowForm(source, schema, false));
    main.querySelector("#btn-import-csv")?.addEventListener("click", () => openRowForm(source, schema, true));

    document.getElementById("btn-export-csv")?.addEventListener("click", async () => {
      if (!state.selectedTable) return;
      try {
        if (
          (state.filterColumn || state.tableSearch) &&
          !await confirmDialog("Export the entire table, including rows outside your search?")
        )
          return;
        const { blob, filename } = await studioApi.exportTableCsv(source, schema.name);
        triggerBlobDownload(blob, filename);
        addToast(`Exported ${filename}.`, "success");
      } catch (err) {
        addToast(err instanceof Error ? err.message : "CSV export failed.", "danger");
      }
    });

    main.querySelectorAll<HTMLButtonElement>("[data-start-row-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.startRowEdit);
        const pk = getRowPk(schema, state.tableRows[idx]);
        if (!pk) return;
        state.editingRowPk = `${pk.pkCol}:${String(pk.pkVal)}`;
        state.editingRowDraft.clear();
        render();
        main.querySelector<HTMLInputElement>("[data-edit-col]")?.focus();
      });
    });

    main.querySelectorAll<HTMLInputElement>("[data-edit-col]").forEach((inp) => {
      const clear=inp.parentElement!.querySelector<HTMLInputElement>("[data-clear-cell]");
      if(clear) clear.onchange=()=>{
        inp.disabled=clear.checked;
        state.editingRowDraft.set(inp.dataset.editCol!,clear.checked?null:inp.value);
        if(!clear.checked) inp.focus();
      };
      inp.onkeydown=e=>{
        if(e.isComposing || !["Enter","Escape"].includes(e.key))return;
        e.preventDefault();
        inp.closest("tr")?.querySelector<HTMLButtonElement>(e.key==="Enter"?"[data-save-row]":"[data-cancel-row-edit]")?.click();
      };
      inp.addEventListener("input", () => {
        const col = inp.dataset.editCol;
        if (col) state.editingRowDraft.set(col, inp.value);
      });
    });

    main.querySelectorAll<HTMLButtonElement>("[data-cancel-row-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.editingRowPk = null;
        state.editingRowDraft.clear();
        render();
      });
    });

    main.querySelectorAll<HTMLButtonElement>("[data-save-row]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pk = state.tableRows
          .map((row) => getRowPk(schema, row))
          .find((key) => key && `${key.pkCol}:${String(key.pkVal)}` === state.editingRowPk);
        if (!pk) return;
        const updates = Object.fromEntries(state.editingRowDraft);
        if (!Object.keys(updates).length) {
          state.editingRowPk = null;
          render();
          return;
        }
        btn.disabled = true;
        const revision = tableRequest;
        try {
          await studioApi.updateTableRow(source, schema.name, pk.pkCol, pk.pkVal, updates);
          if (revision === tableRequest) await showTable("[data-start-row-edit]");
          addToast(`Row updated in ${source}.`, "success");
        } catch (err) {
          addToast(err instanceof Error ? err.message : "Failed to update row.", "danger");
          btn.disabled = false;
        }
      });
    });

    main.querySelectorAll<HTMLButtonElement>("[data-delete-row]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pk = getRowPk(schema, state.tableRows[Number(btn.dataset.deleteRow)]);
        if (!pk || !await confirmDialog(`Delete the ${source} row ${pk.pkCol} = ${pk.pkVal} from ${schema.name}?`)) return;
        btn.disabled = true;
        const revision = tableRequest;
        try {
          await studioApi.deleteTableRow(source, schema.name, pk.pkCol, pk.pkVal);
          if (revision === tableRequest) {
            if (state.tableRows.length === 1) tableOffset = Math.max(0, tableOffset - pageSize);
            await reload();
          }
          addToast(`Row deleted from ${source}.`, "success");
        } catch (err) {
          addToast(err instanceof Error ? err.message : "Failed to delete row.", "danger");
          btn.disabled = false;
        }
      });
    });
  }

  function openRowForm(source: TableSource, schema: TableSchemaInfo, importing: boolean) {
    const popup = document.createElement("dialog");
    popup.className = "guest-dialog table-form";
    popup.setAttribute("aria-labelledby", "table-form-title");
    const columns = schema.columns.filter((c) => !c.protected && !c.generated);
    const action = importing ? "Import CSV" : "Add Row";
    popup.innerHTML = `
    <header>
      <h2 id="table-form-title">${action} · ${escapeHtml(schema.name)}</h2>
      <p class="card-desc">${source === "live" ? "Changes take effect on Live immediately." : "Use sample data in Preview."}</p>
    </header>
    <section>
      <form id="${importing ? "import-csv-form" : "add-row-form"}">
        ${
          importing
            ? `
          <label class="field">Upload CSV file (up to 4 MiB)<input id="csv-file-input" class="input" type="file" accept=".csv,text/csv" /></label>
          <label class="field">Or paste CSV with column names in the first row
            <textarea id="csv-text-input" class="textarea mono" rows="7" required></textarea>
          </label>`
            : columns
                .map((col) => {
                  const required = !col.hasDefault && (col.notnull || col.pk);
                  return `<label class="field">
              <span class="field-label">${escapeHtml(col.name)} (${escapeHtml(col.type)}${required ? ", required" : ""})</span>
              <input class="input" data-add-col="${escapeHtml(col.name)}" ${required ? "required" : ""} />
            </label><select class="select" data-value-mode aria-label="${escapeHtml(col.name)} value">
              <option value="auto">Use entered value${required ? "" : " or default"}</option>
              <option value="empty">Empty text</option>
              ${col.notnull || col.pk ? "" : '<option value="null">No value</option>'}
            </select>`;
                })
                .join("")
        }
      </form>
      <p role="alert"></p>
    </section>
    <footer>
      <button class="btn" type="button">Cancel</button>
      <button class="btn btn-primary" type="submit" form="${importing ? "import-csv-form" : "add-row-form"}">${action}</button>
    </footer>`;
    popup.querySelectorAll<HTMLSelectElement>("[data-value-mode]").forEach(mode=>{
      const field=mode.previousElementSibling!.querySelector("input")!;
      mode.onchange=()=>{field.disabled=mode.value!=="auto";};
    });
    const error = popup.querySelector<HTMLElement>("[role=alert]")!;
    const file = popup.querySelector<HTMLInputElement>("#csv-file-input");
    const cancel = popup.querySelector<HTMLButtonElement>("button[type=button]")!;
    const submit = popup.querySelector<HTMLButtonElement>("button[type=submit]")!;
    const form = popup.querySelector("form")!;
    cancel.onclick = () => popup.close();
    popup.oncancel = (e) => {
      if (cancel.disabled) e.preventDefault();
    };
    popup.onclose = () => popup.remove();
    const text = popup.querySelector<HTMLTextAreaElement>("#csv-text-input");
    if (file && text)
      file.onchange = async () => {
        const csv = file.files?.[0];
        if (!csv) return;
        error.textContent = text.value = "";
        submit.disabled = file.disabled = text.disabled = true;
        try {
          if (csv.size > 4 * 1024 * 1024) throw Error("Choose a CSV file up to 4 MiB.");
          text.value = await csv.text();
        } catch (err) {
          error.textContent = err instanceof Error ? err.message : "Could not read CSV.";
        } finally {
          submit.disabled = file.disabled = text.disabled = false;
        }
      };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      submit.disabled = cancel.disabled = true;
      try {
        let message: string;
        if (text) {
          const result = await studioApi.importTableCsv(source, schema.name, text.value);
          message = `Imported ${result.imported} rows into ${source}.`;
        } else {
          const fields = Array.from(form.querySelectorAll<HTMLInputElement>("[data-add-col]"));
          const values = Object.fromEntries(
            fields.filter(el=>el.disabled || el.value!=="").map(el=>{
              const mode=(el.closest("label")!.nextElementSibling as HTMLSelectElement).value;
              return [el.dataset.addCol!,mode==="null"?null:mode==="empty"?"":el.value];
            }),
          );
          await studioApi.createTableRow(source, schema.name, values);
          message = `Added row to ${source}.`;
        }
        popup.close();
        chosenSource = true;
        await reload();
        addToast(message, "success");
      } catch (err) {
        error.textContent = err instanceof Error ? err.message : "Could not save data.";
        submit.disabled = cancel.disabled = false;
      }
    };
    document.body.append(popup);
    popup.showModal();
  }

  return {
    count: () => currentTables().length,
    html: renderTablesSubtabHtml,
    bind: bindTablesEvents,
    show: () => state.dataLoading || tableLoading ? render() : showTable('[data-data-sub="tables"]'),
    refresh,
  };
}
