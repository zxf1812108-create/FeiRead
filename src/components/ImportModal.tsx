import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  Eye,
  EyeOff,
  FileText,
  Folder,
  Headphones,
  Loader2,
  Plus,
  Settings2,
  X,
} from 'lucide-react';
import { FolderNode } from '../types';
import { AudioSubtitleAnchor, isSupportedAudioFileName } from '../utils/audioAlignment';
import { isNativeAudioAvailable, pickNativeAudioFile } from '../utils/audioPlayer';
import { useKeepScreenOnWhile } from '../hooks/useReaderWakeLock';
import {
  ASR_PRESETS,
  AsrLanguageOption,
  AsrPresetId,
  AsrServiceConfig,
  AudioImportSource,
  loadAsrConfig,
  saveAsrConfig,
  transcribeImportedAudio,
} from '../utils/audioTranscription';
import {
  ExtractedEbookImage,
  isEbookFile,
  isSupportedImportFile,
  parseEbookFile,
} from '../utils/ebookParser';
import { INBOX_FOLDER_ID, isReservedInboxName } from '../utils/inbox';
import {
  clearStoredAsrToken,
  hasStoredAsrToken,
  saveStoredAsrToken,
} from '../utils/secureSecret';
import { readTextFileSmart } from '../utils/textParser';

export interface ImportedAudioDocPayload {
  title: string;
  content: string;
  folderId: string;
  source: AudioImportSource;
  durationSec: number;
  subtitleAnchors: AudioSubtitleAnchor[];
  cueCount: number;
}

