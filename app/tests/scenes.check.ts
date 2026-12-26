// Scenes, boards and live playback: how chapters read stored lessons, old and new, and how many
// streamed steps may play.
import { chaptersOf, readingOf, sceneAt, sceneOf, suggestionsFor } from '../src/chapters.ts';
import { playableSteps, realBreaks, sceneProblems } from '../sidecar/check.ts';
import { parsePartial } from '../sidecar/partial.ts';
import type { LessonMeta, LessonRecord, Step, Widget } from '../src/lesson.ts';

let bad = 0;
const eq = (what: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
};

eq('escaped breaks in prose', realBreaks({ steps: [{ text: '甲\\n\\nB $a \\neq b$\\n乙 `"\\n"`' }], svg: '\\n\\n' }), { steps: [{ text: '甲\n\nB $a \\neq b$\n乙 `"\\n"`' }], svg: '\\n\\n' });

const grow = (slider: boolean, set?: Step['set']) => sceneProblems([
  { text: 'a', scene: { kind: 'plot', plot: { x: [0, 4], y: [0, 16], params: [{ name: 'r', min: 0, max: 4, value: 0, slider }], items: [{ type: 'function', expr: 'x^2', a: 0, b: 'r' }] } } },
  { text: 'b', ...(set ? { set } : {}) },
]).length;
eq('a plot parameter nothing moves', [grow(false), grow(true), grow(false, [{ name: 'r', value: 4 }])], [1, 0, 0]);

const html = (n: string): Widget => ({ kind: 'html', html: `<script>U.onStep(() => {}) /* ${n} */</script>` });
const points: Widget = { kind: 'points', points: { items: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }] } };
const base = { id: 'x', question: 'q', createdAt: 0, step: 0 } as const;

// a chapter with two scenes, boards carried within a scene and cleared by a new one
const steps: Step[] = [
  { text: 's0', scene: html('one'), task: 't1', board: { lines: ['1 + 1 = 2'] } },
  { text: 's1' },
  { text: 's2', board: {} },
  { text: 's3', scene: points, task: 't2', reveal: ['a'] },
  { text: 's4', reveal: ['b'] },
];
const rec: LessonRecord = { ...base, status: 'ready', lesson: { title: 'T', subject: 'math', crumbs: [], steps, suggestions: [] } };
let ch = chaptersOf(rec)[0];
eq('versions', ch.versions.map((w) => w.kind), ['html', 'points']);
eq('from', ch.from, [0, 3]);
eq('tasks', ch.tasks, ['t1', 't1', 't1', 't2', 't2']);
eq('boards', ch.boards.map((b) => b?.lines?.[0] ?? null), ['1 + 1 = 2', '1 + 1 = 2', null, null, null]);
eq('item versions', ch.items.map((it) => it.version), [0, 0, 0, 1, 1]);
eq('scene 1 steps', sceneOf(ch, 1).steps.map((s) => s.text), ['s3', 's4']);
eq('scene 0 steps', sceneOf(ch, 0).steps.map((s) => s.text), ['s0', 's1', 's2']);
eq('scene of step 4', sceneAt(ch, 4), { scene: 1, index: 1, from: 3 });

// an extend that edits the last scene keeps its numbering; one that opens a scene starts at 0
const more = [
  { question: 'f1', mode: 'extend' as const, at: 0, steps: [{ text: 's5', reveal: ['a'] }], edited: points },
  { question: 'f2', mode: 'extend' as const, at: 0, steps: [{ text: 's6', scene: html('two'), task: 't3' }] },
];
ch = chaptersOf({ ...rec, more })[0];
eq('extend from', ch.from, [0, 3, 3, 6]);
eq('edited scene steps', sceneOf(ch, 2).steps.map((s) => s.text), ['s3', 's4', 's5']);
eq('extend tasks', ch.tasks.slice(5), ['t2', 't3']);
eq('extend asked', ch.items.filter((it) => it.asked).map((it) => it.text), ['s5', 's6']);

// lessons saved before scenes: one widget, one task, and a legacy redraw plays from step 0
const old: LessonRecord = {
  ...base, status: 'ready',
  lesson: { title: 'T', subject: 'math', crumbs: [], widget: html('old'), task: 'old task', steps: [{ text: 'a' }, { text: 'b' }], suggestions: [] },
  more: [{ question: 'f', mode: 'extend', at: 0, steps: [{ text: 'c' }], widget: html('redraw'), task: 'redrawn' }],
};
ch = chaptersOf(old)[0];
eq('legacy from', ch.from, [0, 0]);
eq('legacy tasks', ch.tasks, ['old task', 'old task', 'redrawn']);
eq('legacy redraw steps', sceneOf(ch, 1).steps.map((s) => s.text), ['a', 'b', 'c']);

// live: a new lesson plays its ready steps; a pending chapter joins at the end
const live: LessonRecord = { ...base, status: 'generating', draft: { mode: 'chapter', title: 'L', steps: [...steps.slice(0, 2), { text: 's2' }], ready: 2 } };
eq('live new lesson', chaptersOf(live, true).map((c) => [c.live, c.items.length]), [[true, 2]]);
eq('not live without the flag', chaptersOf(live).length, 0);
const pend: LessonRecord = { ...rec, pending: { question: 'p', status: 'generating', draft: { mode: 'chapter', title: 'P', steps: steps.slice(0, 1), ready: 1 } } };
eq('live pending chapter', chaptersOf(pend, true).map((c) => [!!c.live, c.items.length]), [[false, 5], [true, 1]]);
eq('live chapter part', chaptersOf(pend, true)[1].items[0].part, 1);

