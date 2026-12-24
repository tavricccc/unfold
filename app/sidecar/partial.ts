// Parses the longest complete prefix of a JSON document that is still being streamed.
// Only finished values are kept: a half-written string or number is dropped, never guessed.

export function parsePartial(src: string): unknown {
  const stack: ('{' | '[')[] = [];
  let inStr = false, esc = false, afterColon = false;
  let safe = { idx: -1, stack: [] as ('{' | '[')[] };
  const mark = (idx: number) => { safe = { idx, stack: stack.slice() }; };

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') {
        inStr = false;
        const top = stack[stack.length - 1];
        if (top === '[' || (top === '{' && afterColon)) { afterColon = false; mark(i + 1); }
      }
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') { stack.push(c); afterColon = false; if (c === '[') mark(i + 1); }
    else if (c === '}' || c === ']') { stack.pop(); afterColon = false; mark(i + 1); }
    else if (c === ':') afterColon = true;
    else if (c === ',') { afterColon = false; mark(i); }
  }
  if (safe.idx < 0) return undefined;
  const closers = safe.stack.slice().reverse().map((b) => (b === '{' ? '}' : ']')).join('');
  try {
    return JSON.parse(src.slice(0, safe.idx) + closers);
  } catch {
    return undefined;
  }
}

const SVG_DRAW_TAGS = new Set(['rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'use']);

/** Decodes a JSON string body that may be cut off mid-escape (including a half-written \uXXXX). */
function decodePartialString(raw: string): string | undefined {
  let s = raw;
  // drop a lone trailing backslash
  const bs = /\\+$/.exec(s);
  if (bs && bs[0].length % 2 === 1) s = s.slice(0, -1);
  // drop an incomplete trailing \u, \uX, \uXX, or \uXXX (only when the backslash is unescaped)
  const u = /(\\+)u[0-9a-fA-F]{0,3}$/.exec(s);
  if (u && u[1].length % 2 === 1) s = s.slice(0, u.index);
  try {
    return JSON.parse(`"${s}"`);
  } catch {
    return undefined;
  }
}

/**
 * Extracts the still-unfinished (or just finished) `"svg"` string value of the last sketch in the
 * raw streamed JSON so far, decoding JSON escapes safely across arbitrary cut points.
 */
export function streamingSvg(json: string): string | undefined {
  let last: string | undefined;
  let i = 0;
  while (i < json.length) {
    if (json[i] !== '"') { i++; continue; }
    // scan string token
    const keyStart = i + 1;
    i++;
    let esc = false;
    while (i < json.length) {
      const c = json[i];
      if (esc) { esc = false; i++; continue; }
      if (c === '\\') { esc = true; i++; continue; }
      if (c === '"') break;
      i++;
    }
    if (i >= json.length) break;
    const keyRaw = json.slice(keyStart, i);
    i++; // past closing quote
    if (keyRaw !== 'svg') continue;
    let j = i;
    while (j < json.length && /\s/.test(json[j])) j++;
    if (json[j] !== ':') continue;
    j++;
    while (j < json.length && /\s/.test(json[j])) j++;
    if (json[j] !== '"') continue;
    const valStart = j + 1;
    j++;
    esc = false;
    while (j < json.length) {
      const c = json[j];
      if (esc) { esc = false; j++; continue; }
      if (c === '\\') { esc = true; j++; continue; }
      if (c === '"') break;
      j++;
    }
    const decoded = decodePartialString(json.slice(valStart, j));
    if (decoded !== undefined) last = decoded;
    i = j < json.length ? j + 1 : j;
  }
  return last;
}

/** Scans from `<` to its matching `>`, ignoring `>` inside quoted attribute values. Returns -1 if incomplete. */
function findTagEnd(s: string, lt: number): number {
  let quote: '"' | "'" | null = null;
  for (let i = lt + 1; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '>') {
      return i;
    }
  }
  return -1;
}

/** Counts complete visible drawing elements inside a well-formed SVG string. */
export function countSvgElements(svg: string): number {
  let count = 0;
  let i = 0;
  while (i < svg.length) {
    const lt = svg.indexOf('<', i);
    if (lt < 0) break;
    if (svg.startsWith('<!--', lt)) {
      const end = svg.indexOf('-->', lt + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    const gt = findTagEnd(svg, lt);
    if (gt < 0) break;
    const inner = svg.slice(lt + 1, gt);
    i = gt + 1;
    if (inner.startsWith('/') || inner.startsWith('?') || inner.startsWith('!')) continue;
    const m = /^([a-zA-Z][\w:.-]*)(?=[\s/>]|$)/.exec(inner);
    if (!m) continue;
    const name = m[1];
    if (SVG_DRAW_TAGS.has(name)) count++;
    else if (name === 'g' && /\bdata-icon\s*=/.test(inner)) count++;
  }
  return count;
}

/**
 * Turns an incomplete streamed SVG into a well-formed one: cuts after the last complete tag, drops
 * any trailing unclosed `<text>`/`<tspan>`, and closes remaining open elements in order. Returns
 * undefined until there is an `<svg ...>` with a `viewBox` and at least one complete drawing element.
 */
export function partialSvg(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const start = raw.search(/<svg(?=[\s>])/);
  if (start < 0) return undefined;
  const stack: { name: string; start: number }[] = [];
  let svgSeen = false;
  let cut = -1;
  let i = start;

  while (i < raw.length) {
    const lt = raw.indexOf('<', i);
    if (lt < 0) break;
    if (raw.startsWith('<!--', lt)) {
      const end = raw.indexOf('-->', lt + 4);
      if (end < 0) break;
      i = end + 3;
      if (svgSeen) cut = i;
      continue;
    }
    const gt = findTagEnd(raw, lt);
    if (gt < 0) break;
    const inner = raw.slice(lt + 1, gt);
    const next = gt + 1;

    if (inner.startsWith('?') || inner.startsWith('!')) {
      i = next;
      if (svgSeen) cut = next;
      continue;
    }
    if (inner.startsWith('/')) {
      const cm = /^\/\s*([a-zA-Z][\w:.-]*)\s*$/.exec(inner);
      if (!cm) break;
      const closeName = cm[1];
      let idx = -1;
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].name === closeName) { idx = k; break; }
      }
      if (idx >= 0) stack.length = idx;
      i = next;
      if (svgSeen) cut = next;
      if (svgSeen && stack.length === 0) break;
      continue;
    }

    const om = /^([a-zA-Z][\w:.-]*)(?=[\s/>]|$)/.exec(inner);
    if (!om) break;
    const name = om[1];
    const selfClosing = inner.trimEnd().endsWith('/');

    if (!svgSeen) {
      if (name !== 'svg') return undefined;
      if (!/\bviewBox\s*=\s*(?:"[^"]+"|'[^']+')/.test(inner)) return undefined;
      if (selfClosing) return undefined;
      svgSeen = true;
      stack.push({ name, start: lt });
      i = next;
      cut = next;
      continue;
    }

    if (!selfClosing) stack.push({ name, start: lt });
    i = next;
    cut = next;
  }

  if (!svgSeen || cut < 0) return undefined;

  // Drop trailing unclosed <text>/<tspan> so half-written labels never appear.
  while (stack.length > 0 && (stack[stack.length - 1].name === 'text' || stack[stack.length - 1].name === 'tspan')) {
    const dropped = stack.pop()!;
    cut = dropped.start;
  }

  const closers = stack.slice().reverse().map((e) => `</${e.name}>`).join('');
  const out = raw.slice(start, cut) + closers;
  return countSvgElements(out) >= 1 ? out : undefined;
}

/**
 * Extracts the last streamed sketch SVG as a well-formed preview alongside its completed element
 * count, so callers can throttle updates to moments when new elements finish.
 */
export function streamingSketch(json: string): { svg: string; count: number } | undefined {
  const raw = streamingSvg(json);
  if (!raw) return undefined;
  const svg = partialSvg(raw);
  if (!svg) return undefined;
  return { svg, count: countSvgElements(svg) };
}
