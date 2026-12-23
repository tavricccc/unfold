import { calculate, show } from '../sidecar/calc.ts';
import { pastLessons, progressReport } from '../sidecar/progress.ts';
import type { LessonRecord } from '../src/lesson.ts';
import { publicRecord } from '../src/publicRecord.ts';

let bad = 0;
const eq = (what: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log('FAIL', what, '\n  got ', JSON.stringify(got), '\n  want', JSON.stringify(want)); }
};

// calculate: assignments carry on, float noise is trimmed, errors stay on their line
eq('calc lines', calculate(['v = 20', 't = 3', 'v*t', '0.1 + 0.2', 'sin(30deg)', 'nCr(5, 2)', 'fact(5)', '1/0', 'sqrt(-1)', 'x + 1', 'mod(-7, 3)', 'lcm(4, 6)']), [
  'v = 20', 't = 3', 'v*t = 60', '0.1 + 0.2 = 0.3', 'sin(30deg) = 0.5', 'nCr(5, 2) = 10', 'fact(5) = 120', '1/0 = Infinity',
  'sqrt(-1) = NaN (undefined, e.g. sqrt of a negative or 0/0)', 'x + 1  →  error: 沒有定義的變數「x」', 'mod(-7, 3) = 2', 'lcm(4, 6) = 12',
]);
eq('calc constant', calculate(['pi = 3'])[0].includes('constant'), true);
eq('calc comparison is not assignment', calculate(['a == 2'])[0].includes('error'), true);
eq('show big', show(6.02214076e23), '6.02214076e+23');
eq('show third', show(1 / 3), '0.333333333333');

// get_progress: chapters, each answered question in words, counts
const rec = {
  id: 'L1', question: '教我導數', status: 'ready', createdAt: Date.UTC(2026, 11, 1), step: 0,
  lesson: {
    title: '導數', subject: 'math', crumbs: ['數學'], suggestions: [],
    steps: [
      { text: 'a', scene: { kind: 'quiz', quiz: { questions: [
        { id: 'q1', prompt: '切線斜率？', options: ['A', 'B'], answer: [0], explanation: '' },
        { id: 'q2', type: 'blank', prompt: 'x^2 的導數是 ___', blanks: [['2x']], explanation: '' },
        { id: 'q3', type: 'short', prompt: '解釋極限', explanation: '' },
        { id: 'q4', type: 'match', prompt: '配對', pairs: [{ left: 'sin', right: 'cos' }, { left: 'x^2', right: '2x' }], explanation: '' },
      ] } } },
    ],
  },
  quiz: { '0-0': {
    q1: { picked: [1], checked: true, ok: false, tries: 1, at: Date.UTC(2026, 11, 2) },
    q2: { typed: ['2x'], checked: true, ok: true, tries: 2 },
    q3: { typed: ['趨近'], checked: false, ok: false, graded: true },
    q4: { matched: [1, 0], checked: true, ok: false, tries: 1 },
  } },
} as unknown as LessonRecord;
const other = { ...rec, id: 'L0', question: '舊課', createdAt: Date.UTC(2026, 10, 1) } as LessonRecord;
const one = progressReport(rec, undefined, 'lesson') as { thisLesson: { chapters: string[]; questions: unknown; answers: string[] } };
eq('progress chapters', one.thisLesson.chapters, ['導數']);
eq('progress counts', one.thisLesson.questions, { checked: 3, right: 1, wrong: 2, waitingForYourGrade: 1 });
eq('progress answers', one.thisLesson.answers, [
  '第 1 章「導數」（2026-12-02）選擇題「切線斜率？」：答錯，學生答「B」，正解是「A」',
  '第 1 章「導數」填空題「x^2 的導數是 ___」：答對（第 2 次作答）',
  '第 1 章「導數」問答題「解釋極限」：學生寫了「趨近」，交給你批改',
  '第 1 章「導數」配對題「配對」：答錯，學生答sin → 2x；x^2 → cos，正解是sin → cos；x^2 → 2x',
]);
const all = progressReport(rec, [other], 'all') as { otherLessons: { asked: string; missed: string[] }[] };
eq('progress others', all.otherLessons.map((o) => [o.asked, o.missed.length]), [['舊課', 2]]);
eq('past lessons', [pastLessons([other]), pastLessons([])], ['「導數」（2 題還不會）', '']);
eq('progress without library', (progressReport(rec, undefined, 'all') as { otherLessons: unknown }).otherLessons, 'the lesson library is not available');

// a demo lesson keeps what it teaches and drops what points back at its author
const mine = {
  ...rec, step: 4, session: 's1', refs: ['C:\\Users\\me\\notes'], folderId: 'f1', pinned: true,
  profile: { level: 'high' }, askFirst: true, more: [{ question: '追問', refs: ['C:\\Users\\me\\a.png'] }],
} as LessonRecord;
const pub = publicRecord(mine) as unknown as Record<string, unknown>;
eq('public keys', Object.keys(pub).sort(), ['createdAt', 'id', 'lesson', 'more', 'question', 'status', 'step']);
eq('public step', pub.step, 0);
eq('public parts', pub.more, [{ question: '追問' }]);
eq('public leaves the original', mine.session, 's1');

console.log(bad ? `${bad} failed` : 'tool checks ok');
if (bad) process.exit(1);