// a course: every chapter shows its planned goal and its own suggestions, and is read once all are written
const part = (title: string, suggestions: string[]) => ({ title, subject: 'math' as const, crumbs: [], steps: steps.slice(0, 2), suggestions });
const course: LessonRecord = {
  ...base, status: 'ready', course: { title: 'C', outline: [{ title: '1', goal: 'g1' }, { title: '2', goal: 'g2' }] }, lesson: part('1', ['s1']),
  more: [{ question: 'g2', mode: 'chapter', course: true, lesson: part('2', ['s2']), suggestions: ['s2'] }, { question: 'why', mode: 'text', at: 0, text: 'because', suggestions: ['s3'] }],
};
eq('course goals', chaptersOf(course).map((c) => [c.question, c.planned]), [['g1', true], ['g2', true]]);
eq('chapter suggestions', chaptersOf(course).map((c) => suggestionsFor(course, c)), [['s3'], ['s2']]);
const meta = (step: number, written: number): LessonMeta => ({ id: 'x', question: 'q', status: 'ready', createdAt: 0, step, total: 4, course: { written, planned: 2 } });
eq('course reading', [readingOf(meta(3, 1)), readingOf(meta(3, 2)), readingOf({ ...meta(1, 2), course: undefined })], [{ done: false, pct: 50 }, { done: true, pct: 100 }, { done: false, pct: 50 }]);

// playable steps: a step is whole once the next began; a kit scene waits until its steps are done
eq('playable html', playableSteps(steps.slice(0, 3), false), 2);
eq('playable closed html', playableSteps(steps.slice(0, 3), true), 3);
eq('kit scene waits', playableSteps(steps.slice(0, 5), false), 3);
eq('kit scene done', playableSteps(steps, true), 5);
eq('no first scene', playableSteps([{ text: 'a' }, { text: 'b' }], true), 0);
eq('broken scene stops', playableSteps([{ text: 'a', scene: { kind: 'html', html: '<script>if (</script>' } }, { text: 'b' }], true), 0);

// streamed JSON: steps grow, and a step's scene is whole only once the next step has begun
const full = JSON.stringify({ mode: 'chapter', title: 'T', steps, suggestions: ['x', 'y'] });
let last = 0;
for (let n = 1; n <= full.length; n++) {
  const v = parsePartial(full.slice(0, n)) as { steps?: Step[]; suggestions?: unknown } | undefined;
  if (!v?.steps) continue;
  const r = playableSteps(v.steps, 'suggestions' in v);
  if (r < last) { bad++; console.log('playable went backwards at', n); break; }
  for (let k = 0; k < r; k++) if (JSON.stringify(v.steps[k]) !== JSON.stringify(steps[k])) { bad++; console.log('played an unfinished step at', n, k); break; }
  last = r;
}
eq('streamed to the end', last, steps.length);

// reuseScene: clean passage -> quiz -> return to passage with focus (validates ids and streams cleanly)
const passW: Widget = {
  kind: 'passage',
  passage: { text: 'Hello [[a|world]] and [[b|friends]].', notes: [{ id: 'a', text: '世界' }, { id: 'b', text: '朋友' }] },
};
const quizW: Widget = {
  kind: 'quiz',
  quiz: { questions: [{ id: 'q1', prompt: 'Q?', options: ['A', 'B'], answer: [0], explanation: 'A' }] },
};
const practiceSteps: Step[] = [
  { text: 'read first', scene: passW, task: 'read' },
  { text: 'answer quiz', scene: quizW, task: 'quiz' },
  { text: 'unpack a', reuseScene: 0, task: 'review', focus: ['a'] },
  { text: 'unpack b', focus: ['b'] },
];
eq('reuseScene valid', sceneProblems(practiceSteps), []);
eq('reuseScene bad id', sceneProblems([...practiceSteps, { text: 'bad', focus: ['ghost'] }]).length > 0, true);
eq('reuseScene out of bounds', sceneProblems([{ text: 'a', scene: passW }, { text: 'b', reuseScene: 3 }]).length > 0, true);
eq('reuseScene both fields', sceneProblems([{ text: 'a', scene: passW }, { text: 'b', scene: quizW, reuseScene: 0 }]).length > 0, true);
eq('reuseScene playable', playableSteps(practiceSteps, true), 4);
const practiceRec: LessonRecord = { ...base, status: 'ready', lesson: { title: 'P', subject: 'language', crumbs: [], steps: practiceSteps, suggestions: [] } };
const pch = chaptersOf(practiceRec)[0];
eq('reuseScene versions', pch.versions.map((w) => w.kind), ['passage', 'quiz', 'passage']);
eq('reuseScene from', pch.from, [0, 1, 2]);
eq('reuseScene scene 2 steps', sceneOf(pch, 2).steps.map((s) => s.text), ['unpack a', 'unpack b']);

console.log(bad ? `${bad} failed` : 'scene checks ok');
if (bad) process.exit(1);
