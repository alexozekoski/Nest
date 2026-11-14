import crypto from 'node:crypto';
import zlib from 'node:zlib';

/**
 * `.nest` export files: data from one Nest installation, encrypted so it can be moved to another
 * computer and imported by Nest there.
 *
 * Two kinds of protection:
 *  - `app` (default): the key comes from a secret built into Nest, so any copy of Nest can import
 *    the file without a password. The file is unreadable for people and other programs, but
 *    anyone who extracts the secret from the app could decrypt it: treat the file like the data
 *    inside it.
 *  - `password` (optional): the key also needs a password chosen at export, stretched with scrypt
 *    (32 MB of memory, slow to brute-force). Without the password the file cannot be opened, even
 *    by Nest.
 *
 * The gzip-compressed data is encrypted with AES-256-GCM, which also authenticates the header: a
 * wrong password or a changed byte is detected and nothing is imported.
 *
 * File layout (JSON):
 *   { "format": "nest-export", "version": 1, "app": "Nest", "protection": "app" | "password",
 *     "key": { "id": 1, "salt": "<base64>", "scrypt"?: { "N": 32768, "r": 8, "p": 1 } },
 *     "cipher": { "name": "aes-256-gcm", "iv": "<base64>" },
 *     "compression": "gzip", "tag": "<base64>", "data": "<base64>" }
 */

export const NEST_EXPORT_FORMAT = 'nest-export';
export const NEST_EXPORT_EXTENSION = 'nest';
export const MIN_EXPORT_PASSWORD_LENGTH = 8;

export type ArchiveProtection = 'app' | 'password';

/**
 * Secret built into every copy of Nest (key id 1). It must never change, or files exported with
 * it could not be imported anymore. A new secret would get a new id, keeping this one for reading.
 */
const APP_KEYS: Record<number, Buffer> = {
  1: Buffer.from('765b692ad0aaf44c50b0be1e5dc64034a78895d6b9e5550781141d06b8b12ff9', 'hex'),
};
const CURRENT_KEY_ID = 1;

const SCRYPT = { N: 1 << 15, r: 8, p: 1 };
/** Largest scrypt cost accepted when reading a file (N × r ≤ 2^21, i.e. 256 MB), so a crafted file cannot exhaust memory. */
const MAX_N = 1 << 20;
const MAX_N_TIMES_R = 1 << 21;
/** Largest decompressed content accepted. */
const MAX_CONTENT_BYTES = 256 * 1024 * 1024;

interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

interface ArchiveHeader {
  format: typeof NEST_EXPORT_FORMAT;
  version: 1;
  app: 'Nest';
  protection: ArchiveProtection;
  key: { id: number; salt: string; scrypt?: ScryptParams };
  cipher: { name: 'aes-256-gcm'; iv: string };
  compression: 'gzip';
}

/** The 256-bit file key: from the app secret, plus the stretched password when there is one. */
function deriveKey(keyId: number, salt: Buffer, password?: string, scrypt?: ScryptParams): Buffer {
  const appKey = APP_KEYS[keyId];
  if (!appKey) throw new Error('This file was exported by a newer version of Nest. Update Nest to import it.');
  let material = appKey;
  if (password !== undefined && scrypt) {
    const stretched = crypto.scryptSync(password.normalize('NFC'), salt, 32, { ...scrypt, maxmem: 256 * scrypt.N * scrypt.r });
    material = Buffer.concat([appKey, stretched]);
  }
  return Buffer.from(crypto.hkdfSync('sha256', material, salt, 'nest-export v1', 32));
}

/** The header, serialised the same way when writing and reading: it is authenticated (GCM AAD). */
function headerBytes(header: ArchiveHeader): Buffer {
  const { format, version, app, protection, key, cipher, compression } = header;
  return Buffer.from(
    JSON.stringify({
      format,
      version,
      app,
      protection,
      key: { id: key.id, salt: key.salt, ...(key.scrypt ? { scrypt: { N: key.scrypt.N, r: key.scrypt.r, p: key.scrypt.p } } : {}) },
      cipher: { name: cipher.name, iv: cipher.iv },
      compression,
    }),
  );
}

/**
 * Encrypts `payload` and returns the text of a `.nest` file. With a `password`, the file can only
 * be imported with that password; without one, any copy of Nest can import it.
 */
