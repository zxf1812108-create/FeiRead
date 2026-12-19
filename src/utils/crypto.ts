// End-to-end AES-256-GCM encryption + Gzip compression using browser Web Crypto & Compression Streams
// Supports backward-compatible decryption of v1 (`FEIENC1:`, `FEIENCZ1:`, `FEIZ1:`)
// and writes v2 (`FEIENC2:<iters>:<salt>:<iv>:<ct>`, `FEIENCZ2:...`) with 310,000 PBKDF2-HMAC-SHA256 iterations
// and a fresh 16-byte random salt + 12-byte random IV on every encryption.

import { gunzipSync, gzipSync } from 'fflate';

const ENC_PREFIX_V1 = 'FEIENC1:';
const ENC_GZIP_PREFIX_V1 = 'FEIENCZ1:';
const ENC_PREFIX_V2 = 'FEIENC2:';
const ENC_GZIP_PREFIX_V2 = 'FEIENCZ2:';
const GZIP_PREFIX = 'FEIZ1:';
const VERIFIER_PREFIX_V1 = 'FEIVER1:';

const PBKDF2_ITERATIONS_V1 = 100_000;
export const PBKDF2_ITERATIONS_V2 = 310_000;
const MIN_ALLOWED_ITERATIONS = 100_000;
const MAX_ALLOWED_ITERATIONS = 2_000_000;
const SALT_BYTE_LEN = 16;
const IV_BYTE_LEN = 12;

export function normalizeEncryptionPassword(password: string): string {
  return (password || '').trim();
}

export function isEncryptedPayload(raw: string): boolean {
  return (
    raw.startsWith(ENC_PREFIX_V2) ||
    raw.startsWith(ENC_GZIP_PREFIX_V2) ||
    raw.startsWith(ENC_PREFIX_V1) ||
    raw.startsWith(ENC_GZIP_PREFIX_V1)
  );
}

export function isCompressedPayload(raw: string): boolean {
  return raw.startsWith(GZIP_PREFIX) || raw.startsWith(ENC_GZIP_PREFIX_V2) || raw.startsWith(ENC_GZIP_PREFIX_V1);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function deriveAesKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function derivePbkdf2Bits(
  password: string,
  salt: Uint8Array,
  iterations: number,
  bitLength = 256
): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    bitLength
  );
  return new Uint8Array(bits);
}

function supportsGzipStreams(): boolean {
  return true;
}

async function gzipBytes(input: Uint8Array): Promise<Uint8Array> {
  return gzipSync(input);
}

async function gunzipBytes(input: Uint8Array): Promise<Uint8Array> {
  return gunzipSync(input);
}

async function encryptBytesV2(
  plainBytes: Uint8Array,
  password: string,
  prefix: string,
  iterations = PBKDF2_ITERATIONS_V2
): Promise<string> {
  const normalizedPwd = normalizeEncryptionPassword(password);
  if (!normalizedPwd) {
    throw new Error('加密密码不能为空');
  }
  const safeIters = Math.min(
    MAX_ALLOWED_ITERATIONS,
    Math.max(MIN_ALLOWED_ITERATIONS, Math.floor(iterations))
  );
  // Always generate a fresh cryptographically random 16-byte salt & 12-byte IV per encryption
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTE_LEN));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTE_LEN));
  const key = await deriveAesKey(normalizedPwd, salt, safeIters);
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    plainBytes as BufferSource
  );
  return `${prefix}${safeIters}:${bytesToBase64(salt)}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipherBuf))}`;
}

async function decryptPayloadBytesWithPassword(
  payload: string,
  prefix: string,
  password: string,
  isV2: boolean
): Promise<Uint8Array> {
  const body = payload.slice(prefix.length);
  const parts = body.split(':');
  let iterations: number;
  let saltB64: string;
  let ivB64: string;
  let ctB64: string;

  if (isV2) {
    if (parts.length !== 4) {
      throw new Error('加密数据格式损坏');
    }
    const parsedIters = Number(parts[0]);
    if (
      !Number.isInteger(parsedIters) ||
      parsedIters < MIN_ALLOWED_ITERATIONS ||
      parsedIters > MAX_ALLOWED_ITERATIONS
    ) {
      throw new Error('加密参数无效或已损坏');
    }
    iterations = parsedIters;
    [, saltB64, ivB64, ctB64] = parts;
  } else {
    if (parts.length !== 3) {
      throw new Error('加密数据格式损坏');
    }
    iterations = PBKDF2_ITERATIONS_V1;
    [saltB64, ivB64, ctB64] = parts;
  }

  const salt = base64ToBytes(saltB64);
  const iv = base64ToBytes(ivB64);
  const ct = base64ToBytes(ctB64);
  if (salt.length < SALT_BYTE_LEN || iv.length !== IV_BYTE_LEN || ct.length < 16) {
    throw new Error('加密数据头校验失败');
  }

  const key = await deriveAesKey(password, salt, iterations);
  const plainBuf = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    ct as BufferSource
  );
  return new Uint8Array(plainBuf);
}

