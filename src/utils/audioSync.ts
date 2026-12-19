import { SyncedAudioCalibrationAnchor } from '../types';

export interface SyncedAudioState {
  audioTimeSec?: number;
  audioTrackIndex?: number;
  audioTrackTimeSec?: number;
  audioPlaybackRate?: number;
  audioCalibrationAnchors?: SyncedAudioCalibrationAnchor[];
  audioUpdatedAt?: number;
}

const MAX_SYNCED_CALIBRATION_ANCHORS = 32;

export function roundAudioSec(sec: number | undefined | null): number | undefined {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) return undefined;
  return Math.round(sec * 10) / 10;
}

export function roundPlaybackRate(rate: number | undefined | null): number | undefined {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0.5 || rate > 3) {
    return undefined;
  }
  return Math.round(rate * 100) / 100;
}

export function sanitizeAudioCalibrationAnchors(
  raw: SyncedAudioCalibrationAnchor[] | undefined | null,
  stripAnchorText = false
): SyncedAudioCalibrationAnchor[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const seen = new Set<string>();
  const out: SyncedAudioCalibrationAnchor[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : '';
    const charOffset =
      typeof item.charOffset === 'number' && Number.isFinite(item.charOffset)
        ? Math.max(0, Math.round(item.charOffset))
        : -1;
    const timeSec = roundAudioSec(item.timeSec);
    if (!id || charOffset < 0 || timeSec === undefined || seen.has(id)) continue;
    seen.add(id);
    const cleanAnchorText =
      !stripAnchorText && typeof item.anchorText === 'string' && item.anchorText.trim()
        ? item.anchorText.trim().slice(0, 64)
        : undefined;
    out.push({
      id,
      charOffset,
      timeSec,
      ...(cleanAnchorText ? { anchorText: cleanAnchorText } : {}),
      createdAt:
        typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) && item.createdAt > 0
          ? Math.round(item.createdAt)
          : 0,
    });
    if (out.length >= MAX_SYNCED_CALIBRATION_ANCHORS) break;
  }
  if (out.length === 0) return undefined;
  out.sort((a, b) => a.charOffset - b.charOffset || a.timeSec - b.timeSec);
  return out;
}

export function extractSyncedAudioFields(
  source: SyncedAudioState | null | undefined,
  encrypted = false
): SyncedAudioState {
  if (!source) return {};
  const audioUpdatedAt =
    typeof source.audioUpdatedAt === 'number' &&
    Number.isFinite(source.audioUpdatedAt) &&
    source.audioUpdatedAt > 0
      ? Math.round(source.audioUpdatedAt)
      : undefined;
  const audioTimeSec = roundAudioSec(source.audioTimeSec);
  const audioTrackIndex =
    typeof source.audioTrackIndex === 'number' &&
    Number.isFinite(source.audioTrackIndex) &&
    source.audioTrackIndex >= 0
      ? Math.round(source.audioTrackIndex)
      : undefined;
  const audioTrackTimeSec = roundAudioSec(source.audioTrackTimeSec);
  const audioPlaybackRate = roundPlaybackRate(source.audioPlaybackRate);
  const audioCalibrationAnchors = sanitizeAudioCalibrationAnchors(
    source.audioCalibrationAnchors,
    encrypted
  );

  const hasAny =
    audioUpdatedAt !== undefined ||
    (audioTimeSec !== undefined && audioTimeSec > 0) ||
    (audioTrackIndex !== undefined && audioTrackIndex > 0) ||
    (audioTrackTimeSec !== undefined && audioTrackTimeSec > 0) ||
    (audioPlaybackRate !== undefined && audioPlaybackRate !== 1) ||
    Boolean(audioCalibrationAnchors && audioCalibrationAnchors.length > 0);

  if (!hasAny) return {};
  return {
    ...(audioTimeSec !== undefined ? { audioTimeSec } : {}),
    ...(audioTrackIndex !== undefined ? { audioTrackIndex } : {}),
    ...(audioTrackTimeSec !== undefined ? { audioTrackTimeSec } : {}),
    ...(audioPlaybackRate !== undefined ? { audioPlaybackRate } : {}),
    ...(audioCalibrationAnchors ? { audioCalibrationAnchors } : {}),
    ...(audioUpdatedAt !== undefined ? { audioUpdatedAt } : {}),
  };
}

export function audioStateSignature(state: SyncedAudioState | null | undefined): string {
  if (!state) return '';
  const ts =
    typeof state.audioUpdatedAt === 'number' && Number.isFinite(state.audioUpdatedAt)
      ? Math.round(state.audioUpdatedAt)
      : 0;
  const time = roundAudioSec(state.audioTimeSec) ?? 0;
  const trackIdx =
    typeof state.audioTrackIndex === 'number' && Number.isFinite(state.audioTrackIndex)
      ? Math.max(0, Math.round(state.audioTrackIndex))
      : 0;
  const trackTime = roundAudioSec(state.audioTrackTimeSec) ?? 0;
  const rate = roundPlaybackRate(state.audioPlaybackRate) ?? 1;
  const anchors = sanitizeAudioCalibrationAnchors(state.audioCalibrationAnchors, true) || [];
  if (ts <= 0 && time <= 0 && trackIdx <= 0 && trackTime <= 0 && rate === 1 && anchors.length === 0) {
    return '';
  }
  const anchorSig = anchors.map((a) => `${a.id}:${a.charOffset}:${a.timeSec}`).join(',');
  return `${ts}|${time}|${trackIdx}|${trackTime}|${rate}|${anchorSig}`;
}

export function mergeSyncedAudioState(
  local: SyncedAudioState | null | undefined,
  remote: SyncedAudioState | null | undefined,
  encrypted = false
): {
  winner: 'none' | 'local' | 'remote';
  merged: SyncedAudioState;
} {
  const cleanLocal = extractSyncedAudioFields(local, encrypted);
  const cleanRemote = extractSyncedAudioFields(remote, encrypted);
  const localSig = audioStateSignature(cleanLocal);
  const remoteSig = audioStateSignature(cleanRemote);
  if (!localSig && !remoteSig) {
    return { winner: 'none', merged: {} };
  }
  if (localSig === remoteSig) {
    return { winner: 'none', merged: cleanLocal };
  }

  const localTs = cleanLocal.audioUpdatedAt ?? 0;
  const remoteTs = cleanRemote.audioUpdatedAt ?? 0;

  if (remoteTs > localTs) {
    return { winner: 'remote', merged: cleanRemote };
  }
  if (localTs > remoteTs) {
    return { winner: 'local', merged: cleanLocal };
  }

  // Fallback when timestamps are tied (e.g. legacy 0): prefer non-empty / further time
  const localTime = cleanLocal.audioTimeSec ?? 0;
  const remoteTime = cleanRemote.audioTimeSec ?? 0;
  if (remoteTime > localTime || (!localSig && remoteSig)) {
    return { winner: 'remote', merged: cleanRemote };
  }
  if (localTime > remoteTime || (localSig && !remoteSig)) {
    return { winner: 'local', merged: cleanLocal };
  }
  return { winner: 'none', merged: cleanLocal };
}
