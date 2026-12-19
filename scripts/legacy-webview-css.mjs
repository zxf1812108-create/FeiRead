import postcss from 'postcss';

/**
 * Split a string by a delimiter character only at top-level (outside parentheses/brackets/quotes).
 */
function splitTopLevel(str, delimiter) {
  const parts = [];
  let depthParen = 0;
  let depthBracket = 0;
  let quote = null;
  let current = '';

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      current += ch;
      if (ch === '\\' && i + 1 < str.length) {
        current += str[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '\\' && i + 1 < str.length) {
      current += ch + str[++i];
      continue;
    }
    if (ch === '(') depthParen++;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket++;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);

    if (depthParen === 0 && depthBracket === 0) {
      if (delimiter === ' ') {
        if (/\s/.test(ch)) {
          if (current.length > 0) {
            parts.push(current);
            current = '';
          }
          continue;
        }
      } else if (ch === delimiter) {
        parts.push(current);
        current = '';
        continue;
      }
    }
    current += ch;
  }

  if (current.length > 0 || (delimiter !== ' ' && parts.length > 0)) {
    parts.push(current);
  }
  return parts;
}

/**
 * Expand CSS Level 4 :where(...) and :is(...) pseudo-classes into Chrome 40+ selector lists.
 */
function expandSingleSelector(sel) {
  const match = /:(?:where|is)\(/.exec(sel);
  if (!match) return [sel];

  const startIdx = match.index;
  const openParenIdx = startIdx + match[0].length - 1;
  let depth = 0;
  let quote = null;
  let closeParenIdx = -1;

  for (let i = openParenIdx; i < sel.length; i++) {
    const ch = sel[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) {
        closeParenIdx = i;
        break;
      }
    }
  }

  if (closeParenIdx === -1) return [sel];

  const prefix = sel.slice(0, startIdx);
  const inner = sel.slice(openParenIdx + 1, closeParenIdx);
  const suffix = sel.slice(closeParenIdx + 1);
  const innerParts = splitTopLevel(inner, ',')
    .map((p) => p.trim())
    .filter(Boolean);

  if (innerParts.length === 0) return [sel];

  const expanded = [];
  for (const part of innerParts) {
    const combined = `${prefix}${part}${suffix}`;
    for (const sub of expandSingleSelector(combined)) {
      expanded.push(sub);
    }
  }
  return expanded;
}

function expandSelectorList(selector) {
  if (!selector.includes(':where(') && !selector.includes(':is(')) {
    return selector;
  }
  const topSelectors = splitTopLevel(selector, ',');
  const out = [];
  for (const raw of topSelectors) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    for (const expanded of expandSingleSelector(trimmed)) {
      out.push(expanded);
    }
  }
  return out.join(',');
}

/**
 * Downgrade Media Queries Level 4 range syntax (e.g. (width >= 40rem)) for WebView < 104.
 */
function downgradeMediaRange(params) {
  return params
    .replace(/\(\s*(width|height)\s*>=\s*([^)]+?)\s*\)/gi, (_, prop, val) => `(min-${prop.toLowerCase()}:${val.trim()})`)
    .replace(/\(\s*(width|height)\s*<=\s*([^)]+?)\s*\)/gi, (_, prop, val) => `(max-${prop.toLowerCase()}:${val.trim()})`)
    .replace(/\(\s*(width|height)\s*>\s*([^)]+?)\s*\)/gi, (_, prop, val) => `(min-${prop.toLowerCase()}:calc(${val.trim()} + 0.02px))`)
    .replace(/\(\s*(width|height)\s*<\s*([^)]+?)\s*\)/gi, (_, prop, val) => `(max-${prop.toLowerCase()}:calc(${val.trim()} - 0.02px))`);
}

const LOGICAL_PAIR_MAP = {
  'inset-inline': ['left', 'right'],
  'inset-block': ['top', 'bottom'],
  'padding-inline': ['padding-left', 'padding-right'],
  'padding-block': ['padding-top', 'padding-bottom'],
  'margin-inline': ['margin-left', 'margin-right'],
  'margin-block': ['margin-top', 'margin-bottom'],
};

const LOGICAL_SINGLE_MAP = {
  'inset-inline-start': 'left',
  'inset-inline-end': 'right',
  'inset-block-start': 'top',
  'inset-block-end': 'bottom',
  'padding-inline-start': 'padding-left',
  'padding-inline-end': 'padding-right',
  'padding-block-start': 'padding-top',
  'padding-block-end': 'padding-bottom',
  'margin-inline-start': 'margin-left',
  'margin-inline-end': 'margin-right',
  'margin-block-start': 'margin-top',
  'margin-block-end': 'margin-bottom',
};

const CLASSIC_TRANSFORM =
  'translate(var(--tw-translate-x,0),var(--tw-translate-y,0)) scale(var(--tw-scale-x,1),var(--tw-scale-y,1))';

