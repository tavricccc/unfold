import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAgent, type AgentStore, type JsonObject } from '../app/electron/agent.ts';

function makeHarness(sidecarCode: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unfold-agent-test-'));
  const script = path.join(dir, 'fake-sidecar.cjs');
  fs.writeFileSync(script, sidecarCode, 'utf8');

  const records = new Map<string, JsonObject>();
  const rememberedRefs: string[] = [];
  const events: any[] = [];

  const store: AgentStore = {
    readRecord(id: string) {
      const rec = records.get(id);
      if (!rec) throw new Error(`missing record ${id}`);
      return structuredClone(rec);
    },
    writeRecord(id: string, rec: JsonObject) {
      records.set(id, structuredClone(rec));
    },
    rememberRef(p: string) {
      rememberedRefs.push(p);
    },
  };

  const agent = createAgent(dir, script, store, (ev) => {
    events.push(ev);
  });

  const waitFor = async (pred: () => boolean, timeoutMs = 4000) => {
    const start = Date.now();
    while (!pred()) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`timed out waiting for condition. events=${JSON.stringify(events)}`);
      }
      await new Promise((r) => setTimeout(r, 15));
    }
  };

  const cleanup = () => {
    agent.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };

  return { dir, script, records, rememberedRefs, events, store, agent, waitFor, cleanup };
}

test('start_lesson spawns sidecar with ELECTRON_RUN_AS_NODE and handles session/partial/lesson', async () => {
  const h = makeHarness(`
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      const nl = buf.indexOf('\\n');
      if (nl === -1) return;
      const req = JSON.parse(buf.slice(0, nl));
      process.stdout.write(JSON.stringify({ type: 'status', text: 'thinking' }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'session', id: 'sess-1', backend: 'claude' }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'partial', lesson: { title: 'Draft', steps: [] } }) + '\\n');
      process.stdout.write(JSON.stringify({
        type: 'lesson',
        lesson: {
          title: 'Intro',
          steps: [{ text: 'hello' }],
          _env: {
            runAsNode: process.env.ELECTRON_RUN_AS_NODE,
            trial: process.env.UNFOLD_TRIAL,
            lessonsDir: process.env.UNFOLD_LESSONS_DIR,
            cwd: process.cwd(),
            question: req.question,
          },
        },
        model: 'claude-sonnet',
        cost: { usd: 0.25, input: 10, output: 20, cacheRead: 1, cacheWrite: 2, session: 'sess-1', total: 0.25 },
      }) + '\\n');
      process.exit(0);
    });
  `);
  try {
    const id = h.agent.commands.start_lesson({ question: '  What is entropy?  ' });
    assert.match(id, /^[0-9a-f]+$/);
    assert.equal(h.records.get(id)?.status, 'generating');
    assert.equal(h.records.get(id)?.question, 'What is entropy?');
    assert.ok(h.events.some((e) => e.id === id && e.type === 'changed'));

    await h.waitFor(() => h.records.get(id)?.status === 'ready');

    const rec = h.records.get(id)!;
    assert.equal(rec.session, 'sess-1');
    assert.equal(rec.backend, 'claude');
    assert.equal(rec.draft, undefined);
    assert.equal(rec.model, 'claude-sonnet');
    assert.deepEqual(rec.cost, {
      usd: 0.25,
      input: 10,
      output: 20,
      cacheRead: 1,
      cacheWrite: 2,
      session: 'sess-1',
      total: 0.25,
    });
    assert.equal(rec.lesson._env.runAsNode, '1');
    assert.equal(rec.lesson._env.trial, '1');
    assert.equal(rec.lesson._env.lessonsDir, path.join(h.dir, 'lessons'));
    assert.equal(rec.lesson._env.cwd, path.join(h.dir, 'sessions'));
    assert.equal(rec.lesson._env.question, 'What is entropy?');

    assert.ok(h.events.some((e) => e.id === id && e.type === 'status' && e.text === 'thinking'));
    assert.ok(h.events.some((e) => e.id === id && e.type === 'partial' && e.more === false));
    assert.ok(h.events.some((e) => e.id === id && e.type === 'ready'));
  } finally {
    h.cleanup();
  }
});

