// Loads the host app's bundled @font-face slices (SweiInter, DM Mono)
// from the parent's same-origin stylesheets so sandboxed HtmlWidget iframes render with the
// exact same typography as the narration column, offline and without CORS issues.

const TARGET_FAMILIES = new Set(['SweiInter', 'DM Mono']);
const ALWAYS_FAMILIES = new Set(['DM Mono']);

/** Kit UI chrome & common CJK punctuation that runtime.js or dynamic scripts may render. */
const CHROME_CHARS =
  '總計變數狀態輸出這一步沒有更新檢查答案看提示再試一次請解說題下一已答對共正確不對正解答對了再看一眼可複選針對錯講點擊畫線詞句重看註解原文對照收合展開查看文章' +
  '，。、；：「」『』（）—…！？·《》〈〉／－＋＝×÷°≈≠≤≥±∞√％℃℉';

interface FontRule {
  key: string;
  family: string;
  weight: string;
  style: string;
  range: string;
  ranges: [number, number][] | null;
  url: string;
}

export interface FontPayload {
  key: string;
  family: string;
  weight: string;
  style: string;
  range?: string;
  data: ArrayBuffer;
}

let indexedRules: FontRule[] | null = null;
const bufferCache = new Map<string, Promise<ArrayBuffer | null>>();

function unquote(s: string): string {
  return s.trim().replace(/^["']|["']$/g, '');
}

function parseUnicodeRange(raw: string): [number, number][] | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const out: [number, number][] = [];
  for (const part of trimmed.split(',')) {
    const tok = part.trim().replace(/^u\+/i, '');
    if (!tok) continue;
    if (tok.includes('?')) {
      const lo = parseInt(tok.replace(/\?/g, '0'), 16);
      const hi = parseInt(tok.replace(/\?/g, 'f'), 16);
      if (!Number.isNaN(lo) && !Number.isNaN(hi)) out.push([lo, hi]);
    } else if (tok.includes('-')) {
      const [a, b] = tok.split('-');
      const lo = parseInt(a, 16);
      const hi = parseInt(b, 16);
      if (!Number.isNaN(lo) && !Number.isNaN(hi)) out.push([lo, hi]);
    } else {
      const cp = parseInt(tok, 16);
      if (!Number.isNaN(cp)) out.push([cp, cp]);
    }
  }
  return out.length ? out : null;
}

function extractUrl(src: string, base: string): string | null {
  const m = /url\(\s*(['"]?)([^'")]+)\1\s*\)/i.exec(src);
  if (!m) return null;
  try {
    return new URL(m[2], base).href;
  } catch {
    return null;
  }
}

function getRules(): FontRule[] {
  if (indexedRules) return indexedRules;
  if (typeof document === 'undefined') return [];
  const rules: FontRule[] = [];
  const baseFallback = typeof window !== 'undefined' ? window.location.href : '';
  for (const sheet of Array.from(document.styleSheets)) {
    let cssRules: CSSRuleList;
    try {
      cssRules = sheet.cssRules;
    } catch {
      continue;
    }
    const base = sheet.href || baseFallback;
    for (const rule of Array.from(cssRules)) {
      if (rule.type !== CSSRule.FONT_FACE_RULE) continue;
      const style = (rule as CSSFontFaceRule).style;
      const family = unquote(style.getPropertyValue('font-family'));
      if (!TARGET_FAMILIES.has(family)) continue;
      const url = extractUrl(style.getPropertyValue('src'), base);
      if (!url) continue;
      const weight = style.getPropertyValue('font-weight').trim() || '400';
      const fontStyle = style.getPropertyValue('font-style').trim() || 'normal';
      const range = style.getPropertyValue('unicode-range').trim();
      rules.push({
        key: `${family}|${weight}|${fontStyle}|${url}`,
        family,
        weight,
        style: fontStyle,
        range,
        ranges: parseUnicodeRange(range),
        url,
      });
    }
  }
  // Only cache once stylesheets have actually exposed our bundled fonts.
  if (rules.length > 0) indexedRules = rules;
  return rules;
}

function collectCodepoints(text: string): number[] {
  // digits and Latin letters may be written by a script at any time
  const set = new Set<number>(Array.from({ length: 0x5f }, (_, k) => 0x20 + k));
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (cp != null && cp > 0x7f) set.add(cp);
  }
  for (const ch of CHROME_CHARS) {
    const cp = ch.codePointAt(0);
    if (cp != null && cp > 0x7f) set.add(cp);
  }
  return Array.from(set);
}

function matchesAny(ranges: [number, number][] | null, codepoints: number[]): boolean {
  if (!ranges) return true;
  for (let i = 0; i < codepoints.length; i++) {
    const cp = codepoints[i];
    for (let j = 0; j < ranges.length; j++) {
      if (cp >= ranges[j][0] && cp <= ranges[j][1]) return true;
    }
  }
  return false;
}

function fetchBuffer(url: string): Promise<ArrayBuffer | null> {
  let pending = bufferCache.get(url);
  if (!pending) {
    pending = fetch(url)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .catch(() => null);
    bufferCache.set(url, pending);
  }
  return pending;
}

/**
 * Returns the binary font faces needed for a widget's markup (all of DM Mono plus the
 * SweiInter unicode-range slices whose characters appear in `html`; ASCII always counts).
 */
export async function loadWidgetFonts(html: string): Promise<FontPayload[]> {
  const rules = getRules();
  if (!rules.length) return [];
  const cps = collectCodepoints(html);
  const needed = rules.filter((r) => ALWAYS_FAMILIES.has(r.family) || matchesAny(r.ranges, cps));
  const settled = await Promise.all(
    needed.map(async (r): Promise<FontPayload | null> => {
      const data = await fetchBuffer(r.url);
      if (!data) return null;
      return {
        key: r.key,
        family: r.family,
        weight: r.weight,
        style: r.style,
        ...(r.range ? { range: r.range } : {}),
        data,
      };
    }),
  );
  return settled.filter((f): f is FontPayload => f !== null);
}
