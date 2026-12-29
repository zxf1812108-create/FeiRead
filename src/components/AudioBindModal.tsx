import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FileAudio, FolderOpen, RefreshCw, Sparkles, X } from 'lucide-react';
import {
  AudioTrackItem,
  DocAudioBinding,
  formatAudioTime,
  formatTrackShortTitle,
  getBindingTracks,
  getVirtualTimeline,
  isFolderAudioBinding,
  isMultiTrackBinding,
  isSupportedAudioFileName,
  sortAudioTracksNaturally,
} from '../utils/audioAlignment';
import { AI_ALIGN_SUBTITLE_LABEL, runAiAudioAlignmentForBinding } from '../utils/aiAudioAlign';
import { ASR_PRESETS, loadAsrConfig } from '../utils/audioTranscription';
import {
  isNativeAudioAvailable,
  pickNativeAudioFile,
  pickNativeAudioFolder,
  probeWebAudioDuration,
  scanNativeAudioFolder,
} from '../utils/audioPlayer';
import { deleteWebAudioBlobsForDoc, saveWebAudioBlob } from '../utils/audioStorage';
import { formatBytes } from '../utils/textParser';

interface AudioBindModalProps {
  docId: string;
  docTitle: string;
  docContent?: string;
  binding: DocAudioBinding | null;
  activeTrackIndex?: number;
  /** Provided in Reading mode so clicking a track jumps directly to that chapter */
  onSelectTrack?: (trackIndex: number) => Promise<void>;
  onSaveBinding: (next: DocAudioBinding, openBarAfterSave?: boolean) => Promise<void>;
  onUnbind: () => Promise<void>;
  onOpenSettings?: () => void;
  onClose: () => void;
}

const WEB_FOLDER_SOFT_LIMIT_BYTES = 260 * 1024 * 1024; // 260 MB guard for browser IndexedDB

function extractWebFolderName(files: File[]): string {
  for (const f of files) {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || '';
    const slash = rel.indexOf('/');
    if (slash > 0) {
      return rel.slice(0, slash);
    }
  }
  return '本地音频文件夹';
}

