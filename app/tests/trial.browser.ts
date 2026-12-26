// The trial run a visual goes through before a learner sees it (runtime.js), in headless Edge: it has
// to catch what is broken and stay silent about what is fine, since every alarm costs a new answer.
// Not part of `bun run check`, which needs no browser. Run: bun tests/trial.browser.ts
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { trialScenes } from '../sidecar/check.ts';
import { compiled } from '../sidecar/jsx.ts';
import { chaptersOf, sceneAt } from '../src/chapters.ts';
import type { LessonRecord, Widget } from '../src/lesson.ts';
import { openBrowser } from './browser.ts';
import { page } from './page.ts';

let bad = 0, ran = 0;
const b = await openBrowser(820, 560);
const jsx = (source: string): Widget => compiled({ kind: 'jsx', jsx: source });
const scene = (inside: string, before = '') => jsx(`${before}function App() { const step = useStep(); return <Scene w={400} h={240}>${inside}</Scene>; }`);
const html = (inside: string): Widget => ({ kind: 'html', html: inside });
/** `wants`: words of the one problem expected, or none. */
const check = async (name: string, w: Widget, count: number, wants?: RegExp) => {
  ran++;
  const found = await b.trial(page(w, [])!, count);
  if (!found || (wants ? !found.some((p) => wants.test(p)) : found.length)) { bad++; console.log('FAIL:', name, found); }
};

await check('a good page', html('<svg viewBox="0 0 400 200"><text x="40" y="60">Alpha</text><text x="40" y="130">Beta</text></svg>'), 3);
await check('a page that throws', html('<script>U.onStep((i) => { if (i === 2) throw new Error("boom"); })</script>'), 3, /step 2.*boom/i);
await check('throws while drawing', scene('<Label x={200} y={100}>{step === 1 ? step.a.b : "好"}</Label>'), 2, /step 1/i);
await check('uses something undefined', scene('<Label x={200} y={100}>{total}</Label>'), 1, /total/);
await check('text over text', scene('<Label x={200} y={100}>第一個標籤</Label><Label x={214} y={103}>第二個標籤</Label>'), 1, /overlaps/);
await check('text cut off', scene('<Label x={395} y={100} anchor="start">太長的標籤</Label>'), 1, /clipped/);
await check('text hidden by Show', scene('<Label x={200} y={100}>第一個標籤</Label><Show when={false}><Label x={204} y={103}>第二個標籤</Label></Show>'), 1);
await check('labels swapped between steps', scene('<Show when={step === 0}><Label x={200} y={100}>第一個標籤</Label></Show><Show when={step === 1}><Label x={204} y={103}>第二個標籤</Label></Show>'), 2);
await check('names of its own', jsx('function App() { const h = 240, w = 400, t = 1, U = 2; return <><Scene w={w} h={h}><Label x={w / 2} y={h / 2}>{h + t + U}</Label></Scene></>; }'), 2);
const own = join(import.meta.dir, 'visuals');
for (const f of readdirSync(own)) await check(f, jsx(readFileSync(join(own, f), 'utf8')), 3);

// the visuals written as code in the sample lessons, follow-ups included, are known to be good
for (const f of readdirSync(join(import.meta.dir, '../samples'))) {
  const chs = chaptersOf(JSON.parse(readFileSync(join(import.meta.dir, '../samples', f), 'utf8')) as LessonRecord);
  for (const [n, ch] of chs.entries()) {
    for (const [v, w] of ch.versions.entries()) {
      const count = ch.steps.filter((_, k) => sceneAt(ch, k).scene === sceneAt(ch, ch.from[v]).scene).length;
      for (const t of trialScenes([{ text: '', scene: w }])) await check(`${f} chapter ${n + 1}`, t.widget, count);
    }
  }
}
// a hidden window slows timers down, but the trial still has to finish and to see the same
await b.hide();
if (!(await b.evaluate('document.hidden'))) { bad++; console.log('FAIL: the page is not hidden'); }
await Bun.sleep(11_000);
const t0 = Date.now();
await check('good, while hidden', jsx(readFileSync(join(own, 'throw.jsx'), 'utf8')), 8);
await check('throws, while hidden', scene('<Label x={200} y={100}>{step === 6 ? step.a.b : "好"}</Label>'), 8, /step 6/i);
await check('text over text, while hidden', scene('<Label x={200} y={100}>第一個標籤</Label><Show when={step > 5}><Label x={214} y={103}>第二個標籤</Label></Show>'), 8, /step 6.*overlaps/);
if (Date.now() - t0 > 9000) { bad++; console.log('FAIL: slow while hidden', Date.now() - t0); }

await b.close();
console.log(bad ? `${bad} of ${ran} failed` : `trial run ok (${ran} visuals)`);
process.exit(bad ? 1 : 0);
