import { customEmbedUrl, videoPlayer } from "../shared/video-player.js";
import { ApiError, requestJson } from "./api.js";
import { confirmDialog } from "./layers.js";

const endpoint = "/api/preview/embeds";

export async function embedPermissions() {
  const {urls} = await requestJson<{urls:string[]}>(endpoint, {cache:"no-store"});
  if (!Array.isArray(urls) || !urls.every(url => typeof url === "string")) throw Error("Invalid embed list");
  return urls;
}

export const embedSettings = `<section id="preview-embeds" class="card card-pad site-form" aria-labelledby="embeds-title">
  <h2 id="embeds-title" class="card-title">Preview embeds</h2>
  <p class="card-desc">SRF, YouTube and Vimeo are built in. Approve up to 32 extra video addresses for this project. Anyone with preview access can see them. Each player asks before sharing your IP address with its provider.</p>
  <form class="toolbar-row">
    <label class="field ui-grow"><span class="field-label">Exact HTTPS embed URL</span>
      <input id="embed-url" class="input mono" type="url" autocomplete="off" spellcheck="false" required maxlength="512" aria-describedby="embed-rules">
    </label>
    <button class="btn btn-primary" disabled>Approve URL</button>
  </form>
  <p class="card-desc" id="embed-rules">Use a public player URL without tokens, credentials, wildcards or redirects. This list only affects Studio preview.</p>
  <output role="status"></output>
  <div class="site-form"></div>
  <button class="btn" type="button" data-reload hidden>Reload list</button>
</section>`;

export function mountEmbeds(main: HTMLElement) {
  const card = main.querySelector<HTMLElement>("#preview-embeds");
  if (!card) return;
  const form = card.querySelector("form")!;
  const input = form.querySelector("input")!;
  const status = card.querySelector("output")!;
  const list = card.querySelector("div")!;
  const reload = card.querySelector<HTMLButtonElement>("[data-reload]")!;
  let previous: string[] = [];
  let busy = false;
  function show(urls: string[]) {
    previous = urls;
    list.replaceChildren();
    for (const url of urls) {
      const row = document.createElement("div");
      row.className = "toolbar-row";
      const address = document.createElement("code");
      address.className = "ui-grow";
      address.textContent = url;
      const remove = document.createElement("button");
      remove.className = "btn";
      remove.textContent = "Remove";
      remove.onclick = () => void update(url, true);
      row.append(address,remove);
      list.append(row);
    }
  }
  const update = async (url?: string, remove = false) => {
    if (busy) return;
    busy = true;
    try {
      if (url && !await confirmDialog(remove
        ? "Remove this preview approval? The next load will be blocked."
        : "Allow Studio members to load this video from " + new URL(url).hostname + " after confirmation?")) return;
      card.querySelectorAll("button").forEach(button => button.disabled = true);
      status.textContent = url ? "Saving…" : "Checking approvals…";
      if (!url) {
        show(await embedPermissions());
        status.textContent = previous.length ? "" : "No extra addresses approved.";
      } else {
        const urls = remove ? previous.filter(item => item !== url) : [...previous,url];
        const saved = await requestJson<{urls:string[]}>(endpoint, {method:"PUT", body:JSON.stringify({urls,previous})});
        show(saved.urls);
        if (!remove && input.value === url) input.value = "";
        status.textContent = remove ? "Approval removed." : "Approved. Open the player in the draft to try again.";
      }
      reload.hidden = true;
    } catch (error) {
      reload.hidden = false;
      status.textContent = error instanceof ApiError && error.status === 409
        ? "Another admin changed approvals. Reload the list before editing."
        : "Could not update approvals. Check the public address and reload the list.";
    } finally {
      busy = false;
      card.querySelectorAll("button").forEach(button => button.disabled = button !== reload && !reload.hidden);
    }
  };
  form.onsubmit = event => {
    event.preventDefault();
    const url = customEmbedUrl(input.value.trim());
    if (!reload.hidden || busy) return;
    if (videoPlayer(input.value.trim())) status.textContent = "This player is built in.";
    else if (!url || new URL(url).hostname === location.hostname) status.textContent = "Enter an exact public HTTPS player address without secrets or wildcards.";
    else if (previous.includes(url)) status.textContent = "This address is already approved.";
    else if (previous.length >= 32) status.textContent = "Remove an address before adding another.";
    else {
      input.value = url;
      void update(url);
    }
  };
  reload.onclick = () => void update();
  void update();
}
