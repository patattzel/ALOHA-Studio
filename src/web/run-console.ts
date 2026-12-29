export type RunLine = { at: number; text: string };

// Keep the same details element across polling updates, including the user's
// scroll position when they inspect an earlier event.
export function showRunConsole(el: HTMLElement, lines?: RunLine[]) {
  el.hidden = !lines?.length;
  if (!lines?.length) {
    el.replaceChildren();
    return;
  }
  let screen = el.querySelector("pre");
  if (!screen) {
    el.innerHTML =
      '<details class="run-console"><summary>Live terminal (UTC)</summary><small>Read-only activity from this run. Commands and private output are hidden.</small><pre tabindex="0" aria-label="Agent activity"></pre></details>';
    screen = el.querySelector("pre")!;
    el.querySelector("details")!.ontoggle = () => {
      screen!.scrollTop = screen!.scrollHeight;
    };
  }
  const next = lines
    .map((l) => new Date(l.at).toISOString().slice(11, 19) + "  " + l.text)
    .join("\n");
  if (screen.textContent === next) return;
  const follow =
    screen.scrollTop + screen.clientHeight >= screen.scrollHeight - 12;
  screen.textContent = next;
  if (follow) screen.scrollTop = screen.scrollHeight;
}
