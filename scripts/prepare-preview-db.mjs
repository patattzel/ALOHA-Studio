// Run before the worker starts, once per owner without root privileges.
// SQLite derives new WAL and SHM permissions from the main database.
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const main = process.argv[3] === "live" ? "app.db" : "test.db";
const parent = lstatSync(dir);
if (!parent.isDirectory() || parent.gid !== process.getgid()) throw Error("Unexpected preview directory");
for (const suffix of ["", "-wal", "-shm", "-journal"]) {
  const path = join(dir, main + suffix);
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st && (suffix || parent.uid !== process.getuid())) continue;
  if (st && (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid() || st.gid !== parent.gid)) continue;
  const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK |
    (st ? constants.O_RDONLY : constants.O_CREAT | constants.O_EXCL | constants.O_RDWR);
  const fd = openSync(path, flags, 0o660);
  try {
    const current = fstatSync(fd);
    if (!current.isFile() || current.nlink !== 1 || current.uid !== process.getuid() ||
        current.gid !== parent.gid || (st && (current.dev !== st.dev || current.ino !== st.ino))) {
      throw Error("Preview database changed during setup");
    }
    fchmodSync(fd, 0o660);
  } finally {
    closeSync(fd);
  }
}
