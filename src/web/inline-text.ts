import { requestJson } from "./api.js";

// Keep the actual editor and save button in Studio's trusted origin. A page
// may nominate a piece of copy but cannot submit a write or name a file.
export function openTextEditor(frame: HTMLIFrameElement, selection: unknown, sha: string, saved: () => void) {
  if (document.querySelector(".text-edit") || !selection || typeof selection !== "object") return;
  const { before, tag, x, y, width, font } = selection as Record<string, unknown>;
  if (
    typeof before !== "string" ||
    !before.trim() ||
    before.length > 2000 ||
    typeof tag !== "string" ||
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof font !== "number" ||
    ![x, y, width, font].every(Number.isFinite)
  )
    return;
  const editor = document.createElement("dialog");
  editor.className = "text-edit";
  editor.setAttribute("aria-label", "Edit text");
  editor.innerHTML = `<form><textarea aria-label="Page text" maxlength="2000" rows="2" required></textarea>
    <div class="edit-error" role="alert"></div>
    <footer><small>Draft only</small><button type="button" class="btn">Cancel</button><button type="submit" class="btn btn-primary">Save text</button></footer></form>`;
  const form = editor.querySelector("form")!;
  const text = editor.querySelector("textarea")!;
  const [cancel, submit] = editor.querySelectorAll("button");
  const feedback = editor.querySelector<HTMLElement>(".edit-error")!;
  const rect = frame.getBoundingClientRect();
  const scale = rect.width / (frame.offsetWidth || rect.width || 1);
  text.value = before;
  text.style.fontSize = Math.max(16, Math.min(32, font * scale)) + "px";
  editor.style.width = Math.min(680, Math.max(320, width * scale + 30)) + "px";
  document.body.append(editor);
  const position = () => {
    text.style.height = "auto";
    text.style.height = Math.min(Math.max(72, text.scrollHeight + 4), innerHeight * 0.45) + "px";
    editor.style.left =
      Math.max(8, Math.min(rect.left + x * scale - 14, innerWidth - editor.offsetWidth - 8)) + "px";
    editor.style.top =
      Math.max(8, Math.min(rect.top + y * scale - 12, innerHeight - editor.offsetHeight - 8)) + "px";
    submit.disabled = !text.value.trim() || text.value.trim() === before || text.readOnly;
  };
  editor.onclose = () => {
    window.removeEventListener("resize", position);
    editor.remove();
  };
  editor.oncancel = (e) => {
    if (text.readOnly) e.preventDefault();
  };
  cancel.onclick = () => editor.close();
  text.oninput = position;
  text.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !submit.disabled) {
      e.preventDefault();
      form.requestSubmit();
    }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (submit.disabled || text.readOnly) return;
    submit.disabled = cancel.disabled = text.readOnly = true;
    submit.textContent = "Checking…";
    feedback.textContent = "";
    try {
      await requestJson("/api/preview/text", {
        method: "PUT",
        body: JSON.stringify({ tag, before, after: text.value, sha }),
      });
      editor.close();
      saved();
    } catch (error) {
      feedback.textContent = error instanceof Error ? error.message : "Unable to save the text.";
      cancel.disabled = text.readOnly = false;
      submit.textContent = "Save text";
      position();
    }
  };
  editor.showModal();
  window.addEventListener("resize", position);
  position();
  text.focus({ preventScroll: true });
  text.select();
}
