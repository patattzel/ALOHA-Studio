import crypto from "node:crypto";
import { promisify } from "node:util";

export const scryptAsync = promisify(
  (
    password: crypto.BinaryLike,
    salt: crypto.BinaryLike,
    keylen: number,
    options: crypto.ScryptOptions,
    callback: (err: Error | null, derivedKey: Buffer) => void
  ) => {
    crypto.scrypt(password, salt, keylen, options, callback);
  }
);
