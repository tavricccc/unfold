// Lessons that ship with the app, so Unfold can be tried (and shown) before Claude Code is set up:
// recorded lessons, saved into the library like any other, in a folder of their own.
import bubble from '../fixtures/bubble.json';
import pyth from '../fixtures/pyth.json';
import { PREVIEW_CODE, PREVIEW_QUIZ, PREVIEW_SCENES } from './preview';
import type { Folder, Lesson, LessonRecord } from './lesson';

export const SAMPLE_FOLDER: Folder = { id: 'samples', name: '範例課程', createdAt: 0 };

const SAMPLES: { id: string; question: string; lesson: Lesson }[] = [
  { id: 'sample-deriv', question: '導數到底在算什麼？', lesson: PREVIEW_SCENES },
  { id: 'sample-pyth', question: '用動畫證明畢氏定理', lesson: pyth.lesson as unknown as Lesson },
  { id: 'sample-bubble', question: '泡泡排序是怎麼運作的？', lesson: bubble.lesson as unknown as Lesson },
  { id: 'sample-binary', question: '二分搜尋的程式碼怎麼一步步跑？', lesson: PREVIEW_CODE },
  { id: 'sample-quiz', question: '用隨堂測驗考考我導數觀念', lesson: PREVIEW_QUIZ },
];

/** The id of the sample to open first. */
export const FIRST_SAMPLE = SAMPLES[0].id;

/** The samples as an export bundle; the newest-looking first, so the list reads in this order. */
export function sampleBundle(now = Date.now()) {
  const lessons: LessonRecord[] = SAMPLES.map((s, k) => ({
    id: s.id, question: s.question, status: 'ready', createdAt: now - k * 1000, step: 0,
    lesson: s.lesson, model: 'sample', folderId: SAMPLE_FOLDER.id,
  }));
  return { format: 'unfold-lessons', version: 1, exportedAt: now, folders: [{ ...SAMPLE_FOLDER, createdAt: now }], lessons };
}

/** Saves the samples into the library (Tauri only); ones already there are left as they are. */
export async function addSamples(): Promise<{ added: number; skipped: number }> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke('import_samples', { bundle: sampleBundle() });
}
