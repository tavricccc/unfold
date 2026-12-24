// Screenshots each answer of an eval run at its first, middle and last step, side by side with its
// steps' text, task and board, into <runDir>/shots/<case>.png. Scenes in the sandboxed frame only (plot and
// bubble-sort are React components and show as a placeholder). Usage: bun eval/shot.ts <runDir>
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import type { Step, Widget } from '../src/lesson.ts';
import { edge, page } from '../tests/page.ts';

const run = process.argv[2];
const esc = (s: unknown) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
fs.mkdirSync(path.join(run, 'shots'), { recursive: true });

/** The visual's page, moved to its step `k` once it has loaded. */
const frame = (html: string, k: number) => html.replace('</body>', `<script>setTimeout(()=>postMessage({type:'step',index:${k},animate:false},'*'),60)</script></body>`);

for (const f of fs.readdirSync(run).filter((f) => f.endsWith(".json"))) {
  const r = JSON.parse(fs.readFileSync(path.join(run, f), 'utf8'));
  const L = r.lesson;
  if (!L) { console.log(f, 'no lesson'); continue; }
  // each shown step plays on its scene (a chapter saved before scenes: the one widget), numbered within it
  const starts = L.widget && !L.steps[0]?.scene ? [0] : L.steps.flatMap((st, k) => (st.scene ? [k] : []));
  const sceneAt = (k) => {
    const s = starts.filter((x) => x <= k).pop() ?? 0;
    const end = starts.find((x) => x > s) ?? L.steps.length;
    return { w: L.steps[s].scene ?? L.widget, from: s, steps: L.steps.slice(s, end) };
  };
  const carried = (k, key) => { for (let j = k; j >= 0; j--) { if (L.steps[j][key] !== undefined) return L.steps[j][key]; if (j === sceneAt(k).from) break; } return undefined; };
  const n = L.steps.length, ks = [...new Set([0, Math.floor((n - 1) / 2), n - 1])];
  const dir = path.join(run, 'shots', f.replace('.json', ''));
  fs.mkdirSync(dir, { recursive: true });
  const kinds = starts.map((s) => (L.steps[s].scene ?? L.widget).kind).join('+');
  const cells = ks.map((k) => {
    const sc = sceneAt(k);
    const drawable = sc.w && page(sc.w, sc.steps);
    if (drawable) fs.writeFileSync(path.join(dir, `s${k}.html`), frame(drawable, k - sc.from));
    const board = carried(k, 'board');
    const lines = [...(board?.lines ?? []), ...(board?.values ?? []).map((v) => `${v.label}：${v.value}`)];
    const bd = lines.length ? `<div class="bd">${lines.map((l) => esc(l).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")).join("<br>")}</div>` : '';
    const task = carried(k, 'task') ?? L.task ?? '';
    const pic = drawable ? `<iframe src="s${k}.html"></iframe>` : `<div class="na">${esc(sc.w?.kind ?? '?')}（不在這裡畫）</div>`;
    return `<div class="c"><div class="t">${esc(task)}</div>${bd}${pic}<p><b>${k + 1}.</b> ${esc(L.steps[k].text).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')}</p></div>`;
  }).join('');
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#f0f4f6;font:14px system-ui;color:#1f3038;padding:14px}h1{font-size:16px;margin:0 0 4px}.m{color:#66767e;margin-bottom:10px}.g{display:flex;gap:10px}.c{width:640px;background:#f0f4f6;box-shadow:0 0 0 1px #dde5e9;border-radius:10px;overflow:hidden}iframe,.na{width:640px;height:420px;border:0;display:block}.na{display:grid;place-items:center;color:#9aa8ae}.t{padding:8px 12px;color:#4a5c64;font-size:13px}.bd{margin:0 12px;padding:8px 12px;background:#fff;border-radius:8px;box-shadow:0 0 0 1px #dde5e9;line-height:1.6}p{margin:0;padding:10px 12px;line-height:1.6;border-top:1px solid #dde5e9}</style></head><body><h1>${esc(r.id)} ${esc(r.question)} — ${esc(L.title)}</h1><div class="m">${kinds} · ${n} 步 · $${r.usd.toFixed(3)} · ${(r.ms / 1000).toFixed(0)}s${r.repair ? ' · repaired' : ''}</div><div class="g">${cells}</div></body></html>`);
  const png = path.join(run, 'shots', f.replace('.json', '.png'));
  execFileSync(edge, ['--headless=new', '--hide-scrollbars', '--virtual-time-budget=5000', `--screenshot=${png}`, `--window-size=${ks.length * 650 + 28},760`, 'file:///' + path.join(dir, 'index.html').replace(/\\/g, '/')], { stdio: 'ignore' });
  console.log(f, 'shot', kinds);
}
