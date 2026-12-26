// Spaced review: which answered questions are due again, and when each comes back next. A question
// moves up one interval each time it is remembered and starts over when it is not.
import { chaptersOf, passageBefore, type Chapter } from './chapters';
import type { LessonRecord, QuizEntry, QuizQuestion, ReviewEntry, Subject } from './lesson';
import { gradedByClaude } from './quiz';

/** Days until a question is asked again, by how many times in a row it was remembered. */
export const INTERVALS = [1, 3, 7, 14, 30, 60, 120];

/** The most questions in one sitting; the rest stay due. */
export const SITTING = 20;

export const MISSED_DAYS = [0, 1, 3, 7, 16, 35] as const;
export const MASTERED = MISSED_DAYS.length;

export interface ReviewItem {
  missedBox?: number;
  lessonId: string;
  lessonTitle: string;
  subject?: Subject;
  /** where its answers are filed in the lesson: `chapter-version` */
  sceneKey: string;
  question: QuizQuestion;
  /** the passage the question is about, if its quiz follows one */
  passage?: { text: string; source?: string };
  /** the lesson step that asks it */
  step: number;
  /** when it became due (ms) */
  due: number;
  box: number;
  /** how many times it was reviewed before */
  count: number;
}

/** The start of the day `days` after `at`, so a question is due all day and not from a given hour. */
function dayAfter(at: number, days: number): number {
  const d = new Date(at);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return d.getTime();
}

const clampBox = (box: number) => Math.max(0, Math.min(INTERVALS.length - 1, Math.trunc(box) || 0));

export const dueAt = (s: { at: number; box: number }) => dayAfter(s.at, INTERVALS[clampBox(s.box)]);

/** Where a question stands, from its latest answer: in a review, or in the lesson itself. */
export function standing(e: QuizEntry, r: ReviewEntry | undefined, createdAt: number): { at: number; box: number } | undefined {
  if (!e.checked && !e.tries) return undefined;
  const at = e.at ?? createdAt;
  // answered but reset to try again: the last review still counts
  if (r && (r.at >= at || !e.checked)) return { at: r.at, box: clampBox(r.box) };
  if (!e.ok) return { at, box: 0 };
  return { at, box: r ? clampBox(r.box) : (e.tries ?? 1) > 1 ? 0 : 1 };
}

/** The schedule after answering a due question. */
export const reviewed = (item: Pick<ReviewItem, 'box' | 'count' | 'missedBox'>, ok: boolean, now: number): ReviewEntry =>
  ({
    at: now, box: ok ? clampBox(item.box + 1) : 0, ok, count: item.count + 1,
    ...(item.missedBox === undefined ? {} : { missedBox: ok ? Math.min(MASTERED, item.missedBox + 1) : 0 }),
  });

/** The step that asks the question: the one that points at it, else the first on its quiz. */
function stepOf(ch: Chapter, version: number, id: string): number {
  const on = ch.items.filter((it) => it.kind === 'step' && it.version === version);
  const names = (it: (typeof on)[number]) => ch.steps[it.local].focus?.includes(id) || ch.steps[it.local].reveal?.includes(id);
  return (on.find(names) ?? on[0] ?? ch.items[0]).i;
}

/** Every answered question, longest overdue first. Open answers need Claude to grade them, so they are left out. */
function scheduledItems(records: LessonRecord[], missedOnly: boolean): ReviewItem[] {
  const out: ReviewItem[] = [];
  for (const rec of records) {
    // a scene opened again asks the same questions: only the latest answer to each counts
    const latest = new Map<string, { at: number; item: ReviewItem }>();
    chaptersOf(rec).forEach((ch, c) => ch.versions.forEach((w, v) => {
      const sceneKey = `${c}-${v}`;
      const saved = rec.quiz?.[sceneKey];
      if (w.kind !== 'quiz' || !w.quiz || !saved) return;
      for (const question of w.quiz.questions) {
        const entry = saved[question.id];
        if (!entry || gradedByClaude(question)) continue;
        const r = rec.review?.[sceneKey]?.[question.id];
        const s = standing(entry, r, rec.createdAt);
        const same = `${c} ${question.id} ${question.prompt}`;
        if (!s || (latest.get(same)?.at ?? -1) >= s.at) continue;
        const newMiss = entry.checked && !entry.ok && (!r || (entry.at ?? rec.createdAt) > r.at);
        const missedBox = newMiss || r?.ok === false ? 0
          : r?.missedBox ?? ((!entry.ok || (entry.tries ?? 1) > 1) ? r?.box ?? 0 : undefined);
        // Keep even an ineligible latest answer here so an older copy cannot resurface.
        const missedDue = missedBox === undefined || missedBox >= MASTERED ? Infinity
          : missedBox === 0 ? s.at : dayAfter(s.at, MISSED_DAYS[missedBox]);
        latest.set(same, { at: s.at, item: {
          lessonId: rec.id,
          lessonTitle: rec.customTitle ?? rec.course?.title ?? rec.lesson?.title ?? rec.question,
          subject: rec.lesson?.subject,
          sceneKey, question, passage: passageBefore(ch, v), step: stepOf(ch, v, question.id),
          missedBox, due: missedOnly ? missedDue : dueAt(s), box: s.box, count: r?.count ?? 0,
        } });
      }
    }));
    for (const { item } of latest.values()) out.push(item);
  }
  return out.sort((a, b) => a.due - b.due);
}

export function dueItems(records: LessonRecord[], now: number, missedOnly = false): ReviewItem[] {
  return scheduledItems(records, missedOnly).filter(item => item.due <= now);
}

export function missedDeck(records: LessonRecord[], now: number) {
  const cards = scheduledItems(records, true).filter(item => item.missedBox !== undefined);
  const due = cards.filter(item => item.due <= now);
  const next = cards.find(item => item.due > now && Number.isFinite(item.due))?.due;
  const mastered = cards.filter(item => item.missedBox === MASTERED).length;
  return { due, next, mastered, learning: cards.length - mastered };
}