async function decryptPayloadBytes(
  payload: string,
  prefix: string,
  password: string,
  isV2: boolean
): Promise<Uint8Array> {
  const normalizedPwd = normalizeEncryptionPassword(password);
  if (!normalizedPwd) {
    throw new Error('需要加密密码才能解密');
  }
  try {
    return await decryptPayloadBytesWithPassword(payload, prefix, normalizedPwd, isV2);
  } catch (err) {
    // Legacy v1 compatibility: if the caller passed a raw password with surrounding whitespace
    if (!isV2 && password !== normalizedPwd) {
      return await decryptPayloadBytesWithPassword(payload, prefix, password, false);
    }
    throw err;
  }
}

export async function encryptText(
  plainText: string,
  password: string,
  options?: { iterations?: number }
): Promise<string> {
  const plainBytes = new TextEncoder().encode(plainText);
  return encryptBytesV2(plainBytes, password, ENC_PREFIX_V2, options?.iterations ?? PBKDF2_ITERATIONS_V2);
}

export async function decryptText(payload: string, password: string): Promise<string> {
  if (payload.startsWith(ENC_GZIP_PREFIX_V2)) {
    const gz = await decryptPayloadBytes(payload, ENC_GZIP_PREFIX_V2, password, true);
    const plain = await gunzipBytes(gz);
    return new TextDecoder().decode(plain);
  }
  if (payload.startsWith(ENC_PREFIX_V2)) {
    const plain = await decryptPayloadBytes(payload, ENC_PREFIX_V2, password, true);
    return new TextDecoder().decode(plain);
  }
  if (payload.startsWith(ENC_GZIP_PREFIX_V1)) {
    const gz = await decryptPayloadBytes(payload, ENC_GZIP_PREFIX_V1, password, false);
    const plain = await gunzipBytes(gz);
    return new TextDecoder().decode(plain);
  }
  if (payload.startsWith(ENC_PREFIX_V1)) {
    const plain = await decryptPayloadBytes(payload, ENC_PREFIX_V1, password, false);
    return new TextDecoder().decode(plain);
  }
  return payload;
}

/**
 * Create a salted PBKDF2-HMAC-SHA256 password verifier (`FEIVER1:<iters>:<saltB64>:<hashB64>`)
 * so write-only password verification never needs to expose or store plaintext password in localStorage.
 */
export async function createPasswordVerifier(password: string): Promise<string> {
  const normalizedPwd = normalizeEncryptionPassword(password);
  if (!normalizedPwd) {
    throw new Error('加密密码不能为空');
  }
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTE_LEN));
  const derived = await derivePbkdf2Bits(normalizedPwd, salt, PBKDF2_ITERATIONS_V2, 256);
  return `${VERIFIER_PREFIX_V1}${PBKDF2_ITERATIONS_V2}:${bytesToBase64(salt)}:${bytesToBase64(derived)}`;
}

export async function verifyPasswordAgainstVerifier(
  candidate: string,
  verifier: string
): Promise<boolean> {
  const normalized = normalizeEncryptionPassword(candidate);
  if (!normalized || !verifier || !verifier.startsWith(VERIFIER_PREFIX_V1)) {
    return false;
  }
  const parts = verifier.slice(VERIFIER_PREFIX_V1.length).split(':');
  if (parts.length !== 3) return false;
  const iterations = Number(parts[0]);
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_ALLOWED_ITERATIONS ||
    iterations > MAX_ALLOWED_ITERATIONS
  ) {
    return false;
  }
  try {
    const salt = base64ToBytes(parts[1]);
    const expected = base64ToBytes(parts[2]);
    if (salt.length < SALT_BYTE_LEN || expected.length !== 32) return false;
    const actual = await derivePbkdf2Bits(normalized, salt, iterations, 256);
    return timingSafeEqualBytes(actual, expected);
  } catch {
    return false;
  }
}

