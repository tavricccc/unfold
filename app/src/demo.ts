// The demo build (`bun run build:demo`): a web page judges and visitors can open without Claude.
// It plays finished lessons only. Real lessons exported from the app go in demo/lessons.json
// (see tools/demo.ts); until there are some, the hand-written preview lessons stand in.
import type { Lesson, LessonRecord, Part } from './lesson';
import bubble from '../fixtures/bubble.json';
import pyth from '../fixtures/pyth.json';
import { PREVIEW_ARCH, PREVIEW_CODE, PREVIEW_FLOW, PREVIEW_QUIZ, PREVIEW_SCENES, withScenes } from './preview';
import { publicRecord } from './publicRecord';

export const demoMode = import.meta.env.VITE_UNFOLD_DEMO === '1';

export const DEMO_NOTE = '示範版只能看做好的課。下載 Unfold、登入 Claude 後，就能問你自己的問題。';

const bundled = Object.values(import.meta.glob('../demo/lessons.json', { eager: true, import: 'default' }))[0] as
  { format?: string; lessons?: LessonRecord[] } | undefined;

const chapter = (question: string, lesson: Lesson, model?: string): Part =>
  ({ question, mode: 'chapter', lesson: withScenes(lesson), ...(model ? { model } : {}) });

/** The preview lessons arranged as a small library, a few with a second chapter asked as a follow-up. */
function previewLibrary(now: number): LessonRecord[] {
  const fx = (f: unknown) => f as { lesson: Lesson; model: string };
  const list: [string, Lesson, string | undefined, Part[]][] = [
    ['導數到底在算什麼？', PREVIEW_SCENES, undefined, [chapter('用隨堂測驗考考我導數觀念', PREVIEW_QUIZ)]],
    ['泡泡排序是怎麼運作的？', fx(bubble).lesson, fx(bubble).model, [chapter('二分搜尋的程式碼怎麼一步步跑？', PREVIEW_CODE)]],
    ['畢氏定理為什麼成立？', fx(pyth).lesson, fx(pyth).model, []],
    ['Unfold 這個專案的架構長怎樣？', PREVIEW_ARCH, undefined, [chapter('畫出回答出錯時的流程', PREVIEW_FLOW)]],
  ];
  return list.map(([question, lesson, model, more], i) => ({
    id: `demo${i}`, question, status: 'ready', createdAt: now - (i + 1) * 3600e3, step: 0,
    lesson: withScenes(lesson), ...(model ? { model } : {}), ...(more.length ? { more } : {}),
  }));
}

/** The lessons the demo opens with. */
export function demoLessons(now = Date.now()): LessonRecord[] {
  const saved = bundled?.format === 'unfold-lessons' ? (bundled.lessons ?? []).filter((r) => r.status === 'ready' && r.lesson) : [];
  return saved.length ? saved.map(publicRecord) : previewLibrary(now);
}
