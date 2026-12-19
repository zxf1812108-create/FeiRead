import { ArticleDoc, FolderNode } from '../types';

export interface DocSearchHit {
  charOffset: number;
  length: number;
  before: string;
  match: string;
  after: string;
  percent: number;
}

export interface DocSearchResult {
  hits: DocSearchHit[];
  totalCount: number;
  truncated: boolean;
}

const DEFAULT_MAX_HITS = 120;
const SNIPPET_CONTEXT_BEFORE = 18;
const SNIPPET_CONTEXT_AFTER = 26;

function normalizeSnippetFragment(raw: string): string {
  return raw.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ');
}

/**
 * Fast, allocation-light case-insensitive substring search inside a document body.
 * Returns up to `maxHits` contextual snippets plus the exact total match count.
 */
export function searchInDocumentContent(
  content: string,
  rawQuery: string,
  maxHits: number = DEFAULT_MAX_HITS
): DocSearchResult {
  const query = rawQuery.trim();
  if (!query || !content) {
    return { hits: [], totalCount: 0, truncated: false };
  }

  const lowerContent = content.toLowerCase();
  const lowerQuery = query.toLowerCase();
  const qLen = lowerQuery.length;
  const totalLen = content.length;

  const hits: DocSearchHit[] = [];
  let totalCount = 0;
  let pos = 0;

  while (pos <= totalLen - qLen) {
    const idx = lowerContent.indexOf(lowerQuery, pos);
    if (idx === -1) break;
    totalCount++;

    if (hits.length < maxHits) {
      const ctxStart = Math.max(0, idx - SNIPPET_CONTEXT_BEFORE);
      const ctxEnd = Math.min(totalLen, idx + qLen + SNIPPET_CONTEXT_AFTER);
      const rawBefore = normalizeSnippetFragment(content.slice(ctxStart, idx));
      const rawMatch = normalizeSnippetFragment(content.slice(idx, idx + qLen));
      const rawAfter = normalizeSnippetFragment(content.slice(idx + qLen, ctxEnd));
      const prefixEllipsis = ctxStart > 0 ? '…' : '';
      const suffixEllipsis = ctxEnd < totalLen ? '…' : '';
      const percent = totalLen > 0 ? Math.min(100, Math.max(0, (idx / totalLen) * 100)) : 0;

      hits.push({
        charOffset: idx,
        length: qLen,
        before: prefixEllipsis + rawBefore,
        match: rawMatch,
        after: rawAfter + suffixEllipsis,
        percent,
      });
    }

    pos = idx + Math.max(1, qLen);
  }

  return {
    hits,
    totalCount,
    truncated: totalCount > hits.length,
  };
}

/**
 * Multi-token case-insensitive filter matching for the minimalist directory tree.
 * Matches document titles, excerpts, or enclosing folder names.
 */
export function matchesTreeFilterTokens(tokens: string[], ...fields: Array<string | undefined>): boolean {
  if (tokens.length === 0) return true;
  const combined = fields
    .filter((f): f is string => Boolean(f))
    .join('\n')
    .toLowerCase();
  for (let i = 0; i < tokens.length; i++) {
    if (!combined.includes(tokens[i])) return false;
  }
  return true;
}

export function tokenizeTreeQuery(rawQuery: string): string[] {
  return rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

export function filterTreeDocs(
  docs: ArticleDoc[],
  foldersById: Map<string, FolderNode>,
  tokens: string[]
): ArticleDoc[] {
  if (tokens.length === 0) return docs;
  return docs.filter((doc) => {
    const folderName = doc.folderId ? foldersById.get(doc.folderId)?.name : undefined;
    return matchesTreeFilterTokens(tokens, doc.title, folderName, doc.encrypted ? '' : doc.excerpt);
  });
}
