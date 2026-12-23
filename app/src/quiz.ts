// Quiz questions and the learner's attempts in words, for prompts Claude reads.
import type { QuestionType, QuizEntry, QuizQuestion, ReviewEntry } from './lesson';

export const typeOf = (q: QuizQuestion): QuestionType => q.type ?? 'choice';

/** Short answers without accepted answers are graded by Claude, not checked in the frame. */
export const gradedByClaude = (q: QuizQuestion) => typeOf(q) === 'short' && !q.accept?.length;

const quote = (s: string | undefined) => `「${s ?? ''}」`;

/** The right answer in words. */
export function answerText(q: QuizQuestion): string {
  switch (typeOf(q)) {
    case 'blank': return (q.blanks ?? []).map((acc, i) => `第 ${i + 1} 格${quote(acc[0])}`).join('、');
    case 'short': return q.accept?.length ? q.accept.map(quote).join(' 或 ') : '（開放作答，沒有標準答案）';
    case 'match': return (q.pairs ?? []).map((p) => `${p.left} → ${p.right}`).join('；');
    default: return (q.answer ?? []).map((i) => quote(q.options?.[i] ?? `#${i + 1}`)).join('、');
  }
}

/** What the learner answered, in words. */
export function responseText(q: QuizQuestion, e?: QuizEntry): string {
  if (!e) return '未作答';
  switch (typeOf(q)) {
    case 'blank': return (q.blanks ?? []).map((_, i) => `第 ${i + 1} 格${quote(e.typed?.[i]?.trim() || '（空白）')}`).join('、');
    case 'short': return quote(e.typed?.[0]?.trim() || '（空白）');
    case 'match': return (q.pairs ?? []).map((p, i) => {
      const m = e.matched?.[i] ?? -1;
      return `${p.left} → ${m >= 0 ? q.pairs?.[m]?.right ?? '?' : '（沒選）'}`;
    }).join('；');
    default: return (e.picked ?? []).map((i) => quote(q.options?.[i] ?? `#${i + 1}`)).join('、') || '未作答';
  }
}

const TYPE_LABEL: Record<QuestionType, string> = { choice: '選擇', blank: '填空', short: '問答', match: '配對' };
export const typeLabel = (q: QuizQuestion) => TYPE_LABEL[typeOf(q)];

/** How one question went, in a line; undefined when the learner has not answered it. */
export function attemptLine(q: QuizQuestion, e?: QuizEntry, review?: ReviewEntry): string | undefined {
  if (!e) return undefined;
  const head = `${typeLabel(q)}題${quote(q.prompt)}`;
  if (e.graded && !e.checked) return `${head}：學生寫了${responseText(q, e)}，交給你批改`;
  if (!e.checked) return undefined;
  const tries = e.tries && e.tries > 1 ? `（第 ${e.tries} 次作答）` : '';
  const later = review ? `；之後複習 ${review.count} 次，最近一次${review.ok ? '答對' : '答錯'}` : '';
  return e.ok
    ? `${head}：答對${tries}${later}`
    : `${head}：答錯${tries}，學生答${responseText(q, e)}，正解是${answerText(q)}${later}`;
}
