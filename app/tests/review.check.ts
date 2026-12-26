// Spaced review: which questions come due, when, and what answering them does to the schedule.
import { lessonProgress } from '../sidecar/progress.ts';
import type { LessonRecord, QuizEntry, ReviewEntry } from '../src/lesson.ts';
import { dueAt, dueItems, missedDeck, INTERVALS, reviewed, standing } from '../src/review.ts';

let bad = 0;
const eq = (what: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log('FAIL', what, '\n  got ', JSON.stringify(got), '\n  want', JSON.stringify(want)); }
};

const at = (day: number, hour = 12) => new Date(2026, 5, day, hour).getTime();
const entry = (p: Partial<QuizEntry>): QuizEntry => ({ checked: true, ok: true, at: at(1), tries: 1, ...p });
const rev = (p: Partial<ReviewEntry>): ReviewEntry => ({ at: at(5), box: 2, ok: true, count: 1, ...p });

// where an answer in the lesson puts a question
eq('right at once', standing(entry({}), undefined, 0)?.box, 1);
eq('right after retries', standing(entry({ tries: 3 }), undefined, 0)?.box, 0);
eq('wrong', standing(entry({ ok: false }), undefined, 0)?.box, 0);
eq('never checked', standing(entry({ checked: false, tries: undefined }), undefined, 0), undefined);
eq('reset to try again', standing(entry({ checked: false, ok: false }), undefined, 0)?.box, 0);
eq('saved before times were', standing(entry({ at: undefined }), undefined, at(2))?.at, at(2));
// and how it combines with reviews
eq('a later review wins', standing(entry({ ok: false }), rev({}), 0), { at: at(5), box: 2 });
eq('missed later in the lesson', standing(entry({ ok: false, at: at(9) }), rev({}), 0), { at: at(9), box: 0 });
eq('right later in the lesson', standing(entry({ at: at(9) }), rev({}), 0), { at: at(9), box: 2 });
eq('reset later in the lesson', standing(entry({ checked: false, ok: false, at: at(9) }), rev({}), 0), { at: at(5), box: 2 });

// due from the start of the day, whatever the hour it was answered
eq('due at midnight', dueAt({ at: at(1, 23), box: 0 }), at(2, 0));
eq('due after three days', dueAt({ at: at(1, 1), box: 1 }), at(4, 0));

// remembering moves up and stops at the longest interval; forgetting starts over
eq('remembered', reviewed({ box: 1, count: 0 }, true, 7), { at: 7, box: 2, ok: true, count: 1 });
eq('forgotten', reviewed({ box: 4, count: 3 }, false, 7), { at: 7, box: 0, ok: false, count: 4 });
eq('longest', reviewed({ box: INTERVALS.length - 1, count: 9 }, true, 7).box, INTERVALS.length - 1);

const q = (id: string, more: object = {}) => ({ id, prompt: `${id}?`, options: ['A', 'B'], answer: [0], explanation: '', ...more });
const rec = {
  id: 'L1', question: '教我', status: 'ready', createdAt: at(1), step: 0,
  lesson: { title: '課', subject: 'math', crumbs: [], suggestions: [], steps: [
    { text: 'a', scene: { kind: 'passage', passage: { text: '讀[[x|這段]]', source: '出處' } } },
    { text: 'b', scene: { kind: 'quiz', quiz: { questions: [q('q1'), q('q2'), q('open', { type: 'short', options: undefined }), q('new')] } }, focus: ['q1'] },
    { text: 'c', focus: ['q2'] },
    { text: 'd', reuseScene: 1 },
  ] },
  quiz: {
    '0-1': { q1: entry({}), q2: entry({ ok: false }), open: entry({ checked: false, graded: true }) },
    '0-2': { q1: entry({ at: at(2) }) },
  },
} as unknown as LessonRecord;

const seen = (r: LessonRecord, now: number) => dueItems([r], now).map((i) => `${i.sceneKey} ${i.question.id} @${i.step}`);
eq('nothing the same day', seen(rec, at(1, 23)), []);
eq('the missed one next day', seen(rec, at(2, 1)), ['0-1 q2 @2']);
eq('a repeated scene counts once, from its latest answer', seen(rec, at(5, 1)), ['0-1 q2 @2', '0-2 q1 @3']);
eq('its passage', dueItems([rec], at(2))[0].passage, { text: '讀這段', source: '出處' });
const after = { ...rec, review: { '0-1': { q2: rev({ at: at(2), box: 1 }) } } } as LessonRecord;
eq('reviewed: gone until due', seen(after, at(4)), []);
eq('reviewed: back when due', seen(after, at(5, 1)), ['0-2 q1 @3', '0-1 q2 @2']);
eq('reviews counted', dueItems([after], at(5)).find((i) => i.question.id === 'q2')?.count, 1);

const missed = dueItems([rec], at(1, 23), true);
eq('only mistakes are immediately due', missed.map(i => i.question.id), ['q2']);
const first = reviewed(missed[0], true, at(1));
const deck = (r: ReviewEntry) => ({ ...rec, review: { '0-1': { q2: r } } });
eq('first success waits one day', dueItems([deck(first)], at(1, 23), true).length, 0);
eq('back tomorrow', dueItems([deck(first)], at(2), true).length, 1);
eq('miss resets the deck', reviewed({ ...first, missedBox: 4 }, false, at(2)).missedBox, 0);
const mastered = reviewed({ ...first, missedBox: 5 }, true, at(3));
eq('six successes retire the mistake', dueItems([deck(mastered)], at(90), true).length, 0);

eq('next missed review', missedDeck([deck(first)], at(1)).next, at(2, 0));
eq('mastery count', missedDeck([deck(mastered)], at(90)).mastered, 1);

// Claude sees what was forgotten since
const forgot = { ...rec, review: { '0-1': { q1: rev({ ok: false, box: 0, count: 2 }) } } } as LessonRecord;
eq('progress names the review', lessonProgress(forgot).answers[0].endsWith('：答對；之後複習 2 次，最近一次答錯'), true);

console.log(bad ? `${bad} failed` : 'review checks ok');
if (bad) process.exit(1);
