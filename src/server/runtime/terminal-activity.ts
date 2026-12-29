import { promisify } from "node:util";
import { execFile } from "node:child_process";

// Every terminal uses pty-bridge.py. Do not block updates for a persistent
// prompt. Jobs, nested shells, direct CLI sessions and unknown states are busy.
export async function terminalJobsRunning(bridges: Iterable<{ pid?: number }>) {
  const sessions = [...bridges];
  if (!sessions.length) return false;
  try {
    // Some container kernels omit /proc/PID/task/PID/children.
    const rows = (await promisify(execFile)("/usr/bin/ps", ["-e", "-o", "pid=,ppid=,comm="],
      { encoding: "utf8", timeout: 2000 })).stdout.trim().split("\n").map(line => line.trim().split(/\s+/));
    return sessions.some(bridge => {
      const children = rows.filter(([, parent]) => Number(parent) === bridge.pid);
      return children.length !== 1 || children[0][2] !== "bash" ||
        rows.some(([, parent]) => parent === children[0][0]);
    });
  } catch {
    return true;
  }
}
