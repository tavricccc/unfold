// Lessons that ship with the app and the web demo, so Unfold can be tried (and shown) before Claude
// Code is set up: real lessons, written by Claude through the app's own sidecar and read over
// (showcase/lessons/author.ts), with the side notes and retellings made while studying them.
import analects from '../samples/analects.json';
import binary from '../samples/binary.json';
import britain from '../samples/britain.json';
import enter from '../samples/enter.json';
import ice from '../samples/ice.json';
import moon from '../samples/moon.json';
import quadratic from '../samples/quadratic.json';
import thrown from '../samples/throw.json';
import vaccine from '../samples/vaccine.json';
import type { Folder, LessonRecord } from './lesson';
import { publicRecord } from './publicRecord';

export const SAMPLE_FOLDER: Folder = { id: 'samples', name: '範例課程', createdAt: 0 };

/** In the order they are listed. */
const SAMPLES = [moon, thrown, vaccine, quadratic, binary, enter, britain, analects, ice] as unknown as LessonRecord[];

/** The samples as lessons of the library; the newest-looking first, so the list reads in this order. */
export const sampleLessons = (now = Date.now()): LessonRecord[] =>
  SAMPLES.map((s, k) => ({ ...publicRecord(s, { asides: true }), id: `sample-${s.id}`, createdAt: now - k * 1000 }));

/** The id of the sample to open first. */
export const FIRST_SAMPLE = `sample-${SAMPLES[0].id}`;

/** The samples as an export bundle. */
export function sampleBundle(now = Date.now()) {
  const lessons = sampleLessons(now).map((r) => ({ ...r, folderId: SAMPLE_FOLDER.id }));
  return { format: 'unfold-lessons', version: 1, exportedAt: now, folders: [{ ...SAMPLE_FOLDER, createdAt: now }], lessons };
}

/** Saves the samples into the library (Tauri only); ones already there are left as they are. */
export async function addSamples(): Promise<{ added: number; skipped: number }> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke('import_samples', { bundle: sampleBundle() });
}
