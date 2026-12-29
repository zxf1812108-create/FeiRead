// Hardware-backed (Android Keystore) / WebCrypto non-extractable IndexedDB secret storage
// Keeps the encryption password out of plaintext localStorage and React UI state.
// Runtime plaintext stays strictly inside this private module closure.

import { Capacitor, registerPlugin } from '@capacitor/core';
import {
  createPasswordVerifier,
  normalizeEncryptionPassword,
  timingSafeEqualBytes,
  verifyPasswordAgainstVerifier,
} from './crypto';

interface SecureSecretPlugin {
  setSecret(options: { key: string; value: string }): Promise<{ ok: boolean; error?: string }>;
  getSecret(options: { key: string }): Promise<{
    ok: boolean;
    found: boolean;
    value?: string;
    corrupted?: boolean;
    error?: string;
  }>;
  deleteSecret(options: { key: string }): Promise<{ ok: boolean }>;
  hasSecret(options: { key: string }): Promise<{ ok: boolean; exists: boolean }>;
}

const SecureSecretNative = registerPlugin<SecureSecretPlugin>('SecureSecretNative');

const SECRET_KEY_ENCRYPTION_PASSWORD = 'encryption_password';
const VERIFIER_STORAGE_KEY = 'feiread_enc_verifier_v1';
const LEGACY_WEBDAV_STORAGE_KEY = 'feiread_webdav_v1';
const WEB_KEYSTORE_DB_NAME = 'feiread_keystore_v1';
const WEB_KEYSTORE_STORE = 'keystore';
const WEB_MASTER_KEY_ID = 'master_aes_gcm_key_v1';
const WEB_SECRET_PREFIX = 'secret_';

export const MIN_ENCRYPTION_PASSWORD_LENGTH = 6;

// Private in-memory secret closure (never exposed in React state or localStorage)
let runtimeEncryptionPassword = '';
let encryptionPasswordEpoch = 0;
let initialized = false;
let initPromise: Promise<{ hasPassword: boolean; migratedLegacy: boolean }> | null = null;

function isNativeSecureSecretAvailable(): boolean {
  try {
    return (
      Capacitor.isNativePlatform() &&
      Capacitor.isPluginAvailable('SecureSecretNative')
    );
  } catch {
    return false;
  }
}

function openWebKeystoreDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(WEB_KEYSTORE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(WEB_KEYSTORE_STORE)) {
        db.createObjectStore(WEB_KEYSTORE_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open keystore DB'));
  });
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await openWebKeystoreDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(WEB_KEYSTORE_STORE, 'readonly');
    const store = tx.objectStore(WEB_KEYSTORE_STORE);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await openWebKeystoreDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(WEB_KEYSTORE_STORE, 'readwrite');
    const store = tx.objectStore(WEB_KEYSTORE_STORE);
    store.put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(key: string): Promise<void> {
  const db = await openWebKeystoreDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(WEB_KEYSTORE_STORE, 'readwrite');
    const store = tx.objectStore(WEB_KEYSTORE_STORE);
    store.delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getOrCreateWebMasterKey(): Promise<CryptoKey> {
  const existing = await idbGet<CryptoKey>(WEB_MASTER_KEY_ID);
  if (existing) return existing;
  // Non-extractable AES-256-GCM key stored in IndexedDB (raw key material cannot be exported via JS)
  const key = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  await idbSet(WEB_MASTER_KEY_ID, key);
  return key;
}

interface WrappedWebSecret {
  v: 1;
  iv: number[];
  ct: number[];
}

async function webSetSecret(name: string, value: string): Promise<void> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    return;
  }
  const key = await getOrCreateWebMasterKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(value);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    plain as BufferSource
  );
  const wrapped: WrappedWebSecret = {
    v: 1,
    iv: Array.from(iv),
    ct: Array.from(new Uint8Array(ctBuf)),
  };
  await idbSet(WEB_SECRET_PREFIX + name, wrapped);
}

