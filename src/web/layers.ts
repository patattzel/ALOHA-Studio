// Keep the top-layer dialog mounted while its contents change. The browser
// owns focus trapping and makes background controls inert.
export function renderLayer(id: string, build: () => void, cancel: () => void) {
  const layer = document.getElementById(id);
  if (!(layer instanceof HTMLDialogElement)) return;
  const focused = document.activeElement;
  const wasInside = layer.contains(focused);
  const restore = layer.dataset.restore || "";
  const toasts = document.getElementById("toast-root");
  if (toasts && layer.contains(toasts)) layer.parentElement?.append(toasts);
  build();
  const panel = layer.querySelector<HTMLElement>(".modal-dialog,.drawer-panel");
  if (!panel) {
    if (layer.open) {
      layer.close();
      if (restore && (!focused?.isConnected || wasInside)) document.getElementById(restore)?.focus();
    }
    delete layer.dataset.restore;
    return;
  }
  layer.setAttribute("aria-label", panel.getAttribute("aria-label") || "Studio");
  layer.oncancel = e => {
    e.preventDefault();
    cancel();
  };
  if (!layer.open) {
    if (!layer.dataset.restore && focused?.id) layer.dataset.restore = focused.id;
    layer.showModal();
  } else if (wasInside && !focused?.isConnected) {
    const same = focused?.id ? document.getElementById(focused.id) : null;
    const next = same && layer.contains(same) ? same : layer.querySelector<HTMLElement>("button:enabled, input:enabled");
    next?.focus({preventScroll:true});
  }
  if (toasts) layer.append(toasts);
}