export const AudioBindModal: React.FC<AudioBindModalProps> = ({
  docId,
  docTitle,
  docContent,
  binding,
  activeTrackIndex,
  onSelectTrack,
  onSaveBinding,
  onUnbind,
  onOpenSettings,
  onClose,
}) => {
  const nativeMode = isNativeAudioAvailable();
  const audioInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const [working, setWorking] = useState(false);
  const [workingLabel, setWorkingLabel] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [confirmUnbind, setConfirmUnbind] = useState(false);
  const [confirmAiAlign, setConfirmAiAlign] = useState(false);
  const [aiAlignRunning, setAiAlignRunning] = useState(false);
  const [aiAlignProgress, setAiAlignProgress] = useState('');
  const aiAlignAbortRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (aiAlignAbortRef.current) {
        aiAlignAbortRef.current.abort();
        aiAlignAbortRef.current = null;
      }
    };
  }, []);

  const tracks = useMemo(() => getBindingTracks(binding), [binding]);
  const isFolderMode = useMemo(() => isFolderAudioBinding(binding), [binding]);
  const timeline = useMemo(() => getVirtualTimeline(binding), [binding]);
  const effectiveActiveIdx =
    typeof activeTrackIndex === 'number'
      ? activeTrackIndex
      : Math.max(0, Math.min(Math.max(0, tracks.length - 1), binding?.activeTrackIndex ?? 0));

  const totalFileSize = useMemo(() => {
    if (!binding) return 0;
    if (Array.isArray(binding.tracks) && binding.tracks.length > 0) {
      return binding.tracks.reduce((sum, t) => sum + (t.fileSize || 0), 0);
    }
    return binding.fileSize || 0;
  }, [binding]);

  const handlePickAudio = async (allowAllTypes = false) => {
    setErrorMsg(null);
    setStatusNote(null);

    if (nativeMode) {
      setWorking(true);
      setWorkingLabel('正在读取音频…');
      try {
        const res = await pickNativeAudioFile(allowAllTypes);
        if (res.cancelled) return;
        if (!res.ok || !res.uri) {
          setErrorMsg(res.error || '未能获取该音频文件的读取权限');
          return;
        }
        const now = Date.now();
        const next: DocAudioBinding = {
          docId,
          sourceType: 'android-saf',
          uri: res.uri,
          fileName: res.fileName || '未命名音频',
          mimeType: res.mimeType || 'audio/*',
          fileSize: res.fileSize ?? 0,
          durationSec: res.durationSec ?? 0,
          managedByApp: false,
          calibrationAnchors: [],
          autoFollowPage: false,
          playbackRate: binding?.playbackRate || 1.0,
          lastAudioTimeSec: 0,
          boundAt: now,
          updatedAt: now,
        };
        const isFirstBind = !binding;
        await onSaveBinding(next, isFirstBind);
        onClose();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '选择音频文件失败');
      } finally {
        setWorking(false);
        setWorkingLabel('');
      }
      return;
    }

    audioInputRef.current?.click();
  };

  const handlePickAudioFolder = async () => {
    setErrorMsg(null);
    setStatusNote(null);

    if (nativeMode) {
      setWorking(true);
      setWorkingLabel('正在选择文件夹…');
      try {
        const picked = await pickNativeAudioFolder();
        if (picked.cancelled) return;
        if (!picked.ok || !picked.treeUri) {
          setErrorMsg(picked.error || '未能获取该文件夹的读取权限');
          return;
        }

        setWorkingLabel('正在扫描文件夹内的音频…');
        const scanned = await scanNativeAudioFolder(picked.treeUri);
        if (!scanned.ok) {
          setErrorMsg(scanned.error || '扫描音频文件夹失败');
          return;
        }
        const rawFiles = Array.isArray(scanned.files) ? scanned.files : [];
        if (rawFiles.length === 0) {
          setErrorMsg('该文件夹内未找到受支持的音频文件（支持 mp3 / m4a / m4b / ogg / flac / wav 等）');
          return;
        }

        const sortedFiles = sortAudioTracksNaturally(rawFiles);
        const now = Date.now();
        const builtTracks: AudioTrackItem[] = sortedFiles.map((f, idx) => ({
          id: `t_${idx}_${now.toString(36)}`,
          uri: f.uri,
          fileName: f.fileName,
          relativePath: f.relativePath || f.fileName,
          mimeType: f.mimeType || 'audio/*',
          fileSize: f.fileSize || 0,
          durationSec: 0,
          durationProbed: false,
        }));

        const folderName = scanned.folderLabel || picked.folderLabel || '音频文件夹';
        const sumSize = builtTracks.reduce((acc, t) => acc + t.fileSize, 0);
        const tempBinding: DocAudioBinding = {
          docId,
          sourceType: 'android-saf',
          uri: builtTracks[0]?.uri,
          fileName: folderName,
          folderName,
          folderTreeUri: picked.treeUri,
          mimeType: builtTracks[0]?.mimeType || 'audio/*',
          fileSize: sumSize,
          durationSec: 0,
          tracks: builtTracks,
          activeTrackIndex: 0,
          activeTrackTimeSec: 0,
          managedByApp: false,
          calibrationAnchors: [],
          autoFollowPage: false,
          playbackRate: binding?.playbackRate || 1.0,
          lastAudioTimeSec: 0,
          boundAt: now,
          updatedAt: now,
        };
        const tl = getVirtualTimeline(tempBinding);
        const next: DocAudioBinding = {
          ...tempBinding,
          durationSec: tl.totalDurationSec,
        };

        const isFirstBind = !binding;
        await onSaveBinding(next, isFirstBind);
        onClose();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '附加音频文件夹失败');
      } finally {
        setWorking(false);
        setWorkingLabel('');
      }
      return;
    }

    folderInputRef.current?.click();
  };

  const handleRefreshNativeFolder = async () => {
    if (!binding?.folderTreeUri || !nativeMode) return;
    setErrorMsg(null);
    setStatusNote(null);
    setWorking(true);
    setWorkingLabel('正在刷新文件夹曲目…');
    try {
      const scanned = await scanNativeAudioFolder(binding.folderTreeUri);
      if (!scanned.ok) {
        setErrorMsg(scanned.error || '无法读取原文件夹，请重新选择');
        return;
      }
      const rawFiles = Array.isArray(scanned.files) ? scanned.files : [];
      if (rawFiles.length === 0) {
        setErrorMsg('文件夹内当前没有可用音频文件');
        return;
      }

      const prevByUri = new Map<string, AudioTrackItem>();
      const prevByRel = new Map<string, AudioTrackItem>();
      for (const t of getBindingTracks(binding)) {
        if (t.uri) prevByUri.set(t.uri, t);
        prevByRel.set(t.relativePath || t.fileName, t);
      }

      const currentTrack = getBindingTracks(binding)[effectiveActiveIdx];
      const sortedFiles = sortAudioTracksNaturally(rawFiles);
      const now = Date.now();
      const refreshedTracks: AudioTrackItem[] = sortedFiles.map((f, idx) => {
        const old = prevByUri.get(f.uri) || prevByRel.get(f.relativePath || f.fileName);
        return {
          id: old?.id || `t_${idx}_${now.toString(36)}`,
          uri: f.uri,
          fileName: f.fileName,
          relativePath: f.relativePath || f.fileName,
          mimeType: f.mimeType || old?.mimeType || 'audio/*',
          fileSize: f.fileSize || old?.fileSize || 0,
          durationSec: old?.durationSec || 0,
          durationProbed: Boolean(old?.durationProbed && (old?.durationSec || 0) > 0),
        };
      });

      // Preserve active track position if the current track still exists in the refreshed folder
      let nextActiveIdx = 0;
      let nextActiveLocalSec = 0;
      if (currentTrack) {
        const foundIdx = refreshedTracks.findIndex(
          (t) =>
            (currentTrack.uri && t.uri === currentTrack.uri) ||
            (t.relativePath || t.fileName) === (currentTrack.relativePath || currentTrack.fileName)
        );
        if (foundIdx >= 0) {
          nextActiveIdx = foundIdx;
          nextActiveLocalSec = binding.activeTrackTimeSec || 0;
        }
      }

      const folderName = scanned.folderLabel || binding.folderName || binding.fileName;
      const sumSize = refreshedTracks.reduce((acc, t) => acc + t.fileSize, 0);
      const draft: DocAudioBinding = {
        ...binding,
        uri: refreshedTracks[0]?.uri,
        fileName: folderName,
        folderName,
        fileSize: sumSize,
        tracks: refreshedTracks,
        activeTrackIndex: nextActiveIdx,
        activeTrackTimeSec: nextActiveLocalSec,
        updatedAt: now,
      };
      const tl = getVirtualTimeline(draft);
      const updated: DocAudioBinding = {
        ...draft,
        durationSec: tl.totalDurationSec,
      };
      await onSaveBinding(updated, false);
      setStatusNote(`已刷新曲目（共 ${refreshedTracks.length} 个音频）`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '刷新文件夹失败');
    } finally {
      setWorking(false);
      setWorkingLabel('');
    }
  };

  const handleWebAudioFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setWorking(true);
    setWorkingLabel('正在读取音频…');
    setErrorMsg(null);
    setStatusNote(null);
    try {
      const durationSec = await probeWebAudioDuration(file);
      await deleteWebAudioBlobsForDoc(docId);
      await saveWebAudioBlob(docId, file);
      const now = Date.now();
      const next: DocAudioBinding = {
        docId,
        sourceType: 'web-idb',
        fileName: file.name || '未命名音频',
        mimeType: file.type || 'audio/*',
        fileSize: file.size || 0,
        durationSec,
        managedByApp: false,
        calibrationAnchors: [],
        autoFollowPage: false,
        playbackRate: binding?.playbackRate || 1.0,
        lastAudioTimeSec: 0,
        boundAt: now,
        updatedAt: now,
      };
      const isFirstBind = !binding;
      await onSaveBinding(next, isFirstBind);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '读取音频文件失败');
    } finally {
      setWorking(false);
      setWorkingLabel('');
    }
  };

  const handleWebAudioFolderChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files || []);
    e.target.value = '';
    if (fileList.length === 0) return;

    const audioFiles = fileList.filter(
      (f) => f.size > 0 && isSupportedAudioFileName(f.name, f.type)
    );
    if (audioFiles.length === 0) {
      setErrorMsg('所选文件夹内未找到受支持的音频文件');
      return;
    }

    const totalBytes = audioFiles.reduce((sum, f) => sum + f.size, 0);
    if (totalBytes > WEB_FOLDER_SOFT_LIMIT_BYTES) {
      setErrorMsg(
        `网页端本地缓存暂不支持超过 ${formatBytes(WEB_FOLDER_SOFT_LIMIT_BYTES)} 的大型有声书文件夹（当前 ${formatBytes(totalBytes)}），建议在安卓端使用零拷贝文件夹挂载。`
      );
      return;
    }

    setWorking(true);
    setWorkingLabel(`正在导入 ${audioFiles.length} 个音频…`);
    setErrorMsg(null);
    setStatusNote(null);
    try {
      const folderName = extractWebFolderName(audioFiles);
      const withPaths = audioFiles.map((file) => {
        const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        const strippedRel = rel.startsWith(`${folderName}/`) ? rel.slice(folderName.length + 1) : rel;
        return {
          file,
          fileName: file.name,
          relativePath: strippedRel || file.name,
        };
      });
      const sorted = sortAudioTracksNaturally(withPaths);

      await deleteWebAudioBlobsForDoc(docId);
      const now = Date.now();
      const builtTracks: AudioTrackItem[] = [];

      for (let i = 0; i < sorted.length; i++) {
        const item = sorted[i];
        const trackId = `t_${i}_${now.toString(36)}`;
        const blobKey = `${docId}::track::${trackId}`;
        await saveWebAudioBlob(blobKey, item.file);
        builtTracks.push({
          id: trackId,
          webBlobKey: blobKey,
          fileName: item.fileName,
          relativePath: item.relativePath,
          mimeType: item.file.type || 'audio/*',
          fileSize: item.file.size || 0,
          durationSec: 0,
          durationProbed: false,
        });
      }

      const draft: DocAudioBinding = {
        docId,
        sourceType: 'web-idb',
        fileName: folderName,
        folderName,
        mimeType: builtTracks[0]?.mimeType || 'audio/*',
        fileSize: totalBytes,
        durationSec: 0,
        tracks: builtTracks,
        activeTrackIndex: 0,
        activeTrackTimeSec: 0,
        managedByApp: false,
        calibrationAnchors: [],
        autoFollowPage: false,
        playbackRate: binding?.playbackRate || 1.0,
        lastAudioTimeSec: 0,
        boundAt: now,
        updatedAt: now,
      };
      const tl = getVirtualTimeline(draft);
      const next: DocAudioBinding = {
        ...draft,
        durationSec: tl.totalDurationSec,
      };

      const isFirstBind = !binding;
      await onSaveBinding(next, isFirstBind);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '导入音频文件夹失败（可能超出浏览器存储空间）');
    } finally {
      setWorking(false);
      setWorkingLabel('');
    }
  };

  const isAiAligned = Boolean(
    binding &&
      binding.subtitleFileName === AI_ALIGN_SUBTITLE_LABEL &&
      (binding.subtitleAnchors?.length ?? 0) >= 2
  );

  const hasExactSubtitles = Boolean(
    binding && binding.subtitleAnchors && binding.subtitleAnchors.length >= 2
  );
  const isMultiTrack = useMemo(() => isMultiTrackBinding(binding), [binding]);

  const handleCancelAiAlign = () => {
    if (aiAlignAbortRef.current) {
      aiAlignAbortRef.current.abort();
      aiAlignAbortRef.current = null;
    }
    setAiAlignRunning(false);
    setAiAlignProgress('');
    setConfirmAiAlign(false);
  };

  const handleStartAiAlign = async () => {
    if (!binding || aiAlignRunning) return;
    if (isMultiTrack) {
      setErrorMsg('多轨音频暂不支持 AI 对齐。');
      setConfirmAiAlign(false);
      return;
    }
    if (!docContent || docContent.trim().length < 2) {
      setErrorMsg('当前文档正文为空，无法执行 AI 对齐。');
      setConfirmAiAlign(false);
      return;
    }

    const ctrl = new AbortController();
    aiAlignAbortRef.current = ctrl;
    setErrorMsg(null);
    setStatusNote(null);
    setAiAlignRunning(true);
    setAiAlignProgress('正在准备音频…');

    try {
      const res = await runAiAudioAlignmentForBinding({
        docContent,
        binding,
        onProgress: (text) => {
          if (isMountedRef.current && aiAlignAbortRef.current === ctrl) {
            setAiAlignProgress(text);
          }
        },
        signal: ctrl.signal,
      });

      if (ctrl.signal.aborted || !isMountedRef.current) return;

      const updated: DocAudioBinding = {
        ...binding,
        durationSec: binding.durationSec > 0 ? binding.durationSec : res.durationSec,
        subtitleFileName: res.subtitleFileName,
        subtitleAnchors: res.anchors,
        calibrationAnchors: [],
        updatedAt: Date.now(),
      };
      await onSaveBinding(updated, false);
      if (isMountedRef.current) {
        setConfirmAiAlign(false);
        setAiAlignProgress('');
        setStatusNote(`AI 对齐完成（匹配 ${res.matchedCount} 处）`);
      }
    } catch (err) {
      if (ctrl.signal.aborted || !isMountedRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'AI 对齐失败，请重试。');
      setConfirmAiAlign(false);
      setAiAlignProgress('');
    } finally {
      if (aiAlignAbortRef.current === ctrl) {
        aiAlignAbortRef.current = null;
      }
      if (isMountedRef.current) {
        setAiAlignRunning(false);
      }
    }
  };

  const handleClearCalibration = async () => {
    if (!binding) return;
    setErrorMsg(null);
    const next: DocAudioBinding = {
      ...binding,
      calibrationAnchors: [],
      ...(isAiAligned
        ? { subtitleAnchors: undefined, subtitleFileName: undefined }
        : {}),
      updatedAt: Date.now(),
    };
    await onSaveBinding(next, false);
    setStatusNote(isAiAligned ? '已重置 AI 对齐，恢复普通播放模式' : '已重置对齐记录');
  };

  const primaryBtnCls =
    'w-full h-10 rounded-xl bg-[var(--fei-btn-primary-bg)] text-[var(--fei-btn-primary-text)] text-[13px] font-medium inline-flex items-center justify-center gap-2 hover:opacity-90 active:opacity-80 disabled:opacity-50 transition-opacity cursor-pointer select-none';
  const secondaryBtnCls =
    'w-full h-9 rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] inline-flex items-center justify-center gap-1.5 hover:bg-[var(--fei-bg-selected)] disabled:opacity-50 transition-colors cursor-pointer select-none';

  const asrCfg = confirmAiAlign ? loadAsrConfig() : null;
  const asrPreset = asrCfg ? ASR_PRESETS[asrCfg.preset] : null;
  const canRedirectToSettings = Boolean(
    onOpenSettings && errorMsg && (errorMsg.includes('设置') || errorMsg.includes('API Key'))
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={binding ? '管理附加音频' : '附加本地音频或有声书文件夹'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 dark:bg-black/45 eink:bg-transparent p-4 select-none"
      onClick={() => {
        if (!aiAlignRunning) onClose();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[380px] max-h-[86vh] flex flex-col bg-[var(--fei-bg-surface)] border-[1.5px] border-[var(--fei-modal-border)] rounded-2xl shadow-xl eink:shadow-none text-[var(--fei-text-primary)] overflow-hidden"
      >
        <input
          ref={audioInputRef}
          type="file"
          accept="audio/*,.mp3,.m4a,.m4b,.ogg,.opus,.wav,.flac,.aac"
          className="hidden"
          onChange={handleWebAudioFileChange}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          // @ts-expect-error webkitdirectory is supported in Chromium/Safari/Firefox for local folder selection
          webkitdirectory=""
          directory=""
          className="hidden"
          onChange={handleWebAudioFolderChange}
        />

        <div className="p-4 sm:p-5 space-y-3.5 overflow-y-auto">
          {/* Header */}
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-[14.5px] font-medium text-[var(--fei-text-primary)] leading-snug">
                {binding ? '管理附加音频' : '附加音频 / 有声书'}
              </h3>
              <p className="text-[12px] text-[var(--fei-text-muted)] truncate mt-0.5">
                {docTitle}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="w-7 h-7 -mr-1 -mt-0.5 inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] transition-colors shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {!binding ? (
            <>
              <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] px-3.5 py-3 text-[12px] leading-relaxed text-[var(--fei-text-muted)]">
                {nativeMode
                  ? '可直接附加单个本地音频，或选择整个有声书文件夹（自动按章节自然排序并连播）。零拷贝引用原文件，不额外占用存储空间。'
                  : '可选择单个本地音频文件，或选择本地文件夹整体附加为有声书（自动按章节自然排序）。'}
              </div>

              <div className="space-y-2 pt-0.5">
                <button
                  type="button"
                  disabled={working}
                  onClick={() => void handlePickAudio(false)}
                  className={primaryBtnCls}
                >
                  <FileAudio className="w-4 h-4" strokeWidth={1.8} />
                  <span>{working ? workingLabel || '正在处理…' : '选择本地音频文件'}</span>
                </button>

                <button
                  type="button"
                  disabled={working}
                  onClick={() => void handlePickAudioFolder()}
                  className={secondaryBtnCls}
                >
                  <FolderOpen className="w-4 h-4" strokeWidth={1.8} />
                  <span>选择本地文件夹（整本有声书）</span>
                </button>

                {nativeMode && (
                  <button
                    type="button"
                    disabled={working}
                    onClick={() => void handlePickAudio(true)}
                    className="w-full py-1 text-[11.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] transition-colors cursor-pointer"
                  >
                    找不到 .m4b / .opus？从全部文件中选择
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              {/* Current Bound Audio Summary */}
              <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] px-3.5 py-3 space-y-2.5">
                <div className="flex items-start gap-2">
                  {isFolderMode ? (
                    <FolderOpen
                      className="w-4 h-4 mt-0.5 shrink-0 text-[var(--fei-text-muted)]"
                      strokeWidth={1.8}
                    />
                  ) : (
                    <FileAudio
                      className="w-4 h-4 mt-0.5 shrink-0 text-[var(--fei-text-muted)]"
                      strokeWidth={1.8}
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-[var(--fei-text-primary)] break-all leading-snug">
                      {binding.folderName || binding.fileName}
                    </div>
                    <div className="text-[11.5px] text-[var(--fei-text-muted)] mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 tabular-nums">
                      {tracks.length > 1 && <span>共 {tracks.length} 轨</span>}
                      {timeline.totalDurationSec > 0 && (
                        <span>
                          {timeline.allProbed ? '总时长 ' : '约 '}
                          {formatAudioTime(timeline.totalDurationSec)}
                        </span>
                      )}
                      {totalFileSize > 0 && <span>{formatBytes(totalFileSize)}</span>}
                      <span>
                        {binding.managedByApp
                          ? '自动下载'
                          : binding.sourceType === 'android-saf'
                            ? isFolderMode
                              ? '引用手机文件夹'
                              : '引用手机原文件'
                            : '本机离线缓存'}
                      </span>
                    </div>
                  </div>
                  {nativeMode && binding.folderTreeUri && (
                    <button
                      type="button"
                      disabled={working}
                      onClick={() => void handleRefreshNativeFolder()}
                      aria-label="刷新文件夹曲目"
                      title="重新扫描文件夹内新增或变更的音频"
                      className="w-7 h-7 inline-flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] disabled:opacity-40 transition-colors shrink-0 cursor-pointer"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${working ? 'animate-spin eink:animate-none' : ''}`}
                        strokeWidth={1.85}
                      />
                    </button>
                  )}
                </div>

                {/* Multi-track chapter list preview & switcher */}
                {tracks.length > 1 && (
                  <div className="pt-2 border-t border-[var(--fei-border)]/70">
                    <div className="flex items-center justify-between text-[11px] text-[var(--fei-text-muted)] mb-1.5">
                      <span>{onSelectTrack ? '曲目列表（点击切换播放）' : '曲目顺序预览'}</span>
                      <span className="tabular-nums">
                        当前 {effectiveActiveIdx + 1}/{tracks.length}
                      </span>
                    </div>
                    <div className="max-h-[160px] overflow-y-auto -mx-1 px-1 space-y-0.5">
                      {tracks.map((track, idx) => {
                        const isActive = idx === effectiveActiveIdx;
                        const label = formatTrackShortTitle(track.fileName);
                        const rowCls = `w-full px-2 py-1.5 rounded-lg text-left text-[12px] flex items-center justify-between gap-2 transition-colors ${
                          isActive
                            ? 'bg-[var(--fei-bg-selected)] text-[var(--fei-text-primary)] font-medium'
                            : 'text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)] hover:text-[var(--fei-text-primary)]'
                        }`;
                        if (onSelectTrack) {
                          return (
                            <button
                              key={track.id}
                              type="button"
                              disabled={working}
                              onClick={async () => {
                                await onSelectTrack(idx);
                                onClose();
                              }}
                              className={`${rowCls} cursor-pointer`}
                            >
                              <span className="min-w-0 truncate">
                                <span className="tabular-nums opacity-70 mr-1.5">
                                  {String(idx + 1).padStart(2, '0')}.
                                </span>
                                {label}
                              </span>
                              {track.durationSec > 0 && (
                                <span className="text-[11px] tabular-nums opacity-70 shrink-0">
                                  {formatAudioTime(track.durationSec)}
                                </span>
                              )}
                            </button>
                          );
                        }
                        return (
                          <div key={track.id} className={rowCls}>
                            <span className="min-w-0 truncate">
                              <span className="tabular-nums opacity-70 mr-1.5">
                                {String(idx + 1).padStart(2, '0')}.
                              </span>
                              {label}
                            </span>
                            {track.durationSec > 0 && (
                              <span className="text-[11px] tabular-nums opacity-70 shrink-0">
                                {formatAudioTime(track.durationSec)}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Replace Actions */}
              <div className="space-y-2">
                {!isMultiTrack && !hasExactSubtitles && !confirmAiAlign && !aiAlignRunning && (
                  <button
                    type="button"
                    disabled={working}
                    onClick={() => {
                      setErrorMsg(null);
                      setStatusNote(null);
                      setConfirmUnbind(false);
                      setConfirmAiAlign(true);
                    }}
                    className={secondaryBtnCls}
                  >
                    <Sparkles className="w-4 h-4" strokeWidth={1.8} />
                    <span>AI 对齐</span>
                  </button>
                )}
                {confirmAiAlign && !aiAlignRunning && (
                  <div className="rounded-xl border border-[var(--fei-border-strong)] bg-[var(--fei-bg-subtle)] px-3 py-2.5 space-y-2">
                    <p className="text-[12px] text-[var(--fei-text-secondary)] leading-relaxed">
                      将当前音频（{binding.fileName || '已绑定音频'}
                      {timeline.totalDurationSec > 0 ? `，${formatAudioTime(timeline.totalDurationSec)}` : ''}
                      ）发送至转写服务（{asrPreset ? asrPreset.shortLabel : '自定义'} · {asrCfg?.model}）生成时间戳并匹配到正文（不生成临时文档）。
                    </p>
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmAiAlign(false)}
                        className="px-2.5 h-7 rounded-lg text-[11.5px] text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)] cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleStartAiAlign()}
                        className="px-2.5 h-7 rounded-lg text-[11.5px] font-medium bg-[var(--fei-btn-primary-bg)] text-[var(--fei-btn-primary-text)] cursor-pointer"
                      >
                        开始对齐
                      </button>
                    </div>
                  </div>
                )}
                {aiAlignRunning && (
                  <div className="rounded-xl border border-[var(--fei-border-strong)] bg-[var(--fei-bg-subtle)] px-3 py-2.5 flex items-center justify-between gap-2">
                    <span className="text-[12px] text-[var(--fei-text-secondary)] truncate">
                      {aiAlignProgress || '正在执行 AI 对齐…'}
                    </span>
                    <button
                      type="button"
                      onClick={handleCancelAiAlign}
                      className="px-2.5 h-7 rounded-lg text-[11.5px] text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)] shrink-0 cursor-pointer"
                    >
                      取消
                    </button>
                  </div>
                )}
                {canRedirectToSettings && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenSettings?.();
                    }}
                    className="w-full py-0.5 text-[11.5px] font-medium text-[var(--fei-text-primary)] underline underline-offset-2 cursor-pointer"
                  >
                    前往设置配置转写服务
                  </button>
                )}
                <button
                  type="button"
                  disabled={working || aiAlignRunning}
                  onClick={() => void handlePickAudio(false)}
                  className={primaryBtnCls}
                >
                  <FileAudio className="w-4 h-4" strokeWidth={1.8} />
                  <span>{working ? workingLabel || '正在处理…' : '更换为单个音频文件'}</span>
                </button>
                <button
                  type="button"
                  disabled={working || aiAlignRunning}
                  onClick={() => void handlePickAudioFolder()}
                  className={secondaryBtnCls}
                >
                  <FolderOpen className="w-4 h-4" strokeWidth={1.8} />
                  <span>更换为音频文件夹（有声书）</span>
                </button>
                {nativeMode && (
                  <button
                    type="button"
                    disabled={working || aiAlignRunning}
                    onClick={() => void handlePickAudio(true)}
                    className="w-full py-0.5 text-[11.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] transition-colors cursor-pointer"
                  >
                    从全部文件中选择单文件
                  </button>
                )}
              </div>

              {/* Subtle muted text utilities: Reset Calibration / Unbind */}
              {!confirmUnbind ? (
                <div className="pt-0.5 flex items-center justify-center gap-4 text-[11.5px] text-[var(--fei-text-muted)]">
                  {(binding.calibrationAnchors.length > 0 || isAiAligned) && (
                    <button
                      type="button"
                      disabled={working}
                      onClick={() => void handleClearCalibration()}
                      className="hover:text-[var(--fei-text-primary)] transition-colors cursor-pointer"
                    >
                      {isAiAligned
                        ? `重置对齐 (AI)`
                        : `重置对齐 (${binding.calibrationAnchors.length})`}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={working}
                    onClick={() => setConfirmUnbind(true)}
                    className="hover:text-[var(--fei-text-primary)] transition-colors cursor-pointer"
                  >
                    解除绑定
                  </button>
                </div>
              ) : (
                <div className="rounded-xl border border-[var(--fei-border-strong)] bg-[var(--fei-bg-subtle)] px-3 py-2 flex items-center justify-between gap-2">
                  <span className="text-[12px] text-[var(--fei-text-primary)]">
                    仅解绑，不删除原文件？
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setConfirmUnbind(false)}
                      className="px-2.5 h-7 rounded-lg text-[11.5px] text-[var(--fei-text-muted)] hover:bg-[var(--fei-bg-hover)] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setWorking(true);
                        try {
                          await onUnbind();
                          onClose();
                        } finally {
                          setWorking(false);
                        }
                      }}
                      className="px-2.5 h-7 rounded-lg text-[11.5px] font-medium bg-[var(--fei-btn-primary-bg)] text-[var(--fei-btn-primary-text)] cursor-pointer"
                    >
                      确认解绑
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {errorMsg && (
            <p className="text-[12px] leading-snug text-red-600 dark:text-red-400 eink:text-[var(--fei-text-primary)] eink:font-medium">
              {errorMsg}
            </p>
          )}
          {statusNote && !errorMsg && (
            <p className="text-[12px] leading-snug text-center text-[var(--fei-text-muted)]">
              {statusNote}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
