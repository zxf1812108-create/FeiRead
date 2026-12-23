export interface PopupVisualLine {
  top: number;
  bottom: number;
}

export interface PopupEdgeClips {
  overflows: boolean;
  topClipPx: number;
  bottomClipPx: number;
}

/**
 * Collect rendered visual lines inside a scrollable popup (optionally including open Shadow DOM
 * content), returning coordinates in scroll-content space (relative to scrollEl.scrollTop = 0).
 */
export function collectPopupVisualLines(
  scrollEl: HTMLElement,
  bodyContentEl: HTMLElement,
  shadowRoot: ShadowRoot | null = null
): PopupVisualLine[] {
  const rootNode: Node =
    (shadowRoot?.querySelector('.mdx-surface') as Node | null) || shadowRoot || bodyContentEl;
  const containerRect = scrollEl.getBoundingClientRect();
  const baseOffset = scrollEl.scrollTop - containerRect.top;

  const rawRects: PopupVisualLine[] = [];
  const range = document.createRange();

  const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const parentTag = (node.parentElement?.tagName || '').toUpperCase();
    if (parentTag !== 'STYLE' && parentTag !== 'SCRIPT') {
      const val = node.nodeValue || '';
      if (val.trim().length > 0) {
        range.selectNodeContents(node);
        const clientRects = range.getClientRects();
        for (let i = 0; i < clientRects.length; i++) {
          const r = clientRects[i];
          if (r.height > 1 && r.width > 0) {
            rawRects.push({
              top: r.top + baseOffset,
              bottom: r.bottom + baseOffset,
            });
          }
        }
      }
    }
    node = walker.nextNode();
  }

  // Also include images & horizontal rules so media blocks are never sliced across edges
  const queryContainer =
    (shadowRoot?.querySelector('.mdx-surface') as ParentNode | null) || shadowRoot || bodyContentEl;
  queryContainer.querySelectorAll('img, hr').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.height > 1 && r.width > 0) {
      rawRects.push({
        top: r.top + baseOffset,
        bottom: r.bottom + baseOffset,
      });
    }
  });

  if (rawRects.length === 0) return [];

  rawRects.sort((a, b) => a.top - b.top);

  const merged: PopupVisualLine[] = [rawRects[0]];
  for (let i = 1; i < rawRects.length; i++) {
    const curr = rawRects[i];
    const last = merged[merged.length - 1];
    const overlap = Math.min(last.bottom, curr.bottom) - Math.max(last.top, curr.top);
    const minHeight = Math.min(last.bottom - last.top, curr.bottom - curr.top);
    if (overlap > minHeight * 0.4) {
      last.top = Math.min(last.top, curr.top);
      last.bottom = Math.max(last.bottom, curr.bottom);
    } else {
      merged.push(curr);
    }
  }

  return merged;
}

/**
 * Compute solid overlay mask heights at the top/bottom edges of a scrollable popup so partially
 * sliced lines are completely hidden rather than rendered as half-lines.
 */
export function computePopupEdgeClips(
  scrollEl: HTMLElement,
  lines: PopupVisualLine[]
): PopupEdgeClips {
  const viewHeight = scrollEl.clientHeight;
  if (viewHeight <= 0 || lines.length === 0) {
    return { overflows: false, topClipPx: 0, bottomClipPx: 0 };
  }

  const lastLineBottom = lines[lines.length - 1].bottom;
  const overflows = lastLineBottom > viewHeight - 1;
  if (!overflows) {
    return { overflows: false, topClipPx: 0, bottomClipPx: 0 };
  }

  const viewTop = scrollEl.scrollTop;
  const rawViewBottom = viewTop + viewHeight;

  let topClipPx = 0;
  if (viewTop > 1.5) {
    const topCutIdx = lines.findIndex(
      (line) => line.top < viewTop - 0.5 && line.bottom > viewTop + 0.5
    );
    if (topCutIdx !== -1) {
      const topCutLine = lines[topCutIdx];
      if (topCutLine.bottom < rawViewBottom - 4) {
        const nextLineTop =
          topCutIdx + 1 < lines.length ? lines[topCutIdx + 1].top : rawViewBottom;
        const safeTopCutY = Math.min(nextLineTop - 0.5, topCutLine.bottom + 1);
        topClipPx = Math.max(0, Math.min(72, Math.ceil(safeTopCutY - viewTop)));
      }
    }
  }

  let bottomClipPx = 0;
  if (lastLineBottom > rawViewBottom + 0.5) {
    const bottomCutIdx = lines.findIndex(
      (line) => line.top < rawViewBottom - 0.5 && line.bottom > rawViewBottom + 0.5
    );
    if (bottomCutIdx !== -1) {
      const bottomCutLine = lines[bottomCutIdx];
      if (bottomCutLine.top > viewTop + topClipPx + 4) {
        const prevLineBottom = bottomCutIdx > 0 ? lines[bottomCutIdx - 1].bottom : viewTop;
        const safeBottomCutY = Math.max(prevLineBottom + 0.5, bottomCutLine.top - 1);
        bottomClipPx = Math.max(0, Math.min(72, Math.ceil(rawViewBottom - safeBottomCutY)));
      }
    }
  }

  return { overflows: true, topClipPx, bottomClipPx };
}

