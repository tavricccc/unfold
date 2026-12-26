// Checks for visual trial runs: scene walking, playableSteps with the trial predicate,
// and the sidecar NDJSON trial runner (reply, cache, timeout, EOF, disabled).
import { PassThrough } from 'node:stream';
import { playableSteps, trialScenes } from '../sidecar/check.ts';
import { createTrialRunner } from '../sidecar/trial.ts';
import type { Step, Widget } from '../src/lesson.ts';

let bad = 0;
const eq = (what: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    bad++;
    console.log(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  }
};

const html = (n: string): Widget => ({ kind: 'html', html: `<script>U.onStep(() => {}) /* ${n} */</script>` });
const jsx = (n: string): Widget => ({ kind: 'jsx', jsx: `function App(){return ${n}}`, js: `function App(){return ${n}}` });
const points: Widget = { kind: 'points', points: { items: [{ id: 'a', title: 'A' }] } };

// ---- trialScenes: scene walking ----
const single: Step[] = [
  { text: 's0', scene: html('a') },
  { text: 's1' },
  { text: 's2' },
];
eq('single html scene', trialScenes(single).map((t) => [t.widget.kind, t.count, t.where]), [['html', 3, '']]);

const mixed: Step[] = [
  { text: 's0', scene: html('a') },
  { text: 's1' },
  { text: 's2', scene: points, reveal: ['a'] },
  { text: 's3', scene: jsx('1') },
  { text: 's4' },
  { text: 's5', reuseScene: 0 },
];
eq('mixed scenes with reuseScene', trialScenes(mixed).map((t) => [t.widget.kind, t.count, t.where]), [
  ['html', 2, 'the scene opened at step 0: '],
  ['jsx', 2, 'the scene opened at step 3: '],
  ['html', 1, 'the scene opened at step 5: '],
]);

// extend continuing the last html scene counts its earlier steps too
const edited = html('edited');
const extSteps: Step[] = [
  { text: 'new0' },
  { text: 'new1' },
  { text: 'new2', scene: html('fresh') },
];
eq(
  'extend continuing last html scene + opening new',
  trialScenes(extSteps, { widget: edited, steps: [{ text: 'old0' }, { text: 'old1' }], scenes: [html('orig')] })
    .map((t) => [t.widget === edited ? 'edited' : t.widget.kind, t.count, t.where]),
  [
    ['edited', 4, ''],
    ['html', 1, 'the scene opened at step 2: '],
  ],
);

// extend continuing a non-code scene skips base and still checks reuseScene of an earlier html scene
eq(
  'extend continuing points then reusing html',
  trialScenes([{ text: 'p1' }, { text: 'back', reuseScene: 0 }], { widget: points, steps: [{ text: 'p0' }], scenes: [html('h0'), points] })
    .map((t) => [t.widget.kind, t.count, t.where]),
  [['html', 1, 'the scene opened at step 1: ']],
);

// ---- playableSteps with optional predicate ----
const streamSteps: Step[] = [
  { text: 's0', scene: html('one') },
  { text: 's1' },
  { text: 's2', scene: html('two') },
  { text: 's3' },
];
eq('predicate blocks untried html', playableSteps(streamSteps, true, () => false), 0);
eq('predicate allows first html only', playableSteps(streamSteps, true, (w) => w.html?.includes('one') ?? true), 2);
eq('predicate allows all html', playableSteps(streamSteps, true, () => true), 4);
eq('predicate not blocking plot', playableSteps([{ text: 's0', scene: { kind: 'plot', plot: { x: [0, 1], y: [0, 1], items: [] } } }, { text: 's1' }], true, (w) => w.kind !== 'html'), 2);

// ---- createTrialRunner: reply, cache, timeout, EOF, disabled, readRequest ----
{
  const input = new PassThrough();
  const sent: unknown[] = [];
  const runner = createTrialRunner({ input, enabled: () => true, emit: (o) => sent.push(o), timeoutMs: 200 });

  // readRequest reads line 1 without waiting for EOF
  const reqP = runner.readRequest();
  input.write('{"question":"hi"}\n');
  eq('readRequest with newline', await reqP, '{"question":"hi"}');

  // trial reply
  const t1 = runner.tryVisual(html('r1'), 2);
  eq('emitted trial event', sent, [{ type: 'trial', trial: 1, widget: html('r1'), count: 2 }]);
  input.write('{"type":"trial-result","trial":1,"problems":["boom at step 1"]}\n');
  eq('trial reply', await t1, ['boom at step 1']);

  // cached by source + count
  const t1Cached = await runner.tryVisual(html('r1'), 2);
  eq('trial cache hit', [t1Cached, sent.length], [['boom at step 1'], 1]);

  // different count triggers a new trial
  const t2 = runner.tryVisual(html('r1'), 3);
  eq('different count re-emits', sent.length, 2);
  input.write('{"type":"trial-result","trial":2,"problems":[]}\n');
  eq('second trial reply', await t2, []);

  runner.close();
}

{
  // eval/run.ts style: single JSON with no newline, then EOF
  const input = new PassThrough();
  const runner = createTrialRunner({ input, enabled: () => true, emit: () => {} });
  const reqP = runner.readRequest();
  input.end('{"question":"no-newline"}');
  eq('readRequest without newline on EOF', await reqP, '{"question":"no-newline"}');
  runner.close();
}

{
  // a chunk may end inside a Chinese character
  const input = new PassThrough();
  const runner = createTrialRunner({ input, enabled: () => true, emit: () => {} });
  const got = runner.readRequest();
  for (const byte of Buffer.from('{"question":"為什麼會下雨"}\n')) input.write(Buffer.from([byte]));
  eq('characters split between chunks', await got, '{"question":"為什麼會下雨"}');
  runner.close();
}

{
  // timeout resolves to [] and logs
  const input = new PassThrough();
  const logs: string[] = [];
  const runner = createTrialRunner({ input, enabled: () => true, emit: () => {}, timeoutMs: 30, log: (m) => logs.push(m) });
  const res = await runner.tryVisual(html('slow'), 1);
  eq('timeout returns []', [res, logs.length > 0], [[], true]);
  runner.close();
}

{
  // EOF resolves pending trials to []
  const input = new PassThrough();
  const runner = createTrialRunner({ input, enabled: () => true, emit: () => {}, timeoutMs: 5000 });
  const p = runner.tryVisual(html('eof'), 2);
  input.end();
  eq('EOF returns []', await p, []);
  runner.close();
}

{
  // disabled returns [] immediately without emitting
  const input = new PassThrough();
  const sent: unknown[] = [];
  const runner = createTrialRunner({ input, enabled: () => false, emit: (o) => sent.push(o) });
  eq('disabled returns []', [await runner.tryVisual(html('off'), 2), sent.length], [[], 0]);
  runner.close();
}

console.log(bad ? `${bad} failed` : 'trial checks ok');
if (bad) process.exit(1);
