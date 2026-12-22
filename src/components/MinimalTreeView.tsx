import React, {
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronRight,
  CloudDownload,
  FilePlus,
  Paperclip,
  Pencil,
  RefreshCw,
  Search,
  Wifi,
  X,
} from 'lucide-react';
import { ArticleDoc, FolderCategory, FolderNode } from '../types';
import { INBOX_FOLDER_ID, INBOX_FOLDER_NAME, isDailyFolderName } from '../utils/inbox';
import { matchesTreeFilterTokens, tokenizeTreeQuery } from '../utils/docSearch';

export type InsertPosition = 'before' | 'after' | 'end';

export type TreeSelection =
  | { kind: 'folder'; id: string }
  | { kind: 'doc'; id: string };

export interface MinimalTreeViewHandle {
  getScrollTop: () => number;
  startRenameTarget: (target: TreeSelection) => 'ok' | 'inbox' | 'missing';
  startCreateFolder: () => void;
  toggleSearch: () => void;
  flushRename: () => void;
  requestDeleteSelection: () => void;
  handleSystemBack: () => boolean;
}

interface MinimalTreeViewProps {
  folders: FolderNode[];
  docs: ArticleDoc[];
  boundAudioDocIds?: Set<string>;
  collapsedIds: Set<string>;
  initialScrollTop: number;
  activeTarget: TreeSelection | null;
  cutItem: TreeSelection | null;
  selectedDocIds: Set<string>;
  cutDocIds: Set<string>;
  pickCutMode: boolean;
  onToggleCollapse: (id: string) => void;
  onExpandFolder: (id: string) => void;
  onScrollTopChange: (scrollTop: number) => void;
  onSelectTarget: (target: TreeSelection) => void;
  onToggleSelectDoc: (docId: string, seedActiveDocId?: string) => void;
  onCancelMultiSelect: () => void;
  onClearSelection?: () => void;
  onOpenDoc?: (docId: string) => void;
  onCancelCut: () => void;
  onCreateFolder: (name: string) => void;
  onRenameFolder: (folderId: string, name: string) => void;
  onRenameDoc: (docId: string, title: string) => void;
  onDeleteFolder: (folderId: string) => void;
  onDeleteDoc: (docId: string) => void;
  onDeleteDocs: (docIds: string[]) => void;
  onCreateDocInFolder: (folderId: string | null) => void;
  onMoveFolderToPosition: (
    sourceFolderId: string,
    targetFolderId: string,
    position: 'before' | 'after'
  ) => void;
  onMoveDocToPosition: (
    docId: string,
    targetFolderId: string | null,
    targetDocId: string | null,
    position: InsertPosition
  ) => void;
  onSearchOpenChange?: (open: boolean) => void;
  rssFolderIdToFeedId?: Record<string, string>;
  podcastFolderIdToId?: Record<string, string>;
  folderCategoryById?: Record<string, FolderCategory>;
  refreshingRssFeedId?: string | null;
  refreshingPodcastId?: string | null;
  onRefreshRssBatch?: (feedId: string) => void;
  onRefreshPodcastBatch?: (podcastId: string) => void;
  syncingDailyAudio?: boolean;
  onRetryDailyAudio?: () => void;
}

export type DragPayload =
  | { kind: 'folder'; id: string }
  | { kind: 'doc'; id: string };

const LONG_PRESS_READY_MS = 380;
const MOUSE_DRAG_THRESHOLD_PX = 6;
const TOUCH_HOLD_SLOP_PX = 10;
const TOUCH_DRAG_THRESHOLD_PX = 8;

function resolveCaretIndexFromPoint(
  containerEl: HTMLElement,
  rawText: string,
  clientX: number
): number {
  if (!rawText) return 0;

  let textNode: Text | null = null;
  const walker = document.createTreeWalker(containerEl, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const t = node as Text;
    if (t.nodeValue && t.nodeValue.length > 0) {
      textNode = t;
      break;
    }
    node = walker.nextNode();
  }

  if (!textNode || textNode.nodeValue !== rawText) {
    return rawText.length;
  }

  const range = document.createRange();
  range.selectNodeContents(textNode);
  const fullRect = range.getBoundingClientRect();
  if (fullRect.width <= 0) {
    return rawText.length;
  }
  if (clientX <= fullRect.left) {
    return 0;
  }

  const containerRect = containerEl.getBoundingClientRect();
  const visibleRight = Math.min(fullRect.right, containerRect.right);
  if (clientX >= visibleRight) {
    return rawText.length;
  }

  let i = 0;
  const len = rawText.length;
  while (i < len) {
    const code = rawText.codePointAt(i) ?? 0;
    const step = code > 0xffff ? 2 : 1;
    const nextI = Math.min(len, i + step);
    range.setStart(textNode, i);
    range.setEnd(textNode, nextI);
    const charRect = range.getBoundingClientRect();
    if (charRect.width > 0) {
      if (charRect.left > containerRect.right) {
        break;
      }
      if (clientX < charRect.left + charRect.width / 2) {
        return i;
      }
    }
    i = nextI;
  }

  return len;
}

