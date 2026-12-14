// Builds demo/lessons.json, the lessons the demo build plays, from lessons made in the app.
//   bun tools/demo.ts <lessons folder | exported .json> [lesson id ...]
// With no ids it takes every finished lesson. Each is stripped of the author's paths, session,
// settings and quiz answers (src/publicRecord.ts) before it is written.
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LessonRecord } from '../src/lesson';
import { publicRecord } from '../src/publicRecord';

const [src, ...ids] = process.argv.slice(2);
if (!src) {
  console.error('usage: bun tools/demo.ts <lessons folder | exported .json> [lesson id ...]');
  process.exit(1);
}

const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
let all: LessonRecord[];
if (statSync(src).isDirectory()) {
  all = readdirSync(src).filter((f) => f.endsWith('.json')).flatMap((f) => {
    try { const r = read(join(src, f)); return r?.id && r?.question ? [r] : []; } catch { console.warn(`skipped ${f}: not JSON`); return []; }
  });
} else {
  const v = read(src);
  all = v?.format === 'unfold-lessons' ? v.lessons : v?.id ? [v] : [];
}

const missing = ids.filter((id) => !all.some((r) => r.id === id));
if (missing.length) {
  console.error(`not found: ${missing.join(', ')}`);
  process.exit(1);
}
const picked = (ids.length ? ids.map((id) => all.find((r) => r.id === id)!) : all)
  .filter((r) => r.status === 'ready' && r.lesson);
if (!picked.length) {
  console.error('no finished lessons to put in the demo');
  process.exit(1);
}

const out = fileURLToPath(new URL('../demo', import.meta.url));
mkdirSync(out, { recursive: true });
const lessons = picked.map(publicRecord).sort((a, b) => b.createdAt - a.createdAt);
writeFileSync(join(out, 'lessons.json'), JSON.stringify({ format: 'unfold-lessons', version: 1, lessons }, null, 2));
console.log(`wrote ${lessons.length} lesson(s) to demo/lessons.json`);
for (const r of lessons) console.log(`  ${r.id}  ${r.customTitle ?? r.course?.title ?? r.lesson?.title ?? r.question}`);