test('askFirst -> ask -> answer_lesson -> lesson accumulates cost', async () => {
  const h = makeHarness(`
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      const nl = buf.indexOf('\\n');
      if (nl === -1) return;
      const req = JSON.parse(buf.slice(0, nl));
      if (req.answers) {
        process.stdout.write(JSON.stringify({
          type: 'lesson',
          lesson: { title: 'Answered', steps: [{ text: 'done' }] },
          model: 'm2',
          cost: { usd: 0.5, input: 1, output: 2, cacheRead: 0, cacheWrite: 0, session: 's', total: 0.75 },
        }) + '\\n');
      } else {
        process.stdout.write(JSON.stringify({
          type: 'ask',
          ask: { questions: [{ id: 'q1', prompt: 'level?' }] },
          model: 'm1',
          cost: { usd: 0.25, input: 1, output: 2, cacheRead: 0, cacheWrite: 0, session: 's', total: 0.25 },
        }) + '\\n');
      }
      process.exit(0);
    });
  `);
  try {
    const id = h.agent.commands.start_lesson({ question: 'Fourier', askFirst: true });
    await h.waitFor(() => h.records.get(id)?.status === 'asking');
    assert.equal(h.records.get(id)?.askFirst, true);

    h.agent.commands.answer_lesson({ id, answers: [{ id: 'q1', value: 'beginner' }] });
    await h.waitFor(() => h.records.get(id)?.status === 'ready');

    const rec = h.records.get(id)!;
    assert.deepEqual(rec.answers, [{ id: 'q1', value: 'beginner' }]);
    assert.equal(rec.model, 'm2');
    assert.deepEqual(rec.cost, {
      usd: 0.75,
      input: 2,
      output: 4,
      cacheRead: 0,
      cacheWrite: 0,
      session: 's',
      total: 0.75,
    });
  } finally {
    h.cleanup();
  }
});

test('start_lesson and continue_lesson normalize refs, merge newRefs, and carry pending metadata', async () => {
  const h = makeHarness(`
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      const nl = buf.indexOf('\\n');
      if (nl === -1) return;
      const req = JSON.parse(buf.slice(0, nl));
      if (!req.record) {
        process.stdout.write(JSON.stringify({
          type: 'lesson',
          lesson: { title: 'Ch1', steps: [{ text: 'a' }] },
          model: 'm',
          cost: { usd: 0.1 },
        }) + '\\n');
      } else {
        process.stdout.write(JSON.stringify({
          type: 'part',
          part: { mode: 'text', at: req.at, text: 'reply' },
          model: 'm',
          cost: { usd: 0.05 },
        }) + '\\n');
      }
      process.exit(0);
    });
  `);
  try {
    const f1 = path.join(h.dir, 'ref1.txt');
    const f2 = path.join(h.dir, 'ref2.txt');
    fs.writeFileSync(f1, 'one');
    fs.writeFileSync(f2, 'two');

    const id = h.agent.commands.start_lesson({ question: 'Read files', refs: [f1, f1] });
    await h.waitFor(() => h.records.get(id)?.status === 'ready');
    assert.equal(h.records.get(id)?.refs?.length, 1);
    assert.equal(h.rememberedRefs.length, 2);

    h.agent.commands.continue_lesson({
      id,
      question: 'Explain line 1',
      chapter: 0,
      step: 0,
      quote: '  important quote  ',
      refs: [f2],
    });
    await h.waitFor(() => !h.records.get(id)?.pending);

    const rec = h.records.get(id)!;
    assert.equal(rec.refs.length, 2);
    assert.equal(rec.more.length, 1);
    assert.equal(rec.more[0].quote, 'important quote');
    assert.equal(rec.more[0].atStep, 0);
    assert.equal(rec.more[0].refs.length, 1);
  } finally {
    h.cleanup();
  }
});

test('outline and continue_course advance course chapters', async () => {
  const h = makeHarness(`
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      const nl = buf.indexOf('\\n');
      if (nl === -1) return;
      const req = JSON.parse(buf.slice(0, nl));
      if (req.course) {
        process.stdout.write(JSON.stringify({
          type: 'part',
          part: { mode: 'chapter', course: true, lesson: { title: 'Ch2', steps: [{ text: 's2' }] } },
          model: 'm',
          cost: { usd: 0.2 },
        }) + '\\n');
      } else {
        process.stdout.write(JSON.stringify({
          type: 'outline',
          course: { title: 'Course', outline: [{ goal: 'Ch1' }, { goal: 'Ch2' }] },
          model: 'm',
          cost: { usd: 0.1 },
        }) + '\\n');
        process.stdout.write(JSON.stringify({
          type: 'lesson',
          lesson: { title: 'Ch1', steps: [{ text: 's1' }] },
          model: 'm',
          cost: { usd: 0.2 },
          next: { question: 'Ch2', at: 1 },
        }) + '\\n');
      }
      process.exit(0);
    });
  `);
  try {
    const id = h.agent.commands.start_lesson({ question: 'Big topic' });
    await h.waitFor(() => h.records.get(id)?.status === 'ready');
    assert.equal(h.records.get(id)?.course?.outline?.length, 2);
    assert.equal(h.records.get(id)?.pending?.course, true);

    // Simulate failed pending next chapter so continue_course can resume it
    const rec = h.store.readRecord(id);
    rec.pending = { question: 'Ch2', status: 'error', error: 'boom', course: true };
    h.store.writeRecord(id, rec);

    h.agent.commands.continue_course({ id });
    await h.waitFor(() => !h.records.get(id)?.pending);
    assert.equal(h.records.get(id)?.more?.length, 1);
    assert.equal(h.records.get(id)?.more?.[0]?.course, true);
  } finally {
    h.cleanup();
  }
});