export const MinimalTreeView = forwardRef<MinimalTreeViewHandle, MinimalTreeViewProps>(
  function MinimalTreeView(
    {
      folders,
      docs,
      boundAudioDocIds,
      collapsedIds,
      initialScrollTop,
      activeTarget,
      cutItem,
      selectedDocIds,
      cutDocIds,
      pickCutMode,
      onToggleCollapse,
      onExpandFolder,
      onScrollTopChange,
      onSelectTarget,
      onToggleSelectDoc,
      onCancelMultiSelect,
      onClearSelection,
      onOpenDoc,
      onCancelCut,
      onCreateFolder,
      onRenameFolder,
      onRenameDoc,
      onDeleteFolder,
      onDeleteDoc,
      onDeleteDocs,
      onCreateDocInFolder,
      onMoveFolderToPosition,
      onMoveDocToPosition,
      onSearchOpenChange,
      rssFolderIdToFeedId,
      podcastFolderIdToId,
      folderCategoryById,
      refreshingRssFeedId = null,
      refreshingPodcastId = null,
      onRefreshRssBatch,
      onRefreshPodcastBatch,
      syncingDailyAudio = false,
      onRetryDailyAudio,
    },
    ref
  ) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmDeleteTarget, setConfirmDeleteTarget] = useState<
    | { kind: 'doc'; id: string; name: string }
    | { kind: 'folder'; id: string; name: string; docCount?: number }
    | { kind: 'docs'; ids: string[]; count: number }
    | null
  >(null);
  const hasActiveCut = Boolean(cutItem) || cutDocIds.size > 0;
  const isMultiSelectMode = selectedDocIds.size > 0 && cutDocIds.size === 0 && !cutItem;
  const debounceScrollRef = useRef<number | null>(null);
  const restoredScrollRef = useRef(false);
  const rowGestureCleanupRef = useRef<(() => void) | null>(null);
  const cancelPendingHoldRef = useRef<(() => void) | null>(null);
  const folderHeaderRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const folderGroupRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const docRowRefs = useRef<Map<string, { el: HTMLDivElement | null; folderId: string | null }>>(
    new Map()
  );
  const uncategorizedHeaderRef = useRef<HTMLDivElement | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);
  const newFolderInputRef = useRef<HTMLInputElement | null>(null);
  const pendingCaretIndexRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);

  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [editingItem, setEditingItem] = useState<TreeSelection | null>(null);
  const [editingName, setEditingName] = useState('');
  const [holdReadyTarget, setHoldReadyTarget] = useState<TreeSelection | null>(null);
  const editingItemRef = useRef<TreeSelection | null>(null);
  editingItemRef.current = editingItem;
  const editingNameRef = useRef('');
  editingNameRef.current = editingName;

  // Restore saved directory scroll position synchronously on entering tree mode
  useLayoutEffect(() => {
    if (restoredScrollRef.current) return;
    restoredScrollRef.current = true;
    const el = scrollRef.current;
    if (el && initialScrollTop > 0) {
      el.scrollTop = initialScrollTop;
    }
  }, [initialScrollTop]);

  // Apply requested caret position whenever inline edit input mounts
  useLayoutEffect(() => {
    if (!editingItem) return;
    const input = editInputRef.current;
    if (!input) return;
    if (pendingCaretIndexRef.current === null) return;
    const pos = Math.max(0, Math.min(input.value.length, pendingCaretIndexRef.current));
    pendingCaretIndexRef.current = null;
    input.focus();
    try {
      input.setSelectionRange(pos, pos);
    } catch {
      // ignore
    }
  }, [editingItem]);

  React.useEffect(() => {
    onSearchOpenChange?.(searchOpen);
    if (searchOpen) {
      window.requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
    }
  }, [searchOpen, onSearchOpenChange]);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        window.requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  React.useEffect(() => {
    return () => {
      if (debounceScrollRef.current) {
        window.clearTimeout(debounceScrollRef.current);
      }
      rowGestureCleanupRef.current?.();
      rowGestureCleanupRef.current = null;
      cancelPendingHoldRef.current = null;
    };
  }, []);

  const enterRenameMode = (
    target: TreeSelection,
    currentName: string,
    caretIndex: number,
    syncFocus = false
  ) => {
    const safeCaret = Math.max(0, Math.min(currentName.length, caretIndex));
    pendingCaretIndexRef.current = safeCaret;
    if (syncFocus) {
      try {
        flushSync(() => {
          onSelectTarget(target);
          setEditingItem(target);
          setEditingName(currentName);
        });
      } catch {
        onSelectTarget(target);
        setEditingItem(target);
        setEditingName(currentName);
      }
      const input = editInputRef.current;
      if (input) {
        pendingCaretIndexRef.current = null;
        input.focus();
        try {
          input.setSelectionRange(safeCaret, safeCaret);
        } catch {
          // ignore
        }
      }
      return;
    }
    setEditingItem(target);
    setEditingName(currentName);
  };

  useImperativeHandle(ref, () => ({
    getScrollTop() {
      return scrollRef.current?.scrollTop ?? 0;
    },
    startRenameTarget(target: TreeSelection) {
      if (target.kind === 'folder') {
        if (target.id === INBOX_FOLDER_ID) return 'inbox';
        const folder = folders.find((f) => !f.deleted && f.id === target.id);
        if (!folder) return 'missing';
        enterRenameMode(target, folder.name, folder.name.length);
        return 'ok';
      }
      const doc = docs.find((d) => !d.deleted && d.id === target.id);
      if (!doc) return 'missing';
      if (doc.folderId && collapsedIds.has(doc.folderId)) {
        onExpandFolder(doc.folderId);
      } else if (!doc.folderId && collapsedIds.has('__uncategorized__')) {
        onExpandFolder('__uncategorized__');
      }
      const title = doc.title || '';
      enterRenameMode(target, title, title.length);
      return 'ok';
    },
    startCreateFolder() {
      try {
        flushSync(() => {
          setAddingFolder(true);
        });
      } catch {
        setAddingFolder(true);
      }
      const input = newFolderInputRef.current;
      if (input) {
        input.scrollIntoView({ block: 'nearest' });
        input.focus();
      } else {
        window.requestAnimationFrame(() => {
          const el = newFolderInputRef.current;
          if (el) {
            el.scrollIntoView({ block: 'nearest' });
            el.focus();
          }
        });
      }
    },
    toggleSearch() {
      setSearchOpen((prev) => {
        const next = !prev;
        if (!next) {
          setSearchQuery('');
        } else if (scrollRef.current) {
          scrollRef.current.scrollTop = 0;
        }
        return next;
      });
    },
    flushRename() {
      const current = editingItemRef.current;
      if (!current) return;
      commitRename(current);
    },
    requestDeleteSelection() {
      if (pickCutMode || hasActiveCut) return;
      if (editingItemRef.current) {
        editingItemRef.current = null;
        setEditingItem(null);
        setEditingName('');
      }
      if (selectedDocIds.size > 0) {
        const ids = Array.from(selectedDocIds).filter((id) =>
          docs.some((d) => !d.deleted && d.id === id)
        );
        if (ids.length === 0) return;
        if (ids.length === 1) {
          const doc = docs.find((d) => !d.deleted && d.id === ids[0]);
          setConfirmDeleteTarget({
            kind: 'doc',
            id: ids[0],
            name: doc?.title || '无标题文档',
          });
          return;
        }
        setConfirmDeleteTarget({
          kind: 'docs',
          ids,
          count: ids.length,
        });
        return;
      }
      if (!activeTarget) return;
      if (activeTarget.kind === 'folder') {
        if (activeTarget.id === INBOX_FOLDER_ID) return;
        const folder = folders.find((f) => !f.deleted && f.id === activeTarget.id);
        if (!folder) return;
        const docCount = docs.filter((d) => !d.deleted && d.folderId === folder.id).length;
        setConfirmDeleteTarget({
          kind: 'folder',
          id: folder.id,
          name: folder.name,
          docCount,
        });
        return;
      }
      const doc = docs.find((d) => !d.deleted && d.id === activeTarget.id);
      if (!doc) return;
      setConfirmDeleteTarget({
        kind: 'doc',
        id: doc.id,
        name: doc.title || '无标题文档',
      });
    },
    handleSystemBack() {
      if (confirmDeleteTarget) {
        setConfirmDeleteTarget(null);
        return true;
      }
      if (editingItemRef.current) {
        editingItemRef.current = null;
        setEditingItem(null);
        setEditingName('');
        return true;
      }
      if (addingFolder) {
        setAddingFolder(false);
        setNewFolderName('');
        return true;
      }
      if (searchOpen) {
        setSearchQuery('');
        setSearchOpen(false);
        return true;
      }
      return false;
    },
  }));

  const handleScroll = () => {
    cancelPendingHoldRef.current?.();
    const el = scrollRef.current;
    if (!el) return;
    if (debounceScrollRef.current) window.clearTimeout(debounceScrollRef.current);
    debounceScrollRef.current = window.setTimeout(() => {
      onScrollTopChange(el.scrollTop);
    }, 180);
  };

  // Unified pointer-based drag-and-drop state supporting BOTH folders and articles on desktop & touch
  const [dragging, setDragging] = useState<DragPayload | null>(null);
  const [folderDrop, setFolderDrop] = useState<{
    targetFolderId: string;
    position: 'before' | 'after';
  } | null>(null);
  const [docDrop, setDocDrop] = useState<{
    folderId: string | null;
    docId: string | null;
    position: InsertPosition;
  } | null>(null);
  const liveDocs = useMemo(() => {
    const seen = new Set<string>();
    const result: ArticleDoc[] = [];
    for (const d of docs) {
      if (d.deleted || seen.has(d.id)) continue;
      seen.add(d.id);
      result.push(d);
    }
    return result;
  }, [docs]);
  const sortedFolders = useMemo(
    () => [...folders].filter((f) => !f.deleted).sort((a, b) => a.order - b.order),
    [folders]
  );

  const filterTokens = useMemo(
    () => (searchOpen ? tokenizeTreeQuery(searchQuery) : []),
    [searchOpen, searchQuery]
  );
  const isFiltering = filterTokens.length > 0;

  const getDocsForFolder = (folderId: string | null) =>
    liveDocs
      .filter((d) => d.folderId === folderId)
      .sort((a, b) => a.order - b.order || b.updatedAt - a.updatedAt);

  const rawInboxDocs = getDocsForFolder(INBOX_FOLDER_ID);
  const rawUncategorizedDocs = getDocsForFolder(null);

  const inboxDocs = isFiltering
    ? rawInboxDocs.filter((d) =>
        matchesTreeFilterTokens(filterTokens, d.title, INBOX_FOLDER_NAME, d.encrypted ? '' : d.excerpt)
      )
    : rawInboxDocs;

  const uncategorizedDocs = isFiltering
    ? rawUncategorizedDocs.filter((d) =>
        matchesTreeFilterTokens(filterTokens, d.title, '未分类', d.encrypted ? '' : d.excerpt)
      )
    : rawUncategorizedDocs;

  const visibleFoldersWithDocs = useMemo(() => {
    return sortedFolders
      .map((folder) => {
        const allFolderDocs = liveDocs
          .filter((d) => d.folderId === folder.id)
          .sort((a, b) => a.order - b.order || b.updatedAt - a.updatedAt);
        if (!isFiltering) {
          return { folder, docs: allFolderDocs };
        }
        const folderNameMatches = matchesTreeFilterTokens(filterTokens, folder.name);
        const matchedDocs = folderNameMatches
          ? allFolderDocs
          : allFolderDocs.filter((d) =>
              matchesTreeFilterTokens(filterTokens, d.title, folder.name, d.encrypted ? '' : d.excerpt)
            );
        if (!folderNameMatches && matchedDocs.length === 0) {
          return null;
        }
        return { folder, docs: matchedDocs };
      })
      .filter((entry): entry is { folder: FolderNode; docs: ArticleDoc[] } => entry !== null);
  }, [sortedFolders, liveDocs, isFiltering, filterTokens]);

  const hasAnyFilterResult =
    inboxDocs.length > 0 || visibleFoldersWithDocs.length > 0 || uncategorizedDocs.length > 0;

  const cutLabel = useMemo(() => {
    if (!cutItem) return null;
    if (cutItem.kind === 'folder') {
      const f = folders.find((item) => item.id === cutItem.id);
      return f ? `目录「${f.name}」` : null;
    }
    const d = liveDocs.find((item) => item.id === cutItem.id);
    return d ? `文章「${d.title || '无标题文档'}」` : null;
  }, [cutItem, folders, liveDocs]);

  const toggleExpand = (id: string) => {
    onToggleCollapse(id);
  };

  const commitNewFolder = () => {
    const trimmed = newFolderName.trim();
    if (trimmed) {
      onCreateFolder(trimmed);
    }
    setNewFolderName('');
    setAddingFolder(false);
  };

  const commitRename = (target: TreeSelection) => {
    const active = editingItemRef.current;
    if (!active || active.kind !== target.kind || active.id !== target.id) return;
    editingItemRef.current = null;
    const trimmed = editingNameRef.current.trim();
    if (trimmed) {
      if (target.kind === 'folder') {
        onRenameFolder(target.id, trimmed);
      } else {
        onRenameDoc(target.id, trimmed);
      }
    }
    setEditingItem(null);
    setEditingName('');
  };

  const clearDragState = () => {
    setHoldReadyTarget(null);
    setDragging(null);
    setFolderDrop(null);
    setDocDrop(null);
  };

  // Safety guard: immediately clear drag state if the dragged doc/folder disappears
  React.useEffect(() => {
    if (!dragging) return;
    const stillExists =
      dragging.kind === 'doc'
        ? liveDocs.some((d) => d.id === dragging.id)
        : sortedFolders.some((f) => f.id === dragging.id);
    if (!stillExists) {
      rowGestureCleanupRef.current?.();
      clearDragState();
    }
  }, [dragging, liveDocs, sortedFolders]);

  // Unified row interaction (no drag handle):
  // - Single tap/click: select folder or document (handled by onClick)
  // - Desktop mouse: press & drag >= 6px immediately reorders/moves; hold still >= 340ms then release enters rename at caret
  // - Touch/pen: hold still >= 340ms enters hold-ready -> drag >= 8px reorders/moves; lift without dragging enters rename at caret
  const handleRowPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    payload: TreeSelection,
    currentName: string
  ) => {
    if (pickCutMode || hasActiveCut || isMultiSelectMode) return;
    if (payload.kind === 'folder' && payload.id === INBOX_FOLDER_ID) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    rowGestureCleanupRef.current?.();

    const isMouse = e.pointerType === 'mouse';
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    let holdOriginX = startX;
    let holdOriginY = startY;
    const caretIndex = resolveCaretIndexFromPoint(e.currentTarget, currentName, startX);

    let holdReady = false;
    let isDragging = false;
    let activeFolderDrop: { targetFolderId: string; position: 'before' | 'after' } | null = null;
    let activeDocDrop: {
      folderId: string | null;
      docId: string | null;
      position: InsertPosition;
    } | null = null;

    const resolveDropTargets = (clientX: number, clientY: number) => {
      const listEl = scrollRef.current;
      if (!listEl) return;
      const listRect = listEl.getBoundingClientRect();
      if (
        clientX < listRect.left ||
        clientX > listRect.right ||
        clientY < listRect.top ||
        clientY > listRect.bottom
      ) {
        if (activeFolderDrop !== null) {
          activeFolderDrop = null;
          setFolderDrop(null);
        }
        if (activeDocDrop !== null) {
          activeDocDrop = null;
          setDocDrop(null);
        }
        return;
      }

      // Gently auto-scroll list near top/bottom edge while dragging
      if (clientY < listRect.top + 44) {
        listEl.scrollTop -= 8;
      } else if (clientY > listRect.bottom - 44) {
        listEl.scrollTop += 8;
      }

      if (payload.kind === 'folder') {
        let nextFolderDrop: { targetFolderId: string; position: 'before' | 'after' } | null = null;
        let closestDist = Infinity;
        for (const f of sortedFolders) {
          if (f.id === payload.id) continue;
          const groupEl = folderGroupRefs.current.get(f.id);
          if (!groupEl) continue;
          const rect = groupEl.getBoundingClientRect();
          if (clientY >= rect.top - 4 && clientY <= rect.bottom + 4) {
            nextFolderDrop = {
              targetFolderId: f.id,
              position: clientY < rect.top + rect.height / 2 ? 'before' : 'after',
            };
            break;
          }
          const dist = clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
          if (dist < closestDist) {
            closestDist = dist;
            nextFolderDrop = {
              targetFolderId: f.id,
              position: clientY < rect.top ? 'before' : 'after',
            };
          }
        }
        activeFolderDrop = nextFolderDrop;
        activeDocDrop = null;
        setFolderDrop(nextFolderDrop);
        setDocDrop(null);
        return;
      }

      // payload.kind === 'doc': check document rows first, then folder headers & uncategorized header
      let nextDocDrop: {
        folderId: string | null;
        docId: string | null;
        position: InsertPosition;
      } | null = null;

      for (const [targetDocId, entry] of docRowRefs.current.entries()) {
        if (!entry.el || targetDocId === payload.id || entry.folderId === INBOX_FOLDER_ID) continue;
        const rect = entry.el.getBoundingClientRect();
        if (rect.height <= 0) continue;
        if (clientY >= rect.top - 2 && clientY <= rect.bottom + 2) {
          nextDocDrop = {
            folderId: entry.folderId,
            docId: targetDocId,
            position: clientY < rect.top + rect.height / 2 ? 'before' : 'after',
          };
          break;
        }
      }

      if (!nextDocDrop) {
        for (const f of sortedFolders) {
          const headerEl = folderHeaderRefs.current.get(f.id);
          if (!headerEl) continue;
          const rect = headerEl.getBoundingClientRect();
          if (rect.height <= 0) continue;
          if (clientY >= rect.top - 2 && clientY <= rect.bottom + 2) {
            nextDocDrop = { folderId: f.id, docId: null, position: 'end' };
            break;
          }
        }
      }

      if (!nextDocDrop && uncategorizedHeaderRef.current) {
        const rect = uncategorizedHeaderRef.current.getBoundingClientRect();
        if (rect.height > 0 && clientY >= rect.top - 2 && clientY <= rect.bottom + 2) {
          nextDocDrop = { folderId: null, docId: null, position: 'end' };
        }
      }

      activeDocDrop = nextDocDrop;
      activeFolderDrop = null;
      setDocDrop(nextDocDrop);
      setFolderDrop(null);
    };

    let holdTimer: number | null = window.setTimeout(() => {
      holdTimer = null;
      if (isDragging) return;
      holdReady = true;
      setHoldReadyTarget(payload);
      if (!isMouse) {
        try {
          navigator.vibrate?.(12);
        } catch {
          // ignore
        }
      }
    }, LONG_PRESS_READY_MS);

    const startDrag = (clientX: number, clientY: number) => {
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (holdReady) {
        holdReady = false;
        setHoldReadyTarget(null);
      }
      isDragging = true;
      suppressClickRef.current = true;
      setDragging(payload);
      resolveDropTargets(clientX, clientY);
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;

      if (isDragging) {
        if (moveEvent.cancelable) {
          moveEvent.preventDefault();
        }
        resolveDropTargets(moveEvent.clientX, moveEvent.clientY);
        return;
      }

      if (isMouse) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) >= MOUSE_DRAG_THRESHOLD_PX) {
          if (moveEvent.cancelable) {
            moveEvent.preventDefault();
          }
          startDrag(moveEvent.clientX, moveEvent.clientY);
        }
        return;
      }

      // Touch / pen flow
      if (!holdReady) {
        if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) >= TOUCH_HOLD_SLOP_PX) {
          detach();
        } else {
          holdOriginX = moveEvent.clientX;
          holdOriginY = moveEvent.clientY;
        }
        return;
      }

      if (Math.hypot(moveEvent.clientX - holdOriginX, moveEvent.clientY - holdOriginY) >= TOUCH_DRAG_THRESHOLD_PX) {
        if (moveEvent.cancelable) {
          moveEvent.preventDefault();
        }
        startDrag(moveEvent.clientX, moveEvent.clientY);
      }
    };

    const onTouchMoveGuard = (touchEvent: TouchEvent) => {
      if ((holdReady || isDragging) && touchEvent.cancelable) {
        touchEvent.preventDefault();
      }
    };

    const cancelIfPendingHold = () => {
      if (!holdReady && !isDragging) {
        detach();
      }
    };

    const detach = () => {
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('touchmove', onTouchMoveGuard);
      if (rowGestureCleanupRef.current === detach) {
        rowGestureCleanupRef.current = null;
      }
      if (cancelPendingHoldRef.current === cancelIfPendingHold) {
        cancelPendingHoldRef.current = null;
      }
    };

    const onPointerUp = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      detach();

      if (isDragging) {
        const finalFolderDrop = activeFolderDrop;
        const finalDocDrop = activeDocDrop;
        clearDragState();

        if (payload.kind === 'folder' && finalFolderDrop) {
          onMoveFolderToPosition(payload.id, finalFolderDrop.targetFolderId, finalFolderDrop.position);
        } else if (payload.kind === 'doc' && finalDocDrop) {
          onMoveDocToPosition(
            payload.id,
            finalDocDrop.folderId,
            finalDocDrop.docId,
            finalDocDrop.position
          );
          if (finalDocDrop.docId === null && finalDocDrop.folderId) {
            onExpandFolder(finalDocDrop.folderId);
          }
        }

        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 150);
        return;
      }

      if (holdReady) {
        setHoldReadyTarget(null);
        suppressClickRef.current = true;
        enterRenameMode(payload, currentName, caretIndex, true);
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 260);
      }
    };

    const onPointerCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== pointerId) return;
      detach();
      if (holdReady) {
        setHoldReadyTarget(null);
      }
      if (isDragging) {
        clearDragState();
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 150);
      }
    };

    rowGestureCleanupRef.current = detach;
    cancelPendingHoldRef.current = cancelIfPendingHold;
    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('touchmove', onTouchMoveGuard, { passive: false });
  };

  const renderArticleRow = (doc: ArticleDoc, folderId: string | null) => {
    const isSelectedInMulti = isMultiSelectMode && selectedDocIds.has(doc.id);
    const isTarget = !isMultiSelectMode && activeTarget?.kind === 'doc' && activeTarget.id === doc.id;
    const isCut = (cutItem?.kind === 'doc' && cutItem.id === doc.id) || cutDocIds.has(doc.id);
    const isDragging = dragging?.kind === 'doc' && dragging.id === doc.id;
    const isHoldReady = holdReadyTarget?.kind === 'doc' && holdReadyTarget.id === doc.id;
    const isDropBefore = docDrop?.docId === doc.id && docDrop.position === 'before';
    const isDropAfter = docDrop?.docId === doc.id && docDrop.position === 'after';
    const isEditingThisDoc = editingItem?.kind === 'doc' && editingItem.id === doc.id;
    const hasAttachedAudio = Boolean(boundAudioDocIds?.has(doc.id));
    const docFolderCategory = folderId
      ? (folderCategoryById?.[folderId] ??
        folders.find((f) => f.id === folderId)?.category ??
        'manual')
      : 'manual';
    const isDimmedCompleted = Boolean(doc.completedAt) && docFolderCategory !== 'manual';

    return (
      <div
        key={doc.id}
        data-tree-row="true"
        ref={(el) => {
          if (el) {
            docRowRefs.current.set(doc.id, { el, folderId });
          } else {
            docRowRefs.current.delete(doc.id);
          }
        }}
        className={`relative group flex items-center gap-1.5 px-2 min-h-[44px] rounded-lg transition-colors duration-150 ${
          isDragging ? 'opacity-35' : ''
        } ${
          isCut
            ? 'opacity-45 border border-dashed border-[var(--fei-text-muted)]'
            : isHoldReady
              ? 'bg-[var(--fei-bg-selected)] border border-[var(--fei-text-muted)]'
              : isSelectedInMulti || isTarget
                ? 'bg-[var(--fei-bg-selected)] border border-transparent eink:border-[var(--fei-border-strong)]'
                : 'border border-transparent hover:bg-[var(--fei-bg-hover)]'
        }`}
      >
        {isDropBefore && (
          <div className="pointer-events-none absolute -top-[1px] left-11 right-2 h-[2px] bg-[var(--fei-text-primary)] rounded-full z-10" />
        )}
        {isDropAfter && (
          <div className="pointer-events-none absolute -bottom-[1px] left-11 right-2 h-[2px] bg-[var(--fei-text-primary)] rounded-full z-10" />
        )}

        {isEditingThisDoc || pickCutMode || hasActiveCut ? (
          <span aria-hidden="true" className="w-9 h-9 -ml-1 shrink-0" />
        ) : (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              if (suppressClickRef.current) return;
              onToggleSelectDoc(doc.id);
            }}
            aria-label={
              isSelectedInMulti
                ? `取消选择文档 ${doc.title || '无标题文档'}`
                : `选择文档 ${doc.title || '无标题文档'}`
            }
            aria-pressed={isSelectedInMulti}
            title={isMultiSelectMode ? (isSelectedInMulti ? '取消选择' : '选中') : '多选文档'}
            className="w-9 h-9 -ml-1 flex items-center justify-center rounded-lg shrink-0 cursor-pointer"
          >
            <span
              className={`w-[15px] h-[15px] rounded-[4px] border flex items-center justify-center transition-opacity ${
                isSelectedInMulti
                  ? 'bg-[var(--fei-text-primary)] border-[var(--fei-text-primary)] text-[var(--fei-bg-surface)] opacity-100'
                  : isMultiSelectMode
                    ? 'border-[var(--fei-text-muted)]/60 opacity-100'
                    : 'border-[var(--fei-text-muted)]/45 opacity-0 group-hover:opacity-75'
              }`}
            >
              {isSelectedInMulti && <Check className="w-3 h-3" strokeWidth={2.5} />}
            </span>
          </button>
        )}

        {isEditingThisDoc ? (
          <input
            ref={editInputRef}
            autoFocus
            value={editingName}
            onChange={(e) => setEditingName(e.target.value)}
            onBlur={() => commitRename({ kind: 'doc', id: doc.id })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename({ kind: 'doc', id: doc.id });
              if (e.key === 'Escape') {
                editingItemRef.current = null;
                setEditingItem(null);
                setEditingName('');
              }
            }}
            className="flex-1 min-w-0 bg-transparent border-b border-[var(--fei-text-muted)] text-[15px] leading-snug text-[var(--fei-text-primary)] outline-none py-1 select-text"
          />
        ) : (
          <button
            type="button"
            onPointerDown={(e) =>
              handleRowPointerDown(e, { kind: 'doc', id: doc.id }, doc.title || '')
            }
            onContextMenu={(e) => e.preventDefault()}
            onClick={(e) => {
              if (suppressClickRef.current) return;
              if (!pickCutMode && !hasActiveCut && (e.metaKey || e.ctrlKey)) {
                onToggleSelectDoc(
                  doc.id,
                  activeTarget?.kind === 'doc' ? activeTarget.id : undefined
                );
                return;
              }
              if (isMultiSelectMode) {
                onToggleSelectDoc(doc.id);
                return;
              }
              if (isFiltering && !pickCutMode && !hasActiveCut) {
                onSelectTarget({ kind: 'doc', id: doc.id });
                onOpenDoc?.(doc.id);
                return;
              }
              if (!pickCutMode && !hasActiveCut && isTarget) {
                onOpenDoc?.(doc.id);
                return;
              }
              onSelectTarget({ kind: 'doc', id: doc.id });
            }}
            className={`flex-1 min-w-0 flex items-center gap-1.5 text-left text-[15px] leading-snug py-2.5 ${
              (doc.syncStatus === 'remote-only' && !doc.content) || isDimmedCompleted
                ? 'text-[var(--fei-text-muted)]'
                : 'text-[var(--fei-text-primary)]'
            }`}
          >
            <span className="truncate">{doc.title || '无标题文档'}</span>
            {Array.isArray(doc.notes) && doc.notes.some((n) => !n.deleted) && (
              <Bookmark
                aria-label="已加书签"
                className="w-[13px] h-[13px] shrink-0 text-[var(--fei-text-muted)]/60 eink:text-[var(--fei-text-muted)]"
                strokeWidth={1.7}
              />
            )}
            {hasAttachedAudio && (
              <Paperclip
                aria-label="已附加音频"
                className="w-[13px] h-[13px] shrink-0 text-[var(--fei-text-muted)]/45 eink:text-[var(--fei-text-muted)]"
                strokeWidth={1.7}
              />
            )}
          </button>
        )}

        {doc.syncStatus === 'remote-only' && !doc.content && (
          <span
            title={
              doc.cloudBodySynced
                ? '正文在云端，打开后可拉取'
                : '本机暂无正文，请在同 Wi-Fi 下同步'
            }
            aria-label={doc.cloudBodySynced ? '待从云端拉取正文' : '待 Wi-Fi 同步正文'}
            className="mr-1 inline-flex items-center justify-center text-[var(--fei-text-muted)] shrink-0"
          >
            {doc.cloudBodySynced ? (
              <CloudDownload className="w-[13.5px] h-[13.5px]" strokeWidth={1.75} />
            ) : (
              <Wifi className="w-[13.5px] h-[13.5px]" strokeWidth={1.75} />
            )}
          </span>
        )}

        {doc.encrypted && (
          <span
            aria-label="已加密"
            className="mr-1.5 min-w-[16px] text-center text-[14px] leading-none font-code text-[var(--fei-text-muted)] shrink-0"
          >
            *
          </span>
        )}
      </div>
    );
  };

  const showStatusStrip = pickCutMode || Boolean(cutLabel) || cutDocIds.size > 0 || isMultiSelectMode;

  return (
    <div className="relative w-full h-full">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onClick={(e) => {
          if (suppressClickRef.current) return;
          if (
            e.target instanceof Element &&
            e.target.closest('[data-tree-row="true"], button, input, [data-cut-strip="true"]')
          ) {
            return;
          }
          if (editingItemRef.current) {
            commitRename(editingItemRef.current);
          }
          if (addingFolder) {
            commitNewFolder();
          }
          if (!pickCutMode && !cutItem && activeTarget !== null) {
            onClearSelection?.();
          }
        }}
        className={`w-full h-full overflow-y-auto overscroll-y-contain bg-[var(--fei-bg)] select-none ${
          dragging ? 'cursor-grabbing' : ''
        }`}
      >
        <div
          className={`max-w-[760px] mx-auto px-4 sm:px-8 pt-6 ${
            showStatusStrip ? 'pb-20' : 'pb-10'
          } space-y-1.5`}
        >
        {/* Zero-clutter inline filter strip (shown only when triggered) */}
        {searchOpen && (
          <div
            data-tree-search="true"
            className="mb-3 px-3 h-10 rounded-lg bg-[var(--fei-bg-subtle)] border border-[var(--fei-border)] eink:border-[var(--fei-border-strong)] flex items-center gap-2"
          >
            <Search className="w-4 h-4 text-[var(--fei-text-muted)] shrink-0" strokeWidth={1.85} />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  if (searchQuery) {
                    setSearchQuery('');
                  } else {
                    setSearchOpen(false);
                  }
                }
              }}
              placeholder="筛选目录或文档…"
              className="flex-1 min-w-0 bg-transparent text-[14px] text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none select-text"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
                aria-label="清空筛选词"
                className="w-7 h-7 inline-flex items-center justify-center rounded-md text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-hover)] transition-colors shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSearchOpen(false);
              }}
              className="px-1.5 h-7 rounded-md text-[12.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] transition-colors shrink-0"
            >
              关闭
            </button>
          </div>
        )}

        {isFiltering && !hasAnyFilterResult && (
          <div className="py-12 text-center text-[13.5px] text-[var(--fei-text-muted)]">
            未找到匹配“{searchQuery.trim()}”的文档或目录
          </div>
        )}

        {/* Dynamic inbox dropbox directory (visible only when it contains documents; disappears once emptied) */}
        {inboxDocs.length > 0 && (() => {
          const isInboxExpanded = isFiltering || !collapsedIds.has(INBOX_FOLDER_ID);
          const isInboxTarget =
            activeTarget?.kind === 'folder' && activeTarget.id === INBOX_FOLDER_ID;
          return (
            <div className="relative space-y-0.5">
              <div
                data-tree-row="true"
                className={`flex items-center gap-1.5 px-2 min-h-[44px] rounded-lg transition-colors duration-150 ${
                  isInboxTarget
                    ? 'bg-[var(--fei-bg-selected)] border border-transparent eink:border-[var(--fei-border-strong)]'
                    : 'border border-transparent hover:bg-[var(--fei-bg-hover)]'
                }`}
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleExpand(INBOX_FOLDER_ID);
                  }}
                  aria-label={isInboxExpanded ? '收起 inbox' : '展开 inbox'}
                  className="w-9 h-9 -ml-1 flex items-center justify-center text-[var(--fei-text-muted)] shrink-0"
                >
                  {isInboxExpanded ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                </button>

                <button
                  type="button"
                  onContextMenu={(e) => e.preventDefault()}
                  onClick={() => {
                    if (suppressClickRef.current) return;
                    if (isMultiSelectMode) {
                      toggleExpand(INBOX_FOLDER_ID);
                      return;
                    }
                    if (!pickCutMode && !hasActiveCut && isInboxTarget) {
                      toggleExpand(INBOX_FOLDER_ID);
                      return;
                    }
                    onSelectTarget({ kind: 'folder', id: INBOX_FOLDER_ID });
                  }}
                  className="flex-1 min-w-0 text-left text-[14.5px] font-medium truncate py-2 text-[var(--fei-text-primary)]"
                >
                  {INBOX_FOLDER_NAME}
                </button>

                <span className="mr-1.5 min-w-[16px] text-center text-[12px] font-code tabular-nums text-[var(--fei-text-muted)] shrink-0">
                  {inboxDocs.length}
                </span>
              </div>

              {isInboxExpanded && (
                <div className="space-y-0.5">
                  {inboxDocs.map((doc) => renderArticleRow(doc, INBOX_FOLDER_ID))}
                </div>
              )}
            </div>
          );
        })()}

        {/* Single-Level Directory List */}
        {visibleFoldersWithDocs.map(({ folder, docs: folderDocs }, index) => {
          const isExpanded = isFiltering || !collapsedIds.has(folder.id);
          const isTarget = activeTarget?.kind === 'folder' && activeTarget.id === folder.id;
          const isCut = cutItem?.kind === 'folder' && cutItem.id === folder.id;
          const isDragging = dragging?.kind === 'folder' && dragging.id === folder.id;
          const isHoldReady =
            holdReadyTarget?.kind === 'folder' && holdReadyTarget.id === folder.id;
          const isFolderDropBefore =
            folderDrop?.targetFolderId === folder.id && folderDrop.position === 'before';
          const isFolderDropAfter =
            folderDrop?.targetFolderId === folder.id && folderDrop.position === 'after';
          const isDocDropIntoFolder =
            docDrop?.folderId === folder.id && docDrop.docId === null;
          const isEditingThisFolder =
            editingItem?.kind === 'folder' && editingItem.id === folder.id;

          const currentCategory: FolderCategory =
            folderCategoryById?.[folder.id] ?? folder.category ?? 'manual';
          const prevFolder = index > 0 ? visibleFoldersWithDocs[index - 1].folder : null;
          const prevCategory: FolderCategory | null = prevFolder
            ? folderCategoryById?.[prevFolder.id] ?? prevFolder.category ?? 'manual'
            : null;
          const showCategoryDivider = Boolean(prevCategory && prevCategory !== currentCategory);

          return (
            <React.Fragment key={folder.id}>
              {showCategoryDivider && (
                <div
                  aria-hidden="true"
                  className="my-2 mx-2 border-t border-[var(--fei-border)]/75 eink:border-[var(--fei-border)]"
                />
              )}
              <div
                ref={(el) => {
                  if (el) {
                    folderGroupRefs.current.set(folder.id, el);
                  } else {
                    folderGroupRefs.current.delete(folder.id);
                  }
                }}
                className="relative space-y-0.5"
              >
              {isFolderDropBefore && (
                <div className="pointer-events-none absolute -top-[2px] left-2 right-2 h-[2px] bg-[var(--fei-text-primary)] rounded-full z-10" />
              )}

              {/* Directory Header */}
              <div
                data-tree-row="true"
                ref={(el) => {
                  if (el) {
                    folderHeaderRefs.current.set(folder.id, el);
                  } else {
                    folderHeaderRefs.current.delete(folder.id);
                  }
                }}
                className={`group flex items-center gap-1.5 px-2 min-h-[44px] rounded-lg transition-colors duration-150 ${
                  isDragging ? 'opacity-35' : ''
                } ${
                  isCut
                    ? 'opacity-45 border border-dashed border-[var(--fei-text-muted)]'
                    : isHoldReady
                      ? 'bg-[var(--fei-bg-selected)] border border-[var(--fei-text-muted)]'
                      : isDocDropIntoFolder || isTarget
                        ? 'bg-[var(--fei-bg-selected)] border border-transparent eink:border-[var(--fei-border-strong)]'
                        : 'border border-transparent hover:bg-[var(--fei-bg-hover)]'
                }`}
              >
                <button
                  type="button"
                  onPointerDown={(e) => {
                    if (isEditingThisFolder) e.stopPropagation();
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isEditingThisFolder) return;
                    toggleExpand(folder.id);
                  }}
                  aria-label={isExpanded ? '收起目录' : '展开目录'}
                  className="w-9 h-9 -ml-1 flex items-center justify-center text-[var(--fei-text-muted)] shrink-0"
                >
                  {isExpanded ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                </button>

                {isEditingThisFolder ? (
                  <input
                    ref={editInputRef}
                    autoFocus
                    value={editingName}
                    onChange={(e) => setEditingName(e.target.value)}
                    onBlur={() => commitRename({ kind: 'folder', id: folder.id })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename({ kind: 'folder', id: folder.id });
                      if (e.key === 'Escape') {
                        editingItemRef.current = null;
                        setEditingItem(null);
                        setEditingName('');
                      }
                    }}
                    className="flex-1 min-w-0 bg-transparent border-b border-[var(--fei-text-muted)] text-[14.5px] font-medium text-[var(--fei-text-primary)] outline-none py-0.5 select-text"
                  />
                ) : (
                  <button
                    type="button"
                    onPointerDown={(e) =>
                      handleRowPointerDown(e, { kind: 'folder', id: folder.id }, folder.name)
                    }
                    onContextMenu={(e) => e.preventDefault()}
                    onClick={() => {
                      if (suppressClickRef.current) return;
                      if (isMultiSelectMode) {
                        toggleExpand(folder.id);
                        return;
                      }
                      if (!pickCutMode && !hasActiveCut && isTarget) {
                        toggleExpand(folder.id);
                        return;
                      }
                      onSelectTarget({ kind: 'folder', id: folder.id });
                    }}
                    className="flex-1 min-w-0 text-left text-[14.5px] font-medium truncate py-2 text-[var(--fei-text-primary)]"
                  >
                    {folder.name}
                  </button>
                )}

                {!isEditingThisFolder && (() => {
                  const rssFeedId =
                    onRefreshRssBatch && rssFolderIdToFeedId?.[folder.id]
                      ? rssFolderIdToFeedId[folder.id]
                      : null;
                  const podId =
                    !rssFeedId && onRefreshPodcastBatch && podcastFolderIdToId?.[folder.id]
                      ? podcastFolderIdToId[folder.id]
                      : null;
                  const showDailyRetry =
                    !rssFeedId &&
                    !podId &&
                    Boolean(onRetryDailyAudio) &&
                    isDailyFolderName(folder.name);
                  if (!rssFeedId && !podId && !showDailyRetry) return null;
                  if (showDailyRetry) {
                    return (
                      <button
                        type="button"
                        disabled={syncingDailyAudio}
                        title="重试匹配并下载 The Daily 缺失音频"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRetryDailyAudio?.();
                        }}
                        className="mr-1 px-1.5 h-6 inline-flex items-center gap-1 rounded text-[11.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] active:bg-[var(--fei-bg-selected)] disabled:opacity-45 transition-colors shrink-0 whitespace-nowrap cursor-pointer"
                      >
                        <RefreshCw
                          className={`w-3 h-3 shrink-0 ${syncingDailyAudio ? 'animate-spin' : ''}`}
                          strokeWidth={1.75}
                        />
                        <span>{syncingDailyAudio ? '匹配中' : '匹配音频'}</span>
                      </button>
                    );
                  }
                  const isRefreshingThis = rssFeedId
                    ? refreshingRssFeedId === rssFeedId
                    : refreshingPodcastId === podId;
                  const anyRefreshing = Boolean(
                    rssFeedId ? refreshingRssFeedId : refreshingPodcastId
                  );
                  return (
                    <button
                      type="button"
                      disabled={anyRefreshing}
                      title={
                        rssFeedId
                          ? '清理未保留文章并换一批未读'
                          : '清理未保留播客并换一批未读'
                      }
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (rssFeedId) {
                          onRefreshRssBatch?.(rssFeedId);
                        } else if (podId) {
                          onRefreshPodcastBatch?.(podId);
                        }
                      }}
                      className="mr-1 px-1.5 h-6 inline-flex items-center gap-1 rounded text-[11.5px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] active:bg-[var(--fei-bg-selected)] disabled:opacity-45 transition-colors shrink-0 whitespace-nowrap cursor-pointer"
                    >
                      <RefreshCw
                        className={`w-3 h-3 shrink-0 ${isRefreshingThis ? 'animate-spin' : ''}`}
                        strokeWidth={1.75}
                      />
                      <span>{isRefreshingThis ? '换批中' : '换一批'}</span>
                    </button>
                  );
                })()}

                <span
                  className={`mr-1.5 min-w-[16px] text-center text-[12px] text-[var(--fei-text-muted)] group-hover:hidden shrink-0 ${
                    folderDocs.length === 0 ? '' : 'font-code tabular-nums'
                  }`}
                >
                  {folderDocs.length === 0 ? '空' : folderDocs.length}
                </span>

                <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    title="在此目录新建文章"
                    onClick={(e) => {
                      e.stopPropagation();
                      onExpandFolder(folder.id);
                      onCreateDocInFolder(folder.id);
                    }}
                    className="w-7 h-7 inline-flex items-center justify-center rounded text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] transition-colors"
                  >
                    <FilePlus className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title="重命名目录"
                    onClick={(e) => {
                      e.stopPropagation();
                      enterRenameMode({ kind: 'folder', id: folder.id }, folder.name, folder.name.length);
                    }}
                    className="w-7 h-7 inline-flex items-center justify-center rounded text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] transition-colors"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Articles directly underneath directory */}
              {isExpanded && folderDocs.length > 0 && (
                <div className="space-y-0.5">
                  {folderDocs.map((doc) => renderArticleRow(doc, folder.id))}
                </div>
              )}

              {isFolderDropAfter && (
                <div className="pointer-events-none absolute -bottom-[2px] left-2 right-2 h-[2px] bg-[var(--fei-text-primary)] rounded-full z-10" />
              )}
              </div>
            </React.Fragment>
          );
        })}

        {/* Uncategorized Articles (shown only when orphaned docs exist) */}
        {uncategorizedDocs.length > 0 && (
          <div className="space-y-0.5 pt-2">
            <div
              data-tree-row="true"
              ref={uncategorizedHeaderRef}
              className={`flex items-center gap-1.5 px-2 min-h-[44px] rounded-lg transition-colors ${
                docDrop?.folderId === null && docDrop.docId === null
                  ? 'bg-[var(--fei-bg-selected)] border border-transparent eink:border-[var(--fei-border-strong)]'
                  : 'border border-transparent hover:bg-[var(--fei-bg-hover)]'
              }`}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleExpand('__uncategorized__');
                }}
                aria-label={!collapsedIds.has('__uncategorized__') ? '收起未分类' : '展开未分类'}
                className="w-9 h-9 -ml-1 flex items-center justify-center text-[var(--fei-text-muted)] shrink-0"
              >
                {!collapsedIds.has('__uncategorized__') ? (
                  <ChevronDown className="w-4 h-4" />
                ) : (
                  <ChevronRight className="w-4 h-4" />
                )}
              </button>
              <button
                type="button"
                onClick={() => toggleExpand('__uncategorized__')}
                className="flex-1 min-w-0 text-left text-[14.5px] font-medium text-[var(--fei-text-primary)] truncate py-2"
              >
                未分类
              </button>
              <span className="mr-1.5 min-w-[16px] text-center text-[12px] font-code tabular-nums text-[var(--fei-text-muted)] shrink-0">
                {uncategorizedDocs.length}
              </span>
            </div>

            {(isFiltering || !collapsedIds.has('__uncategorized__')) && (
              <div className="space-y-0.5">
                {uncategorizedDocs.map((doc) => renderArticleRow(doc, null))}
              </div>
            )}
          </div>
        )}

        {/* Inline New Folder Input (activated from the bottom toolbar button) */}
        {addingFolder && (
          <div className="pt-3 pl-2">
            <input
              ref={newFolderInputRef}
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onBlur={commitNewFolder}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitNewFolder();
                if (e.key === 'Escape') {
                  setNewFolderName('');
                  setAddingFolder(false);
                }
              }}
              placeholder="输入文件夹名称，回车确认…"
              className="w-full h-10 px-3 rounded-lg bg-[var(--fei-bg-subtle)] border border-[var(--fei-border-strong)] text-[14.5px] text-[var(--fei-text-primary)] placeholder:text-[var(--fei-text-muted)] outline-none"
            />
          </div>
        )}
      </div>

      {/* Minimalist Secondary Delete Confirmation Dialog */}
      {confirmDeleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/20 dark:bg-black/45 eink:bg-transparent p-4 select-none"
          onClick={() => setConfirmDeleteTarget(null)}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label="确认移入回收站"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[300px] bg-[var(--fei-bg-surface)] border-[1.5px] border-[var(--fei-modal-border)] rounded-2xl shadow-xl eink:shadow-none p-4 space-y-3.5 text-[var(--fei-text-primary)]"
          >
            <div className="space-y-1.5 px-0.5">
              <div className="text-[14px] font-medium text-[var(--fei-text-primary)]">
                移入回收站
              </div>
              <p className="text-[13px] leading-relaxed text-[var(--fei-text-secondary)] break-words">
                {confirmDeleteTarget.kind === 'docs'
                  ? `确定将选中的 ${confirmDeleteTarget.count} 篇文档移入回收站？`
                  : confirmDeleteTarget.kind === 'folder'
                    ? confirmDeleteTarget.docCount && confirmDeleteTarget.docCount > 0
                      ? `确定将目录「${confirmDeleteTarget.name}」及其中 ${confirmDeleteTarget.docCount} 篇文档移入回收站？`
                      : `确定将目录「${confirmDeleteTarget.name}」移入回收站？`
                    : `确定将「${confirmDeleteTarget.name}」移入回收站？`}
              </p>
              <p className="text-[11.5px] text-[var(--fei-text-muted)]">
                30 天内可在设置 · 回收中恢复
              </p>
            </div>

            <div className="flex items-center gap-2 pt-0.5">
              <button
                type="button"
                onClick={() => setConfirmDeleteTarget(null)}
                className="flex-1 h-9 rounded-xl bg-[var(--fei-bg-subtle)] text-[13px] text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] transition-colors cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = confirmDeleteTarget;
                  setConfirmDeleteTarget(null);
                  if (target.kind === 'docs') {
                    onDeleteDocs(target.ids);
                  } else if (target.kind === 'folder') {
                    onDeleteFolder(target.id);
                  } else {
                    onDeleteDoc(target.id);
                  }
                }}
                className="flex-1 h-9 rounded-xl bg-[var(--fei-bg-subtle)] border border-[var(--fei-border-strong)] text-[13px] font-medium text-[var(--fei-text-primary)] hover:bg-[var(--fei-bg-selected)] transition-colors cursor-pointer"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
      </div>

      {/* Bottom status strip overlay when cutting, picking item to cut, or multi-selecting documents */}
      {showStatusStrip && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 sm:px-8 pb-3">
          <div className="max-w-[760px] mx-auto">
            <div
              data-cut-strip="true"
              className="pointer-events-auto px-3.5 py-2.5 rounded-lg bg-[var(--fei-bg-surface)] border border-[var(--fei-border)] eink:border-[var(--fei-border-strong)] shadow-sm eink:shadow-none flex items-center justify-between gap-3 text-[13px]"
            >
              <span className="text-[var(--fei-text-muted)] truncate">
                {cutDocIds.size > 0
                  ? `已剪切 ${cutDocIds.size} 篇文档 — 点选目标位置后，点击底部插入图标插入其下方`
                  : cutLabel
                    ? `已剪切 ${cutLabel} — 点选目标位置后，点击底部插入图标插入其下方`
                    : pickCutMode
                      ? '请点击要剪切的目录或文章'
                      : `已选 ${selectedDocIds.size} 篇文档`}
              </span>
              <button
                type="button"
                onClick={
                  pickCutMode || cutLabel || cutDocIds.size > 0 ? onCancelCut : onCancelMultiSelect
                }
                className="text-[var(--fei-text-muted)] hover:text-[var(--fei-text-primary)] shrink-0 whitespace-nowrap transition-colors cursor-pointer"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
