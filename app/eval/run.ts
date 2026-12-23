// Runs an eval set through the sidecar, each case in a fresh session of its own, and saves every
// answer with its cost, time, tools used and any repair. Spends the Claude account's usage.
// Usage: bun eval/run.ts <outDir> [--set cases|questions] [--only id,id] [--model m] [--effort e]
//                        [--jobs n] [--agent path/to/sidecar/agent.ts]
// --agent runs another version of the sidecar (a worktree of an older commit) on the same cases.
// A course stops after its first chapter. Asking the learner first counts as an answer, not a failure.
import fs from 'fs';
import path from 'path';
import { parseArgs } from 'util';
import type { Cost, Lesson, Part, QuizQuestion } from '../src/lesson.ts';
import { answerText } from '../src/quiz.ts';
import { CASES, type Case } from './cases.ts';

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    set: { type: 'string', default: 'cases' }, only: { type: 'string' },
    model: { type: 'string', default: 'claude-opus-5-6' }, effort: { type: 'string', default: 'low' },
    jobs: { type: 'string', default: '2' }, agent: { type: 'string', default: path.join(import.meta.dir, '..', 'sidecar', 'agent.ts') },
  },
});
const [outArg] = positionals;
if (!outArg) throw new Error('give a folder to save the answers in');
const out = path.resolve(outArg);
const agent = path.resolve(opt.agent);

const SETS: Record<string, () => Case[]> = {
  cases: () => CASES,
  questions: () => (JSON.parse(fs.readFileSync(path.join(import.meta.dir, 'questions.json'), 'utf8')) as string[]).map((question, i) => ({ id: `q${i}`, question, look: '' })),
};
if (!SETS[opt.set]) throw new Error(`no set "${opt.set}"`);
const all = SETS[opt.set]();
const only = opt.only?.split(',');
const missing = only?.filter((id) => !all.some((c) => c.id === id));
if (missing?.length) throw new Error(`no case ${missing.join(', ')}`);
const queue = all.filter((c) => !only || only.includes(c.id));

/** Words that point outside a question, which its later review does not show. Candidates to read, not proof. */
const OUTSIDE = /[上下]圖|圖中|如圖|此圖|這張圖|[上前]一題|剛才|剛剛|上述|前面|上面/;
const TOOLS: [string, string][] = [['驗算數字', 'calculate'], ['學習紀錄', 'get_progress'], ['前面寫過', 'read_chapter'], ['網路上查', 'WebSearch'], ['網頁內容', 'WebFetch']];

interface Event { type: string; text?: string; message?: string; cost?: Cost; lesson?: Lesson; part?: Part; ask?: unknown; course?: unknown; model?: string }
const ENDS = ['lesson', 'part', 'ask', 'error'];

async function one(c: Case) {
  const t0 = Date.now();
  const cwd = path.join(out, c.id);
  const lessons = path.join(cwd, 'lessons');
  fs.mkdirSync(lessons, { recursive: true });
  for (const r of c.library ?? []) fs.writeFileSync(path.join(lessons, `${r.id}.json`), JSON.stringify(r));
  const p = Bun.spawn([process.execPath, agent], { cwd, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', env: { ...process.env, UNFOLD_LESSONS_DIR: lessons } });
  p.stdin.write(JSON.stringify({ question: c.question, model: opt.model, effort: opt.effort, record: c.record, ...(c.record ? { at: 0, step: 1 } : {}) }));
  p.stdin.end();
  const stderr = new Response(p.stderr).text();
  const events: Event[] = [];
  let buf = '', end: Event | undefined;
  const decoder = new TextDecoder();
  for await (const chunk of p.stdout) {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop()!;
    for (const l of lines) if (l) events.push(JSON.parse(l));
    end = events.find((e) => ENDS.includes(e.type));
    if (end) break;
  }
  if (end?.type === 'lesson' && events.some((e) => e.type === 'outline')) p.kill();
  await p.exited;
  const err = await stderr;

  const lesson = end?.lesson ?? end?.part?.lesson;
  const steps = lesson?.steps ?? end?.part?.steps ?? [];
  const questions: QuizQuestion[] = steps.flatMap((s) => s.scene?.quiz?.questions ?? []);
  const usd = events.reduce((sum, e) => sum + (e.cost?.usd ?? 0), 0);
  const res = {
    id: c.id, question: c.question, look: c.look, ms: Date.now() - t0,
    model: end?.model, ok: !!end && end.type !== 'error', error: end ? end.message : err.slice(-1000) || 'ended without an answer',
    outcome: events.some((e) => e.type === 'outline') ? 'course' : end?.part?.mode ?? end?.type,
    visuals: steps.flatMap((s) => (s.scene ? [s.scene.kind] : [])),
    tools: TOOLS.filter(([said]) => events.some((e) => e.type === 'status' && e.text?.includes(said))).map(([, name]) => name),
    repair: err.match(/repairing: .*/)?.[0],
    outside: questions.filter((q) => OUTSIDE.test(q.prompt)).map((q) => q.prompt),
    key: questions.map((q) => ({ prompt: q.prompt, options: q.options, answer: answerText(q), explanation: q.explanation })),
    usd, costs: events.flatMap((e) => (e.cost ? [e.cost] : [])),
    ask: end?.ask, outline: events.find((e) => e.type === 'outline')?.course, part: end?.part, lesson,
  };
  fs.writeFileSync(path.join(out, `${c.id}.json`), JSON.stringify(res, null, 2));
  console.log([
    res.ok ? 'ok  ' : 'FAIL', c.id.padEnd(12), res.outcome, res.visuals.join('+'), `${(res.ms / 1000).toFixed(0)}s`, `$${usd.toFixed(3)}`,
    res.tools.length ? `tools: ${res.tools.join(',')}` : 'no tools', `${questions.length} questions`,
    res.outside.length ? `CHECK ${res.outside.length} pointing outside` : '', res.repair ? 'repaired' : '', res.error ?? '',
  ].filter(Boolean).join('  '));
  return usd;
}

let total = 0;
await Promise.all(Array.from({ length: Number(opt.jobs) }, async () => { while (queue.length) total += await one(queue.shift()!); }));
console.log(`total $${total.toFixed(3)}`);
