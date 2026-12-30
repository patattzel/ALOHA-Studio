import { randomUUID } from "node:crypto";
import {
  closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync,
  readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

// Directory names come from the draft, including .agents and .aloha-context.
// Pin each directory during traversal on Cloudron to prevent rename races.
export function withRepoEntry<T>(root: string, absolute: string, create: boolean, fn: (entry: string) => T, allowLinkedReplacement = false): T {
  const parts = relative(resolve(root), absolute).split("/");
  if (parts.some(s => !s || s === "." || s === ".." || s.toLowerCase() === ".git")) throw Error("Invalid file path.");
  const name = parts.pop()!;
  const handles: number[] = [];
  try {
    let dir = root;
    for (const part of ["", ...parts]) {
      if (part) {
        dir = join(dir, part);
        if (create && !lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o2770 });
      }
      const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      handles.push(fd);
      if (process.platform === "linux") dir = "/proc/self/fd/" + fd;
    }
    const path = join(dir, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !(stat.isDirectory() || (stat.isFile() && (stat.nlink === 1 || allowLinkedReplacement)))) throw Error("Unsafe workspace entry.");
    return fn(path);
  } finally {
    for (const fd of handles.reverse()) closeSync(fd);
  }
}

export function readRepoEntry(root: string, absolute: string, maxBytes = Infinity) {
  return withRepoEntry(root, absolute, false, path => {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1) throw Error("Unsafe workspace file.");
      if (stat.size > maxBytes) throw Error("Workspace file exceeds the permitted size.");
      return readFileSync(fd);
    } finally { closeSync(fd); }
  });
}

// Never truncate an existing inode. Managed CLI files may be owned by another user.
export function writeRepoEntry(root: string, absolute: string, contents: string | Buffer) {
  withRepoEntry(root, absolute, true, path => {
    const temp = join(dirname(path), ".studio-edit-" + randomUUID());
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      try {
        writeFileSync(fd, contents);
        fchmodSync(fd, 0o660);
      } finally { closeSync(fd); }
      renameSync(temp, path);
    } catch (err) {
      rmSync(temp, { force: true });
      throw err;
    }
  });
}