async function webGetSecret(name: string): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    return null;
  }
  try {
    const wrapped = await idbGet<WrappedWebSecret>(WEB_SECRET_PREFIX + name);
    if (!wrapped || wrapped.v !== 1 || !Array.isArray(wrapped.iv) || !Array.isArray(wrapped.ct)) {
      return null;
    }
    const key = await idbGet<CryptoKey>(WEB_MASTER_KEY_ID);
    if (!key) return null;
    const iv = new Uint8Array(wrapped.iv);
    const ct = new Uint8Array(wrapped.ct);
    const plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      ct as BufferSource
    );
    return new TextDecoder().decode(plainBuf);
  } catch {
    return null;
  }
}

async function webDeleteSecret(name: string): Promise<void> {
  try {
    await idbDelete(WEB_SECRET_PREFIX + name);
  } catch {
    // ignore
  }
}

async function persistSecretToStore(name: string, value: string): Promise<boolean> {
  if (isNativeSecureSecretAvailable()) {
    try {
      const res = await SecureSecretNative.setSecret({ key: name, value });
      if (res.ok) {
        await webDeleteSecret(name);
        return true;
      }
    } catch {
      // Fall through to WebCrypto keystore backup if native plugin fails transiently
    }
    try {
      await SecureSecretNative.deleteSecret({ key: name });
    } catch {
      // ignore
    }
  }
  try {
    await webSetSecret(name, value);
    return true;
  } catch {
    return false;
  }
}

async function readSecretFromStore(name: string): Promise<string | null> {
  if (isNativeSecureSecretAvailable()) {
    try {
      const res = await SecureSecretNative.getSecret({ key: name });
      if (res.ok && res.found && typeof res.value === 'string') {
        return res.value;
      }
      if (!res.ok || res.corrupted) {
        try {
          await SecureSecretNative.deleteSecret({ key: name });
        } catch {
          // ignore
        }
      }
    } catch {
      // Fallback check below
    }
  }
  return webGetSecret(name);
}

async function deleteSecretFromStore(name: string): Promise<void> {
  if (isNativeSecureSecretAvailable()) {
    try {
      await SecureSecretNative.deleteSecret({ key: name });
    } catch {
      // ignore
    }
  }
  await webDeleteSecret(name);
}

