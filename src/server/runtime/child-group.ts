import type { ChildProcess } from "node:child_process";

// Spawn detached on Unix to give each task its own process group. Keep
// stdio attached and wait for close before releasing the workspace lock.
export const detached = process.platform !== "win32";
export function killGroup(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    if (detached) process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH")
      console.warn("Could not terminate a runtime process group");
  }
}
