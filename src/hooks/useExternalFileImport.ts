import { useEffect, useRef } from 'react';
import {
  consumePendingExternalImportFiles,
  ExternalImportPayload,
  subscribeExternalFileImport,
} from '../utils/readerNative';
import {
  ExtractedEbookImage,
  isEbookFile,
  isSupportedImportFile,
  parseEbookFile,
} from '../utils/ebookParser';
import { readTextFileSmart } from '../utils/textParser';

export interface ParsedExternalImportItem {
  title: string;
  content: string;
  folderId: string | null;
  format: 'txt';
  images?: ExtractedEbookImage[];
}

interface UseExternalFileImportOptions {
  enabled: boolean;
  getTargetFolderId: () => string | null;
  onImportDocs: (items: ParsedExternalImportItem[]) => Promise<string[]>;
  onOpenDoc: (docId: string) => void;
  onToast: (msg: string) => void;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = window.atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function guessFallbackFilename(mimeType: string): string {
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('epub')) return '导入电子书.epub';
  if (lower.includes('mobi') || lower.includes('ebook')) return '导入电子书.mobi';
  if (lower.includes('fictionbook')) return '导入电子书.fb2';
  if (lower.includes('html')) return '导入网页.html';
  if (lower.includes('markdown')) return '导入文档.md';
  return '导入文档.txt';
}

function payloadToFile(payload: ExternalImportPayload): File | null {
  const mime = payload.mimeType || 'application/octet-stream';
  const name = (payload.name || '').trim() || guessFallbackFilename(mime);

  if (typeof payload.text === 'string' && payload.text.trim()) {
    return new File([payload.text], name, { type: 'text/plain' });
  }
  if (typeof payload.base64 === 'string' && payload.base64.length > 0) {
    try {
      const bytes = base64ToUint8Array(payload.base64);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      return new File([copy.buffer], name, { type: mime });
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Listens for Android ACTION_VIEW / ACTION_SEND incoming files (e.g. "Open with FeiRead" or "Share"),
 * parses supported ebook/text files, imports them cleanly, and opens the first imported doc.
 */
export function useExternalFileImport({
  enabled,
  getTargetFolderId,
  onImportDocs,
  onOpenDoc,
  onToast,
}: UseExternalFileImportOptions) {
  const drainingRef = useRef(false);
  const getTargetFolderIdRef = useRef(getTargetFolderId);
  getTargetFolderIdRef.current = getTargetFolderId;
  const onImportDocsRef = useRef(onImportDocs);
  onImportDocsRef.current = onImportDocs;
  const onOpenDocRef = useRef(onOpenDoc);
  onOpenDocRef.current = onOpenDoc;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;

  useEffect(() => {
    if (!enabled) return;

    const drainIncoming = async () => {
      if (drainingRef.current) return;
      drainingRef.current = true;
      try {
        const payloads = await consumePendingExternalImportFiles();
        if (payloads.length === 0) return;

        const targetFolderId = getTargetFolderIdRef.current();
        const parsed: ParsedExternalImportItem[] = [];
        const errors: string[] = [];

        for (const payload of payloads) {
          const file = payloadToFile(payload);
          if (!file) continue;

          if (!isSupportedImportFile(file)) {
            errors.push(`暂不支持导入「${file.name}」`);
            continue;
          }

          if (isEbookFile(file)) {
            try {
              const ebook = await parseEbookFile(file);
              parsed.push({
                title: ebook.title,
                content: ebook.content,
                folderId: targetFolderId,
                format: 'txt',
                images: ebook.images,
              });
            } catch (err) {
              errors.push(err instanceof Error ? err.message : `解析「${file.name}」失败`);
            }
          } else {
            try {
              const content = await readTextFileSmart(file);
              const title =
                file.name.replace(/\.(txt|md|markdown|text)$/i, '').trim() || '导入文档';
              parsed.push({
                title,
                content,
                folderId: targetFolderId,
                format: 'txt',
              });
            } catch {
              errors.push(`读取「${file.name}」失败`);
            }
          }
        }

        if (parsed.length > 0) {
          const importedIds = await onImportDocsRef.current(parsed);
          if (importedIds.length > 0) {
            onOpenDocRef.current(importedIds[0]);
            if (importedIds.length > 1) {
              onToastRef.current(`已导入 ${importedIds.length} 篇文档`);
            }
          }
        }
        if (errors.length > 0) {
          onToastRef.current(errors[0]);
        }
      } finally {
        drainingRef.current = false;
      }
    };

    void drainIncoming();

    const unsubscribe = subscribeExternalFileImport(() => {
      void drainIncoming();
    });

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void drainIncoming();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled]);
}
