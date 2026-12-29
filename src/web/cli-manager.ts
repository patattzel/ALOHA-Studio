import type { CliAction, CliId, ManagedCli } from "../shared/types.js";
import { studioApi } from "./api.js";

export function mountCliManager(panel: HTMLDetailsElement, update: (items: ManagedCli[]) => void) {
  const list = panel.querySelector<HTMLElement>("[data-tools]")!;
  const status = panel.querySelector("output")!;
  let working = false;

  async function run(action: CliAction | "list", id?: CliId, value?: boolean | string) {
    if (working) return;
    working = true;
    list.inert = true;
    status.textContent = action === "list" ? "Reading installed versions…" :
      action === "check" ? "Checking for updates…" :
      ["update","install","rollback","select"].includes(action) ? "Preparing and testing the CLI…" : "Saving…";
    try {
      const { tools } = await studioApi.manageCli(action, id, value);
      update(tools);
      if (!panel.isConnected) return;
      const open = new Set([...list.querySelectorAll<HTMLDetailsElement>("details[open]")].map(d => d.dataset.id));
      list.replaceChildren(...tools.map(tool => row(tool, open.has(tool.id))));
      const selected = tools.find(t => t.id === id);
      status.textContent = action === "list" ? "" : action === "check" ? "Version checked." :
        selected?.version ? selected.name + ", Active version " + selected.version : "Saved.";
    } catch (err) {
      status.textContent = err instanceof Error ? err.message : "Unable to manage CLI.";
      const input = list.querySelector<HTMLInputElement>(`[data-id="${id}"] input[type=checkbox]`);
      if (action === "auto" && input) input.checked = !value;
    } finally {
      list.inert = false;
      working = false;
    }
  }

  function row(tool: ManagedCli, open: boolean) {
    const item = document.createElement("details");
    item.dataset.id = tool.id;
    item.open = open;
    item.innerHTML = `<summary><strong></strong> <span></span></summary>
      <p class="card-desc"></p><div class="cli-actions"></div>`;
    item.querySelector("strong")!.textContent = tool.name;
    const current = tool.version || (tool.installed ? "Unknown version" : "Not installed");
    item.querySelector("summary span")!.textContent = [current, tool.pinned ? "Pinned" : tool.automatic ? "Auto" : "",
      tool.latest && tool.latest !== tool.version ? "Latest " + tool.latest : ""].filter(Boolean).join(", ");
    item.querySelector("p")!.textContent = [
      tool.checked ? "Checked " + new Date(tool.checked).toLocaleString() : "No recent check.",
      tool.notice
    ].filter(Boolean).join(" ");
    const buttons = item.querySelector<HTMLElement>(".cli-actions")!;
    const button = (label: string, action: CliAction) => {
      const el = document.createElement("button");
      el.className = "btn btn-sm";
      el.type = "button";
      el.textContent = label;
      el.onclick = () => void run(action, tool.id);
      buttons.append(el);
    };
    button("Check", "check");
    if (!tool.installed) button("Install", "install");
    else {
      if (!tool.pinned) button("Update", "update");
      button(tool.pinned ? "Unpin" : "Pin version", tool.pinned ? "unpin" : "pin");
      if (tool.previous && !tool.pinned) button("Roll back to " + tool.previous, "rollback");
      const auto = document.createElement("label");
      auto.className = "check-row";
      auto.innerHTML = '<input type="checkbox"> Auto-update when idle';
      const toggle = auto.querySelector("input")!;
      toggle.checked = tool.automatic;
      toggle.disabled = !!tool.pinned;
      toggle.onchange = () => void run("auto", tool.id, toggle.checked);
      item.append(auto);
      const choices = tool.available.filter(v => v !== tool.version);
      if (!tool.pinned && (tool.id !== "antigravity" || choices.length)) {
        const version = document.createElement("div");
        version.className = "cli-actions";
        const entry = document.createElement(tool.id === "antigravity" ? "select" : "input");
        entry.className = "input mono";
        entry.setAttribute("aria-label", tool.name + " version");
        if (entry instanceof HTMLSelectElement) {
          for (const v of choices) entry.add(new Option(v, v));
        } else {
          entry.placeholder = "Exact version (x.y.z)";
          const saved = document.createElement("datalist");
          saved.id = "cli-versions-" + tool.id;
          for (const v of choices) saved.append(new Option(v, v));
          entry.setAttribute("list", saved.id);
          version.append(saved);
        }
        const use = document.createElement("button");
        use.className = "btn btn-sm";
        use.type = "button";
        use.textContent = "Use & pin";
        use.onclick = () => void run("select", tool.id, entry.value.trim());
        version.append(entry, use);
        item.append(version);
      }
    }
    if (tool.history.length) {
      const history = document.createElement("details");
      history.innerHTML = "<summary>Update history</summary>";
      for (const h of tool.history) {
        const entry = document.createElement("p");
        entry.className = "card-desc";
        entry.textContent = new Date(h.at).toLocaleString() + ", " + h.message;
        history.append(entry);
      }
      item.append(history);
    }
    return item;
  }
  panel.addEventListener("toggle", () => { if (panel.open) void run("list"); });
}
