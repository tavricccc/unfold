// The sample lessons that ship with the app: a bundle the backend will take, lessons that play.
import { lessonProblems, sketchProblems } from '../sidecar/check.ts';
import { chaptersOf, courseWritten, itemsOf, noteItem } from '../src/chapters.ts';
import { QUESTION_TYPES } from '../src/lesson.ts';
import { stripRich } from '../src/rich.tsx';
import { FIRST_SAMPLE, SAMPLE_FOLDER, sampleBundle } from '../src/samples.ts';

let bad = 0;
const assert = (cond: boolean, msg: string) => {
  if (!cond) {
    bad++;
    console.log('FAIL:', msg);
  }
};

const b = sampleBundle(1_800_000_000_000);
assert(b.format === 'unfold-lessons', 'bundle format is the export format');
assert(b.folders.length === 1 && b.folders[0].id === SAMPLE_FOLDER.id, 'one folder for the samples');
const ids = b.lessons.map((l) => l.id);
assert(new Set(ids).size === ids.length, 'sample ids are unique');
// The backend's valid_id: ASCII letters, digits and dashes, at most 64.
assert(ids.every((id) => /^[A-Za-z0-9-]{1,64}$/.test(id)), 'sample ids pass the backend check');
assert(ids.includes(FIRST_SAMPLE), 'the first sample is in the bundle');
for (const r of b.lessons) {
  assert(r.status === 'ready' && r.step === 0 && r.folderId === SAMPLE_FOLDER.id, `${r.id}: ready, at the start, in the folder`);
  const items = itemsOf(chaptersOf(r));
  assert(items.length > 0, `${r.id}: has steps to play`);
  const p = r.lesson ? lessonProblems(r.lesson) : ['no lesson'];
  assert(p.length === 0, `${r.id}: plays without problems (${p.join('; ')})`);
}
// Together they show what the app can do, so none of it goes missing when a sample is replaced.
const chapters = b.lessons.flatMap(chaptersOf);
const visuals = new Set(chapters.flatMap((c) => c.versions.map((w) => w.kind)));
for (const kind of ['sketch', 'plot', 'html', 'chart', 'diagram', 'timeline', 'compare', 'passage', 'code', 'quiz'] as const) assert(visuals.has(kind), `a sample shows "${kind}"`);
const types = new Set(chapters.flatMap((c) => c.versions.flatMap((w) => w.quiz?.questions.map((q) => q.type ?? 'choice') ?? [])));
for (const type of QUESTION_TYPES) assert(types.has(type), `a sample asks a "${type}" question`);
for (const mode of ['chapter', 'extend', 'text'] as const) assert(b.lessons.some((r) => r.more?.some((p) => p.mode === mode)), `a sample has a follow-up answered as "${mode}"`);
assert(b.lessons.some((r) => (r.course?.outline.length ?? 0) > 3 && courseWritten(r) === r.course!.outline.length), 'one sample is a whole course, written to the end');
for (const r of b.lessons) {
  const chs = chaptersOf(r);
  for (const n of r.notes ?? []) {
    const it = noteItem(chs, n);
    assert(!!it, `${r.id}: note "${n.quote}" has its step`);
    if (it && n.start != null && !it.text.includes('$')) assert(stripRich(it.text).slice(n.start, n.end) === n.quote, `${r.id}: note "${n.quote}" sits on its words`);
  }
  for (const t of r.retells ?? []) {
    assert(chs.some((c) => c.part === t.part) && t.sketches.length > 0, `${r.id}: retelling ${t.id} belongs to a chapter and has its drawing`);
    for (const s of t.sketches) assert(sketchProblems(s).length === 0, `${r.id}: retelling ${t.id} draws cleanly (${sketchProblems(s).join('; ')})`);
  }
}
const talks = b.lessons.flatMap((r) => r.notes ?? []);
assert(talks.some((n) => n.talk?.length) && talks.some((n) => !n.talk), 'the samples have side notes and plain marks');
const tries = b.lessons.flatMap((r) => r.retells ?? []);
assert(tries.some((t) => t.sketches.length === 2) && tries.some((t) => t.sketches.length === 1) && tries.some((t) => t.kept), 'the samples have retellings, corrected and right, some kept');
const left = JSON.stringify(b.lessons).match(/"(session|cost|refs|quiz_state)":|[A-Z]:\\/g);
assert(!left, `nothing of the author's machine is left (${left?.join(' ')})`);

if (bad) {
  console.log(`${bad} sample checks failed`);
  process.exit(1);
}
console.log('sample checks ok');
