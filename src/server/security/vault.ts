import { scryptAsync } from "./scrypt.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentConfig, SecretMetaSummary } from "../../shared/types.js";

const DEFAULT_VAULT_PATH = "/app/data/studio/vault.enc";
const VAULT_AAD_PREFIX = "aloha-vault-v1\0";
const VAULT_HKDF_SALT = Buffer.from("aloha-vault-salt-v1", "utf8");
const VAULT_HKDF_INFO = Buffer.from("aloha-vault-aes-256-gcm-v1", "utf8");

const PROFILE_FORMAT = "aloha-ai-profile";
const PROFILE_VERSION = 1;
const PROFILE_AAD = Buffer.from("aloha-ai-profile-v1", "utf8");
const PROFILE_SCRYPT_N = 16384;
const PROFILE_SCRYPT_R = 8;
const PROFILE_SCRYPT_P = 1;
const PROFILE_KEY_LEN = 32;

const FORBIDDEN_SECRET_NAMES = new Set(["__proto__", "constructor", "prototype"]);

export interface SecretVaultOptions {
  vaultPath?: string;
  masterKeyPath?: string;
  masterSecret?: string | Buffer;
  env?: NodeJS.ProcessEnv;
}

interface StoredVaultEntry {
  iv: string;
  tag: string;
  ciphertext: string;
  updatedAt: string;
  valueLength: number;
}

interface StoredVaultFile {
  version: 1;
  entries: Record<string, StoredVaultEntry>;
}

export interface AiProfilePayload {
  agentConfig: AgentConfig;
  dailyBudgetUsd: number;
  allowedInternalHosts: string[];
  secrets: Record<string, string>;
}

interface EncryptedAiProfileBundle {
  format: typeof PROFILE_FORMAT;
  version: typeof PROFILE_VERSION;
  kdf: "scrypt";
  kdfParams: {
    N: number;
    r: number;
    p: number;
    keyLen: number;
  };
  cipher: "aes-256-gcm";
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
  exportedAt: string;
}

function assertValidSecretName(name: string): void {
  if (typeof name !== "string" || name.length === 0) {
    throw new Error("Secret name must be a non-empty string");
  }
  if (name.includes("\0")) {
    throw new Error("Secret name must not contain null bytes");
  }
  if (FORBIDDEN_SECRET_NAMES.has(name)) {
    throw new Error(`Forbidden secret name: ${name}`);
  }
}

