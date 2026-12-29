import {sendPreviewControl,validPreviewMessage} from "./preview-channel.js";
// The preview can be cross-origin. Only display plain text and fetch Studio's
// public artwork. Never let a page supply HTML or send a third-party request.
export function showPageDetails(frame: HTMLIFrameElement, origin: string, isPublic: boolean) {
  const dialog = document.createElement("dialog");
  dialog.className = "guest-dialog page-details";
  dialog.setAttribute("aria-labelledby", "page-details-heading");
  dialog.innerHTML = `<header><h2 id="page-details-heading">Search and sharing</h2><button type="button" class="btn btn-sm">Close</button></header>
    <section><p role="status">Reading the preview…</p></section>`;
  document.body.append(dialog);
  const section = dialog.querySelector("section")!;
  dialog.querySelector("button")!.onclick = () => dialog.close();
  const timeout = window.setTimeout(() => {
    section.textContent = "The preview did not respond. Reload it and try again.";
  }, 4000);
  const receive = (event: MessageEvent) => {
    if (
      !validPreviewMessage(frame, event) ||
      event.data?.type !== "aloha:page-details"
    )
      return;
    window.clearTimeout(timeout);
    window.removeEventListener("message", receive);
    const info = event.data;
    const display = (key: string) => (typeof info[key] === "string" ? info[key].trim().slice(0, 512) : "");
    const add = (tag: string, value: string) => {
      const element = document.createElement(tag);
      element.textContent = value;
      section.append(element);
      return element;
    };
    section.replaceChildren();
    const robots = display("robots");
    add(
      "p",
      !isPublic
        ? "This site is private."
        : /\b(noindex|none)\b/i.test(robots)
          ? "This page asks search engines not to index it."
          : "The draft is private. These details describe the public page after publishing.",
    );
    add("h3", "Search result");
    add("small", display("canonical") || "No canonical URL");
    add("strong", display("title") || "Missing page title");
    add("p", display("description") || "Missing description");
    add("h3", "Social preview");
    const image = display("image");
    if (
      image.startsWith(origin + "/__aloha/share-") &&
      /^\/__aloha\/share-[0-9a-f]{20}\.png$/.test(image.slice(origin.length))
    ) {
      const artwork = document.createElement("img");
      artwork.alt = "Generated site artwork";
      artwork.referrerPolicy = "no-referrer";
      artwork.onerror = () =>
        artwork.replaceWith(document.createTextNode("Image unavailable in this preview."));
      artwork.src = image;
      section.append(artwork);
    }
    add("strong", display("socialTitle") || "Missing sharing title");
    add("p", display("socialDescription") || "Missing sharing description");
    add("small", image || "No sharing image");
    add("p", "Ask in chat to change the title, description or image for this page.");
  };
  window.addEventListener("message", receive);
  dialog.onclose = () => {
    window.clearTimeout(timeout);
    window.removeEventListener("message", receive);
    dialog.remove();
  };
  dialog.showModal();
  sendPreviewControl(frame, { type: "aloha:read-details" });
}
