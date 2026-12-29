import { RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArticleDoc } from '../types';
import { MinimalDocViewHandle } from '../components/MinimalDocView';
import {
  audioTimeToCharOffset,
  AudioTrackItem,
  charOffsetToAudioTime,
  DocAudioBinding,
  estimateTypicalSentenceDurationSec,
  formatTrackShortTitle,
  getActiveSubtitleAnchorRange,
  getBindingTracks,
  getVirtualTimeline,
  isMultiTrackBinding,
  resolveAlignTargetCharOffset,
  seekRelativeSnappedToSentenceStart,
  stepAudioBySentence,
  trackPosToVirtualTime,
  tryAppendPageTurnCalibration,
  upsertCalibrationAnchor,
  virtualTimeToTrackPos,
} from '../utils/audioAlignment';
import {
  deleteDocAudioBinding,
  getDocAudioBinding,
  getWebAudioBlob,
  saveDocAudioBinding,
} from '../utils/audioStorage';
import {
  audioPlayerController,
  findNativeNearestSilence,
  isNativeAudioAvailable,
  probeNativeAudioDuration,
  probeWebAudioDuration,
  stepAudioSentenceBySpeechPause,
} from '../utils/audioPlayer';

import { extractSyncedAudioFields, SyncedAudioState } from '../utils/audioSync';
import { runAiAudioAlignmentForBinding } from '../utils/aiAudioAlign';

interface UseDocAudioPlayerOptions {
  mainView: 'tree' | 'doc';
  doc: ArticleDoc | null;
  docViewRef: RefObject<MinimalDocViewHandle | null>;
  readingInterrupted?: boolean;
  onToast: (msg: string, durationMs?: number) => void;
  onBindingListChanged?: () => void;
  onAudioStateSyncUpdate?: (docId: string, state: SyncedAudioState) => void;
  onAudioUserActivity?: () => void;
}

function getTrackSourceKey(
  docId: string,
  sourceType: 'android-saf' | 'web-idb',
  track: AudioTrackItem,
  boundAt: number
): string {
  if (sourceType === 'android-saf') {
    return `saf:${track.uri || ''}`;
  }
  const blobKey = track.webBlobKey || docId;
  return `web:${blobKey}:${boundAt}`;
}

