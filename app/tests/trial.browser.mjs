// Runs headless Edge over synthetic html visuals and the html visuals in app/samples/*.json
// using the real kit runtime inside an 820x560 sandboxed iframe, to verify trial error and layout checks.
// Uses a local HTTP server + real-time headless Edge (no --virtual-time-budget) so sandboxed iframe
// timers and postMessage behave exactly as in the desktop app.
// Usage: node tests/trial.browser.mjs
import fs from 'fs';
import http from 'http';
import path from 'path';
import { spawn } from 'child_process';

const app = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..');
const answerJs = fs.readFileSync(path.join(app, 'src/kit/answer.js'), 'utf8');
const runtimeJs = fs.readFileSync(path.join(app, 'src/kit/runtime.js'), 'utf8');
const iconsSrc = fs.readFileSync(path.join(app, 'src/kit/icons.ts'), 'utf8');
const icons = iconsSrc.slice(iconsSrc.indexOf('{', iconsSrc.indexOf('ICONS')), iconsSrc.lastIndexOf('};') + 1);
const edge = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
].find((p) => fs.existsSync(p));
if (!edge) {
  console.error('no headless Edge/Chrome found');
  process.exit(1);
}

const vars = '--fg:#1f3038;--fg-2:#4a5c64;--fg-3:#66767e;--fg-4:#9aa8ae;--line:#dde5e9;--line-2:#c9d4d9;--sub:#e9eff2;--bg:#f0f4f6;--raise:#ffffff;--hover:#e3eaee;--acc:#c4521b;--acc-soft:#f8e6dc;--acc-ink:#9c3f12;--acc-fg:#fff;--done:#1f3038;--danger:#b42318;--sans:system-ui;--mono:ui-monospace;--para-fs:15px;--para-lh:1.6';
const isolate = (h) => h.replace(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi, (all, a = '', c) => (/\bsrc\s*=|type\s*=\s*["']?module/i.test(a) ? all : `<script${a}>{\n${c}\n}</script>`));
const frameDoc = (body) => `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:">
<style>:root{${vars}} html,body{margin:0;height:100%;overflow:hidden;background:transparent;color:var(--fg);font-family:var(--sans);font-size:var(--para-fs,15px);-webkit-font-smoothing:antialiased;font-kerning:normal} body>*:not(script):not(style){max-width:100%}</style>
<script>window.__UNFOLD_ICONS=${icons}</script><script>${answerJs}</script><script>${runtimeJs}</script></head><body>${isolate(body)}</body></html>`;

const cases = [
  {
    name: 'good-html',
    count: 3,
    expect: (p) => p.length === 0,
    html: `<svg viewBox="0 0 400 200" width="400" height="200">
      <text id="a" x="40" y="60" font-size="16">Alpha</text>
      <text id="b" x="40" y="130" font-size="16">Beta</text>
    </svg>
    <script>U.onStep((i) => { document.getElementById('b').setAttribute('opacity', i >= 1 ? '1' : '0.1'); });</script>`,
  },
  {
    name: 'throws-at-step-2',
    count: 3,
    expect: (p) => p.some((m) => /step 2/i.test(m) && /boom/i.test(m)),
    html: `<svg viewBox="0 0 400 200" width="400" height="200"><text x="40" y="60">OK</text></svg>
    <script>U.onStep((i) => { if (i === 2) throw new Error('boom at step two'); });</script>`,
  },
  {
    name: 'overlapping-text',
    count: 2,
    expect: (p) => p.some((m) => /overlap/i.test(m)),
    html: `<svg viewBox="0 0 400 200" width="400" height="200">
      <text x="80" y="80" font-size="16">First Label</text>
      <text x="90" y="82" font-size="16">Second Label</text>
    </svg>
    <script>U.onStep(() => {});</script>`,
  },
  {
    name: 'clipped-text',
    count: 1,
    expect: (p) => p.some((m) => /clipped/i.test(m)),
    html: `<svg viewBox="0 0 200 100" width="200" height="100">
      <text x="165" y="50" font-size="16">WayTooLongClipped</text>
    </svg>
    <script>U.onStep(() => {});</script>`,
  },
];

// Collect all html scenes from the 4 named samples.
for (const sampleName of ['ice', 'moon', 'quadratic', 'throw']) {
  const rec = JSON.parse(fs.readFileSync(path.join(app, 'samples', `${sampleName}.json`), 'utf8'));
  const walk = (steps, label) => {
    const starts = steps.flatMap((s, k) => (s.scene ? [k] : []));
    starts.forEach((s, i) => {
      const w = steps[s].scene;
      if (w?.kind === 'html' && w.html) {
        const count = (starts[i + 1] ?? steps.length) - s;
        cases.push({ name: `sample:${sampleName}:${label}:${s}`, count, html: w.html, expect: (p) => p.length === 0 });
      }
    });
  };
  if (rec.lesson?.steps) walk(rec.lesson.steps, 'lesson');
  (rec.more ?? []).forEach((m, i) => {
    if (m.lesson?.steps) walk(m.lesson.steps, `more${i}`);
  });
}

const payload = cases.map((c) => ({ name: c.name, count: c.count, doc: frameDoc(c.html) }));
const harness = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>
const cases = ${JSON.stringify(payload).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')};
const runOne = (c) => new Promise((resolve) => {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts');
  Object.assign(iframe.style, { position: 'fixed', left: '0', top: '0', width: '820px', height: '560px', border: '0', opacity: '0', pointerEvents: 'none', zIndex: '-1' });
  let done = false;
  const finish = (problems) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    removeEventListener('message', onMsg);
    iframe.remove();
    resolve({ name: c.name, problems });
  };
  const onMsg = (e) => {
    if (e.source === iframe.contentWindow && e.data && e.data.type === 'trial-done') finish(e.data.problems || []);
  };
  const timer = setTimeout(() => finish(['TIMEOUT']), 6000);
  addEventListener('message', onMsg);
  iframe.addEventListener('load', () => iframe.contentWindow.postMessage({ type: 'trial', count: c.count }, '*'), { once: true });
  iframe.srcdoc = c.doc;
  document.body.appendChild(iframe);
});
(async () => {
  const results = [];
  for (const c of cases) results.push(await runOne(c));
  await fetch('/done', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(results) });
})();
</script></body></html>`;

let proc;
let doneResolve;
const donePromise = new Promise((r) => { doneResolve = r; });

const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/done') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200);
      res.end('ok');
      try {
        doneResolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        doneResolve({ error: String(e) });
      }
    });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(harness);
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();
const url = `http://127.0.0.1:${port}/`;

proc = spawn(edge, ['--headless=new', '--disable-gpu', '--window-size=900,700', url], { stdio: 'ignore' });
const timeout = setTimeout(() => doneResolve({ error: 'overall timeout after 30s' }), 30000);

const results = await donePromise;
clearTimeout(timeout);
try { proc.kill(); } catch {}
server.close();

if (!Array.isArray(results)) {
  console.error('browser trial failed:', results);
  process.exit(1);
}

let bad = 0;
for (const c of cases) {
  const r = results.find((x) => x.name === c.name);
  const probs = r?.problems ?? ['MISSING'];
  const ok = c.expect(probs);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name} (${c.count} steps): ${probs.length ? probs.join(' | ') : 'ok'}`);
  if (!ok) bad++;
}
console.log(bad ? `${bad} failed` : `trial browser checks ok (${cases.length} cases)`);
if (bad) process.exit(1);