test('ask_note and ask_retell append responses to the lesson record', async () => {
  const h = makeHarness(`
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      const nl = buf.indexOf('\\n');
      if (nl === -1) return;
      const req = JSON.parse(buf.slice(0, nl));
      if (req.note) {
        process.stdout.write(JSON.stringify({
          type: 'note',
          note: req.note,
          turn: { q: req.question, a: 'note answer' },
          model: 'm',
          cost: { usd: 0.05 },
        }) + '\\n');
      } else if (req.retell) {
        process.stdout.write(JSON.stringify({
          type: 'retell',
          retell: { part: 0, said: req.question, text: 'good job', sketches: [] },
          model: 'm',
          cost: { usd: 0.05 },
        }) + '\\n');
      }
      process.exit(0);
    });
  `);
  try {
    h.store.writeRecord('L1', {
      id: 'L1',
      question: 'Q',
      status: 'ready',
      step: 0,
      lesson: { title: 'T', steps: [{ text: 's' }] },
      notes: [{ id: 'n1', part: 0, k: 0, quote: 's' }],
    });

    assert.throws(() => h.agent.commands.ask_note({ id: 'L1', note: 'missing', question: 'hi' }), /找不到這則旁註/);

    h.agent.commands.ask_note({ id: 'L1', note: 'n1', question: 'why?' });
    await h.waitFor(() => !h.records.get('L1')?.pending);
    assert.equal(h.records.get('L1')?.notes[0].talk[0].a, 'note answer');

    h.agent.commands.ask_retell({ id: 'L1', chapter: 0, part: 0, said: 'in my words' });
    await h.waitFor(() => !h.records.get('L1')?.pending);
    assert.equal(h.records.get('L1')?.retells.length, 1);
    assert.match(h.records.get('L1')?.retells[0].id, /^r[0-9a-f]+$/);
    assert.equal(h.records.get('L1')?.retells[0].text, 'good job');
  } finally {
    h.cleanup();
  }
});

test('regenerate_chapter replaces chapter, refiles quiz/review, drops chapter notes, and clamps step', async () => {
  const h = makeHarness(`
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      const nl = buf.indexOf('\\n');
      if (nl === -1) return;
      const req = JSON.parse(buf.slice(0, nl));
      process.stdout.write(JSON.stringify({
        type: 'replace',
        replacePart: req.regenerate.replacePart,
        lesson: { title: 'New Ch1', steps: [{ text: 'only one', scene: { kind: 'quiz' } }] },
        model: 'm-new',
        cost: { usd: 0.3, input: 3, output: 4, cacheRead: 0, cacheWrite: 0, total: 0.3 },
      }) + '\\n');
      process.exit(0);
    });
  `);
  try {
    h.store.writeRecord('L2', {
      id: 'L2',
      question: 'Q',
      status: 'ready',
      step: 5,
      lesson: {
        title: 'Old Ch1',
        steps: [
          { text: 'a', scene: { kind: 'html' } },
          { text: 'b', scene: { kind: 'quiz' } },
        ],
      },
      more: [
        { mode: 'extend', at: 0, steps: [{ text: 'c', scene: { kind: 'quiz' } }] },
        { mode: 'chapter', question: 'Q2', lesson: { title: 'Ch2', steps: [{ text: 'd', scene: { kind: 'quiz' } }] } },
      ],
      quiz: { '0-1': 'old-ch1', '0-2': 'ext', '1-0': 'ch2' },
      review: { '0-1': 'old-rev', '1-0': 'ch2-rev' },
      notes: [
        { id: 'n0', part: 0, k: 0, quote: 'a' },
        { id: 'n2', part: 2, k: 0, quote: 'd' },
      ],
    });

    h.agent.commands.regenerate_chapter({ id: 'L2', chapter: 0, instruction: 'shorter' });
    await h.waitFor(() => !h.records.get('L2')?.pending);

    const rec = h.records.get('L2')!;
    assert.equal(rec.lesson.title, 'New Ch1');
    assert.equal(rec.model, 'm-new');
    // Old 0-1 dropped; extension shifted from 0-2 -> 0-1; chapter 2 stayed 1-0
    assert.deepEqual(rec.quiz, { '0-1': 'ext', '1-0': 'ch2' });
    assert.deepEqual(rec.review, { '1-0': 'ch2-rev' });
    // Note on part 0 dropped; note on part 2 kept
    assert.deepEqual(rec.notes.map((n: any) => n.id), ['n2']);
    // Total steps is now 3 (1 + 1 + 1), so step clamped from 5 to 2
    assert.equal(rec.step, 2);
  } finally {
    h.cleanup();
  }
});