function extractMinMaxFallback(value) {
  const m = /^(min|max)\((.+)\)$/i.exec(value.trim());
  if (!m) return null;
  const args = splitTopLevel(m[2], ',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (args.length < 2) return null;
  // Prefer the first concrete length/percentage argument (avoid env() or bare subtraction)
  for (const arg of args) {
    if (/^-?[\d.]+(?:px|rem|em|vh|vw|%)$/i.test(arg)) {
      return arg;
    }
  }
  return null;
}

/**
 * Transform Tailwind CSS v4 output so it renders faithfully on legacy Android System WebView
 * (Chrome 74+, common on E-Ink devices like Hisense / Boox / Moaan) while preserving full
 * modern browser behavior.
 */
export function transformLegacyWebViewCss(css) {
  const root = postcss.parse(css);

  // 1. Unwrap @layer blocks in cascade order and drop bare @layer order declarations
  //    (Android System WebView < 99 drops entire @layer blocks)
  let unwrapped = true;
  while (unwrapped) {
    unwrapped = false;
    root.walkAtRules('layer', (atRule) => {
      if (!atRule.nodes || atRule.nodes.length === 0) {
        atRule.remove();
      } else {
        atRule.replaceWith(atRule.nodes);
      }
      unwrapped = true;
    });
  }

  // 2. Unwrap Tailwind v4's @property fallback @supports wrapper so initial --tw-* vars
  //    work unconditionally on Chrome/WebView < 85 (which lacks @property AND lacks -webkit-hyphens)
  root.walkAtRules('supports', (atRule) => {
    const p = atRule.params || '';
    if (p.includes('-webkit-hyphens') || p.includes('-moz-orient')) {
      atRule.walkRules((rule) => {
        if (rule.selector.includes('::backdrop')) {
          rule.selector = splitTopLevel(rule.selector, ',')
            .map((s) => s.trim())
            .filter((s) => s && s !== '::backdrop')
            .join(',');
        }
      });
      if (atRule.nodes && atRule.nodes.length > 0) {
        atRule.replaceWith(atRule.nodes);
      } else {
        atRule.remove();
      }
    }
  });

  // 3. Downgrade Media Queries Level 4 range syntax (Chrome < 104)
  root.walkAtRules('media', (atRule) => {
    if (/[<>]/.test(atRule.params)) {
      atRule.params = downgradeMediaRange(atRule.params);
    }
  });

  // 4. Expand :where() / :is() selectors and downgrade modern declarations
  root.walkRules((rule) => {
    if (rule.parent?.type === 'atrule' && rule.parent.name.endsWith('keyframes')) {
      return;
    }

    // Expand :where() / :is() (Chrome < 88)
    rule.selector = expandSelectorList(rule.selector);

    let hasClassicTransform = false;

    rule.walkDecls((decl) => {
      const prop = decl.prop.toLowerCase();

      // Convert percentage --tw-scale-* values (e.g. 105% -> 1.05) for Chrome < 100 scale()
      if (
        (prop === '--tw-scale-x' || prop === '--tw-scale-y' || prop === '--tw-scale-z') &&
        /^-?[\d.]+%$/.test(decl.value.trim())
      ) {
        const num = parseFloat(decl.value.trim()) / 100;
        if (Number.isFinite(num)) {
          decl.value = String(Number(num.toFixed(6)));
        }
        return;
      }

      // Downgrade standalone translate: / scale: properties (Chrome < 104) to classic transform:
      if (prop === 'translate' || prop === 'scale') {
        if (!hasClassicTransform) {
          decl.cloneBefore({ prop: 'transform', value: CLASSIC_TRANSFORM });
          hasClassicTransform = true;
        }
        decl.remove();
        return;
      }

      // Downgrade inset shorthand (Chrome < 87)
      if (prop === 'inset') {
        const tokens = splitTopLevel(decl.value.trim(), ' ');
        let t;
        let r;
        let b;
        let l;
        if (tokens.length === 1) {
          [t] = tokens;
          r = t;
          b = t;
          l = t;
        } else if (tokens.length === 2) {
          [t, r] = tokens;
          b = t;
          l = r;
        } else if (tokens.length === 3) {
          [t, r, b] = tokens;
          l = r;
        } else if (tokens.length >= 4) {
          [t, r, b, l] = tokens;
        }
        if (t !== undefined) {
          decl.cloneBefore({ prop: 'top', value: t });
          decl.cloneBefore({ prop: 'right', value: r });
          decl.cloneBefore({ prop: 'bottom', value: b });
          decl.cloneBefore({ prop: 'left', value: l });
          decl.remove();
        }
        return;
      }

      // Downgrade 2-axis logical properties (padding-inline, margin-block, inset-inline, etc.)
      if (LOGICAL_PAIR_MAP[prop]) {
        const [firstProp, secondProp] = LOGICAL_PAIR_MAP[prop];
        const tokens = splitTopLevel(decl.value.trim(), ' ');
        const firstVal = tokens[0];
        const secondVal = tokens[1] ?? tokens[0];
        if (firstVal !== undefined) {
          decl.cloneBefore({ prop: firstProp, value: firstVal });
          decl.cloneBefore({ prop: secondProp, value: secondVal });
          decl.remove();
        }
        return;
      }

      // Downgrade single-side logical properties (padding-inline-start, margin-block-end, etc.)
      if (LOGICAL_SINGLE_MAP[prop]) {
        decl.prop = LOGICAL_SINGLE_MAP[prop];
      }

      // Prepend safe fallback before CSS min()/max() for Chrome 74-78
      if (/^(?:min|max)\(/i.test(decl.value.trim())) {
        const fallback = extractMinMaxFallback(decl.value);
        if (fallback) {
          decl.cloneBefore({ prop: decl.prop, value: fallback });
        }
      }
    });
  });

  return root.toString();
}
