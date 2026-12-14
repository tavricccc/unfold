// The sample lessons that ship with the app: a bundle the backend will take, lessons that play.
import { lessonProblems } from '../sidecar/check.ts';
import { chaptersOf, itemsOf } from '../src/chapters.ts';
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
assert(b.lessons.some((r) => chaptersOf(r).some((c) => c.versions.some((w) => w.kind === 'quiz'))), 'one sample has a quiz');

if (bad) {
  console.log(`${bad} sample checks failed`);
  process.exit(1);
}
console.log('sample checks ok');