export function useDocAudioPlayer({
  mainView,
  doc,
  docViewRef,
  readingInterrupted = false,
  onToast,
  onBindingListChanged,
  onAudioStateSyncUpdate,
  onAudioUserActivity,
}: UseDocAudioPlayerOptions) {
  const [binding, setBinding] = useState<DocAudioBinding | null>(null);
  const [showBindModal, setShowBindModal] = useState(false);
  const [showMiniBar, setShowMiniBar] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [audioBusy, setAudioBusy] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [activeTrackIndex, setActiveTrackIndex] = useState(0);

  const docRef = useRef<ArticleDoc | null>(doc);
  docRef.current = doc;
  const bindingRef = useRef<DocAudioBinding | null>(binding);
  bindingRef.current = binding;
  const mainViewRef = useRef(mainView);
  mainViewRef.current = mainView;
  const readingInterruptedRef = useRef(readingInterrupted);
  readingInterruptedRef.current = readingInterrupted;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const activeTrackIndexRef = useRef(activeTrackIndex);
  activeTrackIndexRef.current = activeTrackIndex;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const onBindingListChangedRef = useRef(onBindingListChanged);
  onBindingListChangedRef.current = onBindingListChanged;
  const onAudioStateSyncUpdateRef = useRef(onAudioStateSyncUpdate);
  onAudioStateSyncUpdateRef.current = onAudioStateSyncUpdate;
  const onAudioUserActivityRef = useRef(onAudioUserActivity);
  onAudioUserActivityRef.current = onAudioUserActivity;

  const lastSavedTimeAtRef = useRef(0);
  const lastPageTurnAtRef = useRef(0);
  const manualPauseInFlightRef = useRef(false);
  const autoAdvancingRef = useRef(false);
  const probeSessionRef = useRef(0);
  const stepSentenceSeqRef = useRef(0);
  const seekBurstRef = useRef<{ rawBaseSec: number; lastTapAt: number }>({
    rawBaseSec: 0,
    lastTapAt: 0,
  });
  const sentenceBurstRef = useRef<{
    sentenceIndex?: number;
    rawTimeSec: number;
    lastTapAt: number;
  }>({
    rawTimeSec: 0,
    lastTapAt: 0,
  });
  const [seekFollowNonce, setSeekFollowNonce] = useState(0);
  const currentTimeSecRef = useRef(currentTimeSec);
  currentTimeSecRef.current = currentTimeSec;
  const pendingUserSeekLockRef = useRef<{
    until: number;
    targetVirtualSec: number;
  } | null>(null);
  const pendingAlignCalRef = useRef<{
    docId: string;
    charOffset: number;
    initialTargetSec: number;
    alignedAtMs: number;
    adjusted: boolean;
    lastAdjustedAtMs: number;
    settledVirtualSec: number;
  } | null>(null);
  const skipNextPageTurnCalAfterAlignRef = useRef<{
    docId: string;
    alignedAtMs: number;
  } | null>(null);
  const [aiAlignModalOpen, setAiAlignModalOpen] = useState(false);
  const [aiAlignRunning, setAiAlignRunning] = useState(false);
  const [aiAlignProgressText, setAiAlignProgressText] = useState('');
  const [aiAlignError, setAiAlignError] = useState<string | null>(null);
  const aiAlignAbortRef = useRef<AbortController | null>(null);

  const emitAudioSyncState = useCallback((updated: DocAudioBinding, updatedAt: number) => {
    const syncPayload = extractSyncedAudioFields(
      {
        audioTimeSec: updated.lastAudioTimeSec ?? 0,
        audioTrackIndex: updated.activeTrackIndex ?? 0,
        audioTrackTimeSec: updated.activeTrackTimeSec ?? updated.lastAudioTimeSec ?? 0,
        audioPlaybackRate: updated.playbackRate ?? 1,
        audioCalibrationAnchors: updated.calibrationAnchors,
        audioUpdatedAt: updatedAt,
      },
      Boolean(docRef.current?.encrypted)
    );
    if (syncPayload.audioUpdatedAt) {
      onAudioStateSyncUpdateRef.current?.(updated.docId, syncPayload);
    }
  }, []);

  const applySyncedDocAudioToBinding = useCallback(
    (found: DocAudioBinding, targetDoc: ArticleDoc | null): { binding: DocAudioBinding; updatedFromDoc: boolean } => {
      if (!targetDoc || !targetDoc.audioUpdatedAt) {
        return { binding: found, updatedFromDoc: false };
      }
      const localUpdatedAt = found.updatedAt || 0;
      const shouldAdopt =
        targetDoc.audioUpdatedAt > localUpdatedAt ||
        ((found.lastAudioTimeSec || 0) <= 0.1 && (targetDoc.audioTimeSec || 0) > 0.5);
      if (!shouldAdopt) {
        return { binding: found, updatedFromDoc: false };
      }
      const tracks = getBindingTracks(found);
      const maxTrackIdx = Math.max(0, tracks.length - 1);
      let nextIdx =
        typeof targetDoc.audioTrackIndex === 'number' && Number.isFinite(targetDoc.audioTrackIndex)
          ? Math.max(0, Math.min(maxTrackIdx, Math.round(targetDoc.audioTrackIndex)))
          : 0;
      let nextLocalSec = 0;
      if (tracks.length <= 1) {
        nextIdx = 0;
        nextLocalSec = Math.max(
          0,
          targetDoc.audioTrackTimeSec ?? targetDoc.audioTimeSec ?? found.lastAudioTimeSec ?? 0
        );
      } else if (
        typeof targetDoc.audioTrackIndex === 'number' &&
        targetDoc.audioTrackIndex <= maxTrackIdx &&
        typeof targetDoc.audioTrackTimeSec === 'number'
      ) {
        nextLocalSec = Math.max(0, targetDoc.audioTrackTimeSec);
      } else if (typeof targetDoc.audioTimeSec === 'number' && targetDoc.audioTimeSec >= 0) {
        const mapped = virtualTimeToTrackPos(found, targetDoc.audioTimeSec);
        nextIdx = Math.max(0, Math.min(maxTrackIdx, mapped.trackIndex));
        nextLocalSec = Math.max(0, mapped.trackTimeSec);
      }
      const nextVirtualSec = trackPosToVirtualTime(found, nextIdx, nextLocalSec);
      const nextBinding: DocAudioBinding = {
        ...found,
        activeTrackIndex: nextIdx,
        activeTrackTimeSec: nextLocalSec,
        lastAudioTimeSec: nextVirtualSec,
        playbackRate:
          typeof targetDoc.audioPlaybackRate === 'number' &&
          targetDoc.audioPlaybackRate >= 0.5 &&
          targetDoc.audioPlaybackRate <= 3
            ? targetDoc.audioPlaybackRate
            : found.playbackRate,
        calibrationAnchors:
          Array.isArray(targetDoc.audioCalibrationAnchors) && targetDoc.audioCalibrationAnchors.length > 0
            ? targetDoc.audioCalibrationAnchors
            : found.calibrationAnchors,
        updatedAt: Math.max(localUpdatedAt, targetDoc.audioUpdatedAt),
      };
      return { binding: nextBinding, updatedFromDoc: true };
    },
    []
  );

  const persistProgressSnapshot = useCallback(
    (curBinding: DocAudioBinding, trackIdx: number, localSec: number) => {
      const safeLocal = Math.max(0, Number.isFinite(localSec) ? localSec : 0);
      const virtualSec = trackPosToVirtualTime(curBinding, trackIdx, safeLocal);
      const now = Date.now();
      const updated: DocAudioBinding = {
        ...curBinding,
        activeTrackIndex: trackIdx,
        activeTrackTimeSec: safeLocal,
        lastAudioTimeSec: virtualSec,
        updatedAt: now,
      };
      bindingRef.current = updated;
      void saveDocAudioBinding(updated);
      emitAudioSyncState(updated, now);
      return updated;
    },
    [emitAudioSyncState]
  );

  const applyProbedTrackDuration = useCallback(
    (curBinding: DocAudioBinding, trackIdx: number, realDurSec: number): DocAudioBinding => {
      if (!Number.isFinite(realDurSec) || realDurSec <= 0) return curBinding;
      if (Array.isArray(curBinding.tracks) && curBinding.tracks.length > 0) {
        const prevTrack = curBinding.tracks[trackIdx];
        if (!prevTrack) return curBinding;
        if (prevTrack.durationProbed && Math.abs((prevTrack.durationSec || 0) - realDurSec) <= 1.2) {
          return curBinding;
        }
        const nextTracks = curBinding.tracks.map((t, idx) =>
          idx === trackIdx ? { ...t, durationSec: realDurSec, durationProbed: true } : t
        );
        const tempBinding: DocAudioBinding = { ...curBinding, tracks: nextTracks };
        const tl = getVirtualTimeline(tempBinding);
        const updated: DocAudioBinding = {
          ...tempBinding,
          durationSec: tl.totalDurationSec,
          updatedAt: Date.now(),
        };
        bindingRef.current = updated;
        setBinding(updated);
        setDurationSec(tl.totalDurationSec);
        void saveDocAudioBinding(updated);
        return updated;
      }

      if (Math.abs((curBinding.durationSec || 0) - realDurSec) <= 1.2) {
        return curBinding;
      }
      const updated: DocAudioBinding = {
        ...curBinding,
        durationSec: realDurSec,
        updatedAt: Date.now(),
      };
      bindingRef.current = updated;
      setBinding(updated);
      setDurationSec(realDurSec);
      void saveDocAudioBinding(updated);
      return updated;
    },
    []
  );

  // Progressive background duration probe for multi-track audiobook folders
  useEffect(() => {
    const cur = binding;
    if (!cur || !Array.isArray(cur.tracks) || cur.tracks.length <= 1) {
      return;
    }
    const unprobedIndices: number[] = [];
    cur.tracks.forEach((t, idx) => {
      if (!t.durationProbed || t.durationSec <= 0) {
        unprobedIndices.push(idx);
      }
    });
    if (unprobedIndices.length === 0) return;

    const sessionId = ++probeSessionRef.current;
    const targetDocId = cur.docId;
    const targetBoundAt = cur.boundAt;
    const isNative = cur.sourceType === 'android-saf' && isNativeAudioAvailable();

    const runProbe = async () => {
      let dirtySinceSave = 0;
      for (const idx of unprobedIndices) {
        if (probeSessionRef.current !== sessionId) return;
        const latest = bindingRef.current;
        if (
          !latest ||
          latest.docId !== targetDocId ||
          latest.boundAt !== targetBoundAt ||
          !Array.isArray(latest.tracks)
        ) {
          return;
        }
        const track = latest.tracks[idx];
        if (!track || (track.durationProbed && track.durationSec > 0)) continue;

        let probed = 0;
        try {
          if (isNative && track.uri) {
            probed = await probeNativeAudioDuration(track.uri);
          } else if (latest.sourceType === 'web-idb') {
            const blob = await getWebAudioBlob(track.webBlobKey || latest.docId);
            if (blob) {
              probed = await probeWebAudioDuration(blob);
            }
          }
        } catch {
          probed = 0;
        }

        if (probeSessionRef.current !== sessionId) return;
        const fresh = bindingRef.current;
        if (
          !fresh ||
          fresh.docId !== targetDocId ||
          fresh.boundAt !== targetBoundAt ||
          !Array.isArray(fresh.tracks) ||
          !fresh.tracks[idx]
        ) {
          return;
        }

        const nextTracks = fresh.tracks.map((t, i) =>
          i === idx
            ? {
                ...t,
                durationSec: probed > 0 ? probed : t.durationSec,
                durationProbed: true,
              }
            : t
        );
        const temp: DocAudioBinding = { ...fresh, tracks: nextTracks };
        const tl = getVirtualTimeline(temp);
        const merged: DocAudioBinding = {
          ...temp,
          durationSec: tl.totalDurationSec,
          updatedAt: Date.now(),
        };
        bindingRef.current = merged;
        setBinding(merged);
        setDurationSec(tl.totalDurationSec);
        dirtySinceSave += 1;

        if (dirtySinceSave >= 5) {
          dirtySinceSave = 0;
          void saveDocAudioBinding(merged);
        }

        await new Promise<void>((resolve) => window.setTimeout(resolve, 75));
      }

      if (dirtySinceSave > 0 && probeSessionRef.current === sessionId) {
        const finalBinding = bindingRef.current;
        if (finalBinding && finalBinding.docId === targetDocId && finalBinding.boundAt === targetBoundAt) {
          void saveDocAudioBinding(finalBinding);
        }
      }
    };

    void runProbe();
    return () => {
      if (probeSessionRef.current === sessionId) {
        probeSessionRef.current += 1;
      }
    };
  }, [binding?.docId, binding?.boundAt, binding?.tracks?.length]);

  // Load binding whenever active document changes; persist last time & stop audio if switching away
  useEffect(() => {
    const activeDocId = mainView === 'doc' && doc ? doc.id : null;
    let cancelled = false;
    seekBurstRef.current.lastTapAt = 0;
    sentenceBurstRef.current.lastTapAt = 0;
    pendingAlignCalRef.current = null;
    autoAdvancingRef.current = false;

    const snap = audioPlayerController.getSnapshot();
    if (snap.docId && snap.docId !== activeDocId) {
      const prevBinding = bindingRef.current;
      if (prevBinding && prevBinding.docId === snap.docId && snap.currentTimeSec > 0) {
        persistProgressSnapshot(prevBinding, activeTrackIndexRef.current, snap.currentTimeSec);
      }
      void audioPlayerController.stop();
      setIsPlaying(false);
      setShowMiniBar(false);
      setCurrentTimeSec(0);
      setDurationSec(0);
      setActiveTrackIndex(0);
      activeTrackIndexRef.current = 0;
    }

    if (!activeDocId) {
      setBinding(null);
      setShowBindModal(false);
      setShowMiniBar(false);
      return;
    }

    setShowBindModal(false);
    void getDocAudioBinding(activeDocId).then((found) => {
      if (cancelled) return;
      if (found) {
        const curDoc = docRef.current;
        const reconciled = applySyncedDocAudioToBinding(found, curDoc);
        const effective = reconciled.binding;
        if (reconciled.updatedFromDoc) {
          void saveDocAudioBinding(effective);
        } else if (
          curDoc &&
          !curDoc.audioUpdatedAt &&
          ((effective.lastAudioTimeSec || 0) > 0.5 ||
            (effective.calibrationAnchors && effective.calibrationAnchors.length > 0))
        ) {
          emitAudioSyncState(effective, effective.updatedAt || Date.now());
        }
        setBinding(effective);
        const tracks = getBindingTracks(effective);
        const tl = getVirtualTimeline(effective);
        const savedIdx = Math.max(
          0,
          Math.min(Math.max(0, tracks.length - 1), effective.activeTrackIndex ?? 0)
        );
        const savedLocal =
          typeof effective.activeTrackTimeSec === 'number' && Number.isFinite(effective.activeTrackTimeSec)
            ? Math.max(0, effective.activeTrackTimeSec)
            : tracks.length <= 1
              ? Math.max(0, effective.lastAudioTimeSec || 0)
              : virtualTimeToTrackPos(effective, effective.lastAudioTimeSec || 0).trackTimeSec;
        const savedVirtual = trackPosToVirtualTime(effective, savedIdx, savedLocal);
        setActiveTrackIndex(savedIdx);
        activeTrackIndexRef.current = savedIdx;
        setDurationSec(tl.totalDurationSec || effective.durationSec || 0);
        setCurrentTimeSec(savedVirtual);
      } else {
        setBinding(null);
        setActiveTrackIndex(0);
        activeTrackIndexRef.current = 0;
        setDurationSec(0);
        setCurrentTimeSec(0);
        setShowMiniBar(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [mainView, doc?.id, persistProgressSnapshot, applySyncedDocAudioToBinding, emitAudioSyncState]);

  // Apply synced remote audio progress live if a background sync updates the currently open doc while paused
  useEffect(() => {
    if (mainView !== 'doc' || !doc?.audioUpdatedAt || isPlayingRef.current) return;
    const curBinding = bindingRef.current;
    if (!curBinding || curBinding.docId !== doc.id) return;
    const reconciled = applySyncedDocAudioToBinding(curBinding, doc);
    if (!reconciled.updatedFromDoc) return;
    const nextBinding = reconciled.binding;
    bindingRef.current = nextBinding;
    setBinding(nextBinding);
    void saveDocAudioBinding(nextBinding);
    const nextIdx = nextBinding.activeTrackIndex ?? 0;
    const nextLocal = nextBinding.activeTrackTimeSec ?? nextBinding.lastAudioTimeSec ?? 0;
    const nextVirtual = trackPosToVirtualTime(nextBinding, nextIdx, nextLocal);
    const prevIdx = activeTrackIndexRef.current;
    setActiveTrackIndex(nextIdx);
    activeTrackIndexRef.current = nextIdx;
    setCurrentTimeSec(nextVirtual);
    const snap = audioPlayerController.getSnapshot();
    if (snap.docId === doc.id && !snap.isPlaying) {
      if (nextIdx === prevIdx) {
        void audioPlayerController.seek(nextLocal);
      }
      if (nextBinding.playbackRate) {
        void audioPlayerController.setRate(nextBinding.playbackRate);
      }
    }
  }, [
    mainView,
    doc?.id,
    doc?.audioUpdatedAt,
    doc?.audioTimeSec,
    doc?.audioTrackIndex,
    doc?.audioTrackTimeSec,
    doc?.audioPlaybackRate,
    applySyncedDocAudioToBinding,
  ]);

  // Stop audio cleanly on unmount
  useEffect(() => {
    return () => {
      probeSessionRef.current += 1;
      const snap = audioPlayerController.getSnapshot();
      const prevBinding = bindingRef.current;
      if (prevBinding && snap.docId === prevBinding.docId && snap.currentTimeSec > 0) {
        persistProgressSnapshot(prevBinding, activeTrackIndexRef.current, snap.currentTimeSec);
      }
      void audioPlayerController.stop();
    };
  }, [persistProgressSnapshot]);

  /**
   * Load a specific track of the bound audio (supports single file & multi-track audiobook folders).
   * When `skipForwardOnError` is true on a multi-track binding, automatically skips missing files.
   */
  const loadTrackByIndex = useCallback(
    async (
      targetBinding: DocAudioBinding,
      requestedIdx: number,
      localStartSec: number,
      skipForwardOnError = false
    ): Promise<{
      ok: boolean;
      trackIndex: number;
      localTimeSec: number;
      virtualTimeSec: number;
      totalDurationSec: number;
    }> => {
      const tracks = getBindingTracks(targetBinding);
      if (tracks.length === 0) {
        return {
          ok: false,
          trackIndex: 0,
          localTimeSec: 0,
          virtualTimeSec: 0,
          totalDurationSec: 0,
        };
      }

      const startIdx = Math.max(0, Math.min(tracks.length - 1, requestedIdx));
      const maxIdx = skipForwardOnError && tracks.length > 1 ? tracks.length - 1 : startIdx;
      let lastErr = '';
      let skippedCount = 0;

      for (let idx = startIdx; idx <= maxIdx; idx++) {
        const track = tracks[idx];
        const desiredLocal = idx === startIdx ? Math.max(0, localStartSec) : 0;
        const expectedKey = getTrackSourceKey(
          targetBinding.docId,
          targetBinding.sourceType,
          track,
          targetBinding.boundAt
        );

        if (
          audioPlayerController.isLoadedForDoc(targetBinding.docId) &&
          audioPlayerController.getLoadedSourceKey() === expectedKey
        ) {
          activeTrackIndexRef.current = idx;
          setActiveTrackIndex(idx);
          const snap = audioPlayerController.getSnapshot();
          const latest = bindingRef.current || targetBinding;
          const tl = getVirtualTimeline(latest);
          const totalDur = tl.totalDurationSec || snap.durationSec || latest.durationSec || 0;
          const curLocal = idx === startIdx && localStartSec >= 0 ? desiredLocal : snap.currentTimeSec;
          const virtualSec = trackPosToVirtualTime(latest, idx, curLocal);
          setDurationSec(totalDur);
          setCurrentTimeSec(virtualSec);
          return {
            ok: true,
            trackIndex: idx,
            localTimeSec: curLocal,
            virtualTimeSec: virtualSec,
            totalDurationSec: totalDur,
          };
        }

        const loadRes = await audioPlayerController.loadTrack({
          docId: targetBinding.docId,
          sourceType: targetBinding.sourceType,
          uri: track.uri,
          webBlobKey: track.webBlobKey || targetBinding.docId,
          boundAt: targetBinding.boundAt,
          fallbackDurationSec: track.durationSec || targetBinding.durationSec || 0,
          startSec: desiredLocal,
          rate: targetBinding.playbackRate || 1.0,
        });

        if (!loadRes.ok) {
          lastErr = loadRes.error || '无法读取音频文件';
          if (idx < maxIdx) {
            skippedCount += 1;
            continue;
          }
          break;
        }

        if (skippedCount > 0) {
          onToastRef.current(
            `跳过 ${skippedCount} 轨：${formatTrackShortTitle(track.fileName)}`,
            2600
          );
        }

        activeTrackIndexRef.current = idx;
        setActiveTrackIndex(idx);

        let latestBinding = bindingRef.current || targetBinding;
        if (loadRes.durationSec > 0) {
          latestBinding = applyProbedTrackDuration(latestBinding, idx, loadRes.durationSec);
        }
        const tl = getVirtualTimeline(latestBinding);
        const totalDur = tl.totalDurationSec || loadRes.durationSec || latestBinding.durationSec || 0;
        const clampedLocal =
          loadRes.durationSec > 0
            ? Math.min(desiredLocal, Math.max(0, loadRes.durationSec - 0.5))
            : desiredLocal;
        const virtualSec = trackPosToVirtualTime(latestBinding, idx, clampedLocal);
        setDurationSec(totalDur);
        setCurrentTimeSec(virtualSec);

        return {
          ok: true,
          trackIndex: idx,
          localTimeSec: clampedLocal,
          virtualTimeSec: virtualSec,
          totalDurationSec: totalDur,
        };
      }

      onToastRef.current(lastErr || '音频打不开，请重绑', 2600);
      setShowBindModal(true);
      return {
        ok: false,
        trackIndex: startIdx,
        localTimeSec: 0,
        virtualTimeSec: 0,
        totalDurationSec: 0,
      };
    },
    [applyProbedTrackDuration]
  );

  // Ensure the active track is loaded at its saved position
  const ensureActiveTrackLoaded = useCallback(
    async (targetBinding: DocAudioBinding) => {
      const tracks = getBindingTracks(targetBinding);
      const savedIdx = Math.max(
        0,
        Math.min(
          Math.max(0, tracks.length - 1),
          activeTrackIndexRef.current ?? targetBinding.activeTrackIndex ?? 0
        )
      );
      const track = tracks[savedIdx];
      const expectedKey = track
        ? getTrackSourceKey(
            targetBinding.docId,
            targetBinding.sourceType,
            track,
            targetBinding.boundAt
          )
        : '';

      if (
        track &&
        audioPlayerController.isLoadedForDoc(targetBinding.docId) &&
        audioPlayerController.getLoadedSourceKey() === expectedKey
      ) {
        const snap = audioPlayerController.getSnapshot();
        const latest = bindingRef.current || targetBinding;
        const tl = getVirtualTimeline(latest);
        const totalDur = tl.totalDurationSec || snap.durationSec || latest.durationSec || 0;
        const virtualSec = trackPosToVirtualTime(latest, savedIdx, snap.currentTimeSec);
        return {
          ok: true,
          trackIndex: savedIdx,
          localTimeSec: snap.currentTimeSec,
          virtualTimeSec: virtualSec,
          totalDurationSec: totalDur,
        };
      }

      const fallbackLocal =
        typeof targetBinding.activeTrackTimeSec === 'number' &&
        Number.isFinite(targetBinding.activeTrackTimeSec)
          ? Math.max(0, targetBinding.activeTrackTimeSec)
          : tracks.length <= 1
            ? Math.max(0, targetBinding.lastAudioTimeSec || 0)
            : virtualTimeToTrackPos(targetBinding, targetBinding.lastAudioTimeSec || 0).trackTimeSec;

      return loadTrackByIndex(targetBinding, savedIdx, fallbackLocal, tracks.length > 1);
    },
    [loadTrackByIndex]
  );

  const isPlaybackAllowedNow = useCallback((): boolean => {
    if (mainViewRef.current !== 'doc') return false;
    const curDoc = docRef.current;
    if (!curDoc || curDoc.deleted) return false;
    if (readingInterruptedRef.current) return false;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false;
    return true;
  }, []);

  const pausePlayback = useCallback(async () => {
    manualPauseInFlightRef.current = true;
    pendingAlignCalRef.current = null;
    try {
      await audioPlayerController.pause();
      isPlayingRef.current = false;
      setIsPlaying(false);

      const curBinding = bindingRef.current;
      if (!curBinding) return;

      const snap = audioPlayerController.getSnapshot();
      const pausedLocal = Math.max(0, snap.currentTimeSec);
      const curIdx = activeTrackIndexRef.current;
      const virtualSec = trackPosToVirtualTime(curBinding, curIdx, pausedLocal);
      setCurrentTimeSec(virtualSec);
      persistProgressSnapshot(curBinding, curIdx, pausedLocal);
    } finally {
      manualPauseInFlightRef.current = false;
    }
  }, [persistProgressSnapshot]);

  // Pause immediately when reading is interrupted (dictionary lookup, note popover, outline, modals, tree view, deleted doc)
  useEffect(() => {
    if (!readingInterrupted && !doc?.deleted) return;
    pendingAlignCalRef.current = null;
    if (isPlayingRef.current || audioPlayerController.getSnapshot().isPlaying) {
      void pausePlayback();
    }
  }, [readingInterrupted, doc?.deleted, pausePlayback]);

  // Pause immediately and flush exact progress on screen off / backgrounding / tab hide / pagehide
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const handleScreenOrAppHidden = () => {
      pendingAlignCalRef.current = null;
      const snap = audioPlayerController.getSnapshot();
      const curBinding = bindingRef.current;
      if (isPlayingRef.current || snap.isPlaying) {
        if (curBinding && snap.docId === curBinding.docId && snap.currentTimeSec > 0) {
          persistProgressSnapshot(curBinding, activeTrackIndexRef.current, snap.currentTimeSec);
        }
        void pausePlayback();
      }
    };
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') {
        handleScreenOrAppHidden();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('pagehide', handleScreenOrAppHidden);
    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('pagehide', handleScreenOrAppHidden);
    };
  }, [pausePlayback, persistProgressSnapshot]);

  // Subscribe to playback progress & handle multi-track seamless auto-advance
  useEffect(() => {
    return audioPlayerController.subscribe((ev) => {
      const curDoc = docRef.current;
      const curBinding = bindingRef.current;
      if (mainViewRef.current !== 'doc' || !curDoc || !curBinding || ev.docId !== curDoc.id) {
        if (!ev.isPlaying) {
          setIsPlaying(false);
        }
        return;
      }

      const tracks = getBindingTracks(curBinding);
      const curTrackIdx = Math.max(
        0,
        Math.min(Math.max(0, tracks.length - 1), activeTrackIndexRef.current)
      );

      let latestBinding = curBinding;
      if (ev.durationSec > 0) {
        latestBinding = applyProbedTrackDuration(curBinding, curTrackIdx, ev.durationSec);
      }

      const virtualSec = trackPosToVirtualTime(latestBinding, curTrackIdx, ev.currentTimeSec);
      const wasPlaying = isPlayingRef.current;

      // Handle track completion -> seamlessly auto-advance to next track in audiobook folder
      if (ev.ended && tracks.length > 1 && curTrackIdx + 1 < tracks.length && !autoAdvancingRef.current) {
        if (!isPlaybackAllowedNow()) {
          isPlayingRef.current = false;
          setIsPlaying(false);
          return;
        }
        autoAdvancingRef.current = true;
        setAudioBusy(true);
        void (async () => {
          try {
            const loaded = await loadTrackByIndex(latestBinding, curTrackIdx + 1, 0, true);
            if (!loaded.ok || !isPlaybackAllowedNow()) {
              isPlayingRef.current = false;
              setIsPlaying(false);
              return;
            }
            const fresh = bindingRef.current || latestBinding;
            const playRes = await audioPlayerController.play(0, fresh.playbackRate || 1.0);
            if (!playRes.ok) {
              isPlayingRef.current = false;
              setIsPlaying(false);
              if (isPlaybackAllowedNow()) {
                onToastRef.current(playRes.error || '切换下一轨失败', 2400);
              }
              return;
            }
            isPlayingRef.current = true;
            setIsPlaying(true);
            setCurrentTimeSec(loaded.virtualTimeSec);
            lastPageTurnAtRef.current = Date.now();
            persistProgressSnapshot(fresh, loaded.trackIndex, 0);
            const nextTrack = getBindingTracks(fresh)[loaded.trackIndex];
            if (nextTrack) {
              onToastRef.current(
                `下一轨 (${loaded.trackIndex + 1}/${tracks.length})：${formatTrackShortTitle(nextTrack.fileName)}`,
                1800
              );
            }
          } finally {
            autoAdvancingRef.current = false;
            setAudioBusy(false);
          }
        })();
        return;
      }

      // Ignore stale progress events briefly after a user-initiated page->audio seek
      // so the highlight/viewport never snaps back to the old sentence mid-seek.
      const seekLock = pendingUserSeekLockRef.current;
      if (seekLock) {
        if (Date.now() < seekLock.until) {
          if (Math.abs(virtualSec - seekLock.targetVirtualSec) > 2.0) {
            isPlayingRef.current = ev.isPlaying;
            setIsPlaying(ev.isPlaying);
            return;
          }
          pendingUserSeekLockRef.current = null;
        } else {
          pendingUserSeekLockRef.current = null;
        }
      }

      isPlayingRef.current = ev.isPlaying;
      setIsPlaying(ev.isPlaying);
      setCurrentTimeSec(virtualSec);
      const tl = getVirtualTimeline(latestBinding);
      if (tl.totalDurationSec > 0) {
        setDurationSec(tl.totalDurationSec);
      }

      // External pause (e.g. screen off / background / headphone unplugged / phone call): persist exact pause time
      if (wasPlaying && !ev.isPlaying && !ev.ended && !ev.error && !manualPauseInFlightRef.current) {
        persistProgressSnapshot(latestBinding, curTrackIdx, ev.currentTimeSec);
      }

      if (ev.error) {
        onToastRef.current(ev.error, 2600);
        return;
      }

      if (ev.ended) {
        return;
      }

      // Guard: if audio somehow kept playing while reading is interrupted/hidden, pause immediately
      if (ev.isPlaying && !manualPauseInFlightRef.current && !isPlaybackAllowedNow()) {
        void pausePlayback();
        return;
      }

      // Implicit post-align calibration: if user fine-tuned via -10s/+30s/上句/下句 right after "对齐"
      // and then listened steadily on the same page for >= 6s, learn that exact offset silently.
      const pendingCal = pendingAlignCalRef.current;
      if (pendingCal) {
        const nowMs = Date.now();
        if (
          (latestBinding.subtitleAnchors?.length ?? 0) >= 2 ||
          pendingCal.docId !== curDoc.id ||
          nowMs - pendingCal.alignedAtMs > 90_000
        ) {
          pendingAlignCalRef.current = null;
        } else if (ev.isPlaying && pendingCal.adjusted && nowMs - pendingCal.lastAdjustedAtMs >= 6000) {
          const progressed = virtualSec - pendingCal.settledVirtualSec;
          const visibleOffset = docViewRef.current?.getCurrentVisibleCharOffset();
          const stillOnAlignedPage =
            typeof visibleOffset !== 'number' ||
            Math.abs(visibleOffset - pendingCal.charOffset) <= 220;
          const meaningfulShift =
            Math.abs(pendingCal.settledVirtualSec - pendingCal.initialTargetSec) >= 1.5;
          const withinBounds =
            tl.totalDurationSec > 2 &&
            pendingCal.settledVirtualSec > 0.5 &&
            pendingCal.settledVirtualSec < tl.totalDurationSec - 0.5;

          if (
            stillOnAlignedPage &&
            progressed >= 3.5 &&
            progressed <= 20.0 &&
            meaningfulShift &&
            withinBounds &&
            curDoc.content
          ) {
            const nextAnchors = upsertCalibrationAnchor(
              latestBinding.calibrationAnchors || [],
              curDoc.content,
              pendingCal.charOffset,
              pendingCal.settledVirtualSec
            );
            const calibrated: DocAudioBinding = {
              ...latestBinding,
              calibrationAnchors: nextAnchors,
              updatedAt: nowMs,
            };
            bindingRef.current = calibrated;
            setBinding(calibrated);
            void saveDocAudioBinding(calibrated);
            emitAudioSyncState(calibrated, nowMs);
          }
          pendingAlignCalRef.current = null;
        }
      }

      // Periodically persist progress (every ~5s) so Play always resumes cleanly
      const now = Date.now();
      if (now - lastSavedTimeAtRef.current > 5000) {
        lastSavedTimeAtRef.current = now;
        persistProgressSnapshot(latestBinding, curTrackIdx, ev.currentTimeSec);
      }
    });
  }, [
    applyProbedTrackDuration,
    docViewRef,
    emitAudioSyncState,
    isPlaybackAllowedNow,
    loadTrackByIndex,
    pausePlayback,
    persistProgressSnapshot,
  ]);

  /**
   * Jump/play at an arbitrary virtual timeline position (transparently switches tracks if needed).
   */
  const seekOrPlayVirtualPosition = useCallback(
    async (
      targetBinding: DocAudioBinding,
      targetVirtualSec: number,
      autoPlayIfPaused: boolean
    ): Promise<boolean> => {
      const { trackIndex, trackTimeSec } = virtualTimeToTrackPos(targetBinding, targetVirtualSec);
      const tracks = getBindingTracks(targetBinding);
      const targetTrack = tracks[trackIndex];
      if (!targetTrack) return false;

      const expectedKey = getTrackSourceKey(
        targetBinding.docId,
        targetBinding.sourceType,
        targetTrack,
        targetBinding.boundAt
      );
      const alreadyOnTargetTrack =
        audioPlayerController.isLoadedForDoc(targetBinding.docId) &&
        audioPlayerController.getLoadedSourceKey() === expectedKey;

      let actualTrackIdx = trackIndex;
      let actualLocalSec = trackTimeSec;

      if (!alreadyOnTargetTrack) {
        const loaded = await loadTrackByIndex(
          targetBinding,
          trackIndex,
          trackTimeSec,
          tracks.length > 1
        );
        if (!loaded.ok) return false;
        actualTrackIdx = loaded.trackIndex;
        actualLocalSec = loaded.localTimeSec;
      }

      const latest = bindingRef.current || targetBinding;
      const rate = latest.playbackRate || 1.0;
      const shouldStartPlaying = isPlayingRef.current || autoPlayIfPaused;

      if (shouldStartPlaying && !isPlaybackAllowedNow()) {
        isPlayingRef.current = false;
        setIsPlaying(false);
        return false;
      }

      if (
        isPlayingRef.current &&
        alreadyOnTargetTrack &&
        audioPlayerController.getSnapshot().isPlaying
      ) {
        await audioPlayerController.seek(actualLocalSec);
      } else if (shouldStartPlaying) {
        const playRes = await audioPlayerController.play(actualLocalSec, rate);
        if (!playRes.ok) {
          isPlayingRef.current = false;
          setIsPlaying(false);
          if (isPlaybackAllowedNow()) {
            onToastRef.current(playRes.error || '音频播放失败', 2200);
          }
          return false;
        }
        isPlayingRef.current = true;
        setIsPlaying(true);
      } else {
        await audioPlayerController.seek(actualLocalSec);
      }

      const finalVirtual = trackPosToVirtualTime(latest, actualTrackIdx, actualLocalSec);
      setCurrentTimeSec(finalVirtual);
      lastPageTurnAtRef.current = Date.now();
      persistProgressSnapshot(latest, actualTrackIdx, actualLocalSec);
      if (isPlayingRef.current) {
        onAudioUserActivityRef.current?.();
      }
      return true;
    },
    [isPlaybackAllowedNow, loadTrackByIndex, persistProgressSnapshot]
  );

  /**
   * Toggle playback:
   * - Resuming rewinds 2 seconds from the saved/paused audio position (clamped to 0, or restarts at 0 if finished)
   * - Pausing saves the exact paused timestamp cleanly
   */
  const togglePlayPause = useCallback(async () => {
    const curBinding = bindingRef.current;
    const curDoc = docRef.current;
    if (!curBinding || !curDoc) return;
    seekBurstRef.current.lastTapAt = 0;
    sentenceBurstRef.current.lastTapAt = 0;

    if (isPlayingRef.current) {
      await pausePlayback();
      return;
    }

    setAudioBusy(true);
    try {
      const loaded = await ensureActiveTrackLoaded(curBinding);
      if (!loaded.ok) return;

      const latestBinding = bindingRef.current || curBinding;
      const effectiveDur =
        loaded.totalDurationSec > 0
          ? loaded.totalDurationSec
          : durationSec > 0
            ? durationSec
            : latestBinding.durationSec || 0;
      const baseVirtual = Math.max(0, loaded.virtualTimeSec);
      let targetVirtual =
        effectiveDur > 0 && baseVirtual >= effectiveDur - 0.5
          ? 0
          : Math.max(0, baseVirtual - 2);
      let startedFromCurrentPage = false;

      // Only for exact-timestamp docs: if the user paused earlier, turned to a different page,
      // and tapped play, start directly from the current visible page.
      // For non-exact bound audio, always resume from the saved paused timestamp until the user
      // explicitly taps "对齐".
      const hasExactSubtitles = (latestBinding.subtitleAnchors?.length ?? 0) >= 2;
      if (hasExactSubtitles && effectiveDur > 0 && curDoc.content) {
        const visibleRange = docViewRef.current?.getVisibleCharOffsetRange();
        if (visibleRange) {
          const pausedOffset = audioTimeToCharOffset(
            curDoc.content,
            baseVirtual,
            effectiveDur,
            latestBinding
          );
          const nearTopStart = baseVirtual < 2 && visibleRange.start < 120;
          const isPausedOnVisiblePage =
            nearTopStart ||
            (pausedOffset >= visibleRange.start - 40 && pausedOffset <= visibleRange.end + 40);
          if (!isPausedOnVisiblePage) {
            const alignedOffset = resolveAlignTargetCharOffset(
              curDoc.content,
              visibleRange.start,
              visibleRange.end
            );
            const pageStartSec = charOffsetToAudioTime(
              curDoc.content,
              alignedOffset,
              effectiveDur,
              latestBinding
            );
            targetVirtual = Math.max(0, Math.min(Math.max(0, effectiveDur - 0.5), pageStartSec));
            startedFromCurrentPage = true;
          }
        }
      }

      const ok = await seekOrPlayVirtualPosition(latestBinding, targetVirtual, true);
      if (ok && startedFromCurrentPage) {
        onToastRef.current('已从本页开始播放');
      }
    } finally {
      setAudioBusy(false);
    }
  }, [docViewRef, durationSec, ensureActiveTrackLoaded, pausePlayback, seekOrPlayVirtualPosition]);

  /**
   * Bottom toolbar Play button (single click):
   * - If no audio bound yet -> open audio binding dialog
   * - If already bound -> toggle play / pause
   */
  const handleToolbarAudioClick = useCallback(async () => {
    const curDoc = docRef.current;
    if (!curDoc) return;
    if (!bindingRef.current) {
      setShowBindModal(true);
      return;
    }
    await togglePlayPause();
  }, [togglePlayPause]);

  const handleToggleBoundAudioPlay = useCallback(async () => {
    const curDoc = docRef.current;
    if (!curDoc || !bindingRef.current) return;
    await togglePlayPause();
  }, [togglePlayPause]);

  /**
   * Bottom toolbar Play button (long press):
   * - If no audio bound yet -> open audio binding dialog
   * - If already bound -> toggle showing / hiding the audio control bar
   */
  const handleToolbarAudioLongPress = useCallback(() => {
    const curDoc = docRef.current;
    if (!curDoc) return;
    if (!bindingRef.current) {
      setShowBindModal(true);
      return;
    }
    setShowMiniBar((prev) => !prev);
  }, []);

  /**
   * Jump directly to the audio timestamp corresponding to a document character offset
   * and start (or continue) local offline playback. Used when the user selects a sentence
   * in a document with exact subtitle/transcription anchors and taps "朗读".
   */
  const handlePlayAudioFromCharOffset = useCallback(
    async (charOffset: number): Promise<boolean> => {
      const curDoc = docRef.current;
      const curBinding = bindingRef.current;
      if (!curDoc || !curBinding || !curDoc.content) return false;
      if (!isPlaybackAllowedNow()) return false;

      seekBurstRef.current.lastTapAt = 0;
      sentenceBurstRef.current.lastTapAt = 0;
      pendingAlignCalRef.current = null;

      setAudioBusy(true);
      try {
        const loaded = await ensureActiveTrackLoaded(curBinding);
        if (!loaded.ok) return false;

        const latestBinding = bindingRef.current || curBinding;
        const tl = getVirtualTimeline(latestBinding);
        const effectiveDur =
          tl.totalDurationSec > 0
            ? tl.totalDurationSec
            : loaded.totalDurationSec > 0
              ? loaded.totalDurationSec
              : latestBinding.durationSec || 0;
        if (effectiveDur <= 0) {
          onToastRef.current('读取时长失败');
          return false;
        }

        const safeOffset = Math.max(0, Math.min(curDoc.content.length, Math.round(charOffset)));
        const rawTargetSec = charOffsetToAudioTime(
          curDoc.content,
          safeOffset,
          effectiveDur,
          latestBinding
        );
        const targetSec = Math.max(0, Math.min(Math.max(0, effectiveDur - 0.5), rawTargetSec));
        const ok = await seekOrPlayVirtualPosition(latestBinding, targetSec, true);
        if (ok) {
          setShowMiniBar(true);
        }
        return ok;
      } finally {
        setAudioBusy(false);
      }
    },
    [ensureActiveTrackLoaded, isPlaybackAllowedNow, seekOrPlayVirtualPosition]
  );

  /**
   * "对齐" button (available during active playback):
   * 1. Immediately silences/pauses underlying audio while probing so stale audio doesn't keep playing.
   * 2. Snaps screen-top visible offset to the cleanest first complete sentence on screen.
   * 3. Estimates virtual timestamp using upgraded spoken-weight, auto-chapter anchors, and learned rate.
   * 4. On Android, refines the target within +/-2.5s to the nearest natural speech silence boundary.
   * 5. Resumes playback from the aligned position and arms implicit post-align calibration.
   */
  const handleAlignAudioToCurrentPage = useCallback(async () => {
    const curDoc = docRef.current;
    const curBinding = bindingRef.current;
    if (!curDoc || !curBinding || !isPlayingRef.current) return;
    seekBurstRef.current.lastTapAt = 0;
    sentenceBurstRef.current.lastTapAt = 0;
    pendingAlignCalRef.current = null;

    setAudioBusy(true);
    let resumedSuccessfully = false;
    try {
      // Quietly pause native/web audio output during silence-boundary probing without flickering UI state
      if (audioPlayerController.getSnapshot().isPlaying) {
        await audioPlayerController.pause();
      }

      const loaded = await ensureActiveTrackLoaded(curBinding);
      if (!loaded.ok) return;

      const latestBinding = bindingRef.current || curBinding;
      const tl = getVirtualTimeline(latestBinding);
      const effectiveDur =
        tl.totalDurationSec > 0
          ? tl.totalDurationSec
          : loaded.totalDurationSec > 0
            ? loaded.totalDurationSec
            : latestBinding.durationSec || 0;
      if (effectiveDur <= 0 || !curDoc.content) {
        onToastRef.current('读取时长失败');
        return;
      }

      const visibleRange = docViewRef.current?.getVisibleCharOffsetRange();
      const rawVisibleStart =
        visibleRange?.start ??
        docViewRef.current?.getCurrentVisibleCharOffset() ??
        curDoc.lastCharOffset ??
        0;
      const alignedOffset = resolveAlignTargetCharOffset(
        curDoc.content,
        rawVisibleStart,
        visibleRange?.end
      );

      const rawTargetSec = charOffsetToAudioTime(
        curDoc.content,
        alignedOffset,
        effectiveDur,
        latestBinding
      );
      let targetSec = Math.max(0, Math.min(Math.max(0, effectiveDur - 1.0), rawTargetSec));

      // Tier 2: Refine target timestamp to nearest local speech silence boundary on Android
      if (latestBinding.sourceType === 'android-saf' && isNativeAudioAvailable()) {
        const { trackIndex, trackTimeSec } = virtualTimeToTrackPos(latestBinding, targetSec);
        const tracks = getBindingTracks(latestBinding);
        const targetTrack = tracks[trackIndex];
        if (targetTrack?.uri && trackTimeSec > 1.0) {
          const silenceRes = await findNativeNearestSilence(targetTrack.uri, trackTimeSec, 2.5);
          if (silenceRes.snapped) {
            const trackDur = tl.trackDurations[trackIndex] || targetTrack.durationSec || 0;
            const snappedLocal =
              trackDur > 1.2
                ? Math.max(0, Math.min(trackDur - 0.8, silenceRes.snappedSec))
                : Math.max(0, silenceRes.snappedSec);
            const snappedVirtual = trackPosToVirtualTime(latestBinding, trackIndex, snappedLocal);
            targetSec = Math.max(0, Math.min(Math.max(0, effectiveDur - 1.0), snappedVirtual));
          }
        }
      }

      // Guard against screen-off / background / popup interrupting during async silence probing
      if (!isPlaybackAllowedNow()) {
        return;
      }

      const ok = await seekOrPlayVirtualPosition(latestBinding, targetSec, true);
      if (ok) {
        resumedSuccessfully = true;
        if ((latestBinding.subtitleAnchors?.length ?? 0) < 2) {
          pendingAlignCalRef.current = {
            docId: curDoc.id,
            charOffset: alignedOffset,
            initialTargetSec: targetSec,
            alignedAtMs: Date.now(),
            adjusted: false,
            lastAdjustedAtMs: 0,
            settledVirtualSec: targetSec,
          };
          skipNextPageTurnCalAfterAlignRef.current = {
            docId: curDoc.id,
            alignedAtMs: Date.now(),
          };
        } else {
          pendingAlignCalRef.current = null;
          skipNextPageTurnCalAfterAlignRef.current = null;
        }
        onToastRef.current('已对齐到本页');
      }
    } finally {
      if (!resumedSuccessfully && !audioPlayerController.getSnapshot().isPlaying) {
        isPlayingRef.current = false;
        setIsPlaying(false);
      }
      setAudioBusy(false);
    }
  }, [docViewRef, ensureActiveTrackLoaded, isPlaybackAllowedNow, seekOrPlayVirtualPosition]);

  /**
   * Sentence-level stepping ("上句 / 下句"):
   * - Tier 1: Exact subtitle anchors when available
   * - Tier 2: Real audio waveform speech-pause detection (Android MediaCodec / Web AudioContext)
   *           with rolling window caching so rapid consecutive taps jump cleanly between actual spoken sentences
   * - Tier 3: Offline document sentence-boundary fallback
   */
  const handleStepSentence = useCallback(
    async (direction: -1 | 1) => {
      const curBinding = bindingRef.current;
      const curDoc = docRef.current;
      if (!curBinding || !curDoc) return;
      seekBurstRef.current.lastTapAt = 0;

      const stepSeq = ++stepSentenceSeqRef.current;
      const loaded = await ensureActiveTrackLoaded(curBinding);
      if (!loaded.ok || stepSentenceSeqRef.current !== stepSeq) return;

      const latestBinding = bindingRef.current || curBinding;
      const tl = getVirtualTimeline(latestBinding);
      const effectiveDur =
        tl.totalDurationSec > 0
          ? tl.totalDurationSec
          : loaded.totalDurationSec > 0
            ? loaded.totalDurationSec
            : latestBinding.durationSec || 0;

      const nowMs = Date.now();
      const isBurst = nowMs - sentenceBurstRef.current.lastTapAt <= 1800;
      const baseVirtual = isBurst
        ? sentenceBurstRef.current.rawTimeSec
        : loaded.virtualTimeSec;

      if (direction > 0 && effectiveDur > 0 && baseVirtual >= effectiveDur - 1.2) {
        onToastRef.current('已到达音频末尾');
        return;
      }

      const hasExactSubtitles = Boolean(
        latestBinding.subtitleAnchors && latestBinding.subtitleAnchors.length >= 2
      );

      let targetVirtualSec: number | null = null;
      let nextSentenceIndex: number | undefined = undefined;

      // Tier 2: Real audio waveform speech-pause detection (when no exact subtitle timestamps exist)
      if (!hasExactSubtitles) {
        const tracks = getBindingTracks(latestBinding);
        const mapped = virtualTimeToTrackPos(latestBinding, baseVirtual);
        let targetTrackIdx = Math.max(0, Math.min(Math.max(0, tracks.length - 1), mapped.trackIndex));
        let queryLocalSec = Math.max(0, mapped.trackTimeSec);
        let trackDur =
          tl.trackDurations[targetTrackIdx] || tracks[targetTrackIdx]?.durationSec || effectiveDur;

        // Handle stepping right across multi-track boundaries cleanly
        if (direction === -1 && queryLocalSec < 1.35 && targetTrackIdx > 0) {
          targetTrackIdx -= 1;
          trackDur = tl.trackDurations[targetTrackIdx] || tracks[targetTrackIdx]?.durationSec || 0;
          queryLocalSec = Math.max(0, trackDur - 0.1);
        } else if (
          direction === 1 &&
          trackDur > 0 &&
          queryLocalSec >= trackDur - 1.2 &&
          targetTrackIdx + 1 < tracks.length
        ) {
          targetVirtualSec = trackPosToVirtualTime(latestBinding, targetTrackIdx + 1, 0);
        }

        if (targetVirtualSec === null) {
          const activeTrack = tracks[targetTrackIdx];
          if (activeTrack) {
            const sourceKey = getTrackSourceKey(
              latestBinding.docId,
              latestBinding.sourceType,
              activeTrack,
              latestBinding.boundAt
            );
            const webBlob =
              latestBinding.sourceType === 'web-idb'
                ? await getWebAudioBlob(activeTrack.webBlobKey || latestBinding.docId)
                : null;
            if (stepSentenceSeqRef.current !== stepSeq) return;

            const typicalSentenceSec = estimateTypicalSentenceDurationSec(
              curDoc.content,
              effectiveDur
            );
            const speechStep = await stepAudioSentenceBySpeechPause({
              sourceKey,
              sourceType: latestBinding.sourceType,
              uri: activeTrack.uri,
              webBlob,
              localSec: queryLocalSec,
              trackDurationSec: trackDur,
              direction,
              isBurst,
              typicalSentenceSec,
            });
            if (stepSentenceSeqRef.current !== stepSeq) return;

            if (speechStep.found) {
              targetVirtualSec = trackPosToVirtualTime(
                latestBinding,
                targetTrackIdx,
                speechStep.targetLocalSec
              );
            }
          }
        }
      }

      // Tier 1 (exact subtitles) or Tier 3 (fallback when audio waveform has no clear pause)
      if (targetVirtualSec === null) {
        const stepRes = stepAudioBySentence(
          curDoc.content,
          baseVirtual,
          effectiveDur,
          direction,
          latestBinding,
          isBurst && typeof sentenceBurstRef.current.sentenceIndex === 'number'
            ? { anchorSentenceIndex: sentenceBurstRef.current.sentenceIndex }
            : undefined
        );
        targetVirtualSec = stepRes.targetTimeSec;
        nextSentenceIndex = stepRes.sentenceIndex;
      }

      const clamped =
        effectiveDur > 0
          ? Math.max(0, Math.min(Math.max(0, effectiveDur - 1.0), targetVirtualSec))
          : Math.max(0, targetVirtualSec);

      const finishMs = Date.now();
      sentenceBurstRef.current = {
        sentenceIndex: nextSentenceIndex,
        rawTimeSec: clamped,
        lastTapAt: finishMs,
      };

      const pendingCal = pendingAlignCalRef.current;
      if (pendingCal && pendingCal.docId === curDoc.id && finishMs - pendingCal.alignedAtMs <= 45_000) {
        pendingCal.adjusted = true;
        pendingCal.lastAdjustedAtMs = finishMs;
        pendingCal.settledVirtualSec = clamped;
      }

      const ok = await seekOrPlayVirtualPosition(latestBinding, clamped, true);
      if (ok && hasExactSubtitles) {
        setSeekFollowNonce((n) => n + 1);
      }
    },
    [ensureActiveTrackLoaded, seekOrPlayVirtualPosition]
  );

  /**
   * Relative time seek (-10s / +30s):
   * Crosses track boundaries seamlessly on multi-track audiobooks.
   */
  const handleSeekRelative = useCallback(
    async (deltaSec: number) => {
      const curBinding = bindingRef.current;
      const curDoc = docRef.current;
      if (!curBinding || !curDoc) return;
      sentenceBurstRef.current.lastTapAt = 0;

      const loaded = await ensureActiveTrackLoaded(curBinding);
      if (!loaded.ok) return;

      const latestBinding = bindingRef.current || curBinding;
      const tl = getVirtualTimeline(latestBinding);
      const effectiveDur =
        tl.totalDurationSec > 0
          ? tl.totalDurationSec
          : loaded.totalDurationSec > 0
            ? loaded.totalDurationSec
            : latestBinding.durationSec || 0;

      const nowMs = Date.now();
      const maxPlayableSec =
        effectiveDur > 0 ? Math.max(0, effectiveDur - 1.0) : Number.POSITIVE_INFINITY;
      const isBurstContinuation = nowMs - seekBurstRef.current.lastTapAt <= 1200;
      const baseTimeSec = isBurstContinuation
        ? seekBurstRef.current.rawBaseSec
        : loaded.virtualTimeSec;

      if (deltaSec > 0 && effectiveDur > 0 && baseTimeSec >= effectiveDur - 1.2) {
        onToastRef.current('已到达音频末尾');
        return;
      }

      const nextRawTarget = Math.max(0, Math.min(maxPlayableSec, baseTimeSec + deltaSec));
      seekBurstRef.current = {
        rawBaseSec: nextRawTarget,
        lastTapAt: nowMs,
      };

      const clamped = seekRelativeSnappedToSentenceStart(
        curDoc.content,
        baseTimeSec,
        effectiveDur,
        deltaSec,
        latestBinding
      );

      const pendingCal = pendingAlignCalRef.current;
      if (pendingCal && pendingCal.docId === curDoc.id && nowMs - pendingCal.alignedAtMs <= 45_000) {
        pendingCal.adjusted = true;
        pendingCal.lastAdjustedAtMs = nowMs;
        pendingCal.settledVirtualSec = clamped;
      }

      const ok = await seekOrPlayVirtualPosition(latestBinding, clamped, true);
      if (ok && (latestBinding.subtitleAnchors?.length ?? 0) >= 2) {
        setSeekFollowNonce((n) => n + 1);
      }
    },
    [ensureActiveTrackLoaded, seekOrPlayVirtualPosition]
  );

  /**
   * Manually switch to a specific track in a multi-track audiobook folder.
   */
  const handleSelectTrack = useCallback(
    async (trackIndex: number, autoPlay = true) => {
      const curBinding = bindingRef.current;
      if (!curBinding) return;
      const tracks = getBindingTracks(curBinding);
      if (tracks.length === 0) return;
      const clampedIdx = Math.max(0, Math.min(tracks.length - 1, trackIndex));
      seekBurstRef.current.lastTapAt = 0;
      sentenceBurstRef.current.lastTapAt = 0;
      pendingAlignCalRef.current = null;

      setAudioBusy(true);
      try {
        const loaded = await loadTrackByIndex(curBinding, clampedIdx, 0, tracks.length > 1);
        if (!loaded.ok) return;
        const latest = bindingRef.current || curBinding;
        if (autoPlay || isPlayingRef.current) {
          if (!isPlaybackAllowedNow()) {
            isPlayingRef.current = false;
            setIsPlaying(false);
            return;
          }
          const playRes = await audioPlayerController.play(0, latest.playbackRate || 1.0);
          if (!playRes.ok) {
            if (isPlaybackAllowedNow()) {
              onToastRef.current(playRes.error || '音频播放失败', 2200);
            }
            return;
          }
          isPlayingRef.current = true;
          setIsPlaying(true);
          onAudioUserActivityRef.current?.();
        }
        setCurrentTimeSec(loaded.virtualTimeSec);
        setSeekFollowNonce((n) => n + 1);
        lastPageTurnAtRef.current = Date.now();
        persistProgressSnapshot(latest, loaded.trackIndex, 0);
      } finally {
        setAudioBusy(false);
      }
    },
    [isPlaybackAllowedNow, loadTrackByIndex, persistProgressSnapshot]
  );

  const handleStepTrack = useCallback(
    async (direction: -1 | 1) => {
      const curBinding = bindingRef.current;
      if (!curBinding) return;
      const tracks = getBindingTracks(curBinding);
      if (tracks.length <= 1) return;
      const curIdx = activeTrackIndexRef.current;
      const nextIdx = curIdx + direction;
      if (nextIdx < 0) {
        onToastRef.current('已是第一轨');
        return;
      }
      if (nextIdx >= tracks.length) {
        onToastRef.current('已是最后一轨');
        return;
      }
      await handleSelectTrack(nextIdx, true);
    },
    [handleSelectTrack]
  );

  const handleShowSystemVolume = useCallback(async () => {
    return audioPlayerController.showSystemVolumeUi();
  }, []);

  /**
   * Automatic calibration on genuine downward page turns during playback:
   * Maps the boundary (end of finished page === start of new page) to current virtual audio time.
   */
  const handleManualPageDown = useCallback(
    ({
      prevPageStartOffset,
      newPageStartOffset,
    }: {
      prevPageStartOffset: number;
      newPageStartOffset: number;
    }) => {
      const now = Date.now();
      const elapsedSec =
        lastPageTurnAtRef.current > 0 ? (now - lastPageTurnAtRef.current) / 1000 : 0;
      lastPageTurnAtRef.current = now;
      pendingAlignCalRef.current = null;

      if (!isPlayingRef.current) return;
      const curDoc = docRef.current;
      const curBinding = bindingRef.current;
      if (!curDoc || !curBinding || !curDoc.content) return;
      // Do not record page-turn calibration anchors on documents with exact subtitle timestamps
      if ((curBinding.subtitleAnchors?.length ?? 0) >= 2) return;

      // Skip the very first page turn immediately after tapping "对齐" so initial estimation
      // drift isn't baked into calibration anchors before linear listening settles.
      const skipAlign = skipNextPageTurnCalAfterAlignRef.current;
      if (skipAlign) {
        skipNextPageTurnCalAfterAlignRef.current = null;
        if (skipAlign.docId === curDoc.id && now - skipAlign.alignedAtMs <= 120_000) {
          return;
        }
      }

      const snap = audioPlayerController.getSnapshot();
      if (snap.docId !== curDoc.id) return;
      const tl = getVirtualTimeline(curBinding);
      const effectiveDur =
        tl.totalDurationSec > 0
          ? tl.totalDurationSec
          : durationSec > 0
            ? durationSec
            : curBinding.durationSec || 0;
      if (effectiveDur <= 0) return;

      const curVirtualTime = trackPosToVirtualTime(
        curBinding,
        activeTrackIndexRef.current,
        snap.currentTimeSec
      );

      const res = tryAppendPageTurnCalibration(
        curBinding.calibrationAnchors || [],
        curDoc.content,
        newPageStartOffset,
        curVirtualTime,
        effectiveDur,
        curBinding.playbackRate || 1.0,
        { prevPageStartOffset, elapsedSec }
      );
      if (!res.accepted) return;

      const updated: DocAudioBinding = {
        ...curBinding,
        calibrationAnchors: res.anchors,
        updatedAt: now,
      };
      bindingRef.current = updated;
      setBinding(updated);
      void saveDocAudioBinding(updated);
      emitAudioSyncState(updated, now);
    },
    [durationSec, emitAudioSyncState]
  );

  const handleSaveBinding = useCallback(
    async (next: DocAudioBinding, openBarAfterSave = false) => {
      const prev = bindingRef.current;
      const sourceChanged =
        !prev ||
        prev.sourceType !== next.sourceType ||
        prev.uri !== next.uri ||
        prev.folderTreeUri !== next.folderTreeUri ||
        prev.boundAt !== next.boundAt;

      if (sourceChanged) {
        await audioPlayerController.stop();
        isPlayingRef.current = false;
        setIsPlaying(false);
        setCurrentTimeSec(0);
        setActiveTrackIndex(0);
        activeTrackIndexRef.current = 0;
      }

      const tl = getVirtualTimeline(next);
      const baseCleaned: DocAudioBinding = sourceChanged
        ? {
            ...next,
            durationSec: tl.totalDurationSec || next.durationSec || 0,
            activeTrackIndex: 0,
            activeTrackTimeSec: 0,
            calibrationAnchors: [],
            subtitleFileName: undefined,
            subtitleAnchors: undefined,
            subtitleCueCount: undefined,
            lastAudioTimeSec: 0,
            autoFollowPage: false,
            updatedAt: 0,
          }
        : {
            ...next,
            durationSec: tl.totalDurationSec || next.durationSec || 0,
            autoFollowPage: false,
            updatedAt: Date.now(),
          };
      // If binding a fresh audio file on a doc that already has synced progress from another device, inherit it!
      const reconciledOnBind = sourceChanged
        ? applySyncedDocAudioToBinding(baseCleaned, docRef.current)
        : { binding: baseCleaned, updatedFromDoc: false };
      const cleaned: DocAudioBinding = reconciledOnBind.updatedFromDoc
        ? reconciledOnBind.binding
        : { ...baseCleaned, updatedAt: baseCleaned.updatedAt || Date.now() };

      await saveDocAudioBinding(cleaned);
      bindingRef.current = cleaned;
      setBinding(cleaned);
      setDurationSec(cleaned.durationSec || 0);
      const effectiveIdx = cleaned.activeTrackIndex ?? 0;
      setActiveTrackIndex(effectiveIdx);
      activeTrackIndexRef.current = effectiveIdx;
      setCurrentTimeSec(cleaned.lastAudioTimeSec || 0);
      if (!reconciledOnBind.updatedFromDoc) {
        emitAudioSyncState(cleaned, cleaned.updatedAt || Date.now());
      }
      onBindingListChangedRef.current?.();

      if (openBarAfterSave) {
        setShowMiniBar(true);
      }
    },
    [applySyncedDocAudioToBinding, emitAudioSyncState]
  );

  const handleUnbind = useCallback(async () => {
    pendingAlignCalRef.current = null;
    const curDoc = docRef.current;
    await audioPlayerController.stop();
    if (curDoc) {
      await deleteDocAudioBinding(curDoc.id);
    }
    bindingRef.current = null;
    setBinding(null);
    setShowMiniBar(false);
    isPlayingRef.current = false;
    setIsPlaying(false);
    setCurrentTimeSec(0);
    setDurationSec(0);
    setActiveTrackIndex(0);
    activeTrackIndexRef.current = 0;
    onBindingListChangedRef.current?.();
    onToastRef.current('已解绑音频');
  }, []);

  const reloadAudioBinding = useCallback((docId: string) => {
    onBindingListChangedRef.current?.();
    const curDoc = docRef.current;
    if (!curDoc || curDoc.id !== docId) return;
    void getDocAudioBinding(docId).then((found) => {
      if (docRef.current?.id !== docId) return;
      if (found) {
        const reconciled = applySyncedDocAudioToBinding(found, docRef.current);
        const effective = reconciled.binding;
        if (reconciled.updatedFromDoc) {
          void saveDocAudioBinding(effective);
        }
        bindingRef.current = effective;
        setBinding(effective);
        const tracks = getBindingTracks(effective);
        const tl = getVirtualTimeline(effective);
        const idx = Math.max(
          0,
          Math.min(Math.max(0, tracks.length - 1), effective.activeTrackIndex ?? 0)
        );
        const localSec =
          typeof effective.activeTrackTimeSec === 'number'
            ? effective.activeTrackTimeSec
            : effective.lastAudioTimeSec || 0;
        setActiveTrackIndex(idx);
        activeTrackIndexRef.current = idx;
        setDurationSec(tl.totalDurationSec || effective.durationSec || 0);
        setCurrentTimeSec(trackPosToVirtualTime(effective, idx, localSec));
      } else {
        bindingRef.current = null;
        setBinding(null);
        void audioPlayerController.stop();
        isPlayingRef.current = false;
        setIsPlaying(false);
        setDurationSec(0);
        setCurrentTimeSec(0);
        setActiveTrackIndex(0);
        activeTrackIndexRef.current = 0;
        setShowMiniBar(false);
      }
    });
  }, [applySyncedDocAudioToBinding]);

  const forceStopAudio = useCallback(() => {
    pendingAlignCalRef.current = null;
    const snap = audioPlayerController.getSnapshot();
    const prevBinding = bindingRef.current;
    if (prevBinding && snap.docId === prevBinding.docId && snap.currentTimeSec > 0) {
      persistProgressSnapshot(prevBinding, activeTrackIndexRef.current, snap.currentTimeSec);
    }
    void audioPlayerController.stop();
    isPlayingRef.current = false;
    setIsPlaying(false);
    setShowMiniBar(false);
  }, [persistProgressSnapshot]);

  const trackSummary = useMemo(() => {
    if (!binding) {
      return { isMultiTrack: false, trackCount: 0, activeTrackTitle: '' };
    }
    const tracks = getBindingTracks(binding);
    const idx = Math.max(0, Math.min(Math.max(0, tracks.length - 1), activeTrackIndex));
    const active = tracks[idx];
    return {
      isMultiTrack: isMultiTrackBinding(binding),
      trackCount: tracks.length,
      activeTrackTitle: active ? formatTrackShortTitle(active.fileName) : '',
    };
  }, [binding, activeTrackIndex]);

  const handleUserViewportNavigated = useCallback(
    async ({
      visibleStartOffset,
      visibleEndOffset,
    }: {
      reason: 'page-up' | 'page-down' | 'scroll' | 'jump';
      visibleStartOffset: number;
      visibleEndOffset: number;
    }) => {
      if (!isPlayingRef.current) return;
      if (!isPlaybackAllowedNow()) return;
      const curDoc = docRef.current;
      const curBinding = bindingRef.current;
      if (!curDoc || !curBinding || !curDoc.content) return;
      // Auto document->audio seek applies only to documents with exact subtitle/transcription anchors
      if ((curBinding.subtitleAnchors?.length ?? 0) < 2) return;

      const tl = getVirtualTimeline(curBinding);
      const effectiveDur =
        tl.totalDurationSec > 0
          ? tl.totalDurationSec
          : durationSec > 0
            ? durationSec
            : curBinding.durationSec || 0;
      if (effectiveDur <= 0) return;

      const curVirtual = currentTimeSecRef.current;
      const activeRange = getActiveSubtitleAnchorRange(curDoc.content, curVirtual, curBinding);
      const activeStart = activeRange
        ? activeRange.startOffset
        : audioTimeToCharOffset(curDoc.content, curVirtual, effectiveDur, curBinding);
      const activeEnd = activeRange ? activeRange.endOffset : activeStart + 1;

      // If the currently playing sentence is still visible on screen (e.g. slight scroll tweak),
      // keep playing smoothly instead of interrupting it.
      const overlapsVisible =
        activeEnd >= visibleStartOffset - 16 && activeStart <= visibleEndOffset + 16;
      if (overlapsVisible) return;

      const alignedOffset = resolveAlignTargetCharOffset(
        curDoc.content,
        visibleStartOffset,
        visibleEndOffset
      );
      const rawTargetSec = charOffsetToAudioTime(
        curDoc.content,
        alignedOffset,
        effectiveDur,
        curBinding
      );
      const targetSec = Math.max(0, Math.min(Math.max(0, effectiveDur - 0.5), rawTargetSec));
      if (Math.abs(targetSec - curVirtual) < 0.8) return;

      seekBurstRef.current.lastTapAt = 0;
      sentenceBurstRef.current.lastTapAt = 0;
      pendingAlignCalRef.current = null;
      pendingUserSeekLockRef.current = {
        until: Date.now() + 850,
        targetVirtualSec: targetSec,
      };
      setCurrentTimeSec(targetSec);
      await seekOrPlayVirtualPosition(curBinding, targetSec, true);
    },
    [durationSec, isPlaybackAllowedNow, seekOrPlayVirtualPosition]
  );

  const handleAlignAudioLongPress = useCallback(() => {
    const curDoc = docRef.current;
    const curBinding = bindingRef.current;
    if (!curDoc || !curBinding) return;
    if ((curBinding.subtitleAnchors?.length ?? 0) >= 2) return;
    if (isMultiTrackBinding(curBinding)) {
      onToastRef.current('多轨音频暂不支持 AI 对齐');
      return;
    }
    setAiAlignError(null);
    setAiAlignProgressText('');
    setAiAlignModalOpen(true);
  }, []);

  const handleCancelAiAlign = useCallback(() => {
    if (aiAlignAbortRef.current) {
      aiAlignAbortRef.current.abort();
      aiAlignAbortRef.current = null;
    }
    setAiAlignRunning(false);
    setAiAlignProgressText('');
    setAiAlignError(null);
    setAiAlignModalOpen(false);
  }, []);

  const handleConfirmAiAlign = useCallback(async () => {
    const curDoc = docRef.current;
    const curBinding = bindingRef.current;
    if (!curDoc || !curBinding || aiAlignRunning) return;
    if (isMultiTrackBinding(curBinding)) {
      setAiAlignError('多轨音频暂不支持 AI 对齐。');
      return;
    }

    const startDocId = curDoc.id;
    const startBoundAt = curBinding.boundAt;
    const ctrl = new AbortController();
    aiAlignAbortRef.current = ctrl;

    setAiAlignRunning(true);
    setAiAlignError(null);
    setAiAlignProgressText('正在准备音频…');

    try {
      const res = await runAiAudioAlignmentForBinding({
        docContent: curDoc.content,
        binding: curBinding,
        onProgress: (text) => {
          if (aiAlignAbortRef.current === ctrl) {
            setAiAlignProgressText(text);
          }
        },
        signal: ctrl.signal,
      });

      if (ctrl.signal.aborted) return;

      const latestDoc = docRef.current;
      const latestBinding = bindingRef.current;
      if (!latestDoc || !latestBinding || latestDoc.id !== startDocId || latestBinding.boundAt !== startBoundAt) {
        return;
      }

      const now = Date.now();
      const updated: DocAudioBinding = {
        ...latestBinding,
        durationSec: latestBinding.durationSec > 0 ? latestBinding.durationSec : res.durationSec,
        subtitleFileName: res.subtitleFileName,
        subtitleAnchors: res.anchors,
        calibrationAnchors: [],
        updatedAt: now,
      };
      pendingAlignCalRef.current = null;
      skipNextPageTurnCalAfterAlignRef.current = null;
      bindingRef.current = updated;
      setBinding(updated);
      await saveDocAudioBinding(updated);
      emitAudioSyncState(updated, now);

      setAiAlignModalOpen(false);
      setAiAlignProgressText('');
      setAiAlignError(null);
      onToastRef.current(`AI 对齐完成（匹配 ${res.matchedCount} 处）`, 2400);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      const msg = err instanceof Error ? err.message : 'AI 对齐失败，请重试。';
      setAiAlignError(msg);
      setAiAlignProgressText('');
    } finally {
      if (aiAlignAbortRef.current === ctrl) {
        aiAlignAbortRef.current = null;
      }
      setAiAlignRunning(false);
    }
  }, [aiAlignRunning, emitAudioSyncState]);

  useEffect(() => {
    return () => {
      if (aiAlignAbortRef.current) {
        aiAlignAbortRef.current.abort();
        aiAlignAbortRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (aiAlignAbortRef.current) {
      aiAlignAbortRef.current.abort();
      aiAlignAbortRef.current = null;
    }
    setAiAlignRunning(false);
    setAiAlignProgressText('');
    setAiAlignError(null);
    setAiAlignModalOpen(false);
  }, [doc?.id]);

  return {
    audioBinding: binding,
    showAudioBindModal: showBindModal,
    setShowAudioBindModal: setShowBindModal,
    showAudioMiniBar: showMiniBar,
    setShowAudioMiniBar: setShowMiniBar,
    isAudioPlaying: isPlaying,
    audioBusy,
    audioCurrentTimeSec: currentTimeSec,
    audioDurationSec: durationSec,
    audioActiveTrackIndex: activeTrackIndex,
    audioTrackCount: trackSummary.trackCount,
    audioActiveTrackTitle: trackSummary.activeTrackTitle,
    seekFollowNonce,
    aiAlignModalOpen,
    aiAlignRunning,
    aiAlignProgressText,
    aiAlignError,
    handleToolbarAudioClick,
    handleToggleBoundAudioPlay,
    handleToolbarAudioLongPress,
    handleSaveAudioBinding: handleSaveBinding,
    handleUnbindAudio: handleUnbind,
    handleStepAudioSentence: handleStepSentence,
    handleSeekAudioRelative: handleSeekRelative,
    handleAlignAudioToCurrentPage,
    handleAlignAudioLongPress,
    handleConfirmAiAlign,
    handleCancelAiAlign,
    handlePlayAudioFromCharOffset,
    handleSelectAudioTrack: handleSelectTrack,
    handleStepAudioTrack: handleStepTrack,
    handleShowAudioVolume: handleShowSystemVolume,
    handleAudioManualPageDown: handleManualPageDown,
    handleUserViewportNavigated,
    reloadAudioBinding,
    forceStopAudio,
  };
}
