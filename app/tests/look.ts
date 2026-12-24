// Screenshots jsx visuals at each of their steps, light and dark, to look at: bun tests/look.ts <outDir> [file.jsx …]
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { compiled } from '../sidecar/jsx.ts';
import { jsxProblems } from '../sidecar/jsx.ts';
import { edge, page } from './page.ts';

const [outArg, ...files] = process.argv.slice(2);
if (!outArg) throw new Error('give a folder for the screenshots');
if (!edge) throw new Error('needs Edge or Chrome');
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const own = join(import.meta.dir, 'visuals');
for (const f of files.length ? files : readdirSync(own).map((n) => join(own, n))) {
  const jsx = readFileSync(f, 'utf8'), bad = jsxProblems(jsx);
  if (bad.length) { console.log(basename(f), bad); continue; }
  const w = compiled({ kind: 'jsx', jsx });
  const js = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const cells = [false, true].map((dark) => `<div class="r" style="background:${dark ? '#12181b' : '#f0f4f6'}">${[0, 1, 2].map((k) => `<iframe data-k="${k}" data-dark="${dark ? 1 : 0}" sandbox="allow-scripts"></iframe>`).join('')}</div>`).join('');
  const html = join(out, `${basename(f, '.jsx')}.html`);
  writeFileSync(html, `<!doctype html><meta charset="utf-8"><style>body{margin:0}.r{display:flex;gap:8px;padding:8px}iframe{width:700px;height:470px;border:0}pre{margin:0;color:red}</style>${cells}<pre></pre><script>const D=${js([page(w, []), page(w, [], true)])};addEventListener('message',e=>{if(e.data.type==='widget-error')document.querySelector('pre').textContent+=e.data.message+'\\n'});document.querySelectorAll('iframe').forEach(f=>{f.onload=()=>f.contentWindow.postMessage({type:'step',index:+f.dataset.k,animate:+f.dataset.k===2},'*');f.srcdoc=D[+f.dataset.dark]})</script>`);
  Bun.spawnSync([edge, '--headless=new', '--hide-scrollbars', '--virtual-time-budget=6000', `--screenshot=${html.replace('.html', '.png')}`, '--window-size=2140,1020', `file:///${html.replace(/\\/g, '/')}`]);
  console.log(basename(f), 'shot');
}
