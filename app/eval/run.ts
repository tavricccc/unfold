// Runs an eval set through the sidecar, each case in a fresh session of its own, and saves every
// answer with its cost, time, tools used and any repair. Spends the Claude account's usage.
// Usage: bun eval/run.ts <outDir> [--set cases|courses|questions|visuals] [--only id,id] [--model m] [--effort e]
//                        [--jobs n] [--agent path/to/sidecar/agent.ts]
// --trial answers the sidecar's trial runs in headless Edge, as the app's window does.
// --agent runs another version of the sidecar (a worktree of an older commit) on the same cases.
// A course stops after its first chapter unless the case wants the whole of it, which also saves the
// lesson as the app stores it in <case>/record.json. Asking first counts as an answer, not a failure.
import fs from 'fs';
import path from 'path';
import { parseArgs } from 'util';
import type { Ask, Cost, Course, Lesson, LessonRecord, NoteTurn, Part, QuizQuestion, Retell, Widget } from '../src/lesson.ts';
import { answerText } from '../src/quiz.ts';
import { openBrowser } from '../tests/browser.ts';
import { page } from '../tests/page.ts';
import { CASES, COURSES, VISUALS, type Case } from './cases.ts';

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    set: { type: 'string', default: 'cases' }, only: { type: 'string' },
    model: { type: 'string', default: 'claude-opus-5-6' }, effort: { type: 'string', default: 'low' },
    jobs: { type: 'string', default: '2' }, trial: { type: 'boolean', default: false }, agent: { type: 'string', default: path.join(import.meta.dir, '..', 'sidecar', 'agent.ts') },
  },
});
const [outArg] = positionals;
if (!outArg) throw new Error('give a folder to save the answers in');
const out = path.resolve(outArg);
const agent = path.resolve(opt.agent);

const SETS: Record<string, () => Case[]> = {
  cases: () => CASES,
  courses: () => COURSES,
  visuals: () => VISUALS,
  questions: () => (JSON.parse(fs.readFileSync(path.join(import.meta.dir, 'questions.json'), 'utf8')) as string[]).map((question, i) => ({ id: `q${i}`, question, look: '' })),
};
if (!SETS[opt.set]) throw new Error(`no set "${opt.set}"`);
const all = SETS[opt.set]();
const only = opt.only?.split(',');
const missing = only?.filter((id) => !all.some((c) => c.id === id));
if (missing?.length) throw new Error(`no case ${missing.join(', ')}`);
const queue = all.filter((c) => !only || only.includes(c.id));

/** Words that point outside a question, which its later review does not show. Candidates to read, not proof. */
const OUTSIDE = /[上下]圖|圖中|如圖|此圖|[這一]張圖|[上前]一題|剛才|剛剛|上述|前面|上面/;
const TOOLS: [string, string][] = [['驗算數字', 'calculate'], ['學習紀錄', 'get_progress'], ['前面寫過', 'read_chapter'], ['網路上查', 'WebSearch'], ['網頁內容', 'WebFetch']];

interface Event { type: string; trial?: number; widget?: Widget; count?: number; found?: string[]; text?: string; message?: string; cost?: Cost; lesson?: Lesson; part?: Part; turn?: NoteTurn; retell?: Retell; ask?: Ask; course?: Course; model?: string; id?: string; next?: unknown; at?: number }
const ENDS = ['lesson', 'part', 'note', 'retell', 'ask', 'error'];

const browser = opt.trial ? await openBrowser(820, 560) : undefined;
let trials: Promise<unknown> = Promise.resolve();
/** Runs a visual as the app's hidden frame would, one at a time. */
const tryOut = (w: Widget, count: number): Promise<string[]> => {
  const run = trials.then(async () => (await browser!.trial(page(w, [])!, count)) ?? []);
  trials = run.catch(() => {});
  return run;
};