function readAndScrubLegacyWebDavEncryptionPassword(): string {
  try {
    const raw = localStorage.getItem(LEGACY_WEBDAV_STORAGE_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return '';
    const legacyPwd =
      typeof parsed.encryptionPassword === 'string'
        ? normalizeEncryptionPassword(parsed.encryptionPassword)
        : '';
    if ('encryptionPassword' in parsed && parsed.encryptionPassword !== '') {
      // Scrub plaintext encryptionPassword from localStorage immediately
      const cleaned = { ...parsed };
      delete cleaned.encryptionPassword;
      localStorage.setItem(LEGACY_WEBDAV_STORAGE_KEY, JSON.stringify(cleaned));
    }
    return legacyPwd;
  } catch {
    return '';
  }
}

function scrubLegacyLocalStorageEncryptionPassword(): void {
  try {
    const raw = localStorage.getItem(LEGACY_WEBDAV_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return;
    if ('encryptionPassword' in parsed) {
      const cleaned = { ...parsed };
      delete cleaned.encryptionPassword;
      localStorage.setItem(LEGACY_WEBDAV_STORAGE_KEY, JSON.stringify(cleaned));
    }
  } catch {
    // ignore
  }
}

function loadStoredVerifier(): string {
  try {
    return localStorage.getItem(VERIFIER_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function saveStoredVerifier(verifier: string): void {
  try {
    if (verifier) {
      localStorage.setItem(VERIFIER_STORAGE_KEY, verifier);
    } else {
      localStorage.removeItem(VERIFIER_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

/**
 * Initialize secure secret storage on app startup.
 * Must run BEFORE IndexedDB body hydration and localFs decryption so encrypted docs decrypt seamlessly.
 */
export function initSecureSecretStore(): Promise<{ hasPassword: boolean; migratedLegacy: boolean }> {
  if (initialized) {
    return Promise.resolve({
      hasPassword: Boolean(runtimeEncryptionPassword),
      migratedLegacy: false,
    });
  }
  if (initPromise) return initPromise;

  initPromise = (async () => {
    let migratedLegacy = false;
    const existing = await readSecretFromStore(SECRET_KEY_ENCRYPTION_PASSWORD);
    const normalizedExisting = normalizeEncryptionPassword(existing || '');

    if (normalizedExisting) {
      runtimeEncryptionPassword = normalizedExisting;
      scrubLegacyLocalStorageEncryptionPassword();
      if (!loadStoredVerifier()) {
        try {
          const v = await createPasswordVerifier(normalizedExisting);
          saveStoredVerifier(v);
        } catch {
          // ignore
        }
      }
      initialized = true;
      return { hasPassword: true, migratedLegacy: false };
    }

    // One-time migration from legacy plaintext localStorage['feiread_webdav_v1'].encryptionPassword
    const legacyPwd = readAndScrubLegacyWebDavEncryptionPassword();
    if (legacyPwd) {
      runtimeEncryptionPassword = legacyPwd;
      migratedLegacy = true;
      await persistSecretToStore(SECRET_KEY_ENCRYPTION_PASSWORD, legacyPwd);
      try {
        const v = await createPasswordVerifier(legacyPwd);
        saveStoredVerifier(v);
      } catch {
        // ignore
      }
      initialized = true;
      return { hasPassword: true, migratedLegacy: true };
    }

    // No valid secret found in native Keystore, WebCrypto keystore, or legacy storage:
    // scrub any orphaned localStorage verifier so fresh-install / post-reset state stays clean.
    saveStoredVerifier('');
    scrubLegacyLocalStorageEncryptionPassword();
    initialized = true;
    return { hasPassword: false, migratedLegacy: false };
  })();

  return initPromise;
}

export function hasEncryptionPassword(): boolean {
  return Boolean(runtimeEncryptionPassword);
}

export function getRuntimeEncryptionPassword(): string {
  return runtimeEncryptionPassword;
}

export function getEncryptionPasswordEpoch(): number {
  return encryptionPasswordEpoch;
}

export async function verifyEncryptionPassword(candidate: string): Promise<boolean> {
  const normalized = normalizeEncryptionPassword(candidate);
  if (!normalized) return false;
  const storedVerifier = loadStoredVerifier();
  if (storedVerifier) {
    const ok = await verifyPasswordAgainstVerifier(normalized, storedVerifier);
    if (ok) return true;
  }
  if (!runtimeEncryptionPassword) return false;
  const a = new TextEncoder().encode(normalized);
  const b = new TextEncoder().encode(runtimeEncryptionPassword);
  return timingSafeEqualBytes(a, b);
}

export function validateNewEncryptionPasswordInput(rawPassword: string): string | null {
  if (!rawPassword) {
    return `加密密码至少需要 ${MIN_ENCRYPTION_PASSWORD_LENGTH} 位字符`;
  }
  if (rawPassword !== rawPassword.trim()) {
    return '加密密码首尾不能包含空格';
  }
  if (rawPassword.length < MIN_ENCRYPTION_PASSWORD_LENGTH) {
    return `加密密码至少需要 ${MIN_ENCRYPTION_PASSWORD_LENGTH} 位字符`;
  }
  return null;
}

/**
 * Write-only password setter / changer:
 * - First time setup: requires newPassword >= 6 chars (no leading/trailing whitespace).
 * - Changing existing password: requires valid currentPassword + newPassword >= 6 chars.
 * Never returns or echoes the stored password.
 */
export async function saveEncryptionPassword(options: {
  currentPassword?: string;
  newPassword: string;
  forceOverwrite?: boolean;
}): Promise<{ ok: boolean; changed: boolean; error?: string }> {
  await initSecureSecretStore();
  const validationErr = validateNewEncryptionPasswordInput(options.newPassword);
  if (validationErr) {
    return { ok: false, changed: false, error: validationErr };
  }
  const nextPwd = normalizeEncryptionPassword(options.newPassword);

  if (runtimeEncryptionPassword && !options.forceOverwrite) {
    const current = normalizeEncryptionPassword(options.currentPassword || '');
    if (!current) {
      return { ok: false, changed: false, error: '请先输入当前加密密码' };
    }
    const verified = await verifyEncryptionPassword(current);
    if (!verified) {
      return { ok: false, changed: false, error: '当前加密密码不正确' };
    }
    if (current === nextPwd) {
      return { ok: true, changed: false };
    }
  } else if (runtimeEncryptionPassword && options.forceOverwrite) {
    const a = new TextEncoder().encode(runtimeEncryptionPassword);
    const b = new TextEncoder().encode(nextPwd);
    if (timingSafeEqualBytes(a, b)) {
      return { ok: true, changed: false };
    }
  }

  const persisted = await persistSecretToStore(SECRET_KEY_ENCRYPTION_PASSWORD, nextPwd);
  if (!persisted) {
    return { ok: false, changed: false, error: '安全存储写入失败，请重试' };
  }

  try {
    const verifier = await createPasswordVerifier(nextPwd);
    saveStoredVerifier(verifier);
  } catch {
    // Non-fatal if WebCrypto unavailable; runtime check still works
  }

  runtimeEncryptionPassword = nextPwd;
  encryptionPasswordEpoch += 1;
  scrubLegacyLocalStorageEncryptionPassword();

  return { ok: true, changed: true };
}

export async function clearEncryptionPassword(
  options: string | { currentPassword?: string; force?: boolean }
): Promise<{
  ok: boolean;
  cleared: boolean;
  error?: string;
}> {
  await initSecureSecretStore();
  const normalizedOpts =
    typeof options === 'string'
      ? { currentPassword: options, force: false }
      : { currentPassword: options?.currentPassword || '', force: Boolean(options?.force) };

  if (!runtimeEncryptionPassword) {
    await deleteSecretFromStore(SECRET_KEY_ENCRYPTION_PASSWORD);
    saveStoredVerifier('');
    scrubLegacyLocalStorageEncryptionPassword();
    return { ok: true, cleared: false };
  }

  if (!normalizedOpts.force) {
    const current = normalizeEncryptionPassword(normalizedOpts.currentPassword || '');
    if (!current) {
      return { ok: false, cleared: false, error: '请输入当前加密密码' };
    }
    const verified = await verifyEncryptionPassword(current);
    if (!verified) {
      return { ok: false, cleared: false, error: '当前加密密码不正确' };
    }
  }

  await deleteSecretFromStore(SECRET_KEY_ENCRYPTION_PASSWORD);
  saveStoredVerifier('');
  runtimeEncryptionPassword = '';
  encryptionPasswordEpoch += 1;
  scrubLegacyLocalStorageEncryptionPassword();
  return { ok: true, cleared: true };
}

// Hardware-backed / WebCrypto secure storage for online audio transcription token
const SECRET_KEY_ASR_TOKEN = 'asr_service_token';

export async function getStoredAsrToken(): Promise<string> {
  const val = await readSecretFromStore(SECRET_KEY_ASR_TOKEN);
  return typeof val === 'string' ? val.trim() : '';
}

export async function saveStoredAsrToken(token: string): Promise<boolean> {
  const trimmed = (token || '').trim();
  if (!trimmed) {
    await deleteSecretFromStore(SECRET_KEY_ASR_TOKEN);
    return true;
  }
  return persistSecretToStore(SECRET_KEY_ASR_TOKEN, trimmed);
}

export async function clearStoredAsrToken(): Promise<void> {
  await deleteSecretFromStore(SECRET_KEY_ASR_TOKEN);
}

export async function hasStoredAsrToken(): Promise<boolean> {
  const val = await getStoredAsrToken();
  return val.length > 0;
}

// Hardware-backed / WebCrypto secure storage for optional inline translation token
const SECRET_KEY_TRANSLATE_TOKEN = 'translate_service_token';

export async function getStoredTranslateToken(): Promise<string> {
  const val = await readSecretFromStore(SECRET_KEY_TRANSLATE_TOKEN);
  return typeof val === 'string' ? val.trim() : '';
}

export async function saveStoredTranslateToken(token: string): Promise<boolean> {
  const trimmed = (token || '').trim();
  if (!trimmed) {
    await deleteSecretFromStore(SECRET_KEY_TRANSLATE_TOKEN);
    return true;
  }
  return persistSecretToStore(SECRET_KEY_TRANSLATE_TOKEN, trimmed);
}

export async function clearStoredTranslateToken(): Promise<void> {
  await deleteSecretFromStore(SECRET_KEY_TRANSLATE_TOKEN);
}

export async function hasStoredTranslateToken(): Promise<boolean> {
  const val = await getStoredTranslateToken();
  return val.length > 0;
}

// Hardware-backed / WebCrypto secure storage for AI Read-Aloud (TTS) API keys
const SECRET_KEY_TTS_AZURE = 'tts_azure_speech_key';
const SECRET_KEY_TTS_SILICONFLOW = 'tts_siliconflow_key';

export async function getStoredTtsAzureKey(): Promise<string> {
  const val = await readSecretFromStore(SECRET_KEY_TTS_AZURE);
  return typeof val === 'string' ? val.trim() : '';
}

export async function saveStoredTtsAzureKey(key: string): Promise<boolean> {
  const trimmed = (key || '').trim();
  if (!trimmed) {
    await deleteSecretFromStore(SECRET_KEY_TTS_AZURE);
    return true;
  }
  return persistSecretToStore(SECRET_KEY_TTS_AZURE, trimmed);
}

export async function clearStoredTtsAzureKey(): Promise<void> {
  await deleteSecretFromStore(SECRET_KEY_TTS_AZURE);
}

export async function hasStoredTtsAzureKey(): Promise<boolean> {
  const val = await getStoredTtsAzureKey();
  return val.length > 0;
}

export async function getStoredTtsSiliconFlowKey(): Promise<string> {
  const val = await readSecretFromStore(SECRET_KEY_TTS_SILICONFLOW);
  return typeof val === 'string' ? val.trim() : '';
}

export async function saveStoredTtsSiliconFlowKey(key: string): Promise<boolean> {
  const trimmed = (key || '').trim();
  if (!trimmed) {
    await deleteSecretFromStore(SECRET_KEY_TTS_SILICONFLOW);
    return true;
  }
  return persistSecretToStore(SECRET_KEY_TTS_SILICONFLOW, trimmed);
}

export async function clearStoredTtsSiliconFlowKey(): Promise<void> {
  await deleteSecretFromStore(SECRET_KEY_TTS_SILICONFLOW);
}

export async function hasStoredTtsSiliconFlowKey(): Promise<boolean> {
  const val = await getStoredTtsSiliconFlowKey();
  return val.length > 0;
}

/**
 * Non-secret verifier hash (never the encryption password itself) so backups can
 * validate a user's re-entered password after restoring onto a new device.
 */
export function getEncryptionPasswordVerifier(): string {
  return loadStoredVerifier();
}

export function restoreEncryptionPasswordVerifier(verifier: string): void {
  const trimmed = (verifier || '').trim();
  if (!trimmed) return;
  // Never overwrite an active local password's verifier
  if (runtimeEncryptionPassword) return;
  saveStoredVerifier(trimmed);
}
