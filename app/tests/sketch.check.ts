// Sketches (drawn pictures), side notes and retellings: the checks that run before the learner sees them.
import { problems, sketchLabels, sketchProblems } from '../sidecar/check.ts';
import { SYSTEM_PROMPT } from '../sidecar/prompt.ts';
import { chaptersOf, costsOf, itemsOf, noteItem, placeOf } from '../src/chapters.ts';
import type { LessonRecord, Step, Widget } from '../src/lesson.ts';
import { PREVIEW_RETELL, PREVIEW_SKETCH } from '../src/preview.ts';

let bad = 0;
const assert = (cond: boolean, msg: string) => { if (!cond) { bad++; console.log('FAIL:', msg); } };
const svg = (inner: string) => `<svg viewBox="0 0 400 200">${inner}</svg>`;
const of = (inner: string, steps?: number) => sketchProblems({ alt: 'a', svg: svg(inner) }, steps);
const has = (list: string[], word: string) => list.some((p) => p.includes(word));

// what Claude is shown and what the app ships must pass its own checks
const example = /<svg viewBox="0 0 640 220">[\s\S]*?<\/svg>/.exec(SYSTEM_PROMPT)?.[0] ?? '';
assert(!!example && sketchProblems({ alt: 'a', svg: example }, 3).length === 0, `the prompt's example: ${sketchProblems({ alt: 'a', svg: example }, 3)}`);
const shown = problems(PREVIEW_SKETCH.steps[0].scene!, PREVIEW_SKETCH.steps);
assert(shown.length === 0, `the preview sketch: ${shown}`);
PREVIEW_RETELL.sketches.forEach((s, i) => assert(sketchProblems(s).length === 0, `preview retell sketch ${i}: ${sketchProblems(s)}`));

assert(has(sketchProblems({ alt: 'a', svg: '<p>no</p>' }), 'complete <svg>'), 'needs an svg');
assert(has(of('<image href="x"/>'), '<image>'), 'images are refused');
assert(has(of('<g data-icon="nope"></g>'), 'nope'), 'unknown icons are caught');
assert(has(of('<g data-step="3"></g>', 3), 'never shows'), 'a step past the end is caught');
assert(has(of('<g data-step="soon"></g>', 3), 'not a step'), 'a malformed step is caught');
assert(of('<g data-step="1-2"></g>', 3).length === 0, 'a range of steps is fine');
assert(has(of('<text x="10" y="20">$x^2$</text>'), 'LaTeX'), 'LaTeX is caught');

// labels over labels, counting only those on show together
const two = (a: string, b: string) => `<text x="100" y="50" ${a}>光合作用</text><text x="120" y="52" ${b}>呼吸作用</text>`;
assert(has(of(two('', ''), 4), 'over other text'), 'overlapping labels are caught');
assert(of(two('data-step="0-1"', 'data-step="2"'), 4).length === 0, 'labels on different steps do not collide');
assert(of('<text x="0" y="50">光合作用</text><text x="70" y="50">呼吸作用</text>').length === 0, 'neighbours do not collide');
const moved = sketchLabels(svg('<g transform="translate(30, 10)"><text x="100" y="50" text-anchor="middle">兩行<tspan x="100" dy="1.4em">第二行</tspan></text></g>'));
assert(moved.length === 2 && moved[0].x === 115 && Math.abs(moved[1].y - moved[0].y - 21) < 0.01, `lines and groups are placed: ${JSON.stringify(moved)}`);
assert(sketchLabels(svg('<g transform="rotate(30)"><text x="1" y="1">轉</text></g><text x="1" y="1">正</text>')).length === 1, 'rotated text is left out, what follows is not');

// lines through labels
const word = '<text x="100" y="50">類囊體</text>';
assert(has(of(`<path class="line" d="M120 10V90"/>${word}`), 'runs through'), 'a line through a label is caught');
assert(has(of(`<g transform="translate(20 0)"><line class="line" x1="90" y1="45" x2="140" y2="45"/></g>${word}`), 'runs through'), 'so is one in a moved group');
assert(of(`<path class="line" d="M120 60v40 M0 20 h300"/><path class="soft" d="M120 10V90"/>${word}`).length === 0, 'lines beside it and filled areas are fine');
assert(of(`<path data-step="0-1" class="line" d="M120 10V90"/><g data-step="2">${word}</g>`, 3).length === 0, 'so is one gone by then');

assert(has(of(`<path class="line" d="M20 20C60 70 180 70 220 20"/>${word.replace('y="50"', 'y="62"')}`), 'runs through'), 'a curve through a label is caught');

// a sketch's ids are what steps can focus
const w: Widget = { kind: 'sketch', sketch: { alt: 'a', svg: svg('<circle id="sun" cx="9" cy="9" r="4"/>') } };
const steps = (id: string): Step[] => [{ text: 'a', focus: [id] }];
assert(problems(w, steps('sun')).length === 0 && has(problems(w, steps('moon')), 'moon'), 'focus must name an id in the sketch');

// notes keep their place as the lesson grows, and everything asked counts toward its cost
const cost = (usd: number) => ({ usd, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
const rec: LessonRecord = {
  id: 'x', question: 'q', status: 'ready', createdAt: 0, step: 0, lesson: PREVIEW_SKETCH, cost: cost(1),
  more: [{ question: 'c', mode: 'chapter', lesson: PREVIEW_SKETCH, cost: cost(2) }, { question: 't', mode: 'text', at: 0, text: 'reply' }],
  notes: [{ id: 'n', part: 1, k: 2, quote: 'x', at: 0, talk: [{ q: 'q', a: 'a', cost: cost(4), at: 0 }] }],
  retells: [{ id: 'r', part: 0, said: 's', text: 't', sketches: [], cost: cost(8), at: 0 }],
};
const chs = chaptersOf(rec);
const it = noteItem(chs, rec.notes![0])!;
// the reply sits in chapter 1, so chapter 2's third step is one further along
assert(it.chapter === 1 && it.local === 2 && it.i === PREVIEW_SKETCH.steps.length + 1 + 2, 'a note finds its step');
assert(itemsOf(chs).every((x) => noteItem(chs, placeOf(chs, x))?.i === x.i), 'every item can be filed and found again');
assert(noteItem(chs, { part: 9, k: 0 }) === undefined, 'a note on a removed part has no place');
assert(costsOf(rec).reduce((a, c) => a + c.usd, 0) === 15, 'notes and retellings are part of the cost');

console.log(bad ? `${bad} sketch checks failed` : 'sketch checks passed');
if (bad) process.exit(1);
