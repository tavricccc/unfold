// Spaced review of quiz questions the learner missed. Every lesson's quizzes are already saved per
// scene (`rec.quiz`); a question answered wrong there joins the deck, and each review moves it
// through a few boxes (Leitner): right pushes it further out, wrong brings it back to today.
// Pure functions only, shared by the review screen, the home card and the checks.
import { chaptersOf, itemsOf } from './chapters';
import type { LessonRecord, QuizSpec, ReviewEntry } from './lesson';

const DAY = 24 * 3600e3;
/** Days until the next review after a right answer, by the box it moves into (box 0 is "today"). */
export const INTERVAL_DAYS = [0, 1, 3, 7, 16, 35] as const;
/** A question that reaches this box is learned and leaves the deck. */
export const MASTERED = INTERVAL_DAYS.length;

/** One question to review, with where it came from. */
export interface Card {
  /** `${sceneKey}/${questionId}`: where its review state is kept in the lesson record */
  key: string;
  lessonId: string;
  lessonTitle: string;
  sceneKey: string;
  question: QuizSpec['questions'][number];
  /** the item index that opens this quiz in the lesson */
  item: number;
  entry?: ReviewEntry;
}

export const reviewKey = (sceneKey: string, qid: string) => `${sceneKey}/${qid}`;

/**
 * The lesson's quiz questions that belong in the deck: answered wrong in the lesson, or already
 * being reviewed. Questions it got right the first time never show up.
 */
export function cardsOf(rec: LessonRecord): Card[] {
  if (!rec.lesson) return [];
  const chs = chaptersOf(rec);
  const items = itemsOf(chs);
  const title = rec.customTitle ?? rec.course?.title ?? rec.lesson.title ?? rec.question;
  const out: Card[] = [];
  chs.forEach((ch, c) => {
    ch.versions.forEach((w, v) => {
      if (w.kind !== 'quiz' || !w.quiz?.questions?.length) return;
      const sceneKey = `${c}-${v}`;
      // The first item that shows this version of the chapter's visual opens the quiz.
      const item = items.find((it) => it.chapter === c && it.version === v)?.i ?? 0;
      const tried = rec.quiz?.[sceneKey] ?? {};
      for (const q of w.quiz.questions) {
        if (!q?.id || !q.options?.length || !q.answer?.length) continue;
        const key = reviewKey(sceneKey, q.id);
        const entry = rec.review?.[key];
        const missed = tried[q.id]?.checked && !tried[q.id]?.ok;
        if (entry || missed) out.push({ key, lessonId: rec.id, lessonTitle: title, sceneKey, question: q, item, entry });
      }
    });
  });
  return out;
}

/** Still being learned (not mastered). */
export const active = (c: Card) => (c.entry?.box ?? 0) < MASTERED;
/** Due now: a miss not reviewed yet, or one whose time has come. */
export const isDue = (c: Card, now: number) => active(c) && (c.entry?.due ?? 0) <= now;

/** Today's review, the longest-waiting first. */
export function dueCards(cards: Card[], now: number): Card[] {
  return cards.filter((c) => isDue(c, now)).sort((a, b) => (a.entry?.due ?? 0) - (b.entry?.due ?? 0));
}

/** The review state after one answer. */
export function grade(prev: ReviewEntry | undefined, right: boolean, now: number): ReviewEntry {
  const seen = (prev?.seen ?? 0) + 1;
  const lapses = (prev?.lapses ?? 0) + (right ? 0 : 1);
  if (!right) return { box: 0, due: now, seen, lapses, last: now };
  const box = Math.min((prev?.box ?? 0) + 1, MASTERED);
  const days = box >= MASTERED ? 0 : INTERVAL_DAYS[box];
  return { box, due: now + days * DAY, seen, lapses, last: now };
}

/** The first review of a question just missed in a lesson: due right away. */
export const missedNow = (now: number): ReviewEntry => ({ box: 0, due: now, seen: 0, lapses: 1, last: now });

/** Whether the picked options are exactly the right ones. */
export function isRight(q: QuizSpec['questions'][number], picked: number[]): boolean {
  const a = [...new Set(q.answer)].sort((x, y) => x - y);
  const p = [...new Set(picked)].sort((x, y) => x - y);
  return a.length === p.length && a.every((v, k) => v === p[k]);
}

export interface DeckSummary {
  due: number;
  /** in the deck, not yet learned */
  learning: number;
  mastered: number;
  /** when the next not-yet-due question comes back (none: nothing scheduled) */
  next?: number;
  /** how many come back on that day */
  nextCount: number;
}

const dayOf = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

export function summarize(cards: Card[], now: number): DeckSummary {
  const due = cards.filter((c) => isDue(c, now)).length;
  const learning = cards.filter(active).length;
  const later = cards.filter((c) => active(c) && !isDue(c, now)).map((c) => c.entry!.due).sort((a, b) => a - b);
  const next = later[0];
  const nextCount = next == null ? 0 : later.filter((t) => dayOf(t) === dayOf(next)).length;
  return { due, learning, mastered: cards.length - learning, next, nextCount };
}

/** "今天" / "明天" / "後天" / "12/24" for when the next review comes. */
export function whenLabel(t: number, now: number): string {
  const days = Math.round((dayOf(t) - dayOf(now)) / DAY);
  if (days <= 0) return '今天';
  if (days === 1) return '明天';
  if (days === 2) return '後天';
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
