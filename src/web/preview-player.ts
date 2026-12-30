import { approvedPlayer, customEmbedUrl } from "../shared/video-player.js";
import { embedPermissions } from "./preview-embeds.js";

// The draft may send arbitrary messages. Never send its candidate URL to a
// server for validation. Only Studio can ask for consent and load a player.
export async function previewPlayer(data: Record<string, unknown>, settings?: (url:string)=>void) {
  if (document.querySelector("dialog[open]") || navigator.userActivation?.isActive === false) return;
  const dialog = document.createElement("dialog");
  dialog.className = "studio-confirm";
  dialog.setAttribute("aria-label", "Preview video");
  dialog.innerHTML = `<p role="status">Checking preview permissions…</p>
    <details class="card-desc">
      <summary>Video won’t play?</summary>
      <p>A provider may block embedded playback. “The operation is insecure” means the browser restricted access, often to cookies or storage. Try the provider’s own page or the published site.</p>
    </details>
    <div class="toolbar-row">
      <button class="btn" autofocus>Close</button>
      <button class="btn btn-primary" hidden>Load video</button>
    </div>`;
  const [close, action] = dialog.querySelectorAll("button");
  const status = dialog.querySelector("p")!;
  const help = dialog.querySelector("details")!;
  close.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  const source = data.source;
  const custom = customEmbedUrl(source);
  const check = async () => {
    const urls = await embedPermissions();
    return approvedPlayer(source, urls, data.watch);
  };
  function blocked() {
    action.hidden = true;
    if (!custom || new URL(custom).hostname === location.hostname) {
      status.textContent = "No usable player address. Ask the editor to put a public HTTPS embed URL on the video’s load button.";
      return;
    }
    status.textContent = new URL(custom).hostname + " is blocked in this preview. " +
      (settings ? "Review the exact URL in " : "Ask an admin to review the exact URL in ") + "Settings → Site → Preview embeds.";
    if (settings) {
      action.hidden = false;
      action.textContent = "Review in Settings";
      action.onclick = () => { dialog.close(); settings(custom); };
    }
  }
  function unavailable() {
    action.hidden = true;
    status.textContent = "Could not verify preview permissions. Close this dialog and try again.";
  }
  if (!source) return blocked();
  let video;
  try { video = await check(); } catch { return unavailable(); }
  if (!dialog.open) return;
  if (!video || new URL(video.src).hostname === location.hostname) return blocked();
  const {name,src,watch} = video;
  dialog.setAttribute("aria-label", name + " video");
  status.textContent = "Load this video? Your browser will share your IP address with " + new URL(src).hostname + ".";
  close.textContent = "Cancel";
  action.hidden = false;
  action.onclick = async event => {
    if (!event.isTrusted || !dialog.open || action.disabled) return;
    action.disabled = true;
    // An administrator may have revoked this address while the dialog was open.
    try {
      if ((await check())?.src !== src) return blocked();
    } catch { return unavailable(); }
    finally { action.disabled = false; }
    if (!dialog.open) return;
    const frame = document.createElement("iframe");
    frame.title = name + " video player";
    frame.referrerPolicy = "no-referrer";
    frame.sandbox.add("allow-scripts", "allow-same-origin");
    frame.allow = "fullscreen; picture-in-picture; encrypted-media";
    frame.style.cssText = "display:block;width:100%;aspect-ratio:16/9;border:0";
    frame.onerror = () => { help.open = true; };
    frame.src = src;
    dialog.style.width = "min(56rem, calc(100vw - 24px))";
    status.replaceWith(frame);
    action.remove();
    close.textContent = "Close";
    if (watch) {
      const link = document.createElement("a");
      link.href = watch;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.className = "btn";
      link.textContent = "Watch on " + name;
      close.before(link);
    }
    close.focus();
  };
}
