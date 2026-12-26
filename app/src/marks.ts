// Marked words in the narration: where a selection sits in its paragraph's text, and painting the
// saved ones with the CSS Custom Highlight API, which leaves React's own DOM alone.
import type { Note } from './lesson';

export const canHighlight = typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';

/** The start and end of a range within an element's text, without the spaces at either end. */
export function offsetsIn(el: Element, range: Range): { start: number; end: number } {
  const before = document.createRange();
  before.selectNodeContents(el);
  before.setEnd(range.startContainer, range.startOffset);
  const text = range.toString();
  const start = before.toString().length + (text.length - text.trimStart().length);
  return { start, end: start + text.trim().length };
}

/** The range of a saved note, or undefined when the text no longer holds its words. */
export function rangeOf(el: Element, n: Pick<Note, 'start' | 'end' | 'quote'>): Range | undefined {
  if (n.start == null || n.end == null) return undefined;
  const text = el.textContent ?? '';
  let { start, end } = n as { start: number; end: number };
  if (text.slice(start, end).trim() !== n.quote.trim()) {
    start = text.indexOf(n.quote);
    if (start < 0) return undefined;
    end = start + n.quote.length;
  }
  const range = document.createRange();
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let at = 0, open = false;
  while (walk.nextNode()) {
    const node = walk.currentNode as Text;
    if (!open && start < at + node.length) { range.setStart(node, start - at); open = true; }
    if (open && end <= at + node.length) { range.setEnd(node, end - at); return range; }
    at += node.length;
  }
  return undefined;
}

/** Paints marks and side notes; call with nothing to clear them. */
export function paint(marks: Range[] = [], notes: Range[] = []) {
  if (!canHighlight) return;
  CSS.highlights.set('unfold-mark', new Highlight(...marks));
  CSS.highlights.set('unfold-note', new Highlight(...notes));
}

export const hits = (range: Range, x: number, y: number) =>
  [...range.getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
