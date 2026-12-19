import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Loader2, Trash2, Upload } from 'lucide-react';
import {
  ApplyRestoreResult,
  formatBackupSize,
  formatBackupTimestamp,
  LocalBackupSnapshotMeta,
  MAX_AUTO_BACKUPS,
  parseAndValidateLocalBackup,
  ParsedLocalBackupPreview,
  RestoreStrategy,
} from '../utils/localBackup';

export interface LocalBackupSectionProps {
  hasEncryptionPassword: boolean;
  onListSnapshots: () => Promise<LocalBackupSnapshotMeta[]>;
  onExportBackup: (includeImages: boolean) => Promise<{
    ok: boolean;
    message: string;
  }>;
  onReadSnapshotBytes: (meta: LocalBackupSnapshotMeta) => Promise<Uint8Array | null>;
  onDeleteSnapshot: (meta: LocalBackupSnapshotMeta) => Promise<boolean>;
  onApplyRestore: (
    parsed: ParsedLocalBackupPreview,
    strategy: RestoreStrategy
  ) => Promise<ApplyRestoreResult>;
}

const REASON_LABEL: Record<LocalBackupSnapshotMeta['reason'], string> = {
  auto: '自动',
  manual: '手动',
  'pre-restore': '恢复前',
};

export const LocalBackupSection: React.FC<LocalBackupSectionProps> = ({
  hasEncryptionPassword,
  onListSnapshots,
  onExportBackup,
  onReadSnapshotBytes,
  onDeleteSnapshot,
  onApplyRestore,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [includeImages, setIncludeImages] = useState(true);
  const [snapshots, setSnapshots] = useState<LocalBackupSnapshotMeta[]>([]);
  const [loadingSnapshots, setLoadingSnapshots] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [readingPreview, setReadingPreview] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [pendingPreview, setPendingPreview] = useState<ParsedLocalBackupPreview | null>(null);
  const [restoreStrategy, setRestoreStrategy] = useState<RestoreStrategy>('merge');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  const refreshSnapshots = useCallback(async () => {
    setLoadingSnapshots(true);
    try {
      const list = await onListSnapshots();
      setSnapshots(list);
    } finally {
      setLoadingSnapshots(false);
    }
  }, [onListSnapshots]);

  useEffect(() => {
    void refreshSnapshots();
  }, [refreshSnapshots]);

  const handleExport = async () => {
    if (exporting || restoring) return;
    setExporting(true);
    setFeedback(null);
    try {
      const res = await onExportBackup(includeImages);
      setFeedback({ ok: res.ok, message: res.message });
      if (res.ok) {
        await refreshSnapshots();
      }
    } catch (err) {
      setFeedback({
        ok: false,
        message: err instanceof Error ? err.message : '导出备份失败',
      });
    } finally {
      setExporting(false);
    }
  };

  const handlePickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setReadingPreview(true);
    setFeedback(null);
    setPendingPreview(null);
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseAndValidateLocalBackup(new Uint8Array(buf), file.name);
      setRestoreStrategy('merge');
      setPendingPreview(parsed);
    } catch (err) {
      setFeedback({
        ok: false,
        message: err instanceof Error ? err.message : '读取备份文件失败',
      });
    } finally {
      setReadingPreview(false);
    }
  };

  const handlePreviewSnapshot = async (meta: LocalBackupSnapshotMeta) => {
    setReadingPreview(true);
    setFeedback(null);
    setPendingPreview(null);
    try {
      const bytes = await onReadSnapshotBytes(meta);
      if (!bytes) {
        setFeedback({ ok: false, message: '无法读取该快照文件' });
        return;
      }
      const parsed = parseAndValidateLocalBackup(bytes, meta.fileName);
      setRestoreStrategy('merge');
      setPendingPreview(parsed);
    } catch (err) {
      setFeedback({
        ok: false,
        message: err instanceof Error ? err.message : '解析快照失败',
      });
    } finally {
      setReadingPreview(false);
    }
  };

  const handleDelete = async (meta: LocalBackupSnapshotMeta) => {
    setConfirmDeleteId(null);
    const ok = await onDeleteSnapshot(meta);
    if (ok) {
      setSnapshots((prev) => prev.filter((item) => item.id !== meta.id));
    } else {
      setFeedback({ ok: false, message: '删除快照失败' });
    }
  };

  const handleConfirmRestore = async () => {
    if (!pendingPreview || restoring) return;
    setRestoring(true);
    setFeedback(null);
    try {
      const res = await onApplyRestore(pendingPreview, restoreStrategy);
      if (!res.ok) {
        setFeedback({ ok: false, message: res.error || '恢复失败' });
        return;
      }
      const notes: string[] = [
        restoreStrategy === 'overwrite' ? '已覆盖恢复' : '已合并恢复',
      ];
      if (res.restoredImageCount > 0) notes.push(`插图 ${res.restoredImageCount} 张`);
      if (res.restoredWebDav) notes.push('已恢复坚果云配置');
      if (res.restoredAsr) notes.push('已恢复转写密钥');
      if (res.needsEncryptionPassword) {
        notes.push('含加密文章，请重填原加密密码');
      } else if (res.webDavConfig?.username || res.webDavConfig?.password) {
        notes.push('未自动覆盖云端，需要时请手动同步');
      }
      setFeedback({ ok: true, message: notes.join('，') });
      setPendingPreview(null);
      await refreshSnapshots();
    } catch (err) {
      setFeedback({
        ok: false,
        message: err instanceof Error ? err.message : '恢复失败',
      });
    } finally {
      setRestoring(false);
    }
  };

  const autoCount = snapshots.filter((s) => s.reason === 'auto').length;

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between px-0.5">
        <h3 className="text-[13.5px] font-medium text-[var(--fei-text-primary)]">
          本地备份
        </h3>
        <span className="text-[11.5px] text-[var(--fei-text-muted)] tabular-nums">
          每日自动快照 {autoCount}/{MAX_AUTO_BACKUPS}
        </span>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        onChange={(e) => void handlePickFile(e)}
      />

      <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] divide-y divide-[var(--fei-border)] overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-2.5">
          <button
            type="button"
            disabled={exporting || restoring || readingPreview}
            onClick={() => void handleExport()}
            className="flex-1 h-9 rounded-lg border border-[var(--fei-border)] bg-[var(--fei-bg-surface)] text-[12.5px] font-medium text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] disabled:opacity-50 inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            {exporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.8} />
            ) : (
              <Download className="w-3.5 h-3.5" strokeWidth={1.8} />
            )}
            <span>{exporting ? '打包中…' : '导出备份'}</span>
          </button>

          <button
            type="button"
            disabled={exporting || restoring || readingPreview}
            onClick={() => fileInputRef.current?.click()}
            className="flex-1 h-9 rounded-lg border border-[var(--fei-border)] bg-[var(--fei-bg-surface)] text-[12.5px] font-medium text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] disabled:opacity-50 inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            {readingPreview ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.8} />
            ) : (
              <Upload className="w-3.5 h-3.5" strokeWidth={1.8} />
            )}
            <span>{readingPreview ? '读取中…' : '导入恢复'}</span>
          </button>
        </div>

        <label className="flex items-center justify-between gap-3 px-3.5 h-10 cursor-pointer select-none">
          <span className="text-[12.5px] text-[var(--fei-text-secondary)]">
            包含插图（默认开启）
          </span>
          <input
            type="checkbox"
            checked={includeImages}
            onChange={(e) => setIncludeImages(e.target.checked)}
            className="w-4 h-4 accent-[var(--fei-text-primary)] cursor-pointer"
          />
        </label>

        {snapshots.length > 0 && (
          <div className="divide-y divide-[var(--fei-border)]/70">
            {snapshots.map((snap) => (
              <div
                key={snap.id}
                className="flex items-center gap-2 px-3.5 py-2 text-[12px]"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 text-[var(--fei-text-primary)]">
                    <span className="shrink-0 text-[11px] text-[var(--fei-text-muted)]">
                      {REASON_LABEL[snap.reason]}
                    </span>
                    <span className="font-code tabular-nums truncate">
                      {formatBackupTimestamp(snap.createdAt)}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--fei-text-muted)] tabular-nums truncate">
                    {formatBackupSize(snap.size)}
                    {typeof snap.docCount === 'number' ? ` · ${snap.docCount} 篇` : ''}
                    {snap.source === 'disk' ? ' · backups' : ' · 浏览器缓存'}
                  </div>
                </div>

                {confirmDeleteId === snap.id ? (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleDelete(snap)}
                      className="px-2 h-7 rounded-md border border-[var(--fei-border-strong)] text-[11.5px] font-medium text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] cursor-pointer"
                    >
                      删除
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="px-1.5 h-7 rounded-md text-[11.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] cursor-pointer"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={restoring || readingPreview}
                      onClick={() => void handlePreviewSnapshot(snap)}
                      className="px-2 h-7 rounded-md text-[11.5px] text-[var(--fei-text-secondary)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] disabled:opacity-45 cursor-pointer"
                    >
                      恢复
                    </button>
                    <button
                      type="button"
                      aria-label={`删除快照 ${snap.fileName}`}
                      title="删除快照"
                      onClick={() => setConfirmDeleteId(snap.id)}
                      className="w-7 h-7 inline-flex items-center justify-center rounded-md text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" strokeWidth={1.7} />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {!loadingSnapshots && snapshots.length === 0 && (
          <div className="px-3.5 py-2.5 text-[11.5px] text-[var(--fei-text-muted)]">
            暂无快照，每天首次打开应用时会自动生成一份并保留最近 {MAX_AUTO_BACKUPS} 份。
          </div>
        )}
      </div>

      {/* Restore Preview Card */}
      {pendingPreview && (
        <div className="rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border-strong)] p-3.5 space-y-2.5 text-[12px]">
          <div className="space-y-0.5">
            <div className="font-medium text-[var(--fei-text-primary)] truncate">
              待恢复：{pendingPreview.fileName}
            </div>
            <div className="text-[11.5px] text-[var(--fei-text-muted)] tabular-nums">
              {formatBackupTimestamp(pendingPreview.manifest.createdAt)} ·{' '}
              {formatBackupSize(pendingPreview.size)}
            </div>
            <div className="text-[11.5px] text-[var(--fei-text-secondary)] tabular-nums">
              目录 {pendingPreview.manifest.folderCount} · 文章 {pendingPreview.manifest.docCount}
              {pendingPreview.manifest.encryptedDocCount > 0
                ? `（加密 ${pendingPreview.manifest.encryptedDocCount}）`
                : ''}
              {pendingPreview.manifest.imageCount > 0
                ? ` · 插图 ${pendingPreview.manifest.imageCount}`
                : ''}
            </div>
            <div className="text-[11.5px] text-[var(--fei-text-muted)]">
              {[
                pendingPreview.hasWebDavPassword ? '含坚果云密码' : null,
                pendingPreview.hasAsrToken ? '含转写密钥' : null,
                '不含加密密码',
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setRestoreStrategy('merge')}
              className={`flex-1 h-8 rounded-lg border text-[12px] transition-colors cursor-pointer ${
                restoreStrategy === 'merge'
                  ? 'border-[var(--fei-border-strong)] bg-[var(--fei-bg-selected)] font-medium text-[var(--fei-text-primary)]'
                  : 'border-[var(--fei-border)] bg-transparent text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)]'
              }`}
            >
              合并恢复
            </button>
            <button
              type="button"
              onClick={() => setRestoreStrategy('overwrite')}
              className={`flex-1 h-8 rounded-lg border text-[12px] transition-colors cursor-pointer ${
                restoreStrategy === 'overwrite'
                  ? 'border-[var(--fei-border-strong)] bg-[var(--fei-bg-selected)] font-medium text-[var(--fei-text-primary)]'
                  : 'border-[var(--fei-border)] bg-transparent text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)]'
              }`}
            >
              覆盖恢复
            </button>
          </div>

          <p className="text-[11.5px] leading-relaxed text-[var(--fei-text-muted)]">
            {restoreStrategy === 'merge'
              ? '按更新时间合并，保留本机新增文章；已有坚果云密码或转写密钥时不会被覆盖。'
              : '覆盖前会自动留一份「恢复前」快照；将还原该备份中的文章、设置与密钥。'}
            {pendingPreview.manifest.encryptedDocCount > 0 && !hasEncryptionPassword
              ? ' 该备份含加密文章，恢复后需重填原加密密码方可阅读。'
              : ''}
            {pendingPreview.hasWebDavConfig
              ? ' 恢复后不会自动覆盖坚果云，需要时请手动同步。'
              : ''}
          </p>

          <div className="flex items-center gap-2 pt-0.5">
            <button
              type="button"
              disabled={restoring}
              onClick={() => setPendingPreview(null)}
              className="flex-1 h-8 rounded-lg border border-[var(--fei-border)] text-[12px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={restoring}
              onClick={() => void handleConfirmRestore()}
              className="flex-1 h-8 rounded-lg border border-[var(--fei-border-strong)] bg-[var(--fei-bg-selected)] text-[12px] font-medium text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] disabled:opacity-50 inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {restoring && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{restoring ? '恢复中…' : '确认恢复'}</span>
            </button>
          </div>
        </div>
      )}

      <p className="px-0.5 text-[11.5px] leading-relaxed text-[var(--fei-text-muted)]">
        备份含文档正文、笔记、阅读/音频进度、订阅记录、插图（默认）、坚果云密码与语音转写密钥；不含加密密码（加密文档以密文原样保存），也不含播客音频与词典文件。
      </p>

      {feedback && (
        <p
          className={`px-0.5 text-[12px] leading-relaxed ${
            feedback.ok
              ? 'text-[var(--fei-text-secondary)]'
              : 'text-[var(--fei-text-primary)] font-medium'
          }`}
        >
          {feedback.message}
        </p>
      )}
    </section>
  );
};
