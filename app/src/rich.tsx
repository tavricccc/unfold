import katex from 'katex';
import type { ReactNode } from 'react';

export type RichToken =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'math'; tex: string; raw: string; display: boolean }
  | { type: 'bold'; children: RichToken[] }
  | { type: 'italic'; children: RichToken[] };

const isEscaped = (s: string, i: number) => {
  let k = i - 1, slashes = 0;
  while (k >= 0 && s[k] === '\\') { slashes++; k--; }
  return slashes % 2 === 1;
};

/**
 * Tokenises lesson text into plain text, `inline code`, **bold** (which may contain inline math),
 * and KaTeX math ($...$ inline and $$...$$ display). Currency like "$5 和 $10" stays plain text.
 */
export function parseRich(text: string): RichToken[] {
  const out: RichToken[] = [];
  let buf = '';
  const flush = () => { if (buf) { out.push({ type: 'text', text: buf }); buf = ''; } };

  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];

    // Inline code: `...`
    if (ch === '`' && !isEscaped(text, i)) {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        out.push({ type: 'code', text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Display math: $$...$$
    if (ch === '$' && text[i + 1] === '$' && !isEscaped(text, i)) {
      let end = i + 2;
      while (end < n - 1) {
        if (text[end] === '$' && text[end + 1] === '$' && !isEscaped(text, end)) break;
        end++;
      }
      if (end < n - 1 && text[end] === '$' && text[end + 1] === '$') {
        const tex = text.slice(i + 2, end).trim();
        if (tex) {
          flush();
          out.push({ type: 'math', tex, raw: text.slice(i, end + 2), display: true });
          i = end + 2;
          continue;
        }
      }
    }

    // Inline math: $...$ (Pandoc/KaTeX currency-safe rules)
    if (ch === '$' && text[i + 1] !== '$' && !isEscaped(text, i)) {
      const next = text[i + 1];
      if (next && !/\s/.test(next)) {
        let end = i + 1;
        let found = -1;
        while (end < n) {
          const c = text[end];
          if (c === '\n') break;
          if (c === '$' && !isEscaped(text, end)) {
            const prev = text[end - 1];
            const after = text[end + 1];
            if (prev && !/\s/.test(prev) && (!after || !/[0-9]/.test(after))) {
              found = end;
              break;
            }
          }
          end++;
        }
        if (found > i + 1) {
          const tex = text.slice(i + 1, found);
          flush();
          out.push({ type: 'math', tex, raw: text.slice(i, found + 1), display: false });
          i = found + 1;
          continue;
        }
      }
    }

    // Bold: **...**
    if (ch === '*' && text[i + 1] === '*' && !isEscaped(text, i)) {
      const end = text.indexOf('**', i + 2);
      if (end > i + 2) {
        const inner = text.slice(i + 2, end);
        if (!/^\s|\s$/.test(inner)) {
          flush();
          out.push({ type: 'bold', children: parseRich(inner) });
          i = end + 2;
          continue;
        }
      }
    }

    // Italic: *...* (single-line, non-whitespace boundaries so "2 * 3 * 4" stays plain text)
    if (ch === '*' && text[i + 1] !== '*' && !isEscaped(text, i)) {
      const next = text[i + 1];
      if (next && !/\s/.test(next)) {
        let end = i + 1;
        while (end < n && text[end] !== '\n') {
          if (text[end] === '*' && text[end - 1] !== '*' && text[end + 1] !== '*' && !isEscaped(text, end)) break;
          end++;
        }
        if (end < n && text[end] === '*' && end > i + 1) {
          const inner = text.slice(i + 1, end);
          if (!/^\s|\s$/.test(inner)) {
            flush();
            out.push({ type: 'italic', children: parseRich(inner) });
            i = end + 1;
            continue;
          }
        }
      }
    }

    buf += ch;
    i++;
  }
  flush();
  return out;
}

/** List lines get a real bullet, as long as the dash it stands for so notes keep their place. */
const bullets = (text: string) => text.replace(/(^|\n)- /g, '$1• ');
/** A blank line between paragraphs is drawn as a small gap; the text keeps its own characters, which notes count. */
const paragraphs = (text: string, key: string): ReactNode =>
  /\n\s*\n/.test(text) ? bullets(text).split(/(\n\s*\n)/).map((s, i) => (i % 2 ? <span key={`${key}-${i}`} className="gap">{s}</span> : s)) : bullets(text);

function renderTokens(tokens: RichToken[], prefix: string): ReactNode[] {
  return tokens.map((tok, idx) => {
    const key = `${prefix}${idx}`;
    if (tok.type === 'text') return paragraphs(tok.text, key);
    if (tok.type === 'code') return <code key={key} className="ic">{tok.text}</code>;
    if (tok.type === 'bold') return <b key={key}>{renderTokens(tok.children, `${key}-`)}</b>;
    if (tok.type === 'italic') return <em key={key}>{renderTokens(tok.children, `${key}-`)}</em>;
    const html = katex.renderToString(tok.tex, {
      displayMode: tok.display,
      throwOnError: false,
      strict: false,
    });
    return tok.display ? (
      <span key={key} className="math-block" dangerouslySetInnerHTML={{ __html: html }} />
    ) : (
      <span key={key} className="math-inline" dangerouslySetInnerHTML={{ __html: html }} />
    );
  });
}

/** Renders **bold**, `inline code`, and KaTeX $...$ / $$...$$ formulas from lesson text. */
export function rich(text: string): ReactNode[] {
  return renderTokens(parseRich(text), '');
}

/** Plain text preview of rich lesson text (for tooltips and snippets). */
export function stripRich(text: string): string {
  const walk = (tokens: RichToken[]): string =>
    tokens.map((t) => (t.type === 'bold' || t.type === 'italic' ? walk(t.children) : t.type === 'math' ? t.tex : t.text)).join('');
  return walk(parseRich(text));
}

const SKIP_MATH_KEYS = new Set(['lines', 'id', 'from', 'to', 'icon', 'kind', 'shape', 'type', 'language']);

/**
 * Extracts all KaTeX formulas from a declarative kit spec and pre-renders them to MathML so the
 * sandboxed iframe renders crisp typeset equations offline without external font requests.
 */
export function extractMathMap(spec: unknown): Record<string, string> {
  const map: Record<string, string> = {};
  const collect = (tokens: RichToken[]) => {
    for (const t of tokens) {
      if (t.type === 'bold' || t.type === 'italic') collect(t.children);
      else if (t.type === 'math' && !(t.raw in map)) {
        const html = katex.renderToString(t.tex, {
          output: 'mathml',
          displayMode: t.display,
          throwOnError: false,
          strict: false,
        });
        map[t.raw] = `<span class="${t.display ? 'u-math-block' : 'u-math'}">${html}</span>`;
      }
    }
  };
  const visit = (v: unknown) => {
    if (typeof v === 'string') {
      if (v.includes('$')) collect(parseRich(v));
      return;
    }
    if (Array.isArray(v)) {
      v.forEach(visit);
      return;
    }
    if (v && typeof v === 'object') {
      for (const [k, val] of Object.entries(v)) {
        if (!SKIP_MATH_KEYS.has(k)) visit(val);
      }
    }
  };
  visit(spec);
  return map;
}