test('visual-trial event and trial_result round-trip over sidecar stdin/stdout', async () => {
  const h = makeHarness(`
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      let nl = buf.indexOf('\\n');
      while (nl !== -1) {
        const msg = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (msg.type === 'trial-result') {
          process.stdout.write(JSON.stringify({
            type: 'lesson',
            lesson: { title: 'After trial', problems: msg.problems, steps: [] },
            model: 'm',
            cost: { usd: 0.1 },
          }) + '\\n');
          process.exit(0);
        } else {
          process.stdout.write(JSON.stringify({
            type: 'trial',
            trial: 42,
            widget: { kind: 'html' },
            count: 1,
          }) + '\\n');
        }
        nl = buf.indexOf('\\n');
      }
    });
  `);
  try {
    const id = h.agent.commands.start_lesson({ question: 'Draw graph' });
    await h.waitFor(() => h.events.some((e) => e.id === id && e.type === 'visual-trial'));

    const trialEv = h.events.find((e) => e.type === 'visual-trial');
    assert.equal(trialEv.trial, 42);
    assert.equal(trialEv.count, 1);

    h.agent.commands.trial_result({ id, trial: 42, problems: ['clip'] });
    await h.waitFor(() => h.records.get(id)?.status === 'ready');
    assert.deepEqual(h.records.get(id)?.lesson?.problems, ['clip']);
  } finally {
    h.cleanup();
  }
});

test('cancel_lesson kills sidecar, marks error, and suppresses close failure', async () => {
  const h = makeHarness(`
    process.stdin.resume();
    setTimeout(() => {}, 30000);
  `);
  try {
    const id = h.agent.commands.start_lesson({ question: 'Long task' });
    h.agent.commands.cancel_lesson({ id });

    const rec = h.records.get(id)!;
    assert.equal(rec.status, 'error');
    assert.equal(rec.error, '你停止了這次生成');

    await new Promise((r) => setTimeout(r, 100));
    const errs = h.events.filter((e) => e.id === id && e.type === 'error');
    assert.equal(errs.length, 1);
    assert.throws(() => h.agent.commands.cancel_lesson({ id }), /不在生成/);
  } finally {
    h.cleanup();
  }
});

test('retry_lesson retries error record and sidecar exit without result fails gracefully', async () => {
  const h = makeHarness(`
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
      const nl = buf.indexOf('\\n');
      if (nl === -1) return;
      const req = JSON.parse(buf.slice(0, nl));
      if (req.question === 'crash') {
        process.stderr.write('kaboom\\n');
        process.exit(1);
      }
      process.stdout.write(JSON.stringify({
        type: 'lesson',
        lesson: { title: 'Recovered', steps: [] },
        model: 'm',
        cost: { usd: 0.1 },
      }) + '\\n');
      process.exit(0);
    });
  `);
  try {
    const id = h.agent.commands.start_lesson({ question: 'crash' });
    await h.waitFor(() => h.records.get(id)?.status === 'error');
    assert.match(h.records.get(id)?.error, /kaboom/);

    const r = h.store.readRecord(id);
    r.question = 'ok now';
    h.store.writeRecord(id, r);
    h.agent.commands.retry_lesson({ id });
    await h.waitFor(() => h.records.get(id)?.status === 'ready');
    assert.equal(h.records.get(id)?.lesson?.title, 'Recovered');
  } finally {
    h.cleanup();
  }
});

test('install_backend and login_backend reject unsupported backends', async () => {
  const h = makeHarness('process.exit(0);');
  try {
    await assert.rejects(() => h.agent.commands.install_backend({ backend: 'nope' }), /不支援的引擎/);
    assert.throws(() => h.agent.commands.login_backend({ backend: 'nope' }), /不支援的引擎/);
  } finally {
    h.cleanup();
  }
});
