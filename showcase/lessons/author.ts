// Writes the sample lessons the app and the web demo ship with (app/samples/<id>.json), one request
// at a time through the real sidecar, as a learner would: ask, follow up, mark words, tell back.
// Spends the Claude account's usage. A lesson is read between requests, so notes quote real words.
//   bun showcase/lessons/author.ts new    <id> <question>
//   bun showcase/lessons/author.ts ask    <id> <question> [--at chapter] [--step n] [--quote words]
//   bun showcase/lessons/author.ts note   <id> <question> --quote words [--part n --k n]   (again with --note id)
//   bun showcase/lessons/author.ts mark   <id> --quote words
//   bun showcase/lessons/author.ts retell <id> <what the learner said> [--at chapter] [--keep]
//   bun showcase/lessons/author.ts redo   <id> <what to change> [--at chapter]
//   bun showcase/lessons/author.ts read   <id>
// Any of them: [--model m] [--effort e]
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseArgs } from 'util';
import { lessonProblems } from '../../app/sidecar/check.ts';
import { chaptersOf, itemsOf, type Item } from '../../app/src/chapters.ts';
import type { LessonRecord, Note } from '../../app/src/lesson.ts';
import { stripRich } from '../../app/src/rich.tsx';

const { values: opt, positionals: [verb, id, said] } = parseArgs({
  allowPositionals: true,
  options: {
    at: { type: 'string' }, step: { type: 'string' }, quote: { type: 'string' }, part: { type: 'string' }, k: { type: 'string' }, note: { type: 'string' },
    keep: { type: 'boolean' },
    model: { type: 'string', default: 'claude-opus-5-6' }, effort: { type: 'string', default: 'medium' },
  },
});
if (!verb || !/^[A-Za-z0-9-]{1,64}$/.test(id ?? '')) throw new Error('usage: see the top of this file');
const app = path.join(import.meta.dir, '..', '..', 'app');
const file = path.join(app, 'samples', `${id}.json`);
const load = (): LessonRecord => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (r: LessonRecord) => fs.writeFileSync(file, `${JSON.stringify(r, null, 1)}\n`);
const num = (v?: string) => (v == null ? undefined : Number(v));

type Event = { type: string } & Record<string, any>;
/** One request to the sidecar; every event it sends is handed over as it comes. */
async function send(req: object, on: (e: Event) => void) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'unfold-author-'));
  const p = Bun.spawn([process.execPath, path.join(app, 'sidecar', 'agent.ts')], {
    cwd: work, stdin: 'pipe', stdout: 'pipe', stderr: 'inherit', env: { ...process.env, UNFOLD_LESSONS_DIR: work },
  });
  p.stdin.write(JSON.stringify({ model: opt.model, effort: opt.effort, ...req }));
  p.stdin.end();
  const decoder = new TextDecoder();
  let buf = '', failed = '';
  for await (const chunk of p.stdout) {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop()!;
    for (const l of lines) if (l) { const e = JSON.parse(l); if (e.type === 'error') failed = e.message; else on(e); }
  }
  await p.exited;
  if (failed) throw new Error(failed);
}

/** The step that has these words, and where in its shown text they are. */
function place(rec: LessonRecord, quote: string): Pick<Note, 'part' | 'k' | 'start' | 'end'> {
  const seen: Record<number, number> = {};
  for (const it of itemsOf(chaptersOf(rec))) {
    const k = seen[it.part] = (seen[it.part] ?? -1) + 1;
    if (opt.part != null && (it.part !== num(opt.part) || (opt.k != null && k !== num(opt.k)))) continue;
    const at = stripRich(it.text).indexOf(quote);
    if (at >= 0) return { part: it.part, k, start: at, end: at + quote.length };
    if (opt.k != null) return { part: it.part, k };
  }
  throw new Error(`no step says 「${quote}」`);
}