interface ImportModalProps {
  folders: FolderNode[];
  defaultFolderId: string | null;
  onCreateFolder: (name: string) => FolderNode | null;
  onImportDocs: (
    items: Array<{
      title: string;
      content: string;
      folderId: string | null;
      format?: 'txt' | 'md';
      images?: ExtractedEbookImage[];
    }>
  ) => void | Promise<void>;
  onImportAudioDoc?: (payload: ImportedAudioDocPayload) => Promise<void>;
  onClose: () => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  folders,
  defaultFolderId,
  onCreateFolder,
  onImportDocs,
  onImportAudioDoc,
  onClose,
}) => {
  const sortedFolders = useMemo(
    () =>
      [...folders]
        .filter((f) => f.id !== INBOX_FOLDER_ID)
        .sort((a, b) => a.order - b.order),
    [folders]
  );

  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(() => {
    if (defaultFolderId && folders.some((f) => f.id === defaultFolderId)) {
      return defaultFolderId;
    }
    return sortedFolders[0]?.id ?? null;
  });

  const effectiveFolderId = useMemo(() => {
    if (selectedFolderId && sortedFolders.some((f) => f.id === selectedFolderId)) {
      return selectedFolderId;
    }
    return sortedFolders[0]?.id ?? null;
  }, [selectedFolderId, sortedFolders]);

  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteContent, setPasteContent] = useState('');
  const [dragging, setDragging] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Online Universal Audio Transcription state
  const [asrConfig, setAsrConfig] = useState<AsrServiceConfig>(() => loadAsrConfig());
  const [hasSavedToken, setHasSavedToken] = useState(false);
  const [tokenDraft, setTokenDraft] = useState('');
  const [showTokenText, setShowTokenText] = useState(false);
  const [showAsrConfig, setShowAsrConfig] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeFileName, setTranscribeFileName] = useState('');
  const [transcribeStatus, setTranscribeStatus] = useState('');
  const audioInputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useKeepScreenOnWhile(transcribing);

  useEffect(() => {
    let alive = true;
    void hasStoredAsrToken().then((exists) => {
      if (alive) setHasSavedToken(exists);
    });
    return () => {
      alive = false;
      abortControllerRef.current?.abort();
    };
  }, []);

  const isBusy = importing || transcribing;

  const updateAsrConfig = (patch: Partial<AsrServiceConfig>) => {
    setAsrConfig((prev) => {
      const next = { ...prev, ...patch };
      saveAsrConfig(next);
      return next;
    });
  };

  const handleSelectAsrPreset = (presetId: AsrPresetId) => {
    const def = ASR_PRESETS[presetId];
    setError(null);
    setAsrConfig((prev) => {
      const next: AsrServiceConfig = {
        ...prev,
        preset: presetId,
        endpoint:
          presetId === 'custom' && prev.preset === 'custom' ? prev.endpoint : def.endpoint,
        model: presetId === 'custom' && prev.preset === 'custom' ? prev.model : def.model,
        responseFormat: def.responseFormat,
      };
      saveAsrConfig(next);
      return next;
    });
  };

  const persistPendingTokenIfTyped = async (): Promise<string | undefined> => {
    const trimmed = tokenDraft.trim();
    if (!trimmed) return undefined;
    const saved = await saveStoredAsrToken(trimmed);
    if (saved) {
      setHasSavedToken(true);
      setTokenDraft('');
    }
    return trimmed;
  };

  const handleSaveAsrSettings = async () => {
    setError(null);
    const trimmedEndpoint = asrConfig.endpoint.trim();
    if (
      trimmedEndpoint &&
      !trimmedEndpoint.startsWith('https://') &&
      !trimmedEndpoint.startsWith('http://')
    ) {
      setError('转写接口地址须以 https:// 或 http:// 开头。');
      return;
    }
    saveAsrConfig({
      ...asrConfig,
      endpoint: trimmedEndpoint,
      model: asrConfig.model.trim(),
    });
    await persistPendingTokenIfTyped();
    setShowAsrConfig(false);
  };

  const handleClearSavedToken = async () => {
    await clearStoredAsrToken();
    setHasSavedToken(false);
    setTokenDraft('');
  };

  const runAudioTranscription = async (source: AudioImportSource) => {
    if (!effectiveFolderId) {
      setError('请先新建一个目标目录后再导入。');
      return;
    }
    if (!onImportAudioDoc) return;

    const trimmedEndpoint = asrConfig.endpoint.trim();
    const effectiveConfig: AsrServiceConfig = {
      ...asrConfig,
      endpoint: trimmedEndpoint,
      model: asrConfig.model.trim(),
    };
    saveAsrConfig(effectiveConfig);

    const typedToken = await persistPendingTokenIfTyped();
    const presetDef = ASR_PRESETS[effectiveConfig.preset];
    if (
      !trimmedEndpoint ||
      (!trimmedEndpoint.startsWith('https://') && !trimmedEndpoint.startsWith('http://'))
    ) {
      setShowAsrConfig(true);
      setError('请先填写有效的转写服务地址。');
      return;
    }
    if (presetDef.requiresToken && !hasSavedToken && !typedToken) {
      setShowAsrConfig(true);
      setError(`请先填写 ${presetDef.shortLabel} 的 API Key，再导入音频。`);
      return;
    }

    setError(null);
    setShowAsrConfig(false);
    setTranscribing(true);
    setTranscribeFileName(source.fileName);
    setTranscribeStatus('正在准备音频转写…');

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const result = await transcribeImportedAudio({
        source,
        config: effectiveConfig,
        tokenOverride: typedToken,
        onProgress: (msg) => setTranscribeStatus(msg),
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;

      setTranscribeStatus('正在保存文档并自动绑定音频…');
      await onImportAudioDoc({
        title: result.title,
        content: result.content,
        folderId: effectiveFolderId,
        source,
        durationSec: result.durationSec,
        subtitleAnchors: result.subtitleAnchors,
        cueCount: result.cueCount,
      });
      onClose();
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : '音频转写失败，请稍后重试。');
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setTranscribing(false);
      setTranscribeStatus('');
      setTranscribeFileName('');
    }
  };

  const handleStartAudioImportClick = async () => {
    if (isBusy) return;
    setError(null);
    if (!effectiveFolderId) {
      setError('请先新建一个目标目录后再导入。');
      return;
    }

    const trimmedEndpoint = asrConfig.endpoint.trim();
    const presetDef = ASR_PRESETS[asrConfig.preset];
    const hasTokenReady = hasSavedToken || tokenDraft.trim().length > 0;
    if (
      !trimmedEndpoint ||
      (!trimmedEndpoint.startsWith('https://') && !trimmedEndpoint.startsWith('http://')) ||
      (presetDef.requiresToken && !hasTokenReady)
    ) {
      setShowAsrConfig(true);
      setError(
        !trimmedEndpoint
          ? '请先在下方配置转写服务地址。'
          : `请先填写 ${presetDef.shortLabel} 的 API Key 后再选择音频。`
      );
      return;
    }

    if (isNativeAudioAvailable()) {
      const picked = await pickNativeAudioFile(false);
      if (picked.cancelled) return;
      if (!picked.ok || !picked.uri) {
        setError(picked.error || '未能读取所选音频文件。');
        return;
      }
      await runAudioTranscription({
        kind: 'android-saf',
        uri: picked.uri,
        fileName: picked.fileName || '音频文档.mp3',
        mimeType: picked.mimeType || 'audio/mpeg',
        fileSize: picked.fileSize || 0,
        durationSec: picked.durationSec || 0,
      });
      return;
    }

    audioInputRef.current?.click();
  };

  const handleWebAudioFileChosen = async (file: File) => {
    if (!isSupportedAudioFileName(file.name, file.type)) {
      setError('请选择常见的音频文件（如 .mp3、.m4a、.wav、.ogg、.flac 等）。');
      return;
    }
    await runAudioTranscription({
      kind: 'web-file',
      file,
      fileName: file.name,
      mimeType: file.type || 'audio/mpeg',
      fileSize: file.size || 0,
      durationSec: 0,
    });
  };

  const handleCancelTranscription = () => {
    abortControllerRef.current?.abort();
    setTranscribing(false);
    setTranscribeStatus('');
    setTranscribeFileName('');
    setError('已取消音频转写。');
  };

  const processFiles = async (fileList: FileList | File[]) => {
    if (isBusy) return;
    setError(null);
    if (!effectiveFolderId) {
      setError('请先新建一个目标目录后再导入。');
      return;
    }
    const rawFiles = Array.from(fileList);
    // If user dropped a single audio file into the drop zone, route cleanly into audio transcription
    if (
      onImportAudioDoc &&
      rawFiles.length === 1 &&
      !isSupportedImportFile(rawFiles[0]) &&
      isSupportedAudioFileName(rawFiles[0].name, rawFiles[0].type)
    ) {
      await handleWebAudioFileChosen(rawFiles[0]);
      return;
    }

    const files = rawFiles.filter(isSupportedImportFile);
    if (files.length === 0) {
      setError('请选择 .txt、.md、.epub、.mobi、.azw3、.fb2 或 .html 文档（支持多选）。');
      return;
    }

    setImporting(true);
    try {
      const parsed: Array<{
        title: string;
        content: string;
        folderId: string | null;
        format: 'txt';
        images?: ExtractedEbookImage[];
      }> = [];
      const failedMessages: string[] = [];

      for (const file of files) {
        if (isEbookFile(file)) {
          try {
            const ebookDoc = await parseEbookFile(file);
            parsed.push({
              title: ebookDoc.title,
              content: ebookDoc.content,
              folderId: effectiveFolderId,
              format: 'txt',
              images: ebookDoc.images,
            });
          } catch (err) {
            failedMessages.push(
              err instanceof Error ? err.message : `解析「${file.name}」失败`
            );
          }
        } else {
          const content = await readTextFileSmart(file);
          const title = file.name.replace(/\.(txt|md|markdown|text)$/i, '').trim() || '导入文档';
          parsed.push({ title, content, folderId: effectiveFolderId, format: 'txt' });
        }
      }

      if (parsed.length > 0) {
        await onImportDocs(parsed);
        if (failedMessages.length === 0) {
          onClose();
        } else {
          setError(`已导入 ${parsed.length} 篇文档；部分失败：${failedMessages[0]}`);
        }
      } else {
        setError(failedMessages[0] || '未能导入所选文档，请检查文件是否完整。');
      }
    } finally {
      setImporting(false);
    }
  };

  const handleImportPasted = () => {
    if (isBusy) return;
    setError(null);
    if (!effectiveFolderId) {
      setError('请先新建一个目标目录后再导入。');
      return;
    }
    const trimmed = pasteContent.trim();
    if (!trimmed) {
      setError('请先在文本框中粘贴要导入的内容。');
      return;
    }
    const firstNonEmpty =
      trimmed
        .split('\n')
        .map((line) => line.replace(/^#+\s*/, '').trim())
        .find(Boolean) || '未命名文档';
    const finalTitle = pasteTitle.trim() || firstNonEmpty.slice(0, 40);

    onImportDocs([
      {
        title: finalTitle,
        content: trimmed,
        folderId: effectiveFolderId,
        format: 'txt',
      },
    ]);
    onClose();
  };

  const handleConfirmNewFolder = () => {
    const trimmed = newFolderName.trim();
    if (trimmed) {
      if (isReservedInboxName(trimmed)) {
        setError('inbox 为云端投递箱保留名称，请使用其他目录名。');
        return;
      }
      const created = onCreateFolder(trimmed);
      if (created) {
        setSelectedFolderId(created.id);
      }
      if (error) setError(null);
    }
    setNewFolderName('');
    setAddingFolder(false);
  };

  const activePresetDef = ASR_PRESETS[asrConfig.preset];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 dark:bg-black/45 eink:bg-transparent p-4"
      onClick={() => {
        if (!transcribing) onClose();
      }}
    >
      <div
        className="w-full max-w-md max-h-[88vh] flex flex-col bg-[var(--fei-bg-surface)] border-[1.5px] border-[var(--fei-modal-border)] rounded-2xl shadow-xl dark:shadow-2xl eink:shadow-none overflow-hidden text-[var(--fei-text-primary)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[var(--fei-border)] flex items-center justify-between shrink-0">
          <h2 className="text-[15px] font-semibold text-[var(--fei-text-primary)]">
            导入文档
          </h2>
          <button
            type="button"
            onClick={() => {
              if (transcribing) {
                abortControllerRef.current?.abort();
              }
              onClose();
            }}
            aria-label="关闭"
            className="w-8 h-8 flex items-center justify-center rounded-lg text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Directory Picker List (existing folders only, no automatic 未分类 option) */}
          <div className="space-y-2">
            <div className="text-[12.5px] text-[var(--fei-text-muted)]">目标目录</div>
            <div className="max-h-36 overflow-y-auto divide-y divide-[var(--fei-border)] border border-[var(--fei-border)] rounded-xl">
              {sortedFolders.length === 0 ? (
                <div className="px-3.5 py-3 text-[13px] text-[var(--fei-text-muted)]">
                  暂无目录，请先点击下方新建目标目录
                </div>
              ) : (
                sortedFolders.map((folder) => {
                  const active = effectiveFolderId === folder.id;
                  return (
                    <button
                      key={folder.id}
                      type="button"
                      disabled={transcribing}
                      onClick={() => setSelectedFolderId(folder.id)}
                      className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left text-[14px] text-[var(--fei-text-primary)] transition-colors ${
                        active
                          ? 'bg-[var(--fei-bg-selected)]'
                          : 'hover:bg-[var(--fei-bg-hover)]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Folder className="w-4 h-4 text-[var(--fei-text-muted)] shrink-0" />
                        <span className="truncate">{folder.name}</span>
                      </span>
                      {active && (
                        <Check className="w-4 h-4 text-[var(--fei-text-primary)] shrink-0" />
                      )}
                    </button>
                  );
                })
              )}
            </div>

            {addingFolder ? (
              <div className="flex items-center gap-2">
                <input
                  autoFocus
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleConfirmNewFolder();
                    if (e.key === 'Escape') setAddingFolder(false);
                  }}
                  placeholder="输入新目录名称…"
                  className="flex-1 h-9 px-3 rounded-lg bg-[var(--fei-bg-subtle)] border border-[var(--fei-border-strong)] text-[13.5px] text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none"
                />
                <button
                  type="button"
                  onClick={handleConfirmNewFolder}
                  disabled={!newFolderName.trim()}
                  className={`h-9 px-3 rounded-lg bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] text-[13px] transition-colors whitespace-nowrap ${
                    newFolderName.trim()
                      ? 'text-[var(--fei-text-primary)] font-medium hover:bg-[var(--fei-bg-selected)] active:bg-[var(--fei-bg-selected)] cursor-pointer'
                      : 'text-[var(--fei-text-muted)]/55 cursor-not-allowed'
                  }`}
                >
                  创建
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={transcribing}
                onClick={() => setAddingFolder(true)}
                className="inline-flex items-center gap-1.5 text-[13px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>新建目标目录</span>
              </button>
            )}
          </div>

          {/* Paste Text Box (placed BEFORE file picker, defaults to .txt format) */}
          <div className="space-y-2 pt-1 border-t border-[var(--fei-border)]">
            <div className="flex items-center justify-between text-[12.5px] text-[var(--fei-text-muted)]">
              <span>粘贴文本导入</span>
              <span className="font-code text-[11.5px]">默认 .txt</span>
            </div>
            <input
              type="text"
              disabled={isBusy}
              value={pasteTitle}
              onChange={(e) => setPasteTitle(e.target.value)}
              placeholder="文档标题（留空自动取正文首行）"
              className="w-full h-9 px-3 rounded-lg bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] text-[13.5px] text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none focus:border-[var(--fei-border-strong)]"
            />
            <textarea
              rows={3}
              disabled={isBusy}
              value={pasteContent}
              onChange={(e) => {
                setPasteContent(e.target.value);
                if (error) setError(null);
              }}
              placeholder="在此粘贴文本内容…"
              className="w-full p-3 rounded-lg bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] text-[13.5px] leading-relaxed text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none focus:border-[var(--fei-border-strong)] resize-none"
            />
            <div className="flex justify-end">
              {(() => {
                const canImportPasted = Boolean(pasteContent.trim() && effectiveFolderId && !isBusy);
                return (
                  <button
                    type="button"
                    onClick={handleImportPasted}
                    disabled={!canImportPasted}
                    className={`h-9 px-3.5 inline-flex items-center gap-1.5 rounded-lg bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] text-[13px] transition-colors whitespace-nowrap ${
                      canImportPasted
                        ? 'text-[var(--fei-text-primary)] font-medium hover:bg-[var(--fei-bg-selected)] active:bg-[var(--fei-bg-selected)] cursor-pointer'
                        : 'text-[var(--fei-text-muted)]/55 cursor-not-allowed'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>导入粘贴文本</span>
                  </button>
                );
              })()}
            </div>
          </div>

          {/* Multi-file Drop / Picker Box */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!isBusy) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (!isBusy && e.dataTransfer.files.length > 0) {
                void processFiles(e.dataTransfer.files);
              }
            }}
            onClick={() => {
              if (!isBusy) fileInputRef.current?.click();
            }}
            className={`py-5 px-4 rounded-xl border border-dashed text-center transition-colors space-y-1.5 ${
              isBusy
                ? 'border-[var(--fei-border)] opacity-60 cursor-wait'
                : dragging
                  ? 'border-[var(--fei-text-primary)] bg-[var(--fei-bg-selected)] cursor-pointer'
                  : 'border-[var(--fei-border-strong)] hover:border-[var(--fei-text-muted)] cursor-pointer'
            }`}
          >
            <Download className="w-5 h-5 mx-auto text-[var(--fei-text-muted)]" />
            <div className="text-[14px] font-medium text-[var(--fei-text-primary)]">
              {importing ? '正在解析并转换文档…' : '选择 .txt / .md / .epub / .mobi 等文档（可多选）'}
            </div>
            <p className="text-[12px] text-[var(--fei-text-muted)]">
              支持 EPUB、MOBI、AZW3、AZW、PRC、FB2、HTML，结构自动转为 Markdown 并以 UTF-8 存为 .txt
            </p>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              disabled={isBusy}
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void processFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />
          </div>

          {/* Audio-to-Text Import & Auto-Bind Section */}
          {onImportAudioDoc && (
            <div className="space-y-2.5 pt-3 border-t border-[var(--fei-border)]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] text-[var(--fei-text-muted)]">
                  导入音频转文本并自动绑定
                </span>
                <button
                  type="button"
                  disabled={transcribing}
                  onClick={() => {
                    setShowAsrConfig((prev) => !prev);
                    setError(null);
                  }}
                  className="inline-flex items-center gap-1 text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] transition-colors"
                >
                  <Settings2 className="w-3.5 h-3.5" />
                  <span>
                    {showAsrConfig ? '收起配置' : `${activePresetDef.shortLabel} · 配置`}
                  </span>
                </button>
              </div>

              {showAsrConfig && (
                <div className="p-3 rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] space-y-2.5">
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['groq', 'siliconflow', 'custom'] as AsrPresetId[]).map((pid) => {
                      const def = ASR_PRESETS[pid];
                      const active = asrConfig.preset === pid;
                      return (
                        <button
                          key={pid}
                          type="button"
                          onClick={() => handleSelectAsrPreset(pid)}
                          className={`h-8 px-2 rounded-lg border text-[12.5px] transition-colors truncate ${
                            active
                              ? 'bg-[var(--fei-bg-selected)] border-[var(--fei-border-strong)] text-[var(--fei-text-primary)] font-medium'
                              : 'bg-[var(--fei-bg-surface)] border-[var(--fei-border)] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)]'
                          }`}
                        >
                          {def.shortLabel}
                        </button>
                      );
                    })}
                  </div>

                  <p className="text-[11.5px] text-[var(--fei-text-muted)] leading-relaxed">
                    {activePresetDef.hint}
                  </p>

                  <div className="space-y-2">
                    <input
                      type="url"
                      value={asrConfig.endpoint}
                      onChange={(e) => updateAsrConfig({ endpoint: e.target.value })}
                      placeholder="https://.../v1/audio/transcriptions"
                      className="w-full h-9 px-3 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none focus:border-[var(--fei-border-strong)]"
                    />
                    <div className="grid grid-cols-[1fr_auto] gap-2">
                      <input
                        type="text"
                        value={asrConfig.model}
                        onChange={(e) => updateAsrConfig({ model: e.target.value })}
                        placeholder="模型名（如 whisper-large-v3-turbo）"
                        className="h-9 px-3 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none focus:border-[var(--fei-border-strong)]"
                      />
                      <select
                        value={asrConfig.language}
                        onChange={(e) =>
                          updateAsrConfig({ language: e.target.value as AsrLanguageOption })
                        }
                        aria-label="识别语言"
                        className="h-9 px-2.5 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] outline-none focus:border-[var(--fei-border-strong)]"
                      >
                        <option value="auto">自动语言</option>
                        <option value="zh">中文</option>
                        <option value="en">英文</option>
                      </select>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <div className="relative flex-1">
                        <input
                          type={showTokenText ? 'text' : 'password'}
                          value={tokenDraft}
                          onChange={(e) => setTokenDraft(e.target.value)}
                          placeholder={
                            hasSavedToken
                              ? 'API Key 已安全保存（输入新值可替换）'
                              : activePresetDef.requiresToken
                                ? `输入 ${activePresetDef.shortLabel} API Key`
                                : 'API Key（本地局域网服务可留空）'
                          }
                          className="w-full h-9 pl-3 pr-9 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12.5px] text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none focus:border-[var(--fei-border-strong)]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowTokenText((v) => !v)}
                          aria-label={showTokenText ? '隐藏密钥' : '显示密钥'}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center rounded text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)]"
                        >
                          {showTokenText ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                      {hasSavedToken && (
                        <button
                          type="button"
                          onClick={() => void handleClearSavedToken()}
                          className="h-9 px-2.5 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] whitespace-nowrap"
                        >
                          清除
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleSaveAsrSettings()}
                        className="h-9 px-3 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border-strong)] text-[12.5px] font-medium text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] whitespace-nowrap"
                      >
                        保存
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {transcribing ? (
                <div className="p-3.5 rounded-xl border border-[var(--fei-border-strong)] bg-[var(--fei-bg-subtle)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Loader2 className="w-4 h-4 animate-spin text-[var(--fei-text-primary)] shrink-0" />
                      <span className="text-[13px] font-medium text-[var(--fei-text-primary)] truncate">
                        {transcribeFileName || '正在转写音频'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleCancelTranscription}
                      className="h-7 px-2.5 rounded-lg border border-[var(--fei-border)] bg-[var(--fei-bg-surface)] text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] shrink-0"
                    >
                      取消
                    </button>
                  </div>
                  <div className="text-[12px] text-[var(--fei-text-muted)]">
                    {transcribeStatus || '正在联网转写并生成对齐时间戳…'}
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => void handleStartAudioImportClick()}
                  className="w-full py-3 px-4 rounded-xl border border-[var(--fei-border-strong)] bg-[var(--fei-bg-subtle)] hover:bg-[var(--fei-bg-selected)] active:bg-[var(--fei-bg-selected)] transition-colors flex items-center justify-center gap-2 text-[13.5px] font-medium text-[var(--fei-text-primary)] disabled:opacity-50"
                >
                  <Headphones className="w-4 h-4 text-[var(--fei-text-muted)] shrink-0" />
                  <span>选择本地音频并转写导入</span>
                </button>
              )}

              <input
                ref={audioInputRef}
                type="file"
                accept="audio/*,.mp3,.m4a,.m4b,.wav,.ogg,.opus,.aac,.flac,.webm"
                disabled={isBusy}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void handleWebAudioFileChosen(file);
                  }
                  e.target.value = '';
                }}
              />
            </div>
          )}

          {error && <p className="text-[12.5px] text-[var(--fei-text-muted)]">{error}</p>}
        </div>
      </div>
    </div>
  );
};
