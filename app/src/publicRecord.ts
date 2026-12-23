import type { LessonRecord } from './lesson';

/**
 * What may leave the author's machine: nothing that points into their files, session or settings,
 * no spending, and none of their own quiz answers, so every visitor starts fresh.
 */
const PRIVATE = ['session', 'refs', 'pending', 'draft', 'folderId', 'pinned', 'profile', 'askFirst', 'error', 'quiz', 'review', 'cost'] as const;
/** The learner's own words; the samples keep theirs, which were written to be read. */
const ASIDES = ['notes', 'retells'] as const;

const unpriced = <T extends { cost?: unknown }>({ cost: _cost, ...v }: T) => v;

export function publicRecord(r: LessonRecord, { asides = false } = {}): LessonRecord {
  const out = { ...r, step: 0 } as LessonRecord & Record<string, unknown>;
  for (const k of [...PRIVATE, ...(asides ? [] : ASIDES)]) delete out[k];
  if (out.more) out.more = out.more.map(({ refs: _refs, ...p }) => unpriced(p));
  if (out.notes) out.notes = out.notes.map((n) => ({ ...n, ...(n.talk ? { talk: n.talk.map(unpriced) } : {}) }));
  if (out.retells) out.retells = out.retells.map(unpriced);
  return out;
}