function read(rec: LessonRecord) {
  for (const [c, ch] of chaptersOf(rec).entries()) {
    console.log(`\n## ${c + 1}. ${ch.title}  [${ch.versions.map((v) => v.kind).join(', ')}]`);
    for (const it of ch.items) console.log(`${it.part}/${it.version} ${it.text}${ch.tasks[it.local] ? `  ⟨${ch.tasks[it.local]}⟩` : ''}`);
  }
  for (const l of [rec.lesson, ...(rec.more ?? []).map((p) => p.lesson)]) if (l) for (const p of lessonProblems(l)) console.log(`PROBLEM ${l.title}: ${p}`);
  for (const n of rec.notes ?? []) console.log(`\nnote ${n.id} 「${n.quote}」 @${n.part}/${n.k}`, ...(n.talk ?? []).map((t) => `\n  Q ${t.q}\n  A ${t.a}${t.sketch ? ' [sketch]' : ''}`));
  for (const r of rec.retells ?? []) console.log(`\nretell ${r.id} kept=${!!r.kept} 「${r.said}」\n  ${r.text}\n  ${r.sketches.map((s) => s.title ?? s.alt).join(' → ')}`);
}

const t0 = Date.now();
if (verb === 'new') {
  let rec: LessonRecord = { id, question: said, status: 'ready', createdAt: t0, step: 0 };
  const take = (e: Event) => {
    if (e.type === 'session') rec.session = e.id;
    if (e.type === 'outline') rec.course = e.course;
    if (e.type === 'lesson') Object.assign(rec, { lesson: e.lesson, model: e.model, cost: e.cost });
    if (e.type === 'part') rec.more = [...(rec.more ?? []), { ...e.part, model: e.model, cost: e.cost }];
    if (e.type === 'ask') rec.ask = e.ask;
    if (rec.lesson) save(rec);
  };
  await send({ question: said }, take);
  if (!rec.lesson && rec.ask) {
    const answers = rec.ask.questions.map((q) => ({ question: q.text, answer: q.options[0] }));
    console.log('asked first:', JSON.stringify(answers));
    await send({ question: said, record: rec, answers }, take);
    delete rec.ask;
    save(rec);
  }
} else if (verb === 'ask') {
  const rec = load();
  await send({ question: said, record: rec, at: num(opt.at), step: num(opt.step), quote: opt.quote }, (e) => {
    if (e.type === 'session') rec.session = e.id;
    if (e.type === 'part') { rec.more = [...(rec.more ?? []), { ...e.part, ...(opt.quote ? { quote: opt.quote } : {}), model: e.model, cost: e.cost }]; save(rec); }
  });
} else if (verb === 'note' || verb === 'mark') {
  const rec = load();
  let note = rec.notes?.find((n) => n.id === opt.note);
  if (!note) {
    if (!opt.quote) throw new Error('give the words with --quote');
    note = { id: `n${(rec.notes?.length ?? 0) + 1}`, ...place(rec, opt.quote), quote: opt.quote, at: t0 };
    rec.notes = [...(rec.notes ?? []), note];
  }
  if (verb === 'note') {
    await send({ question: said, record: rec, note: note.id }, (e) => {
      if (e.type === 'note') note.talk = [...(note.talk ?? []), { ...e.turn, model: e.model, cost: e.cost, at: t0 }];
    });
  }
  save(rec);
} else if (verb === 'retell') {
  const rec = load();
  await send({ question: said, record: rec, at: num(opt.at) ?? 0, retell: true }, (e) => {
    if (e.type === 'retell') rec.retells = [...(rec.retells ?? []), { id: `r${(rec.retells?.length ?? 0) + 1}`, ...e.retell, ...(opt.keep ? { kept: true } : {}), model: e.model, cost: e.cost, at: t0 }];
  });
  save(rec);
} else if (verb === 'redo') {
  const rec = load();
  const chapter = num(opt.at) ?? 0;
  const part = chaptersOf(rec)[chapter].part;
  await send({ question: rec.question, record: rec, regenerate: { chapter, replacePart: part, instruction: said } }, (e) => {
    if (e.type !== 'replace') return;
    if (part === 0) Object.assign(rec, { lesson: e.lesson, model: e.model, cost: e.cost });
    else Object.assign(rec.more![part - 1], { lesson: e.lesson, model: e.model, cost: e.cost });
    save(rec);
  });
} else if (verb !== 'read') throw new Error(`no "${verb}"`);
console.log(`${verb} ${id} ${((Date.now() - t0) / 1000).toFixed(0)}s`);
read(load());
