import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { enableTerminalTouch } from "./terminal-touch.js";

// Imported only for an explicit session. All resources, including the scheduled
// fit and touch handlers, live for exactly as long as their terminal.
export function createTerminal(
  container: HTMLElement,
  workbench: boolean,
  input: (data: string) => void,
  resize: (cols: number, rows: number) => void
) {
  const term = new Terminal({
    cursorBlink: true,
    fontSize: workbench ? 12.5 : 13,
    lineHeight: workbench ? 1.35 : 1,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
    scrollback: workbench ? 6000 : 3000,
    theme: {
      background: workbench ? "#151412" : "#141311",
      foreground: "#f3efe6",
      cursor: "#2dd4bf",
      selectionBackground: "rgba(45, 212, 191, 0.3)",
      black: "#1c1917",
      red: "#f87171",
      green: "#34d399",
      yellow: "#fbbf24",
      blue: "#60a5fa",
      magenta: "#c084fc",
      cyan: "#2dd4bf",
      white: "#f5f2ec"
    }
  });
  const addon = new FitAddon();
  term.loadAddon(addon);
  container.replaceChildren();
  term.open(container);
  enableTerminalTouch(term, container);
  term.onData(input);
  let lastCols = 0, lastRows = 0, pending = 0;
  function fit() {
    pending = 0;
    if (!container.isConnected || !container.clientWidth || !container.clientHeight) return;
    addon.fit();
    if (lastCols !== term.cols || lastRows !== term.rows) {
      lastCols = term.cols;
      lastRows = term.rows;
      resize(term.cols, term.rows);
    }
  }
  function schedule() {
    if (!pending) pending = requestAnimationFrame(fit);
  }
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
  observer?.observe(container);
  schedule();
  term.loadAddon({
    activate() {},
    dispose() {
      observer?.disconnect();
      if (pending) cancelAnimationFrame(pending);
    }
  });
  return term;
}
