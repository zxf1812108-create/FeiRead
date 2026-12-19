import { Capacitor, PluginListenerHandle, registerPlugin } from '@capacitor/core';
import { DEFAULT_LAN_WEBDAV_PATH, sanitizeLanWebDavPath } from './storage';

export interface LanWebDavRenameRecord {
  from: string;
  to: string;
}

export interface LanWebDavChangeEvent {
  changedAt: number;
  renames?: LanWebDavRenameRecord[];
  touchedPaths?: string[];
}

export interface LanWebDavActivityEvent {
  writeBusy: boolean;
  activeLocks: number;
  lastWriteAt: number;
}

export interface LanWebDavKeepAliveStatus {
  ignoringBatteryOptimizations: boolean;
}

export interface LanWebDavStoppedEvent {
  reason: 'wifi_changed' | 'idle_timeout' | 'manual' | string;
  stoppedAt: number;
}

export interface LanWebDavStatus {
  running: boolean;
  url: string;
  ipUrl?: string;
  mdnsHost?: string;
  mdnsActive?: boolean;
  ip?: string;
  port?: number;
  basePath?: string;
  writeBusy?: boolean;
  lastWriteAt?: number;
  activeLocks?: number;
  ignoringBatteryOptimizations?: boolean;
}

interface LanWebDavNativePlugin {
  start(options: {
    port?: number;
    basePath: string;
    hiddenPaths?: string[];
  }): Promise<{
    ok: boolean;
    running: boolean;
    url?: string;
    ipUrl?: string;
    mdnsHost?: string;
    mdnsActive?: boolean;
    ip?: string;
    port?: number;
    basePath?: string;
    ignoringBatteryOptimizations?: boolean;
    error?: string;
  }>;
  stop(): Promise<{ ok: boolean }>;
  updateHiddenPaths(options: { hiddenPaths: string[] }): Promise<{ ok: boolean }>;
  getStatus(): Promise<{
    running: boolean;
    url?: string;
    ipUrl?: string;
    mdnsHost?: string;
    mdnsActive?: boolean;
    ip?: string;
    port?: number;
    basePath?: string;
    writeBusy?: boolean;
    lastWriteAt?: number;
    activeLocks?: number;
    ignoringBatteryOptimizations?: boolean;
  }>;
  getKeepAliveStatus(): Promise<{
    ignoringBatteryOptimizations?: boolean;
  }>;
  requestIgnoreBatteryOptimizations(): Promise<{ ignoring?: boolean; opened?: boolean }>;
  addListener(
    eventName: 'webdavChanged',
    listenerFunc: (event: LanWebDavChangeEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'webdavActivity',
    listenerFunc: (event: LanWebDavActivityEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'webdavStopped',
    listenerFunc: (event: LanWebDavStoppedEvent) => void
  ): Promise<PluginListenerHandle>;
}

const LanWebDavNative = registerPlugin<LanWebDavNativePlugin>('LanWebDavNative');

export const DEFAULT_LAN_WEBDAV_PORT = 8898;
const WRITE_COOLDOWN_MS = 1600;

let cachedWriteBusy = false;
let cachedLastWriteAt = 0;

export function isLanWebDavNativeAvailable(): boolean {
  try {
    return (
      Capacitor.isNativePlatform() &&
      typeof Capacitor.isPluginAvailable === 'function' &&
      Capacitor.isPluginAvailable('LanWebDavNative')
    );
  } catch {
    return false;
  }
}

export function isLanWebDavWriteBusyNow(): boolean {
  if (cachedWriteBusy) return true;
  if (cachedLastWriteAt > 0 && Date.now() - cachedLastWriteAt < WRITE_COOLDOWN_MS) {
    return true;
  }
  return false;
}

export async function startLanWebDavServer(options?: {
  basePath?: string;
  hiddenPaths?: string[];
  port?: number;
}): Promise<LanWebDavStatus> {
  if (!isLanWebDavNativeAvailable()) {
    throw new Error('局域网网络磁盘仅支持在 Android 手机端使用');
  }
  const cleanPath = sanitizeLanWebDavPath(options?.basePath || DEFAULT_LAN_WEBDAV_PATH) || DEFAULT_LAN_WEBDAV_PATH;

  const res = await LanWebDavNative.start({
    port: options?.port ?? DEFAULT_LAN_WEBDAV_PORT,
    basePath: cleanPath,
    hiddenPaths: options?.hiddenPaths ?? [],
  });

  if (!res?.ok || !res.running || !res.url) {
    throw new Error(res?.error || '启动局域网网络磁盘失败，请确认手机已连接 Wi-Fi 且已绑定本地目录');
  }

  cachedWriteBusy = false;
  cachedLastWriteAt = 0;

  return {
    running: true,
    url: res.url,
    ipUrl: res.ipUrl || res.url,
    mdnsHost: res.mdnsHost,
    mdnsActive: Boolean(res.mdnsActive),
    ip: res.ip,
    port: res.port,
    basePath: res.basePath || cleanPath,
    writeBusy: false,
    lastWriteAt: 0,
    activeLocks: 0,
    ignoringBatteryOptimizations: res.ignoringBatteryOptimizations ?? true,
  };
}

export async function stopLanWebDavServer(): Promise<void> {
  cachedWriteBusy = false;
  cachedLastWriteAt = 0;
  if (!isLanWebDavNativeAvailable()) return;
  try {
    await LanWebDavNative.stop();
  } catch {
    // ignore stop errors on teardown
  }
}

export async function updateLanWebDavHiddenPaths(hiddenPaths: string[]): Promise<void> {
  if (!isLanWebDavNativeAvailable()) return;
  try {
    await LanWebDavNative.updateHiddenPaths({ hiddenPaths });
  } catch {
    // ignore transient native errors
  }
}

export async function getLanWebDavStatus(): Promise<LanWebDavStatus> {
  if (!isLanWebDavNativeAvailable()) {
    return {
      running: false,
      url: '',
      ipUrl: '',
      mdnsActive: false,
      ignoringBatteryOptimizations: true,
    };
  }
  try {
    const res = await LanWebDavNative.getStatus();
    if (typeof res.writeBusy === 'boolean') {
      cachedWriteBusy = res.writeBusy;
    }
    if (typeof res.lastWriteAt === 'number' && res.lastWriteAt > 0) {
      cachedLastWriteAt = Math.max(cachedLastWriteAt, res.lastWriteAt);
    }
    return {
      running: Boolean(res?.running),
      url: res?.url || '',
      ipUrl: res?.ipUrl || '',
      mdnsHost: res?.mdnsHost,
      mdnsActive: Boolean(res?.mdnsActive),
      ip: res?.ip,
      port: res?.port,
      basePath: res?.basePath,
      writeBusy: Boolean(res?.writeBusy),
      lastWriteAt: res?.lastWriteAt ?? 0,
      activeLocks: res?.activeLocks ?? 0,
      ignoringBatteryOptimizations:
        typeof res?.ignoringBatteryOptimizations === 'boolean'
          ? res.ignoringBatteryOptimizations
          : true,
    };
  } catch {
    return {
      running: false,
      url: '',
      ipUrl: '',
      mdnsActive: false,
      ignoringBatteryOptimizations: true,
    };
  }
}

export async function getLanWebDavKeepAliveStatus(): Promise<LanWebDavKeepAliveStatus> {
  if (!isLanWebDavNativeAvailable()) {
    return { ignoringBatteryOptimizations: true };
  }
  try {
    const res = await LanWebDavNative.getKeepAliveStatus();
    return {
      ignoringBatteryOptimizations:
        typeof res?.ignoringBatteryOptimizations === 'boolean'
          ? res.ignoringBatteryOptimizations
          : true,
    };
  } catch {
    return { ignoringBatteryOptimizations: true };
  }
}

export async function requestLanWebDavIgnoreBatteryOptimizations(): Promise<{
  ignoring: boolean;
  opened: boolean;
}> {
  if (!isLanWebDavNativeAvailable()) {
    return { ignoring: true, opened: false };
  }
  try {
    const res = await LanWebDavNative.requestIgnoreBatteryOptimizations();
    return {
      ignoring: Boolean(res?.ignoring),
      opened: Boolean(res?.opened),
    };
  } catch {
    return { ignoring: false, opened: false };
  }
}

export function subscribeLanWebDavChanges(
  enabled: boolean,
  onChange: (event: LanWebDavChangeEvent) => void
): () => void {
  if (!enabled || !isLanWebDavNativeAvailable()) return () => {};

  let disposed = false;
  let changeHandle: PluginListenerHandle | null = null;
  let activityHandle: PluginListenerHandle | null = null;

  void LanWebDavNative.addListener('webdavActivity', (event) => {
    if (disposed) return;
    cachedWriteBusy = Boolean(event?.writeBusy);
    if (typeof event?.lastWriteAt === 'number' && event.lastWriteAt > 0) {
      cachedLastWriteAt = Math.max(cachedLastWriteAt, event.lastWriteAt);
    }
  }).then((h) => {
    if (disposed) {
      void h.remove();
    } else {
      activityHandle = h;
    }
  });

  void LanWebDavNative.addListener('webdavChanged', (event) => {
    if (disposed) return;
    cachedWriteBusy = false;
    onChange({
      changedAt: event?.changedAt || Date.now(),
      renames: Array.isArray(event?.renames) ? event.renames : [],
      touchedPaths: Array.isArray(event?.touchedPaths) ? event.touchedPaths : [],
    });
  }).then((h) => {
    if (disposed) {
      void h.remove();
    } else {
      changeHandle = h;
    }
  });

  return () => {
    disposed = true;
    if (changeHandle) {
      void changeHandle.remove();
      changeHandle = null;
    }
    if (activityHandle) {
      void activityHandle.remove();
      activityHandle = null;
    }
  };
}

export function subscribeLanWebDavStopped(
  enabled: boolean,
  onStopped: (event: LanWebDavStoppedEvent) => void
): () => void {
  if (!enabled || !isLanWebDavNativeAvailable()) return () => {};

  let disposed = false;
  let stopHandle: PluginListenerHandle | null = null;

  void LanWebDavNative.addListener('webdavStopped', (event) => {
    if (disposed) return;
    cachedWriteBusy = false;
    cachedLastWriteAt = 0;
    onStopped({
      reason: event?.reason || 'manual',
      stoppedAt: event?.stoppedAt || Date.now(),
    });
  }).then((h) => {
    if (disposed) {
      void h.remove();
    } else {
      stopHandle = h;
    }
  });

  return () => {
    disposed = true;
    if (stopHandle) {
      void stopHandle.remove();
      stopHandle = null;
    }
  };
}

export function buildWindowsMountCommand(url: string, driveLetter = 'W:'): string {
  const normalizedUrl = url.replace(/\/+$/, '');
  return `net use ${driveLetter} ${normalizedUrl} /persistent:yes`;
}

export function buildWindowsUnmountCommand(driveLetter = 'W:'): string {
  return `net use ${driveLetter} /delete`;
}