function atomicWriteFile(filePath: string, data: string | Buffer, mode = 0o600): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`
  );
  try {
    fs.writeFileSync(tmpPath, data, { mode });
    fs.chmodSync(tmpPath, mode);
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Best-effort cleanup of temp file
    }
    throw err;
  }
}

function buildEntryAad(name: string): Buffer {
  return Buffer.from(`${VAULT_AAD_PREFIX}${name}`, "utf8");
}

function normalizeMasterMaterial(raw: string | Buffer): Buffer {
  if (Buffer.isBuffer(raw)) {
    if (raw.length === 0) {
      throw new Error("Master secret buffer must not be empty");
    }
    return raw;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("Master secret string must not be empty");
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  return Buffer.from(trimmed, "utf8");
}

export class SecretVault {
  public readonly vaultPath: string;
  public readonly masterKeyPath: string;
  private readonly explicitMasterSecret?: string | Buffer;
  private readonly env: NodeJS.ProcessEnv;
  private derivedKey: Buffer | null = null;
  // Retain only encrypted entries. Atomic replacement and external rotations
  // invalidate the cache before the next lookup.
  private cache?: {identity:string; file:StoredVaultFile};

  constructor(vaultPathOrOptions: string | SecretVaultOptions = {}) {
    if (typeof vaultPathOrOptions === "string") {
      this.vaultPath = vaultPathOrOptions;
      this.masterKeyPath = path.join(path.dirname(vaultPathOrOptions), ".master.key");
      this.env = process.env;
    } else {
      const env = vaultPathOrOptions.env ?? process.env;
      this.env = env;
      this.vaultPath =
        vaultPathOrOptions.vaultPath ?? env.ALOHA_VAULT_PATH ?? DEFAULT_VAULT_PATH;
      this.masterKeyPath =
        vaultPathOrOptions.masterKeyPath ??
        path.join(path.dirname(this.vaultPath), ".master.key");
      this.explicitMasterSecret = vaultPathOrOptions.masterSecret;
    }
  }

  private getOrCreateDerivedKey(): Buffer {
    if (this.derivedKey) {
      return this.derivedKey;
    }

    let masterMaterial: Buffer;
    if (this.explicitMasterSecret !== undefined) {
      masterMaterial = normalizeMasterMaterial(this.explicitMasterSecret);
    } else {
      const envSecret =
        this.env.ALOHA_VAULT_MASTER_KEY ?? this.env.ALOHA_MASTER_KEY;
      if (envSecret && envSecret.trim().length > 0) {
        masterMaterial = normalizeMasterMaterial(envSecret);
      } else if (fs.existsSync(this.masterKeyPath)) {
        const rawBuf = fs.readFileSync(this.masterKeyPath);
        const asUtf8 = rawBuf.toString("utf8");
        const trimmed = asUtf8.trim();
        if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
          masterMaterial = Buffer.from(trimmed, "hex");
        } else if (!asUtf8.includes("\ufffd") && trimmed.length > 0) {
          masterMaterial = Buffer.from(trimmed, "utf8");
        } else {
          masterMaterial = normalizeMasterMaterial(rawBuf);
        }
      } else {
        const generated = crypto.randomBytes(32);
        atomicWriteFile(this.masterKeyPath, `${generated.toString("hex")}\n`, 0o600);
        masterMaterial = generated;
      }
    }

    const derived = crypto.hkdfSync(
      "sha256",
      masterMaterial,
      VAULT_HKDF_SALT,
      VAULT_HKDF_INFO,
      32
    );
    this.derivedKey = Buffer.from(derived);
    return this.derivedKey;
  }

  private readVaultFile(): StoredVaultFile {
    const stat = fs.statSync(this.vaultPath, {bigint:true, throwIfNoEntry:false});
    if (!stat) {
      this.cache = undefined;
      return { version: 1, entries: Object.create(null) as Record<string, StoredVaultEntry> };
    }

    const identity = [stat.dev,stat.ino,stat.size,stat.ctimeNs,stat.mtimeNs].join(":");
    if (this.cache?.identity === identity) return this.cache.file;
    const raw = fs.readFileSync(this.vaultPath, "utf8").trim();
    if (!raw) {
      return { version: 1, entries: Object.create(null) as Record<string, StoredVaultEntry> };
    }

    const parsed = JSON.parse(raw) as Partial<StoredVaultFile>;
    if (parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== "object") {
      throw new Error(`Invalid vault file format at ${this.vaultPath}`);
    }

    const entries = Object.create(null) as Record<string, StoredVaultEntry>;
    for (const [key, entry] of Object.entries(parsed.entries)) {
      if (!FORBIDDEN_SECRET_NAMES.has(key) && entry && typeof entry === "object") {
        entries[key] = entry;
      }
    }
    this.cache = {identity, file:{version:1, entries}};
    return this.cache.file;
  }

  private writeVaultFile(data: StoredVaultFile): void {
    const serializable: StoredVaultFile = {
      version: 1,
      entries: Object.fromEntries(
        Object.entries(data.entries).sort(([a], [b]) => a.localeCompare(b))
      )
    };
    atomicWriteFile(this.vaultPath, `${JSON.stringify(serializable, null, 2)}\n`, 0o600);
  }

  private encryptEntry(name: string, plaintext: string): StoredVaultEntry {
    const key = this.getOrCreateDerivedKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(buildEntryAad(name));
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final()
    ]);
    const tag = cipher.getAuthTag();
    return {
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      ciphertext: ciphertext.toString("base64"),
      updatedAt: new Date().toISOString(),
      valueLength: plaintext.length
    };
  }

  private decryptEntry(name: string, entry: StoredVaultEntry): string {
    const key = this.getOrCreateDerivedKey();
    const iv = Buffer.from(entry.iv, "base64");
    const tag = Buffer.from(entry.tag, "base64");
    const ciphertext = Buffer.from(entry.ciphertext, "base64");

    if (iv.length !== 12 || tag.length !== 16) {
      throw new Error(`Corrupted vault entry metadata for "${name}"`);
    }

    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(buildEntryAad(name));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plaintext.toString("utf8");
  }

  public listSecrets(): SecretMetaSummary[] {
    const file = this.readVaultFile();
    return Object.entries(file.entries)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, entry]) => ({
        name,
        updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : "",
        valueLength: typeof entry.valueLength === "number" ? entry.valueLength : 0
      }));
  }

  public setSecret(name: string, value: string): void {
    assertValidSecretName(name);
    if (typeof value !== "string") {
      throw new Error("Secret value must be a string");
    }
    const file = this.readVaultFile();
    this.cache = undefined;
    file.entries[name] = this.encryptEntry(name, value);
    this.writeVaultFile(file);
  }

  public getSecret(name: string): string | null {
    assertValidSecretName(name);
    const file = this.readVaultFile();
    const entry = Object.prototype.hasOwnProperty.call(file.entries, name)
      ? file.entries[name]
      : undefined;
    if (!entry) {
      return null;
    }
    return this.decryptEntry(name, entry);
  }

  public deleteSecret(name: string): boolean {
    assertValidSecretName(name);
    const file = this.readVaultFile();
    if (!Object.prototype.hasOwnProperty.call(file.entries, name)) {
      return false;
    }
    this.cache = undefined;
    delete file.entries[name];
    this.writeVaultFile(file);
    return true;
  }

  public getAllSecretsMap(): Record<string, string> {
    const file = this.readVaultFile();
    const result: Record<string, string> = {};
    for (const [name, entry] of Object.entries(file.entries)) {
      assertValidSecretName(name);
      Object.defineProperty(result, name, {
        value: this.decryptEntry(name, entry),
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
    return result;
  }
}

export async function exportEncryptedAiProfile(
  passphrase: string,
  payload: AiProfilePayload
): Promise<string> {
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new Error("Passphrase must be a non-empty string");
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = await scryptAsync(passphrase, salt, PROFILE_KEY_LEN, {
    N: PROFILE_SCRYPT_N,
    r: PROFILE_SCRYPT_R,
    p: PROFILE_SCRYPT_P
  });

  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(PROFILE_AAD);
  const plaintext = JSON.stringify(payload);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  const bundle: EncryptedAiProfileBundle = {
    format: PROFILE_FORMAT,
    version: PROFILE_VERSION,
    kdf: "scrypt",
    kdfParams: {
      N: PROFILE_SCRYPT_N,
      r: PROFILE_SCRYPT_R,
      p: PROFILE_SCRYPT_P,
      keyLen: PROFILE_KEY_LEN
    },
    cipher: "aes-256-gcm",
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    exportedAt: new Date().toISOString()
  };

  return JSON.stringify(bundle, null, 2);
}

export async function importEncryptedAiProfile(
  passphrase: string,
  bundleJson: string
): Promise<AiProfilePayload> {
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new Error("Passphrase must be a non-empty string");
  }
  let parsed: Partial<EncryptedAiProfileBundle>;
  try {
    parsed = JSON.parse(bundleJson) as Partial<EncryptedAiProfileBundle>;
  } catch {
    throw new Error("Invalid AI profile bundle JSON");
  }

  if (
    parsed.format !== PROFILE_FORMAT ||
    parsed.version !== PROFILE_VERSION ||
    parsed.kdf !== "scrypt" ||
    parsed.cipher !== "aes-256-gcm" ||
    !parsed.kdfParams ||
    typeof parsed.salt !== "string" ||
    typeof parsed.iv !== "string" ||
    typeof parsed.tag !== "string" ||
    typeof parsed.ciphertext !== "string"
  ) {
    throw new Error("Unsupported or malformed AI profile bundle");
  }

  const { N, r, p, keyLen } = parsed.kdfParams;
  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    keyLen !== 32 ||
    N < 1024 ||
    N > 65536 || (N & (N-1)) !== 0 || N * r * p > 524288 ||
    r < 1 ||
    r > 32 ||
    p < 1 ||
    p > 16
  ) {
    throw new Error("Invalid KDF parameters in AI profile bundle");
  }

  const salt = Buffer.from(parsed.salt, "base64");
  const iv = Buffer.from(parsed.iv, "base64");
  const tag = Buffer.from(parsed.tag, "base64");
  const ciphertext = Buffer.from(parsed.ciphertext, "base64");

  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) {
    throw new Error("Invalid salt, IV, or auth tag length in AI profile bundle");
  }

  const key = await scryptAsync(passphrase, salt, keyLen, {
    N,
    r,
    p,
    maxmem: 128 * 1024 * 1024
  });

  let decrypted: Buffer;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(PROFILE_AAD);
    decipher.setAuthTag(tag);
    decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error("Failed to decrypt AI profile: invalid passphrase or corrupted bundle");
  }

  const payload = JSON.parse(decrypted.toString("utf8")) as Partial<AiProfilePayload>;
  if (
    !payload ||
    typeof payload !== "object" ||
    !payload.agentConfig ||
    typeof payload.agentConfig !== "object" ||
    typeof payload.dailyBudgetUsd !== "number" ||
    !Array.isArray(payload.allowedInternalHosts) ||
    !payload.secrets ||
    typeof payload.secrets !== "object"
  ) {
    throw new Error("Decrypted AI profile payload is missing required fields");
  }

  const cleanSecrets: Record<string, string> = {};
  for (const [k, v] of Object.entries(payload.secrets)) {
    if (!FORBIDDEN_SECRET_NAMES.has(k) && typeof v === "string") {
      Object.defineProperty(cleanSecrets, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true
      });
    }
  }

  return {
    agentConfig: payload.agentConfig,
    dailyBudgetUsd: payload.dailyBudgetUsd,
    allowedInternalHosts: payload.allowedInternalHosts.filter(
      (item): item is string => typeof item === "string"
    ),
    secrets: cleanSecrets
  };
}
