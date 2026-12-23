// The demo build (`bun run build:demo`): a web page judges and visitors can open without Claude.
// It plays finished lessons only: the samples that ship with the app, or, when demo/lessons.json
// exists (see tools/demo.ts), the lessons exported there instead.
import type { LessonRecord } from './lesson';
import { publicRecord } from './publicRecord';
import { sampleLessons } from './samples';

export const demoMode = import.meta.env.VITE_UNFOLD_DEMO === '1';

export const DEMO_NOTE = '示範版只能看做好的課。下載 Unfold、登入 Claude 後，就能問你自己的問題。';

const bundled = Object.values(import.meta.glob('../demo/lessons.json', { eager: true, import: 'default' }))[0] as
  { format?: string; lessons?: LessonRecord[] } | undefined;

/** The lessons the demo opens with. */
export function demoLessons(now = Date.now()): LessonRecord[] {
  const saved = bundled?.format === 'unfold-lessons' ? (bundled.lessons ?? []).filter((r) => r.status === 'ready' && r.lesson) : [];
  return saved.length ? saved.map((r) => publicRecord(r)) : sampleLessons(now);
}
