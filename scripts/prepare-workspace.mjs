// Run as the agent only. CLI-created directories often have 2750 mode,
// preventing Studio from replacing their children on a later restore.
import { closeSync, constants, fchmodSync, fstatSync, openSync, readdirSync } from "node:fs";
import { join } from "node:path";

const uid = process.getuid(), gid = process.getgid();
if (!uid || !gid) throw Error("Workspace preparation requires an unprivileged account");
function visit(path, depth = 0) {
  if (depth > 64) throw Error("Directory nesting limit exceeded");
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (st.gid !== gid) return;
    if (st.uid === uid && (st.mode & 0o2770) !== 0o2770) fchmodSync(fd, 0o2770);
    const parent = process.platform === "linux" ? "/proc/self/fd/" + fd : path;
    for (const item of readdirSync(parent, { withFileTypes: true })) {
      if (!item.isDirectory() || item.name === ".git" || (!depth && ["data","uploads"].includes(item.name))) continue;
      try { visit(join(parent, item.name), depth + 1); }
      catch (e) {
        if (!["EACCES", "ENOENT", "ENOTDIR", "ELOOP"].includes(e.code)) throw e;
      }
    }
  } finally {
    closeSync(fd);
  }
}
visit(process.argv[2]);
