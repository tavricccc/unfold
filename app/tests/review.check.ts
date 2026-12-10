// Spaced review: which quiz questions join the deck, how answers move them, what is due.
import type { LessonRecord } from '../src/lesson.ts';
import { INTERVAL_DAYS, MASTERED, cardsOf, dueCards, grade, isRight, missedNow, reviewKey, summarize, whenLabel } from '../src/review.ts';

let bad = 0;
const assert = (cond: boolean, msg: string) => {
  if (!cond) {
    bad++;
    console.log('FAIL:', msg);
  }
};
const DAY = 24 * 3600e3;
const now = new Date(2027, 0, 10, 9, 0).getTime();

const quiz = (ids: string[]) => ({
  kind: 'quiz' as const,
  quiz: {
    questions: ids.map((id) => ({
      id, prompt: `題目 ${id}`, options: ['甲', '乙', '丙'], answer: id === 'multi' ? [0, 2] : [1], explanation: '因為如此',
    })),
  },
});

// A lesson whose second scene is a quiz, after a plain chart scene.
const rec: LessonRecord = {
  id: 'L1', question: '考考我', status: 'ready', createdAt: 0, step: 0,
  lesson: {
    title: '導數', subject: 'math',
    steps: [
      { text: '先看圖', scene: { kind: 'points', points: { items: [{ id: 'a', title: 'A', text: 'a' }] } } as never },
      { text: '再看一次' },
      { text: '來考試', scene: quiz(['q1', 'q2', 'multi', 'fresh']) as never },
      { text: '第二題' },
    ],
  } as never,
  quiz: {
    '0-1': {
      q1: { picked: [0], checked: true, ok: false },
      q2: { picked: [1], checked: true, ok: true },
      multi: { picked: [0], checked: false, ok: false },
    },
  },
};

const cards = cardsOf(rec);
assert(cards.length === 1, `only the missed question joins the deck (got ${cards.map((c) => c.key).join(',')})`);
assert(cards[0]?.key === reviewKey('0-1', 'q1'), 'card key is sceneKey/questionId');
assert(cards[0]?.item === 2, `card opens the quiz's first item (got ${cards[0]?.item})`);
assert(cards[0]?.lessonTitle === '導數', 'card carries the lesson title');
assert(dueCards(cards, now).length === 1, 'a fresh miss is due right away');

// A question already in review stays in the deck even after it was fixed in the lesson.
const withReview: LessonRecord = {
  ...rec,
  quiz: { '0-1': { q1: { picked: [1], checked: true, ok: true } } },
  review: { [reviewKey('0-1', 'q2')]: { box: 2, due: now + 2 * DAY, seen: 2, lapses: 1 } },
};
const c2 = cardsOf(withReview);
assert(c2.length === 1 && c2[0].key === '0-1/q2', 'reviewed questions stay; a question fixed in the lesson with no review state leaves');
assert(dueCards(c2, now).length === 0, 'not due before its day');
assert(dueCards(c2, now + 3 * DAY).length === 1, 'due once its day comes');

// Lessons still being written have no deck.
assert(cardsOf({ ...rec, lesson: undefined }).length === 0, 'no lesson, no cards');

// Grading walks the boxes and the intervals.
let e = missedNow(now);
assert(e.box === 0 && e.due === now && e.lapses === 1, 'a miss in a lesson starts in box 0, due now');
e = grade(e, true, now);
assert(e.box === 1 && e.due === now + INTERVAL_DAYS[1] * DAY && e.seen === 1, 'right once: box 1, tomorrow');
e = grade(e, true, now);
assert(e.box === 2 && e.due === now + INTERVAL_DAYS[2] * DAY, 'right twice: box 2, three days');
e = grade(e, false, now);
assert(e.box === 0 && e.due === now && e.lapses === 2, 'wrong: back to box 0, due today, one more lapse');
for (let k = 0; k < MASTERED + 2; k++) e = grade(e, true, now);
assert(e.box === MASTERED, 'enough right answers master it and it stops there');
const mastered = cardsOf({ ...rec, quiz: {}, review: { '0-1/q1': e } });
assert(mastered.length === 1 && dueCards(mastered, now + 400 * DAY).length === 0, 'a mastered question never comes due');

// Exact-set answers, order and duplicates aside.
const multi = { id: 'm', prompt: '', options: ['a', 'b', 'c'], answer: [2, 0], explanation: '' };
assert(isRight(multi, [0, 2]), 'multi: the right set in any order');
assert(!isRight(multi, [0]), 'multi: a subset is wrong');
assert(!isRight(multi, [0, 1, 2]), 'multi: a superset is wrong');
assert(isRight({ ...multi, answer: [1] }, [1, 1]), 'duplicates do not count twice');

// Summary for the end screen and the home card.
const deck = cardsOf({
  ...rec,
  quiz: {},
  review: {
    '0-1/q1': { box: 0, due: now - 1, seen: 1, lapses: 1 },
    '0-1/q2': { box: 1, due: now + DAY, seen: 1, lapses: 1 },
    '0-1/multi': { box: 3, due: now + DAY + 3600e3, seen: 3, lapses: 1 },
    '0-1/fresh': { box: MASTERED, due: now, seen: 6, lapses: 1 },
  },
});
const s = summarize(deck, now);
assert(s.due === 1 && s.learning === 3 && s.mastered === 1, `summary counts (got ${JSON.stringify(s)})`);
assert(s.next === now + DAY && s.nextCount === 2, 'next review day and how many come back that day');
assert(whenLabel(now + DAY, now) === '明天' && whenLabel(now, now) === '今天' && whenLabel(now + 2 * DAY, now) === '後天', 'day labels');
assert(/^\d+\/\d+$/.test(whenLabel(now + 9 * DAY, now)), 'a later day is a date');

if (bad) {
  console.log(`${bad} review checks failed`);
  process.exit(1);
}
console.log('review checks ok');