export function encryptArchive(payload: unknown, password?: string | null): string {
  const usePassword = typeof password === 'string' && password.length > 0;
  if (usePassword && password.length < MIN_EXPORT_PASSWORD_LENGTH) {
    throw new Error(`The password needs at least ${MIN_EXPORT_PASSWORD_LENGTH} characters.`);
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const header: ArchiveHeader = {
    format: NEST_EXPORT_FORMAT,
    version: 1,
    app: 'Nest',
    protection: usePassword ? 'password' : 'app',
    key: { id: CURRENT_KEY_ID, salt: salt.toString('base64'), ...(usePassword ? { scrypt: { ...SCRYPT } } : {}) },
    cipher: { name: 'aes-256-gcm', iv: iv.toString('base64') },
    compression: 'gzip',
  };
  const key = deriveKey(CURRENT_KEY_ID, salt, usePassword ? password : undefined, header.key.scrypt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(headerBytes(header));
  const data = Buffer.concat([cipher.update(zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'))), cipher.final()]);
  return `${JSON.stringify({ ...header, tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }, null, 2)}\n`;
}

/** How a `.nest` file is protected, or `null` when the text is not a `.nest` export. */
export function archiveProtection(text: string): ArchiveProtection | null {
  try {
    const value = JSON.parse(text.replace(/^﻿/, ''));
    if (typeof value !== 'object' || value === null || value.format !== NEST_EXPORT_FORMAT) return null;
    return value.protection === 'password' ? 'password' : 'app';
  } catch {
    return null;
  }
}

/** Decrypts the text of a `.nest` file. Throws a clear error for a missing or wrong password or a damaged file. */
export function decryptArchive(text: string, password?: string | null): unknown {
  let file: Record<string, unknown>;
  try {
    file = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new Error('This is not a Nest export file (.nest).');
  }
  if (!file || typeof file !== 'object' || file.format !== NEST_EXPORT_FORMAT) throw new Error('This is not a Nest export file (.nest).');
  if (file.version !== 1) throw new Error('This file was exported by a newer version of Nest. Update Nest to import it.');

  const protection = file.protection;
  const key = file.key as ArchiveHeader['key'] | undefined;
  const cipherInfo = file.cipher as ArchiveHeader['cipher'] | undefined;
  const scrypt = key?.scrypt;
  const validScrypt =
    protection === 'app'
      ? scrypt === undefined
      : !!scrypt &&
        Number.isInteger(scrypt.N) && scrypt.N >= 1024 && scrypt.N <= MAX_N && (scrypt.N & (scrypt.N - 1)) === 0 &&
        Number.isInteger(scrypt.r) && scrypt.r >= 1 && scrypt.r <= 32 &&
        Number.isInteger(scrypt.p) && scrypt.p >= 1 && scrypt.p <= 4 &&
        scrypt.N * scrypt.r <= MAX_N_TIMES_R;
  const valid =
    (protection === 'app' || protection === 'password') &&
    !!key && Number.isInteger(key.id) && typeof key.salt === 'string' && validScrypt &&
    cipherInfo?.name === 'aes-256-gcm' && typeof cipherInfo.iv === 'string' &&
    file.compression === 'gzip' && typeof file.tag === 'string' && typeof file.data === 'string';
  if (!valid || !key || !cipherInfo) throw new Error('This Nest export file is damaged.');

  const usePassword = protection === 'password';
  if (usePassword && (typeof password !== 'string' || !password)) {
    throw new Error('This file is protected with a password. Enter it to import the file.');
  }

  const header: ArchiveHeader = { format: NEST_EXPORT_FORMAT, version: 1, app: 'Nest', protection, key, cipher: cipherInfo, compression: 'gzip' };
  const fileKey = deriveKey(key.id, Buffer.from(key.salt, 'base64'), usePassword ? (password as string) : undefined, scrypt);
  let plain: Buffer;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', fileKey, Buffer.from(cipherInfo.iv, 'base64'));
    decipher.setAAD(headerBytes(header));
    decipher.setAuthTag(Buffer.from(file.tag as string, 'base64'));
    plain = Buffer.concat([decipher.update(Buffer.from(file.data as string, 'base64')), decipher.final()]);
  } catch {
    throw new Error(usePassword ? 'Wrong password, or the file is damaged.' : 'This Nest export file is damaged.');
  }
  try {
    return JSON.parse(zlib.gunzipSync(plain, { maxOutputLength: MAX_CONTENT_BYTES }).toString('utf8'));
  } catch {
    throw new Error('This Nest export file is damaged.');
  }
}