/**
 * Compute the next scrollTop for a whole-line page-up jump, aligning the previous hidden line
 * cleanly at the bottom edge of the viewport.
 */
export function computePopupPageUpScrollTop(
  scrollEl: HTMLElement,
  lines: PopupVisualLine[],
  topClipPx: number,
  popupFontSize: number
): number | null {
  const viewHeight = scrollEl.clientHeight;
  const currentTop = scrollEl.scrollTop;
  if (currentTop <= 0 || viewHeight <= 0) return null;

  const currentBottom = currentTop + viewHeight;
  const effectiveTop = currentTop + topClipPx;
  const EPS = 0.5;

  const firstCompleteIdx = lines.findIndex(
    (line) => line.top >= effectiveTop - EPS && line.bottom <= currentBottom + EPS
  );

  let targetScrollTop = Math.max(0, currentTop - viewHeight);
  if (firstCompleteIdx > 0) {
    const firstComplete = lines[firstCompleteIdx];
    const prevLine = lines[firstCompleteIdx - 1];
    const maxAllowedBottom = Math.floor(firstComplete.top);
    const minNeededBottom = Math.ceil(prevLine.bottom);
    const desiredBottom =
      minNeededBottom <= maxAllowedBottom
        ? Math.min(maxAllowedBottom, minNeededBottom + 2)
        : maxAllowedBottom;
    targetScrollTop = Math.max(0, desiredBottom - viewHeight);
  } else if (firstCompleteIdx === 0) {
    targetScrollTop = 0;
  }

  if (targetScrollTop >= currentTop) {
    targetScrollTop = Math.max(0, currentTop - Math.max(40, viewHeight - popupFontSize * 2));
  }

  return targetScrollTop;
}

/**
 * Compute the next scrollTop for a whole-line page-down jump, aligning the first incomplete line
 * cleanly near the top edge of the viewport.
 */
export function computePopupPageDownScrollTop(
  scrollEl: HTMLElement,
  lines: PopupVisualLine[],
  bottomClipPx: number,
  naturalMaxScroll: number,
  popupFontSize: number
): number | null {
  const viewHeight = scrollEl.clientHeight;
  const currentTop = scrollEl.scrollTop;
  if (viewHeight <= 0) return null;

  const effectiveBottom = currentTop + viewHeight - bottomClipPx;
  const EPS = 0.5;

  const firstIncompleteIdx = lines.findIndex((line) => line.bottom > effectiveBottom + EPS);
  if (firstIncompleteIdx === -1) {
    return null;
  }

  const firstIncomplete = lines[firstIncompleteIdx];
  const prevComplete = firstIncompleteIdx > 0 ? lines[firstIncompleteIdx - 1] : null;
  const minSafeTop = prevComplete ? Math.ceil(prevComplete.bottom) : 0;
  const desiredTop = Math.floor(firstIncomplete.top) - 4;
  let targetScrollTop = Math.max(minSafeTop, desiredTop);

  if (targetScrollTop <= currentTop) {
    targetScrollTop = currentTop + Math.max(40, viewHeight - popupFontSize * 2);
  }

  const lastLine = lines[lines.length - 1];
  const maxPagedTop = Math.max(naturalMaxScroll, Math.floor(lastLine.top) - 4);
  targetScrollTop = Math.min(maxPagedTop, targetScrollTop);

  if (targetScrollTop <= currentTop + 0.5) {
    return null;
  }

  return targetScrollTop;
}
