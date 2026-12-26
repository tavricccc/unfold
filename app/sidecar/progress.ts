// The learner's record as Claude reads it through get_progress: what they studied and how each
// question went. Read only; nothing here changes a lesson or the learner's settings.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chaptersOf } from '../src/chapters.ts';
import type { LessonRecord } from '../src/lesson.ts';
import { attemptLine } from '../src/quiz.ts';

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** One lesson: its chapters and every answered question, in reading order. */
export function lessonProgress(rec: LessonRecord) {
  const chs = rec.lesson ? chaptersOf(rec) : [];
  let checked = 0, right = 0, toGrade = 0;
  const answers: string[] = [];
  chs.forEach((ch, c) => {
    ch.versions.forEach((w, v) => {
      if (w.kind !== 'quiz' || !w.quiz) return;
      const saved = rec.quiz?.[`${c}-${v}`];
      if (!saved) return;
      w.quiz.questions.forEach((q) => {
        const e = saved[q.id];
        const line = attemptLine(q, e, rec.review?.[`${c}-${v}`]?.[q.id]);
        if (!e || !line) return;
        if (e.checked) { checked++; if (e.ok) right++; }
        else if (e.graded) toGrade++;
        answers.push(`第 ${c + 1} 章「${ch.title}」${e.at ? `（${day(e.at)}）` : ''}${line}`);
      });
    });
  });
  return {
    title: rec.customTitle ?? rec.course?.title ?? rec.lesson?.title ?? rec.question,
    asked: rec.question,
    started: day(rec.createdAt),
    ...(rec.lesson?.subject ? { subject: rec.lesson.subject } : {}),
    chapters: chs.map((ch) => ch.title),
    ...(rec.course ? { courseChapters: rec.course.outline.length } : {}),
    questions: { checked, right, wrong: checked - right, ...(toGrade ? { waitingForYourGrade: toGrade } : {}) },
    answers,
    ...(rec.retells?.length ? { toldBack: rec.retells.slice(-4).map((r) => `${day(r.at)} 學生說：${r.said.slice(0, 200)}｜你回：${r.text.slice(0, 200)}`) } : {}),
  };
}

/** Every other lesson in the library, newest first; files that do not parse are skipped. */
export function readLibrary(dir: string, except?: string): LessonRecord[] {
  let names: string[] = [];
  try { names = readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return []; }
  const out: LessonRecord[] = [];
  for (const f of names) {
    try {
      const r = JSON.parse(readFileSync(join(dir, f), 'utf8')) as LessonRecord;
      if (r && r.id && r.id !== except && r.lesson) out.push(r);
    } catch { /* a half-written or foreign file */ }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

/** The questions a learner still gets wrong: missed in the lesson, or on the latest review. */
const missedIn = (answers: string[]) => answers.filter((a) => a.endsWith('最近一次答錯') || (a.includes('：答錯') && !a.endsWith('最近一次答對')));

/**
 * The learner's other lessons in one line, for the first message of a new lesson: a bare topic gives
 * Claude no reason to look at the record unless it knows a related lesson is there.
 */
export function pastLessons(others: LessonRecord[], limit = 25): string {
  return others.slice(0, limit).map((r) => {
    const p = lessonProgress(r);
    const missed = missedIn(p.answers).length;
    return `「${p.title}」${missed ? `（${missed} 題還不會）` : ''}`;
  }).join('、');
}

/** What get_progress returns. `others` is undefined when the library could not be found. */
export function progressReport(current: LessonRecord | undefined, others: LessonRecord[] | undefined, scope: 'lesson' | 'all', limit = 25) {
  const out: Record<string, unknown> = {};
  out.thisLesson = current?.lesson ? lessonProgress(current) : 'this lesson has no chapters yet';
  if (scope === 'all') {
    if (!others) out.otherLessons = 'the lesson library is not available';
    else {
      out.otherLessons = others.slice(0, limit).map((r) => {
        const p = lessonProgress(r);
        // the questions they got wrong matter most when looking back; keep a few of each lesson
        const missed = missedIn(p.answers).slice(0, 6);
        return { title: p.title, asked: p.asked, started: p.started, ...(p.subject ? { subject: p.subject } : {}), chapters: p.chapters, questions: p.questions, ...(missed.length ? { missed } : {}) };
      });
      if (others.length > limit) out.olderLessons = others.length - limit;
    }
  }
  return out;
}

export const PROGRESS_HELP =
  'Read the learner\'s study record: the lessons and chapters they have studied, and how they answered every quiz question ' +
  '(right or wrong, what they picked, typed or matched, the right answer, when, and after how many tries). ' +
  'and chapters they told back in their own words with what you corrected. ' +
  'scope "lesson" covers this lesson; "all" adds their other lessons, newest first.';
