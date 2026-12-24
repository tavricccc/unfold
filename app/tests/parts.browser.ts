// Uses the jsx parts the way a learner does, in headless Edge: steps, dragging, keys, controls.
// Not part of `bun run check`, which needs no browser. Run: bun tests/parts.browser.ts
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SYSTEM_PROMPT } from '../sidecar/prompt.ts';
import { compiled, jsxProblems } from '../sidecar/jsx.ts';
import { openBrowser } from './browser.ts';
import { page } from './page.ts';

let bad = 0;
const ok = (cond: boolean, what: string, got?: unknown) => { if (!cond) { bad++; console.log('FAIL:', what, got ?? ''); } };
const near = (a: number, b: number, by: number) => Math.abs(a - b) <= by;
const source = (n: string) => readFileSync(join(import.meta.dir, 'visuals', n), 'utf8');
const b = await openBrowser();
const show = async (jsx: string) => {
  const problems = jsxProblems(jsx);
  ok(!problems.length, 'compiles', problems);
  await b.open(page(compiled({ kind: 'jsx', jsx }), [])!);
};
const at = (sel: string) => b.evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`) as Promise<[number, number]>;
const slider = () => b.evaluate(`+document.querySelector('.x-sl input').value`) as Promise<number>;
const errors = () => b.evaluate('errors') as Promise<string[]>;

// every example runs through its steps without an error
for (const f of readdirSync(join(import.meta.dir, 'visuals'))) {
  await show(source(f));
  for (const k of [0, 1, 2, 1, 2]) { await b.step(k, true); await Bun.sleep(80); }
  ok(!(await errors()).length, `${f} runs`, await errors());
  ok((await b.evaluate(`document.querySelectorAll('.x-app svg').length`)) > 0, `${f} draws`);
}
// so does the example Claude is shown, whose graph is dragged by its point
const example = /Example \(three steps; the shape[^\n]*\n`([\s\S]*?)`\n/.exec(SYSTEM_PROMPT)![1];
await show(example);
await b.step(1, true);
await Bun.sleep(300);
const mid = await slider();
ok(mid > 2 && mid < 8, 'numbers glide between steps', mid);
await b.until(`+document.querySelector('.x-sl input').value === 8`);
ok(near(await slider(), 8, 0.01), 'and arrive', await slider());
let p = await at('.x-knob');
await b.drag(p, [p[0] - 120, p[1] + 60]);
const dragged = await slider();
ok(dragged < 7 && dragged > 2, 'dragging the point moves the slider', dragged);
await b.key('ArrowLeft');
ok((await slider()) < dragged, 'arrow keys move the point', await slider());
await b.step(2, true);
await b.drag(await at('.x-knob'), [p[0], p[1]]);
const held = await slider();
await Bun.sleep(900);
ok(near(await slider(), held, 0.001), 'the learner\'s change is not undone by a running step', [held, await slider()]);
await b.step(2, false); await b.step(1, false); await Bun.sleep(80);
ok(near(await slider(), 8, 0.01), 'the next step takes over again', await slider());
ok(!(await errors()).length, 'the prompt\'s example runs', await errors());

await show(source('throw.jsx'));
const range = () => b.evaluate(`document.querySelector('.x-val b').textContent`) as Promise<string>;
const before = await range();
await b.evaluate(`document.querySelectorAll('.x-seg button')[1].click()`);
await Bun.sleep(60);
ok((await range()) !== before && (await b.evaluate(`document.querySelectorAll('.x-seg button')[1].getAttribute('aria-pressed')`)) === 'true', 'a choice changes the picture', await range());
await b.evaluate(`document.querySelector('.x-sl input').focus()`);
await b.key('ArrowRight');
ok((await slider()) === 46, 'keys move the slider', await slider());

await show(source('moon.jsx'));
p = await at('.x-drag > circle');
await b.drag(p, [p[0] - 140, p[1] + 150]);
const moved = await at('.x-drag > circle');
ok(moved[0] < p[0] - 100, 'a drawn thing can be dragged along its path', [p, moved]);

await show(source('mixed.jsx'));
const pts = () => b.evaluate(`document.querySelector('.x-scene path').getAttribute('d')`);
const still = await pts();
await b.evaluate(`document.querySelectorAll('.x-btn')[0].click()`);
ok(await b.until(`document.querySelector('.x-scene path').getAttribute('d') !== ${JSON.stringify(still)}`) as boolean, 'the clock runs once it is turned on');

// a broken visual says so, and only once it breaks
await show('const S=[{a:{b:1}},{}]; function App(){const [v]=useSteps(S);return <Scene><Label x={1} y={1}>{v.a.b}</Label></Scene>}');
ok(!(await errors()).length, 'step 0 is fine', await errors());
await b.step(1, false); await Bun.sleep(100);
ok((await errors()).length > 0, 'an error while drawing is reported');

await b.close();
console.log(bad ? `${bad} failed` : 'parts checks ok');
process.exit(bad ? 1 : 0);