/** Runs the sidecar on one request until `done` says an event is the last one wanted. */
async function ask(req: object, cwd: string, lessons: string, done: (e: Event, events: Event[]) => boolean) {
  const t0 = Date.now();
  const p = Bun.spawn([process.execPath, agent], { cwd, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', env: { ...process.env, UNFOLD_LESSONS_DIR: lessons, ...(browser ? { UNFOLD_TRIAL: '1' } : {}) } });
  p.stdin.write(JSON.stringify({ model: opt.model, effort: opt.effort, ...req }) + '\n');
  if (browser) p.stdin.flush(); else p.stdin.end();
  const stderr = new Response(p.stderr).text();
  const events: Event[] = [];
  const decoder = new TextDecoder();
  let buf = '', end: Event | undefined;
  for await (const chunk of p.stdout) {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop()!;
    for (const l of lines) {
      if (!l) continue;
      const e: Event = { ...JSON.parse(l), at: Date.now() - t0 };
      events.push(e);
      if (e.type === 'trial') void tryOut(e.widget!, e.count!).then((problems) => { e.found = problems; p.stdin.write(JSON.stringify({ type: 'trial-result', trial: e.trial, problems }) + '\n'); p.stdin.flush(); });
    }
    end = events.find((e) => done(e, events));
    if (end) break;
  }
  // a course would go on writing chapters nobody reads
  if (end?.type === 'lesson' && events.some((e) => e.type === 'outline')) p.kill();
  await p.exited;
  return { events, end, err: await stderr };
}

/** The lesson as the app would have stored it, from the events of its runs. */
function recordOf(c: Case, events: Event[], started: number): LessonRecord {
  const first = events.find((e) => e.type === 'lesson');
  return {
    id: c.id, question: c.question, status: 'ready', createdAt: started, step: 0, lesson: first?.lesson, model: first?.model, cost: first?.cost ?? events.filter((e) => e.cost).pop()?.cost,
    more: events.flatMap((e) => (e.type === 'part' && e.part ? [{ ...e.part, model: e.model, cost: e.cost }] : [])),
    course: events.find((e) => e.type === 'outline')?.course, session: events.filter((e) => e.type === 'session').pop()?.id,
  };
}

async function one(c: Case) {
  const t0 = Date.now();
  const cwd = path.join(out, c.id);
  const lessons = path.join(cwd, 'lessons');
  fs.mkdirSync(lessons, { recursive: true });
  for (const r of c.library ?? []) fs.writeFileSync(path.join(lessons, `${r.id}.json`), JSON.stringify(r));
  const done = (e: Event) => (c.whole ? ENDS.includes(e.type) && !e.next : ENDS.includes(e.type));
  let { events, end, err } = await ask({ question: c.question, record: c.record, ...(c.record ? { at: 0, step: 1 } : {}), ...c.beside }, cwd, lessons, done);
  const asked = end?.ask;
  if (c.whole && asked) {
    const answers = asked.questions.map((q) => ({ question: q.text, answer: q.options[0] }));
    const more = await ask({ question: c.question, record: { ...recordOf(c, events, t0), ask: asked }, answers }, cwd, lessons, done);
    const wait = events[events.length - 1].at ?? 0;
    events = [...events, ...more.events.map((e) => ({ ...e, at: (e.at ?? 0) + wait }))];
    end = more.end; err += more.err;
  }
  if (c.whole) fs.writeFileSync(path.join(cwd, 'record.json'), JSON.stringify(recordOf(c, events, t0), null, 2));

  const written = events.flatMap((e) => (e.type === 'lesson' || e.type === 'part' ? [{ at: e.at, lesson: e.lesson ?? e.part?.lesson, steps: e.lesson?.steps ?? e.part?.lesson?.steps ?? e.part?.steps ?? [] }] : []));
  const lesson = written[0]?.lesson;
  const steps = written.flatMap((w) => w.steps);
  const questions: QuizQuestion[] = steps.flatMap((s) => s.scene?.quiz?.questions ?? []);
  const usd = events.reduce((sum, e) => sum + (e.cost?.usd ?? 0), 0);
  const res = {
    id: c.id, question: c.question, look: c.look, ms: Date.now() - t0,
    model: end?.model, ok: !!end && end.type !== 'error', error: end ? end.message : err.slice(-1000) || 'ended without an answer',
    outcome: events.some((e) => e.type === 'outline') ? 'course' : end?.part?.mode ?? end?.type,
    visuals: steps.flatMap((s) => (s.scene ? [s.scene.kind] : [])),
    tools: TOOLS.filter(([said]) => events.some((e) => e.type === 'status' && e.text?.includes(said))).map(([, name]) => name),
    repair: err.match(/repairing: .*/)?.[0],
    log: err.slice(-1500), trials: events.flatMap((e) => (e.type === 'trial' ? [{ at: e.at, kind: e.widget!.kind, count: e.count, found: e.found }] : [])),
    code: steps.flatMap((s) => { const src = s.scene?.jsx ?? s.scene?.html; return src ? [{ kind: s.scene!.kind, chars: src.length }] : []; }),
    outside: questions.filter((q) => OUTSIDE.test(q.prompt)).map((q) => q.prompt),
    key: questions.map((q) => ({ prompt: q.prompt, options: q.options, answer: answerText(q), explanation: q.explanation })),
    usd, costs: events.flatMap((e) => (e.cost ? [e.cost] : [])),
    chapters: written.map((w) => ({ title: w.lesson?.title, doneAt: w.at, steps: w.steps.length, chars: w.steps.reduce((n, s) => n + s.text.length, 0), questions: w.steps.flatMap((s) => s.scene?.quiz?.questions ?? []).length })),
    firstShown: events.find((e) => e.type === 'partial' || e.type === 'ask' || e.type === 'outline')?.at,
    ask: asked, outline: events.find((e) => e.type === 'outline')?.course, part: end?.part, turn: end?.turn, retell: end?.retell, lesson,
  };
  fs.writeFileSync(path.join(out, `${c.id}.json`), JSON.stringify(res, null, 2));
  console.log([
    res.ok ? 'ok  ' : 'FAIL', c.id.padEnd(12), res.outcome, res.visuals.join('+'), `${(res.ms / 1000).toFixed(0)}s`, `$${usd.toFixed(3)}`,
    res.tools.length ? `tools: ${res.tools.join(',')}` : 'no tools', `${questions.length} questions`,
    res.outside.length ? `CHECK ${res.outside.length} pointing outside` : '', res.repair ? 'repaired' : '', ...res.code.map((c) => `${c.kind} ${c.chars}`), res.trials.length ? `${res.trials.length} trials` : '', res.error ?? '',
  ].filter(Boolean).join('  '));
  return usd;
}

let total = 0;
await Promise.all(Array.from({ length: Number(opt.jobs) }, async () => { while (queue.length) { const usd = await one(queue.shift()!); total += usd; } }));
await browser?.close();
console.log(`total $${total.toFixed(3)}`);
