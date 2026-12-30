import { assertSqlitePath, sqliteCli } from "../db/safe-sqlite.js";
import { readRepoEntry, withRepoEntry, writeRepoEntry } from "../security/repo-files.js";
import type { Rehearsal } from "./publish-data.js";
import { pgEnv } from "./postgres-sandbox.js";
import { explainCheckpoint, type ChangeNote } from "../agents/history.js";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import {
  chmodSync,
  chownSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { renderThemeCss } from "../../shared/theme-presets.js";
import type {
  CheckpointSummary,
  LuaGateResult,
  PublishMode,
  RestoreMode,
  ThemeTokens
} from "../../shared/types.js";
import { generateNginxConf } from "../runtime/openresty-manager.js";
import { validateAppDirectory } from "../security/lua-gate.js";

const execFileAsync = promisify(execFile);
const VALID_SNAPSHOT_NAME = /^snap_[0-9]+_[a-f0-9]+\.(?:sqlite|pg)\.zst$/;
const VALID_UPLOADS_SNAPSHOT_NAME = /^snap_[0-9]+_[a-f0-9]+\.uploads\.tar\.zst$/;
const MAX_UPLOADS_SNAPSHOT_BYTES = 100 * 1024 * 1024; // 100 MiB

export class WorkspaceChanged extends Error {
  constructor() { super("Workspace changed during testing. Run checks again."); }
}

export class LuaGateBlockedError extends Error {
  constructor(
    message: string,
    readonly gate: LuaGateResult
  ) {
    const details = gate.blocks.slice(0, 6).map(({ file, line, message }) =>
      `${file}${line ? ":" + line : ""}: ${message}`
    );
    if (gate.blocks.length > details.length) details.push(`… and ${gate.blocks.length - details.length} more`);
    super(`${message} (${details.join("\n")})`);
    this.name = "LuaGateBlockedError";
  }
}

export interface TimeMachineOptions {
  appRepoDir: string;
  publishedDir: string;
  appDbPath: string;
  uploadsDir?: string;
  postgresUrl?: string;
  snapshotsDir: string;
  gitDir?: string;
  templatesDir: string;
  vendorDir: string;
  luaSdkDir: string;
  maxSnapshots?: number;
  notes?: {
    read(key: string): ChangeNote | null;
    readMany?(keys: string[]): Map<string, ChangeNote>;
    write(key: string, note: ChangeNote): void;
  };
  prepareWorkspace?: () => Promise<void>;
  checkRelease?: (dir: string, tree: string, draft?: boolean, migration?: unknown) => Promise<Rehearsal | void>;
  onCheckChange?: () => void;
  onRejected?: (tree: string, reason: string, repairable: boolean) => void;
  onCheckedSave?: (dir: string, sha: string, subject: string) => void;
  heldCommit?: () => string | null;
  activateRelease?: (tree: string, sha: string, hold?: boolean, check?: Rehearsal | void, migration?: unknown) => Promise<void>;
}

export class TimeMachine {
  private checking = false;
  get isChecking() { return this.checking; }
  private readonly maxSnapshots: number;
  private readonly gitDir: string;

  constructor(readonly options: TimeMachineOptions) {
    this.maxSnapshots = options.maxSnapshots ?? 50;
    this.gitDir = resolve(options.gitDir ?? join(dirname(options.snapshotsDir), "app-repo.git"));
  }

  private async git(args: string[], index?: string): Promise<string> {
    mkdirSync(this.gitDir, { recursive: true, mode: 0o700 });
    const strayGit = join(this.options.appRepoDir, ".git");
    if (existsSync(strayGit)) {
      rmSync(strayGit, { recursive: true, force: true });
    }
    const { stdout } = await execFileAsync(
      "git",
      [
        "--git-dir",
        this.gitDir,
        "--work-tree",
        this.options.appRepoDir,
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        ...args
      ],
      {
        cwd: this.options.appRepoDir,
        timeout: 30_000,
        // A long history can include thousands of changed paths.
        ...(args[0] === "log" ? {maxBuffer: 16 * 1024 * 1024} : {}),
        env: {
          PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
          ...(index ? { GIT_INDEX_FILE: index } : {}),
          GIT_TERMINAL_PROMPT: "0",
          GIT_CONFIG_NOSYSTEM: "1",
          HOME: this.gitDir
        }
      }
    );
    return stdout.trim();
  }

  private ensureRepoGitConfig(): void {
    mkdirSync(this.gitDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.options.appRepoDir, { recursive: true, mode: 0o2770 });
    const strayGit = join(this.options.appRepoDir, ".git");
    if (existsSync(strayGit)) {
      rmSync(strayGit, { recursive: true, force: true });
    }
  }

  isInitialized(): boolean {
    // Missing app.lua may just be an interrupted editor write.
    return existsSync(join(this.gitDir, "HEAD"));
  }

  async initializeFromStarter(opts: {
    starterId: string;
    siteName: string;
    theme?: ThemeTokens;
    safeMode: boolean;
    publishMode: PublishMode;
  }): Promise<CheckpointSummary> {
    if (this.options.heldCommit?.()) throw Error("Release the live hold before changing starters.");
    if (typeof opts.starterId !== "string" || !/^[a-z0-9_-]{1,64}$/i.test(opts.starterId)) {
      throw Error("Invalid starter ID");
    }
    const starters = realpathSync(resolve(this.options.templatesDir, "starters"));
    const chosenStarter = resolve(starters, opts.starterId);
    if (!existsSync(chosenStarter) || realpathSync(chosenStarter) !== chosenStarter ||
        dirname(chosenStarter) !== starters || !lstatSync(chosenStarter).isDirectory()) {
      throw Error("Unknown starter ID");
    }

    mkdirSync(this.options.appRepoDir, { recursive: true, mode: 0o2770 });
    mkdirSync(dirname(this.options.appDbPath), { recursive: true, mode: 0o2770 });
    mkdirSync(this.options.snapshotsDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.gitDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.options.publishedDir, { recursive: true, mode: 0o2750 });

    await this.options.prepareWorkspace?.();
    // Clean workspace files while preserving data/, uploads/, and Studio-owned gitDir history
    for (const entry of readdirSync(this.options.appRepoDir)) {
      if (entry === "data" || entry === "uploads") continue;
      rmSync(join(this.options.appRepoDir, entry), { recursive: true, force: true });
    }

    cpSync(chosenStarter, this.options.appRepoDir, { recursive: true });

    const sharedCssDir = resolve(this.options.templatesDir, "shared", "static", "css");
    const targetCssDir = join(this.options.appRepoDir, "static", "css");
    mkdirSync(targetCssDir, { recursive: true, mode: 0o2770 });
    if (existsSync(sharedCssDir)) {
      cpSync(sharedCssDir, targetCssDir, { recursive: true });
    }

    if (opts.theme) {
      writeFileSync(join(targetCssDir, "theme.css"), renderThemeCss(opts.theme), {
        encoding: "utf8",
        mode: 0o660
      });
    }

    const targetVendorDir = join(this.options.appRepoDir, "static", "vendor");
    mkdirSync(targetVendorDir, { recursive: true, mode: 0o2770 });
    if (existsSync(this.options.vendorDir)) {
      cpSync(this.options.vendorDir, targetVendorDir, { recursive: true });
    }

    const gitignoreContent = [
      "data/",
      "uploads/",
      "logs/",
      "*.sqlite",
      "*.sqlite-*",
      "*.db",
      "*.db-*",
      ".aloha-agents.log",
      "client_body_temp/",
      "proxy_temp/",
      ".env",
      ""
    ].join("\n");
    writeFileSync(join(this.options.appRepoDir, ".gitignore"), gitignoreContent, {
      encoding: "utf8",
      mode: 0o660
    });

    this.setGroupWritableRecursive(this.options.appRepoDir);

    if (!existsSync(join(this.gitDir, "HEAD"))) {
      await this.git(["init", "-b", "main"]);
      await this.git(["config", "user.name", "ALOHA Studio"]);
      await this.git(["config", "user.email", "studio@aloha.local"]);
    }

    if (!existsSync(this.options.appDbPath)) {
      await execFileAsync("sqlite3", sqliteCli(this.options.appDbPath, "PRAGMA journal_mode=WAL;", true));
      try {
        chmodSync(this.options.appDbPath, 0o660);
      } catch {
        // ignore
      }
    }

    const cp = await this.createCheckpoint({
      subject: `feat: Initialize ${opts.siteName} from ${opts.starterId} template`,
      agent: "studio",
      model: "starter-template",
      trigger: "starter-init",
      costUsd: 0,
      safeMode: opts.safeMode,
      forcePublish: true,
      publishMode: opts.publishMode
    });

    return cp;
  }

  private setGroupWritableRecursive(dir: string, gid = statSync(dir).gid): void {
    for (const entry of readdirSync(dir)) {
      if ([".git", "data", "uploads"].includes(entry)) continue;
      const full = join(dir, entry);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      // cpSync may clear setgid on nested directories before copying their children.
      // Only adjust Studio-owned files. Terminal processes may own existing files.
      if (st.uid === process.getuid?.()) {
        if (st.gid !== gid) chownSync(full, -1, gid);
        chmodSync(full, st.isDirectory() ? 0o2770 : 0o660);
      }
      if (st.isDirectory()) this.setGroupWritableRecursive(full, gid);
    }
  }

  private measureDirBytes(dir: string, cap: number): { files: number; bytes: number; exceeded: boolean } {
    let files = 0;
    let bytes = 0;
    const walk = (cur: string): boolean => {
      for (const entry of readdirSync(cur)) {
        const full = join(cur, entry);
        const st = lstatSync(full);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          if (!walk(full)) return false;
        } else if (st.isFile()) {
          files += 1;
          bytes += st.size;
          if (bytes > cap) return false;
        }
      }
      return true;
    };
    const ok = existsSync(dir) ? walk(dir) : true;
    return { files, bytes, exceeded: !ok };
  }

  private async takeUploadsSnapshot(stamp: string, uid: string): Promise<string | null> {
    const uploadsDir = this.options.uploadsDir;
    if (!uploadsDir || !existsSync(uploadsDir)) return null;
    const stats = this.measureDirBytes(uploadsDir, MAX_UPLOADS_SNAPSHOT_BYTES);
    if (stats.files === 0 || stats.exceeded) return null;

    const tarTmp = join(this.options.snapshotsDir, `snap_${stamp}_${uid}.uploads.tar`);
    const zstName = `snap_${stamp}_${uid}.uploads.tar.zst`;
    const zstPath = join(this.options.snapshotsDir, zstName);
    try {
      await execFileAsync("tar", ["-cf", tarTmp, "-C", uploadsDir, "."], { timeout: 30_000 });
      await execFileAsync("zstd", ["-q", "-f", "-o", zstPath, tarTmp], { timeout: 30_000 });
      chmodSync(zstPath, 0o600);
      return zstName;
    } catch {
      rmSync(zstPath, { force: true });
      return null;
    } finally {
      rmSync(tarTmp, { force: true });
    }
  }

  async takeDbSnapshot(): Promise<{ filename: string; bytes: number; uploadsFilename?: string | null } | null> {
    const pgUrl = this.options.postgresUrl?.trim();
    if (!pgUrl && !existsSync(this.options.appDbPath)) {
      return null;
    }
    mkdirSync(this.options.snapshotsDir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
    const uid = crypto.randomBytes(4).toString("hex");

    if (pgUrl) {
      const rawTmp = join(this.options.snapshotsDir, `snap_${stamp}_${uid}.pg.dump`);
      const zstName = `snap_${stamp}_${uid}.pg.zst`;
      const zstPath = join(this.options.snapshotsDir, zstName);
      try {
        await execFileAsync("pg_dump", ["--format=custom", "--no-owner", "--no-acl", "-f", rawTmp], {
          env: pgEnv(pgUrl), timeout: 60_000
        });
        await execFileAsync("zstd", ["-q", "-f", "-o", zstPath, rawTmp], { timeout: 30_000 });
        chmodSync(zstPath, 0o600);
        const size = statSync(zstPath).size;
        const uploadsFilename = await this.takeUploadsSnapshot(stamp, uid);
        this.pruneSnapshots();
        return { filename: zstName, bytes: size, uploadsFilename };
      } finally {
        rmSync(rawTmp, { force: true });
      }
    }

    const rawTmp = join(this.options.snapshotsDir, `snap_${stamp}_${uid}.sqlite`);
    const zstName = `snap_${stamp}_${uid}.sqlite.zst`;
    const zstPath = join(this.options.snapshotsDir, zstName);

    try {
      const escapedTmp = rawTmp.replace(/'/g, "''");
      await execFileAsync("sqlite3", sqliteCli(this.options.appDbPath, `VACUUM INTO '${escapedTmp}';`), {
        timeout: 30_000
      });
      await execFileAsync("zstd", ["-q", "-f", "-o", zstPath, rawTmp], { timeout: 30_000 });
      chmodSync(zstPath, 0o600);
      const size = statSync(zstPath).size;
      const uploadsFilename = await this.takeUploadsSnapshot(stamp, uid);
      this.pruneSnapshots();
      return { filename: zstName, bytes: size, uploadsFilename };
    } finally {
      rmSync(rawTmp, { force: true });
    }
  }

  private pruneSnapshots(): void {
    try {
      const files = readdirSync(this.options.snapshotsDir)
        .filter((f) => VALID_SNAPSHOT_NAME.test(f))
        .sort()
        .reverse();
      const keepPrefixes = new Set(files.slice(0, this.maxSnapshots).map((f) => f.replace(/\.(?:sqlite|pg)\.zst$/, "")));
      for (const stale of files.slice(this.maxSnapshots)) {
        rmSync(join(this.options.snapshotsDir, stale), { force: true });
      }
      for (const up of readdirSync(this.options.snapshotsDir).filter((f) => VALID_UPLOADS_SNAPSHOT_NAME.test(f))) {
        const prefix = up.replace(/\.uploads\.tar\.zst$/, "");
        if (!keepPrefixes.has(prefix)) {
          rmSync(join(this.options.snapshotsDir, up), { force: true });
        }
      }
    } catch {
      // ignore pruning failures
    }
  }

  async syncLiveToPreview(previewDbPath: string, mode: "schema_only" | "full"): Promise<{ tablesCopied: number; mode: "schema_only" | "full" }> {
    if (!existsSync(this.options.appDbPath)) {
      throw new Error("Live SQLite database does not exist yet.");
    }
    const tmpCopy = `${previewDbPath}.sync.${crypto.randomUUID()}`;
    try {
      mkdirSync(dirname(previewDbPath), { recursive: true, mode: 0o2770 });
      assertSqlitePath(previewDbPath, true);
      const escaped = tmpCopy.replace(/'/g, "''");
      await execFileAsync("sqlite3", sqliteCli(this.options.appDbPath, `VACUUM INTO '${escaped}';`), { timeout: 30_000 });
      const tableList = await execFileAsync(
        "sqlite3",
        sqliteCli(tmpCopy, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';"),
        { timeout: 10_000 }
      );
      const tables = tableList.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (mode === "schema_only" && tables.length > 0) {
        const stmts = [
          "PRAGMA foreign_keys = OFF;",
          ...tables.filter((t) => t !== "_aloha_migrations").map((t) => `DELETE FROM "${t.replace(/"/g, '""')}";`),
          "PRAGMA foreign_keys = ON;"
        ].join("\n");
        await execFileAsync("sqlite3", sqliteCli(tmpCopy, stmts), { timeout: 15_000 });
      }
      assertSqlitePath(previewDbPath, true);
      assertSqlitePath(tmpCopy);
      chmodSync(tmpCopy, 0o660);
      rmSync(`${previewDbPath}-wal`, { force: true });
      rmSync(`${previewDbPath}-shm`, { force: true });
      renameSync(tmpCopy, previewDbPath);
      return { tablesCopied: tables.length, mode };
    } finally {
      rmSync(tmpCopy, { force: true });
    }
  }

  async createCheckpoint(opts: {
    subject: string;
    agent: string;
    model: string;
    trigger: string;
    costUsd: number;
    safeMode: boolean;
    publishMode: PublishMode;
    forcePublish?: boolean;
    afterChecks?: () => Promise<void>;
    note?: ChangeNote;
  }): Promise<CheckpointSummary> {
    this.ensureRepoGitConfig();
    const gate = await validateAppDirectory(this.options.appRepoDir, { safeMode: opts.safeMode });
    if (!gate.passed) {
      const error = new LuaGateBlockedError("Security & syntax gate blocked save", gate);
      this.options.onRejected?.("draft", error.message, true);
      this.options.onCheckChange?.();
      throw error;
    }

    const tree = await this.stageTree();
    return this.withTree(tree, opts.safeMode, async (dir) => {
      const check = await this.checkDraft(tree, dir);
      await opts.afterChecks?.();
      const snap = await this.takeDbSnapshot();
      const message = [
        opts.subject.replace(/\r?\n/g, " ").slice(0, 120),
        "",
        `Agent: ${opts.agent}`,
        `Model: ${opts.model}`,
        `Trigger: ${opts.trigger}`,
        ...(snap ? [`Snapshot-DB: ${snap.filename}`] : []),
        ...(snap?.uploadsFilename ? [`Snapshot-Uploads: ${snap.uploadsFilename}`] : []),
        `Cost-USD: ${opts.costUsd.toFixed(4)}`
      ].join("\n");

      await this.git(["commit", "--allow-empty", "-m", message]);
      const sha = await this.git(["rev-parse", "HEAD"]);

      const publish = !this.options.heldCommit?.() && (opts.publishMode === "turbo" || Boolean(opts.forcePublish));
      if (publish) {
        if (tree !== await this.git(["rev-parse", sha + "^{tree}"])) throw Error("Untested commit");
        await this.activate(dir, sha, undefined, check);
      }

      if (opts.note) this.options.notes?.write(sha, opts.note);
      const [saved] = await this.listCheckpoints(1, publish ? sha : null);
      this.options.onCheckedSave?.(dir, sha, saved?.subject ?? opts.subject);
      if (saved?.sha === sha) return saved;
      const createdAt = new Date().toISOString();
      return {
        sha,
        shortSha: sha.slice(0, 7),
        subject: opts.subject,
        trigger: opts.trigger,
        agent: opts.agent,
        model: opts.model,
        snapshotDb: snap?.filename ?? null,
        snapshotBytes: snap?.bytes ?? null,
        snapshotUploads: snap?.uploadsFilename ?? null,
        costUsd: opts.costUsd,
        createdAt,
        isPublished: publish,
        isLastGood: false
      };
    });
  }

  // Independent index: an agent annotating its edits must not change the
  // release index, even while a checkpoint is being tested.
  async describeChange(note: ChangeNote, sha?: string) {
    if (!this.options.notes) throw Error("History notes unavailable");
    if (sha) {
      if (!/^[a-f0-9]{40}$/.test(sha)) throw Error("Use a full history SHA");
      const cp = (await this.listCheckpoints(50)).find(c => c.sha === sha);
      if (!cp || cp.trigger !== "terminal" || cp.reason) throw Error("Select an unannotated terminal version");
      this.options.notes.write(sha, note);
      return sha;
    }
    const index = join(this.gitDir, "note-" + crypto.randomUUID());
    try {
      const head = await this.git(["rev-parse", "HEAD"]);
      await this.git(["read-tree", head], index);
      await this.git(["add", "-A"], index);
      const tree = await this.git(["write-tree"], index);
      if (head !== await this.git(["rev-parse", "HEAD"])) throw Error("Version changed. Read history and use its SHA.");
      if (tree === await this.git(["rev-parse", head+"^{tree}"])) throw Error("No draft changes. Supply the saved version SHA.");
      this.options.notes.write(head + "." + tree, note);
      return "pending";
    } finally {
      rmSync(index, {force:true});
      rmSync(index + ".lock", {force:true});
    }
  }

  private async stageTree() {
    await this.git(["add", "-A"]);
    return this.git(["write-tree"]);
  }

  async readTestBlob(hash: string) {
    if (!/^[0-9a-f]{40}$/.test(hash)) throw Error("Invalid test object");
    return this.git(["cat-file", "blob", hash]);
  }

  async migrationTree() {
    return this.stageTree();
  }

  async migrationEdits(before:string, after:string) {
    if (![before,after].every(tree => /^[0-9a-f]{40}$/.test(tree))) throw Error("Invalid draft tree");
    const changes = await this.git(["diff","--no-ext-diff","--name-only",before,after,"--"]);
    return changes.split("\n").filter(file=>/^[\w./-]{1,140}$/.test(file)).slice(0,20);
  }

  async testDefinitions() {
    const tree = await this.stageTree();
    return this.git(["ls-tree", "-r", tree, "--", "ui-checks.json", "tests"]);
  }

  async assertDraftUnchanged(tree: string) {
    if (tree !== await this.stageTree()) throw new WorkspaceChanged();
  }

  private async checkDraft(tree: string, dir: string) {
    try {
      return await this.options.checkRelease?.(dir, tree, true);
    } finally {
      // A terminal may write while a VM is running. Never repair or roll back a different draft.
      await this.assertDraftUnchanged(tree);
    }
  }

  async testWorkspace(safeMode: boolean) {
    const tree = await this.stageTree();
    await this.withTree(tree, safeMode, dir => this.checkDraft(tree, dir));
    return tree;
  }

  async inspectCommit<T>(sha: string | undefined, safeMode: boolean, work: (dir:string, tree:string, commit:string)=>Promise<T>) {
    if (sha && !/^[a-f0-9]{7,40}$/i.test(sha)) throw new Error("Invalid commit SHA");
    const targetSha = await this.git(["rev-parse", "--verify", (sha || "HEAD") + "^{commit}"]);
    await this.git(["merge-base", "--is-ancestor", targetSha, "HEAD"]);
    const tree = await this.git(["rev-parse", targetSha + "^{tree}"]);
    return this.withTree(tree, safeMode, dir => work(dir,tree,targetSha));
  }

  async publishCommit(sha: string | undefined, safeMode: boolean, hold?: boolean, migration?: unknown, progress?: (phase: string) => void): Promise<string> {
    return this.inspectCommit(sha, safeMode, async (dir,tree,targetSha) => {
      const held = this.options.heldCommit?.();
      if (held && held !== targetSha && !(hold && sha)) throw Error("Live version held. Choose a version in History.");
      progress?.("Testing pages and rehearsing database changes");
      const check = await this.options.checkRelease?.(dir, tree, false, migration);
      progress?.("Activating the tested version");
      await this.activate(dir, targetSha, hold, check, migration);
      return targetSha;
    });
  }

  private async activate(dir: string, sha: string, hold?: boolean, check?:Rehearsal | void, migration?:unknown) {
    if (this.options.activateRelease) return this.options.activateRelease(dir, sha, hold, check, migration);
    rmSync(this.options.publishedDir, { recursive: true, force: true });
    cpSync(dir, this.options.publishedDir, { recursive: true });
    this.setReadOnlyGroupAccess(this.options.publishedDir);
  }

  private async withTree<T>(targetSha: string, safeMode: boolean, work: (dir: string) => Promise<T>): Promise<T> {
    if (this.checking) throw Error("Another release check is running");
    const tmpDir = join(this.options.snapshotsDir, `.publish-check-${crypto.randomUUID()}`);
    mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    this.checking = true;
    this.options.onCheckChange?.();
    try {
      // GNU tar may close its input at the end marker before Node finishes
      // writing the padding. Let Git stream to a private file instead. Both
      // commands must succeed and the archive never enters the checked tree.
      const archive = tmpDir + ".tar";
      try {
        writeFileSync(archive, "", { mode: 0o600, flag: "wx" });
        await execFileAsync("git", ["--git-dir", this.gitDir, "-c", "core.hooksPath=/dev/null",
          "archive", "--format=tar", "--output=" + archive, targetSha],
          { cwd: this.options.appRepoDir, timeout: 60_000 });
        await execFileAsync("tar", ["-xf", archive, "-C", tmpDir], {timeout: 60_000});
      } finally {
        rmSync(archive, {force:true});
      }

      const gate = await validateAppDirectory(tmpDir, { safeMode });
      if (!gate.passed) {
        throw new LuaGateBlockedError(`Cannot publish commit ${targetSha.slice(0, 7)}`, gate);
      }

      return await work(tmpDir);
    } catch (err) {
      if (err instanceof LuaGateBlockedError || err instanceof WorkspaceChanged) this.options.onRejected?.(targetSha, err.message, err instanceof LuaGateBlockedError);
      throw err;
    } finally {
      this.checking = false;
      this.options.onCheckChange?.();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  setReadOnlyGroupAccess(dir: string, gid = statSync(dir).gid): void {
    chmodSync(dir, 0o2750);
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) throw new Error("Unexpected symlink in release");
      if (st.gid !== gid) chownSync(full, -1, gid);
      if (st.isDirectory()) this.setReadOnlyGroupAccess(full, gid);
      else chmodSync(full, 0o640);
    }
  }

  async listCheckpoints(
    limit = 50,
    publishedCommitSha: string | null = null,
    lastGoodCommitSha: string | null = null,
    from?: string
  ): Promise<CheckpointSummary[]> {
    if (from && !/^[0-9a-f]{40}$/.test(from)) throw Error("Invalid revision");
    if (!existsSync(join(this.gitDir, "HEAD"))) return [];
    let rawLog = "";
    try {
      rawLog = await this.git([
        "log",
        `-n`,
        String(limit),
        "--name-status", "--no-renames", "--root",
        `--format=%x1e%H%x1f%h%x1f%s%x1f%aI%x1f%P%x1f%T%x1f%b%x1f`,
        ...(from ? [from] : [])
      ]);
    } catch {
      return [];
    }

    const records = rawLog.split("\x1e").filter((r) => r.trim().length > 0);
    const parsed = records.map(rec => rec.trim().split("\x1f"));
    const notes = this.options.notes?.readMany?.(parsed.flatMap(([sha,,,,parent,tree]) => [sha, parent + "." + tree]));
    const readNote = (key: string) => notes ? notes.get(key) : this.options.notes?.read(key);
    return parsed.map(([sha, shortSha, subject, createdAt, parent, tree, body = "", files = ""]) => {
      const getTrailer = (name: string): string | null => {
        const m = body.match(new RegExp(`^${name}:\\s*(.+)$`, "m"));
        return m ? m[1].trim() : null;
      };
      const snapName = getTrailer("Snapshot-DB");
      const uploadsSnapName = getTrailer("Snapshot-Uploads");
      let snapshotBytes: number | null = null;
      if (snapName && VALID_SNAPSHOT_NAME.test(snapName)) {
        const snapPath = join(this.options.snapshotsDir, snapName);
        const stat = lstatSync(snapPath, { throwIfNoEntry: false });
        if (stat?.isFile() && stat.nlink === 1) snapshotBytes = stat.size;
      }
      const costRaw = getTrailer("Cost-USD");
      const trigger = getTrailer("Trigger") ?? "prompt";
      const note = readNote(sha) ??
        (["terminal", "user-prompt", "auto-review", "self-heal"].includes(trigger)
          ? readNote(parent + "." + tree) : null);
      return explainCheckpoint({
        sha,
        shortSha,
        subject,
        trigger,
        agent: getTrailer("Agent") ?? "studio",
        model: getTrailer("Model") ?? "default",
        snapshotDb: snapName,
        snapshotBytes,
        snapshotUploads: uploadsSnapName,
        costUsd: costRaw ? Number.parseFloat(costRaw) || 0 : 0,
        createdAt,
        isPublished: publishedCommitSha === sha,
        isLastGood: lastGoodCommitSha === sha
      }, files.trim().split("\n").filter(line => /^[A-Z]\t/.test(line)), note);
    });
  }

  // Do not stage edits or disturb the index just to display the status of a report.
  async matchesReport(tree: string): Promise<boolean> {
    if (!/^[a-f0-9]{40}$/.test(tree)) return false;
    try {
      await this.git(["diff", "--quiet", "--no-ext-diff", tree, "--"]);
      return !(await this.git(["ls-files", "--others", "--exclude-standard"]));
    } catch {
      return false;
    }
  }

  async hasWorkspaceChanges(ignoreImports = false): Promise<boolean> {
    return Boolean(await this.git(["status", "--porcelain", "--untracked-files=normal",
      ...(ignoreImports ? ["--", ":(exclude)static/migrated"] : [])]));
  }

  async isCleanCheckpoint(sha: string): Promise<boolean> {
    return (await this.git(["rev-parse", "HEAD"])) === sha && !(await this.hasWorkspaceChanges());
  }

  async getCheckpointDiff(sha: string): Promise<string> {
    if (!/^[a-f0-9]{7,40}$/i.test(sha)) {
      throw new Error("Invalid commit SHA");
    }
    const parentCheck = await this.git(["rev-list", "--max-count=2", sha]);
    const hasParent = parentCheck.split(/\r?\n/).length > 1;
    if (!hasParent) {
      return await this.git(["show", "--stat", sha]);
    }
    return await this.git(["diff", `${sha}~1`, sha, "--", ".", ":!data", ":!uploads"]);
  }

  async restoreCheckpoint(opts: {
    sha: string;
    mode: RestoreMode;
    safeMode: boolean;
    publishMode: PublishMode;
    forcePublish?: boolean;
    beforeDatabaseSwap?: () => Promise<void>;
  }): Promise<CheckpointSummary> {
    if (!/^[a-f0-9]{7,40}$/i.test(opts.sha)) {
      throw new Error("Invalid commit SHA");
    }
    if (opts.mode === "code_and_data" && opts.publishMode !== "turbo") {
      throw Error("Full restore requires Turbo mode so the restored code and live database are released together.");
    }
    if (this.options.heldCommit?.() && opts.mode === "code_and_data") {
      throw Error("Release the live hold before restoring production data.");
    }
    const resolvedSha = await this.git(["rev-parse", "--verify", opts.sha + "^{commit}"]);
    await this.git(["merge-base", "--is-ancestor", resolvedSha, "HEAD"]);
    const [target] = await this.listCheckpoints(1, null, null, resolvedSha);
    if (!target) {
      throw new Error(`Checkpoint ${opts.sha} not found`);
    }

    const restoreUploadsIfPresent = async () => {
      if (!this.options.uploadsDir || !target.snapshotUploads || !VALID_UPLOADS_SNAPSHOT_NAME.test(target.snapshotUploads)) {
        return;
      }
      const snapRoot = resolve(this.options.snapshotsDir);
      const upZstPath = resolve(snapRoot, target.snapshotUploads);
      const archive = lstatSync(upZstPath, { throwIfNoEntry: false });
      if (!upZstPath.startsWith(snapRoot + "/") || !archive?.isFile() || archive.nlink !== 1) throw Error("Missing or unsafe uploads archive.");
      const tmpTar = join(snapRoot, `.uploads-restore-${Date.now()}.tar`);
      const stageDir = join(snapRoot, `.uploads-stage-${Date.now()}`);
      try {
        await execFileAsync("zstd", ["-d", "-q", "-f", "-o", tmpTar, upZstPath], { timeout: 30_000 });
        mkdirSync(stageDir, { recursive: true, mode: 0o2770 });
        await execFileAsync("tar", ["-xf", tmpTar, "-C", stageDir], { timeout: 30_000 });
        // Replace existing contents in place while keeping directory ownership/mode intact
        mkdirSync(this.options.uploadsDir, { recursive: true, mode: 0o2770 });
        for (const entry of readdirSync(this.options.uploadsDir)) {
          rmSync(join(this.options.uploadsDir, entry), { recursive: true, force: true });
        }
        for (const entry of readdirSync(stageDir)) {
          cpSync(join(stageDir, entry), join(this.options.uploadsDir, entry), { recursive: true });
        }
        this.setGroupWritableRecursive(this.options.uploadsDir);
      } finally {
        rmSync(tmpTar, { force: true });
        rmSync(stageDir, { recursive: true, force: true });
      }
    };

    const restoreData = async () => {
      if (!target.snapshotDb || !VALID_SNAPSHOT_NAME.test(target.snapshotDb)) {
        throw new Error(`Checkpoint ${target.shortSha} does not have a valid database snapshot`);
      }
      const snapRoot = resolve(this.options.snapshotsDir);
      const zstPath = resolve(snapRoot, target.snapshotDb);
      const archive = lstatSync(zstPath, { throwIfNoEntry: false });
      if (!zstPath.startsWith(snapRoot + "/") || !archive?.isFile() || archive.nlink !== 1) {
        throw new Error(`Snapshot file missing or invalid: ${target.snapshotDb}`);
      }

      if (target.snapshotDb.endsWith(".pg.zst")) {
        const pgUrl = this.options.postgresUrl?.trim();
        if (!pgUrl) throw new Error("PostgreSQL URL not configured for restoring a Postgres snapshot");
        const tmpDump = join(snapRoot, `.pg-restore-${Date.now()}.dump`);
        try {
          await execFileAsync("zstd", ["-d", "-q", "-f", "-o", tmpDump, zstPath], { timeout: 30_000 });
          if (opts.beforeDatabaseSwap) await opts.beforeDatabaseSwap();
          await execFileAsync("pg_restore", ["--clean", "--if-exists", "--no-owner", "--no-acl", "--single-transaction", "-d", pgEnv(pgUrl).PGDATABASE, tmpDump], {
            env: pgEnv(pgUrl), timeout: 60_000
          });
          await restoreUploadsIfPresent();
        } finally {
          rmSync(tmpDump, { force: true });
        }
        return;
      }

      if (this.options.postgresUrl) throw Error("Cannot restore a SQLite snapshot over PostgreSQL.");
      assertSqlitePath(this.options.appDbPath);
      const tmpRestoreDb = `${this.options.appDbPath}.restore.${crypto.randomUUID()}`;
      try {
        await execFileAsync("zstd", ["-d", "-q", "-f", "-o", tmpRestoreDb, zstPath], { timeout: 30_000 });
        const integrity = await execFileAsync("sqlite3", sqliteCli(tmpRestoreDb, "PRAGMA integrity_check;"), {
          timeout: 15_000
        });
        if (integrity.stdout.trim().toLowerCase() !== "ok") {
          throw new Error("SQLite snapshot failed integrity check");
        }
        if (opts.beforeDatabaseSwap) {
          await opts.beforeDatabaseSwap();
        }
        // Checkpoint the old WAL before replacing the file. A failed rename must
        // leave a complete database behind, even when storage is exhausted.
        const checkpoint = await execFileAsync("sqlite3", sqliteCli(this.options.appDbPath, "PRAGMA wal_checkpoint(TRUNCATE);"), { timeout: 15000 });
        if (!checkpoint.stdout.trim().startsWith("0|")) throw Error("Live database is busy");
        assertSqlitePath(this.options.appDbPath);
        assertSqlitePath(tmpRestoreDb);
        chmodSync(tmpRestoreDb, 0o660);
        rmSync(`${this.options.appDbPath}-wal`, { force: true });
        rmSync(`${this.options.appDbPath}-shm`, { force: true });
        renameSync(tmpRestoreDb, this.options.appDbPath);
        await restoreUploadsIfPresent();
      } finally {
        rmSync(tmpRestoreDb, { force: true });
      }
    };

    await this.options.prepareWorkspace?.();
    // Include uncommitted files in the pre-restore tree. Never run clean -fd
    // before checks: it would permanently discard unsaved agent output.
    const head = await this.git(["rev-parse", "HEAD"]);
    const previous = await this.stageTree();
    const desired = await this.git(["rev-parse", resolvedSha + "^{tree}"]);
    const checkout = async (tree: string) => {
      await this.git(["restore", "--source", tree, "--staged", "--worktree", "--", "."]);
      this.setGroupWritableRecursive(this.options.appRepoDir);
      if (await this.stageTree() !== tree) throw Error("Could not replace all draft files");
    };
    try {
      await checkout(desired);
      const modeLabel = opts.mode === "code_and_data" ? "Full Code + DB" : "Design & Features Only";
      return await this.createCheckpoint({
        subject: `restore: ${modeLabel} -> ${target.shortSha} (${target.subject.slice(0, 48)})`,
        agent: "time-machine",
        model: "rollback",
        trigger: opts.mode === "code_and_data" ? "restore-full" : "restore-code",
        costUsd: 0,
        safeMode: opts.safeMode,
        publishMode: opts.publishMode,
        forcePublish: opts.forcePublish,
        afterChecks: opts.mode === "code_and_data" ? restoreData : undefined
      });
    } catch (error) {
      // A concurrent edit or a successful commit after which activation failed
      // owns the current tree. Do not revert those writes.
      if (!(error instanceof WorkspaceChanged) && (await this.git(["rev-parse", "HEAD"])) === head &&
          (await this.stageTree()) === desired) {
        await checkout(previous);
      }
      throw error;
    }
  }

  async discardUncommittedChanges(): Promise<void> {
    if (!existsSync(join(this.gitDir, "HEAD"))) return;
    await this.options.prepareWorkspace?.();
    await this.git(["reset", "--hard", "HEAD"]);
    await this.git(["clean", "-fd", "-e", "data/", "-e", "uploads/", "-e", ".aloha-agents.log"]);
  }

  async listEditableFiles(): Promise<Array<{ path: string; size: number; updatedAt: string }>> {
    if (!existsSync(this.options.appRepoDir)) return [];
    const results: Array<{ path: string; size: number; updatedAt: string }> = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        if (entry === ".git" || entry === "data" || entry === "uploads" || entry === "vendor") continue;
        const full = join(dir, entry);
        const st = lstatSync(full);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          walk(full);
        } else if (st.isFile()) {
          results.push({
            path: relative(this.options.appRepoDir, full).replace(/\\/g, "/"),
            size: st.size,
            updatedAt: st.mtime.toISOString()
          });
        }
      }
    };
    walk(this.options.appRepoDir);
    return results.sort((a, b) => a.path.localeCompare(b.path));
  }

  resolveSafeRepoPath(relPath: string, allowLinkedReplacement = false): string {
    if (typeof relPath !== "string" || relPath.includes("\0")) {
      throw new Error(`Invalid file path: ${relPath}`);
    }
    const stripped = relPath.replace(/^\/+/, "").replace(/\\/g, "/");
    if (!stripped) {
      throw new Error(`Invalid or protected file path: ${relPath}`);
    }
    const repoRoot = resolve(this.options.appRepoDir);
    const abs = resolve(repoRoot, stripped);
    const normRel = relative(repoRoot, abs).replace(/\\/g, "/");
    if (!normRel || normRel.startsWith("..") || isAbsolute(normRel)) {
      throw new Error("Path traversal blocked");
    }
    const segments = normRel.split("/").map(segment => segment.toLowerCase());
    if (
      segments[0] === ".git" ||
      segments[0] === "data" ||
      segments[0] === "uploads" ||
      segments[0] === ".aloha-agents.log" ||
      segments.includes(".git") ||
      segments.includes("..")
    ) {
      throw new Error(`Invalid or protected file path: ${relPath}`);
    }

    let cur = repoRoot;
    for (const seg of normRel.split("/")) {
      cur = join(cur, seg);
      const st = lstatSync(cur, { throwIfNoEntry: false });
      if (st?.isSymbolicLink()) throw new Error(`Symbolic link rejected at ${normRel}`);
      if (st && !st.isDirectory() && (!st.isFile() || (!allowLinkedReplacement && st.nlink !== 1))) throw Error("Unsafe workspace file.");
    }
    return abs;
  }

  readRepoFile(relPath: string, maxBytes?: number): string {
    const abs = this.resolveSafeRepoPath(relPath);
    return readRepoEntry(this.options.appRepoDir, abs, maxBytes).toString("utf8");
  }

  async writeRepoFileChecked(opts: {
    relPath: string;
    content: string;
    safeMode: boolean;
    publishMode: PublishMode;
    trigger?: string;
    subject?: string;
  }): Promise<CheckpointSummary> {
    await this.options.prepareWorkspace?.();
    const abs = this.resolveSafeRepoPath(opts.relPath, true);
    const stat = lstatSync(abs, { throwIfNoEntry: false });
    // Preserve multiply-linked agent files for rollback without ever reading
    // the linked inode through the Studio file API.
    const linked = stat && stat.nlink > 1 && stat.isFile() ? join(this.options.snapshotsDir, ".edit-" + crypto.randomUUID()) : null;
    const prevContent = stat && !linked ? readRepoEntry(this.options.appRepoDir, abs) : null;
    const replace = (content: string | Buffer) => writeRepoEntry(this.options.appRepoDir, abs, content);
    if (linked) withRepoEntry(this.options.appRepoDir, abs, false, path => renameSync(path, linked), true);
    try {
      replace(opts.content);
      return await this.createCheckpoint({
        subject: opts.subject ?? `edit: Update ${opts.relPath}`,
        agent: "studio",
        model: opts.trigger === "appearance" ? "zero-cost-css" : "manual-edit",
        trigger: opts.trigger ?? "manual-edit",
        costUsd: 0,
        safeMode: opts.safeMode,
        publishMode: opts.publishMode
      });
    } catch (err) {
      if (err instanceof WorkspaceChanged) throw err;
      // Revert invalid edit so workspace never remains broken
      if (linked) {
        withRepoEntry(this.options.appRepoDir, abs, false, path => renameSync(linked, path));
      } else if (prevContent !== null) {
        replace(prevContent);
      } else {
        withRepoEntry(this.options.appRepoDir, abs, false, path => rmSync(path, { force: true }));
      }
      throw err;
    } finally {
      if (linked) rmSync(linked, {force: true});
    }
  }

  async exportCheckBundle(): Promise<Buffer> {
    // Read only the immutable Git tree. Never stage the workspace or a DB snapshot.
    const sha = await this.git(["rev-parse", "HEAD"]);
    const tree = await this.git(["ls-tree", "-rz", sha]);
    const paths: string[] = [];
    for (const entry of tree.split("\0")) {
      const match = /^100(?:644|755) blob [a-f0-9]+\t([\w-]+(?:\/[\w-]+)*\.[\w.-]+)$/.exec(entry);
      if (!match) continue;
      const path = match[1];
      if (!/\.(?:et)?lua$/.test(path) || /^(data|uploads|logs|vendor|static)\//.test(path)) continue;
      paths.push(path);
    }
    if (!paths.includes("app.lua")) throw new Error("Missing app.lua in saved checkpoint");
    const check = fileURLToPath(new URL("../../../scripts/aloha-check.lua", import.meta.url));
    const prefix = `aloha-${sha.slice(0, 12)}/`;
    const { stdout } = await execFileAsync("git", [
      "--git-dir", this.gitDir, "-c", "core.hooksPath=/dev/null", "archive", "--format=tar.gz",
      `--prefix=${prefix}`, `--add-file=${check}`, `--prefix=${prefix}src/`, sha, "--", ...paths
    ], { encoding: "buffer", timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
    return stdout;
  }

  exportStandaloneTarGz(siteName: string): Promise<Buffer> {
    return this.withStandaloneExport(siteName, file=>readFile(file));
  }

  async withStandaloneExport<T>(siteName: string, consume: (file:string)=>Promise<T>): Promise<T> {
    const stageDir = join(this.options.snapshotsDir, `.export-${crypto.randomUUID()}`);
    const bundleRoot = join(stageDir, "aloha-app");
    const outTar = join(stageDir, "export.tar.gz");
    mkdirSync(bundleRoot, { recursive: true, mode: 0o700 });

    try {
      const copySafeExport = (srcDir: string, dstDir: string) => {
        mkdirSync(dstDir, { recursive: true, mode: 0o750 });
        for (const entry of readdirSync(srcDir)) {
          if (entry === ".git" || entry === "data" || entry === "uploads" || entry === ".aloha-agents.log") continue;
          const src = join(srcDir, entry);
          const dst = join(dstDir, entry);
          const st = lstatSync(src);
          if (st.isSymbolicLink()) continue;
          if (st.isDirectory()) {
            copySafeExport(src, dst);
          } else if (st.isFile()) {
            cpSync(src, dst);
          }
        }
      };
      copySafeExport(this.options.appRepoDir, bundleRoot);
      mkdirSync(join(bundleRoot, "lua"), { recursive: true });
      cpSync(this.options.luaSdkDir, join(bundleRoot, "lua"), { recursive: true });

      mkdirSync(join(bundleRoot, "data"), { recursive: true });
      const postgres = this.options.postgresUrl;
      if (postgres) {
        // Keep the private backup out of the Docker build context and web root.
        await execFileAsync("pg_dump", ["--format=custom", "--no-owner", "--no-acl",
          "-f", join(stageDir, "live.pg.dump")], {env:pgEnv(postgres), timeout:60000});
      } else if (existsSync(this.options.appDbPath)) {
        const exportDb = join(bundleRoot, "data", "app.db").replace(/'/g, "''");
        await execFileAsync("sqlite3", sqliteCli(this.options.appDbPath, `VACUUM INTO '${exportDb.replaceAll("'", "''")}';`));
      }

      // Do not depend on an app-supplied nginx.conf. Pass the deployment
      // settings explicitly to the worker without embedding credentials.
      const nginx = generateNginxConf({
        id:"openresty-live", socketPath:"", runtimeDir:"/tmp/aloha", appRoot:"/app",
        luaSdkDir:"/app/lua", dbPath:"/app/data/app.db", uploadsDir:"/app/uploads",
        bridgeSocketPath:"", bridgeToken:"", cronToken:"", sessionSecret:"", siteName:"",
        safeMode:true, codeCache:"on"
      }, true);
      writeFileSync(join(bundleRoot,"nginx.conf"),nginx,"utf8");
      writeFileSync(
        join(bundleRoot, "Dockerfile"),
        `FROM openresty/openresty:noble
RUN apt-get update && apt-get install -y --no-install-recommends build-essential lua5.1 liblua5.1-0-dev luarocks sqlite3 libsqlite3-dev libssl-dev && \\
    luarocks --lua-version=5.1 install luafilesystem 1.8.0-1 && \\
    luarocks --lua-version=5.1 install etlua 1.3.0-1 && \\
    luarocks --lua-version=5.1 install pgmoon 1.18.0-1 && \\
    luarocks --lua-version=5.1 install lapis 1.20.0-1 && \\
    luarocks --lua-version=5.1 install lsqlite3 0.9.7-1 && \\
    rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . /app
RUN mkdir -p /app/uploads && chmod -R a+rX /app && chown -R 65534:65534 /app/data /app/uploads
ENV LAPIS_ENVIRONMENT=production ALOHA_DB_PATH=/app/data/app.db ALOHA_UPLOADS_DIR=/app/uploads ALOHA_SAFE_MODE=1
USER 65534:65534
EXPOSE 8080
CMD test -n "$ALOHA_SESSION_SECRET" && test -n "$ALOHA_LIVE_ORIGIN" && mkdir -p /tmp/aloha/logs && exec openresty -p /tmp/aloha/ -c /app/nginx.conf
`,
        "utf8"
      );

      writeFileSync(
        join(bundleRoot, "README.md"),
        `# ${siteName} (Exported from ALOHA Studio)\n\n${postgres ? "This archive includes live.pg.dump next to the app directory. Restore it to a fresh PostgreSQL database with pg_restore --no-owner --no-acl. Set CLOUDRON_POSTGRESQL_URL with a reachable IP address for the running container." : "This archive contains the SQLite database."} Keep it private. It excludes Studio accounts, secrets, uploads and bridge services such as email. Review the code before deployment and mount persistent volumes for /app/data and /app/uploads.\n\n\`\`\`sh\ndocker build -t aloha-app .\nexport ALOHA_SESSION_SECRET="$(openssl rand -hex 32)" # store once, reuse securely\nexport ALOHA_LIVE_ORIGIN=https://your-site.example\ndocker run -p 127.0.0.1:8080:8080${postgres ? " -e CLOUDRON_POSTGRESQL_URL" : ""} -e ALOHA_SESSION_SECRET -e ALOHA_LIVE_ORIGIN aloha-app\n\`\`\`\n`,
        "utf8"
      );

      await execFileAsync("tar", ["-czf", outTar, "-C", stageDir, "aloha-app", ...(postgres ? ["live.pg.dump"] : [])], { timeout: 30_000 });
      return await consume(outTar);
    } finally {
      rmSync(stageDir, { recursive: true, force: true });
    }
  }
}
