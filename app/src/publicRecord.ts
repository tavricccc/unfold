import type { LessonRecord } from './lesson';

/**
 * What may leave the author's machine in a demo: nothing that points into their files, session or
 * settings, and none of their own quiz answers, notes or retellings, so every visitor starts fresh.
 */
const PRIVATE = ['session', 'refs', 'pending', 'draft', 'folderId', 'pinned', 'profile', 'askFirst', 'error', 'quiz', 'review', 'notes', 'retells'] as const;

export function publicRecord(r: LessonRecord): LessonRecord {
  const out = { ...r, step: 0 } as LessonRecord & Record<string, unknown>;
  for (const k of PRIVATE) delete out[k];
  if (out.more) out.more = out.more.map(({ refs: _refs, ...p }) => p);
  return out;
}