/**
 * Encode manifest JSON for cloud upload:
 * - When encryptionPassword is set: Compress-then-Encrypt (`FEIENCZ2:`) with 310,000 PBKDF2 iterations & fresh random salt
 * - When no encryptionPassword is set: Compress-only (`FEIZ1:`) to shrink JSON transfer by ~55%-70%
 */
export async function encodeManifestPayload(
  plainJson: string,
  encryptionPassword?: string
): Promise<string> {
  const trimmedPassword = normalizeEncryptionPassword(encryptionPassword || '');
  const rawBytes = new TextEncoder().encode(plainJson);

  if (trimmedPassword) {
    if (supportsGzipStreams()) {
      const gz = await gzipBytes(rawBytes);
      return encryptBytesV2(gz, trimmedPassword, ENC_GZIP_PREFIX_V2, PBKDF2_ITERATIONS_V2);
    }
    return encryptBytesV2(rawBytes, trimmedPassword, ENC_PREFIX_V2, PBKDF2_ITERATIONS_V2);
  }

  if (supportsGzipStreams() && rawBytes.length > 512) {
    const gz = await gzipBytes(rawBytes);
    return `${GZIP_PREFIX}${bytesToBase64(gz)}`;
  }
  return plainJson;
}

/**
 * Decode manifest payload (supports plaintext JSON, `FEIZ1:`, `FEIENC1:`, `FEIENCZ1:`, `FEIENC2:`, `FEIENCZ2:`).
 */
export async function decodeManifestPayload(
  raw: string,
  encryptionPassword?: string
): Promise<
  | { ok: true; jsonText: string; wasEncrypted: boolean; wasCompressed: boolean }
  | { ok: false; message: string }
> {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, message: '云端目录索引为空' };
  }

  if (isEncryptedPayload(trimmed)) {
    const pwd = normalizeEncryptionPassword(encryptionPassword || '');
    if (!pwd) {
      return {
        ok: false,
        message: '云端目录已加密，请先在设置→安全中填写正确的加密密码后再同步',
      };
    }
    if (typeof crypto === 'undefined' || !crypto.subtle) {
      return {
        ok: false,
        message: '当前系统 WebView 不支持安全解密，请升级 Android System WebView',
      };
    }

    const isCompressed = isCompressedPayload(trimmed);
    const isV2 = trimmed.startsWith(ENC_GZIP_PREFIX_V2) || trimmed.startsWith(ENC_PREFIX_V2);
    const prefix = trimmed.startsWith(ENC_GZIP_PREFIX_V2)
      ? ENC_GZIP_PREFIX_V2
      : trimmed.startsWith(ENC_PREFIX_V2)
        ? ENC_PREFIX_V2
        : trimmed.startsWith(ENC_GZIP_PREFIX_V1)
          ? ENC_GZIP_PREFIX_V1
          : ENC_PREFIX_V1;

    let decryptedBytes: Uint8Array;
    try {
      decryptedBytes = await decryptPayloadBytes(trimmed, prefix, pwd, isV2);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('格式损坏') || msg.includes('参数无效') || msg.includes('头校验失败')) {
        return {
          ok: false,
          message: `云端目录索引损坏（${msg}），可在设置→安全中点击「重建云端索引」`,
        };
      }
      return {
        ok: false,
        message:
          '云端目录解密失败：密码与云端旧索引不一致（请填回原密码，或在设置→安全中点「重建云端索引」）',
      };
    }

    try {
      const plainBytes = isCompressed ? await gunzipBytes(decryptedBytes) : decryptedBytes;
      return {
        ok: true,
        jsonText: new TextDecoder().decode(plainBytes),
        wasEncrypted: true,
        wasCompressed: isCompressed,
      };
    } catch {
      return {
        ok: false,
        message: '云端目录解压失败（索引数据损坏，可在设置→安全中点击「重建云端索引」）',
      };
    }
  }

  if (trimmed.startsWith(GZIP_PREFIX)) {
    try {
      const gz = base64ToBytes(trimmed.slice(GZIP_PREFIX.length));
      const jsonText = new TextDecoder().decode(await gunzipBytes(gz));
      return {
        ok: true,
        jsonText,
        wasEncrypted: false,
        wasCompressed: true,
      };
    } catch {
      return {
        ok: false,
        message: '云端压缩目录解压失败（可在设置→安全中点击「重建云端索引」）',
      };
    }
  }

  return { ok: true, jsonText: trimmed, wasEncrypted: false, wasCompressed: false };
}
