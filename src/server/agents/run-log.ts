import { closeSync, constants, fstatSync, ftruncateSync, openSync, readSync, writeSync } from "node:fs";
import { join } from "node:path";

const maxBytes = 500 * 1024;

// The repository directory is writable by the connected agent. Keep the same
// file descriptor through inspection, rotation and append. Never follow links,
// block on a FIFO or read the whole file if an external tool grew the log.
export function appendCoordinationEvent(repo: string, line: string) {
  const flags = constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  try {
    const fd = openSync(join(repo, ".aloha-agents.log"), flags, 0o640);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1) return;
      const entry = Buffer.from(`[${new Date().toISOString()}] ${line.slice(0, 4096).replace(/[\r\n]+/g, " ")}\n`);
      if (st.size + entry.length > maxBytes) {
        const tail = Buffer.alloc(Math.floor(maxBytes * 0.7));
        const read = readSync(fd, tail, 0, tail.length, Math.max(0, st.size - tail.length));
        const first = tail.subarray(0, read).indexOf(10) + 1;
        ftruncateSync(fd, 0);
        if (first && first < read) writeSync(fd, tail.subarray(first, read));
      }
      writeSync(fd, entry);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Coordination logs are optional and must not block an edit.
  }
}
