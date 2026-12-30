// A dialog may be opened from a list item without an ID. Keep the actual
// opener for as long as the dialog is open, and use an ID only after rerender.
const openers = new WeakMap<HTMLDialogElement, HTMLElement>();

export function renderLayer(id: string, build: () => void, cancel: () => void) {
  const layer = document.getElementById(id);
  if (!(layer instanceof HTMLDialogElement)) return;
  const focused = document.activeElement;
  const wasInside = layer.contains(focused);
  const scroll = layer.querySelector(".drawer-body,.modal-body")?.scrollTop;
  const expanded = new Set(Array.from(layer.querySelectorAll("details[open]"), d => d.textContent));
  build();
  const panel = layer.querySelector<HTMLElement>(".modal-dialog,.drawer-panel");
  if (!panel) {
    if (layer.open) {
      const opener = openers.get(layer);
      const restore = layer.dataset.restore || opener?.id || "";
      layer.close();
      if (!focused?.isConnected || wasInside) {
        (opener?.isConnected ? opener : document.getElementById(restore))?.focus({preventScroll:true});
      }
    }
    openers.delete(layer);
    delete layer.dataset.restore;
    return;
  }
  layer.setAttribute("aria-label", panel.getAttribute("aria-label") || "Studio");
  layer.oncancel = e => { e.preventDefault(); cancel(); };
  if (!layer.open) {
    if (focused instanceof HTMLElement && focused !== document.body) openers.set(layer, focused);
    layer.showModal();
  } else {
    for (const d of panel.querySelectorAll("details")) if (expanded.has(d.textContent)) d.open = true;
    if (scroll) panel.querySelector(".drawer-body,.modal-body")?.scrollTo(0,scroll);
    if (wasInside && !focused?.isConnected) {
      const same = focused?.id ? document.getElementById(focused.id) : null;
      const next = same && layer.contains(same) ? same : layer.querySelector<HTMLElement>("button:enabled, input:enabled");
      next?.focus({preventScroll:true});
    }
  }
}

export function confirmDialog(message: string, expected?:string): Promise<boolean> {
  const dialog = document.createElement("dialog");
  dialog.className = "studio-confirm";
  dialog.setAttribute("aria-label","Confirm action");
  dialog.setAttribute("aria-describedby","studio-confirm-message");
  dialog.innerHTML = `<form method="dialog">
    <p id="studio-confirm-message"></p>
    <div class="toolbar-row">
      <button value="cancel" class="btn" autofocus>Cancel</button>
      <button value="confirm" class="btn btn-primary">Confirm</button>
    </div>
  </form>`;
  dialog.querySelector("p")!.textContent = message;
  if (expected !== undefined) {
    const input = document.createElement("input");
    input.className="input";
    input.autocomplete="off";
    input.setAttribute("aria-label","Confirm table name");
    const submit=dialog.querySelector<HTMLButtonElement>('[value="confirm"]')!;
    submit.disabled=true;
    input.oninput=()=>{ submit.disabled=input.value!==expected; };
    dialog.querySelector("p")!.after(input);
  }
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === "confirm");
    };
    dialog.showModal();
  });
}

// Automatic activation. The caller may synchronously replace the whole tablist.
export function bindTabs(list: HTMLElement, panel: HTMLElement) {
  const tabs = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]')).filter(t => !t.hidden && t.style.display !== "none");
  panel.setAttribute("role", "tabpanel");
  panel.tabIndex = 0;
  tabs.forEach((tab, i) => {
    tab.id ||= panel.id + "-tab-" + i;
    tab.setAttribute("aria-controls", panel.id);
    const selected = tab.getAttribute("aria-selected") === "true";
    tab.tabIndex = selected ? 0 : -1;
    if (selected) panel.setAttribute("aria-labelledby",tab.id);
    tab.onkeydown = event => {
      const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 :
        event.key === "ArrowLeft" ? (i + tabs.length - 1) % tabs.length :
        event.key === "ArrowRight" ? (i + 1) % tabs.length : -1;
      if (next < 0) return;
      event.preventDefault();
      tabs[next].click();
      document.getElementById(tabs[next].id)?.focus();
    };
  });
}
