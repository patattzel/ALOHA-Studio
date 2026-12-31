import { requestJson, type PublishMigration } from "./api.js";
import { escapeHtml } from "./html.js";

interface PublishPlan {
  engine: "sqlite" | "postgres";
  revision: string;
  changes: string[];
  risks: string[];
  tables: Array<{
    name: string;
    rows: number;
    keys: string[];
    labels?: Record<string, string>;
    starterRows?: number;
    reason?: string;
  }>;
}

function hasStarterRows(table: PublishPlan["tables"][number]) {
  return table.keys.length > 0 && (table.starterRows ?? 0) > 0;
}

function messages(items: string[]) {
  return `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
}

export async function reviewPublish(sha?: string): Promise<PublishMigration | null> {
  const plan = await requestJson<PublishPlan>("/api/publish/plan", {
    method: "POST",
    body: JSON.stringify({ sha }),
  });
  if (
    !plan.revision ||
    !["sqlite", "postgres"].includes(plan.engine) ||
    !Array.isArray(plan.risks) ||
    !Array.isArray(plan.changes) ||
    !Array.isArray(plan.tables)
  ) {
    throw Error("Could not verify the live database. Refresh Studio and try again.");
  }
  const { revision, risks, changes, tables } = plan;
  if (!sha && !risks.length && !changes.length && !tables.length) return { revision, selections: [] };

  const blocked = risks.length > 0;
  const selectable = !blocked && tables.some((t) => t.keys.length);
  const dialog = document.createElement("dialog");
  dialog.className = "guest-dialog publish-review";
  dialog.setAttribute("aria-labelledby", "publish-title");
  dialog.innerHTML = `
    <header>
      <h2 id="publish-title">${blocked ? "Publishing blocked" : sha ? "Publish and hold this version?" : "Review database changes"}</h2>
      <p class="card-desc">Live ${plan.engine === "postgres" ? "PostgreSQL" : "SQLite"}${sha ? " · Version " + escapeHtml(sha.slice(0, 7)) : ""}</p>
    </header>
    <section>
      ${sha && !blocked ? "<p>This version will replace the live site. New edits stay in Preview until you release the hold.</p>" : ""}
      ${blocked ? `<div class="guest-warning"><strong>Resolve these risks before publishing.</strong>${messages(risks)}</div>` : ""}
      ${changes.length ? `<strong>Schema changes</strong>${messages(changes)}` : ""}
      ${
        selectable
          ? `<strong>Copy preview rows to Live</strong>
        <p>Select the rows to keep. Leave test data unchecked. Inspect the rows in Data &amp; Mail before copying them.</p>
        ${tables.some(hasStarterRows) ? "<p>Selected Preview rows replace starter rows with the same key. Other starter rows stay. Copying never overwrites existing Live tables.</p>" : ""}`
          : ""
      }
      ${
        blocked
          ? ""
          : tables
              .map(
                (table, index) => `
        <details data-copy-table="${index}">
          <summary>${escapeHtml(table.name)} · ${escapeHtml(table.rows)} ${table.rows === 1 ? "row" : "rows"}${hasStarterRows(table) ? ` in Preview · ${escapeHtml(table.starterRows)} starter ${table.starterRows === 1 ? "row" : "rows"}` : ""}</summary>
          ${table.reason ? `<p class="card-desc">${escapeHtml(table.reason)}</p>` : ""}
          ${
            table.keys.length
              ? `
            <label><input type="checkbox" data-copy-all /> Select all rows in ${escapeHtml(table.name)}</label>
            <div class="copy-keys">${table.keys
              .map(
                (key, i) =>
                  `<label><input type="checkbox" data-copy-key="${i}" /> ${table.labels && Object.hasOwn(table.labels,key) ? escapeHtml(table.labels[key])+" · " : ""}<code>${escapeHtml(key)}</code></label>`,
              )
              .join("")}
            </div>`
              : ""
          }
        </details>`,
              )
              .join("")
      }
    </section>
    <footer>
      ${selectable ? '<span role="status" data-copy-count>0 rows selected</span>' : ""}
      <button type="button" class="btn" data-cancel autofocus>${blocked ? "Close" : "Cancel"}</button>
      ${blocked ? "" : `<button type="button" class="btn btn-primary" data-confirm>${sha ? "Publish &amp; hold" : "Publish"}</button>`}
    </footer>`;

  const selected = tables.map(() => new Set<string>());
  dialog.querySelectorAll<HTMLElement>("[data-copy-table]").forEach((section, index) => {
    const all = section.querySelector<HTMLInputElement>("[data-copy-all]");
    if (!all) return;
    const keys = tables[index].keys;
    const boxes = section.querySelectorAll<HTMLInputElement>("[data-copy-key]");
    section.onchange = (event) => {
      const group = selected[index];
      group.clear();
      boxes.forEach((box, i) => {
        if (event.target === all) box.checked = all.checked;
        if (box.checked) group.add(keys[i]);
      });
      all.checked = group.size === keys.length;
      all.indeterminate = group.size > 0 && group.size < keys.length;
      const count = selected.reduce((n, keys) => n + keys.size, 0);
      dialog.querySelector("[data-copy-count]")!.textContent =
        count + (count === 1 ? " row selected" : " rows selected");
    };
  });

  return new Promise((resolve) => {
    dialog.querySelector<HTMLButtonElement>("[data-cancel]")!.onclick = () => dialog.close();
    const confirm = dialog.querySelector<HTMLButtonElement>("[data-confirm]");
    if (confirm) confirm.onclick = () => dialog.close("publish");
    dialog.onclose = () => {
      dialog.remove();
      if (blocked || dialog.returnValue !== "publish") return resolve(null);
      const selections = selected.flatMap((keys, index) =>
        keys.size ? [{ table: tables[index].name, keys: [...keys] }] : [],
      );
      resolve({ revision, selections });
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}
