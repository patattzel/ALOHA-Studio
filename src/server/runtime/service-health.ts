import http from "node:http";
import { createConnection } from "node:net";
import { existsSync, lstatSync, unlinkSync } from "node:fs";

export function probeUnixHealth(socketPath: string, path = "/__aloha_internal_health"): Promise<boolean> {
  if (!existsSync(socketPath)) return Promise.resolve(false);
  return new Promise((resolvePromise) => {
    const req = http.request(
      { socketPath, path, agent: false, method: "GET", signal: AbortSignal.timeout(3000) },
      (res) => {
        res.once("error", () => resolvePromise(false));
        res.once("end", () => resolvePromise(res.complete &&
          (res.statusCode === 200 || (path === "/" && res.statusCode === 302))));
        res.resume();
      }
    );
    req.on("error", () => resolvePromise(false));
    req.end();
  });
}

// A previous container can leave its socket inode behind on /run.
// Fail closed on permission errors, timeouts, new owners and non-sockets.
export async function clearStaleSocket(path: string): Promise<void> {
  const before = lstatSync(path, { throwIfNoEntry: false });
  if (!before) return;
  if (!before.isSocket()) throw Error("Expected a preview socket");
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection(path);
    socket.once("connect", () => {
      socket.destroy();
      reject(Error("Preview socket already in use"));
    });
    socket.setTimeout(1000, () => socket.destroy(Error("Preview socket probe timed out")));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "ECONNREFUSED") return reject(error);
      resolve();
    });
  });
  const current = lstatSync(path, { throwIfNoEntry: false });
  if (!current) return;
  if (!current.isSocket() || current.dev !== before.dev || current.ino !== before.ino) {
    throw Error("Preview socket changed during probe");
  }
  unlinkSync(path);
}

// Do not let a slow preview restart consume the live health check's entire
// time budget. The shared repair continues for the next probe or page load.
export async function probeServicePair(live: Promise<boolean>, preview: Promise<boolean>, budgetMs = 2000) {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<boolean>(resolve => {
    timer = setTimeout(() => resolve(false), budgetMs);
  });
  try {
    const [liveOk, previewOk] = await Promise.all([live, Promise.race([preview, deadline])]);
    return { live: liveOk, preview: previewOk };
  } finally {
    clearTimeout(timer);
  }
}
