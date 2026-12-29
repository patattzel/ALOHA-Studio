import { requestJson } from "./api.js";

export const previewTransfer = `<details class="card card-pad">
<summary>Import tables into preview</summary>
<p class="card-desc">Use a version 1 table export with synthetic rows. Preview data is accessible to the draft. Keep real visitor data out. No rows go to the agent or live database.</p>
<label>Table export (.json) <input type="file" id="transfer-file" accept=".json,application/json"></label>
<p role="status" style="white-space:pre-wrap;overflow-wrap:anywhere" id="transfer-result"></p>
<button type="button" class="btn" id="transfer-check">Check tables</button>
<button type="button" class="btn btn-primary" id="transfer-apply" hidden>Import into preview</button>
</details>`;

type Report = {
  name: string;
  columns: number;
  added: number;
  unchanged: number;
  created: boolean;
};
export function bindTransfer(el: HTMLElement, onImport: (name: string, summary: string) => void) {
  const file = el.querySelector<HTMLInputElement>("#transfer-file");
  if (!file) return;
  const status = el.querySelector<HTMLElement>("#transfer-result")!;
  const check = el.querySelector<HTMLButtonElement>("#transfer-check")!;
  const save = el.querySelector<HTMLButtonElement>("#transfer-apply")!;
  let reviewed: unknown;
  file.onchange = () => {
    reviewed = undefined;
    save.hidden = true;
    status.textContent = "";
  };
  async function send(apply: boolean) {
    file!.disabled = check.disabled = save.disabled = true;
    save.hidden = true;
    try {
      const input = file!.files?.[0];
      if (!input || input.size > 4 * 1024 * 1024)
        throw Error("Choose a JSON export up to 4 MiB.");
      if (!apply) reviewed = JSON.parse(await input.text());
      if (!reviewed) throw Error("Review the table file first.");
      const r = await requestJson<{ report: Report[] }>(
        "/api/migration/tables",
        {
          method: "POST",
          body: JSON.stringify({ apply, data: reviewed }),
        },
      );
      status.textContent =
        (apply ? "Preview verified" : "Dry run. No changes saved.") +
        "\n" +
        r.report
          .map(
            (t) =>
              t.name +
              " (" +
              t.columns +
              " columns) " +
              (t.created ? "new table, " : "") +
              t.added +
              (apply ? " added, " : " to add, ") +
              t.unchanged +
              " identical",
          )
          .join("\n");
      save.hidden = apply || !r.report.some((t) => t.created || t.added);
      if (apply) {
        const first = r.report.find((table) => table.created || table.added);
        onImport(first?.name ?? "", status.textContent);
      }
    } catch (e) {
      reviewed = undefined;
      status.textContent =
        e instanceof SyntaxError
          ? "Invalid JSON file."
          : e instanceof Error
            ? e.message
            : "Unable to import.";
    } finally {
      file!.disabled = check.disabled = save.disabled = false;
    }
  }
  check.onclick = () => void send(false);
  save.onclick = () => void send(true);
}
