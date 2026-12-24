// Checks a written visual before the learner sees it. Every problem is described in words Claude
// can act on, so a failed check can be sent back for one repair.
import { compile } from '../src/widgets/expr.ts';
import { ICONS } from '../src/kit/icons.ts';
import { jsxProblems } from './jsx.ts';
import { KIT_KINDS, type Lesson, type SketchSpec, type Step, type Widget } from '../src/lesson.ts';

/** The ids a kit visual defines, or undefined when the widget is not a kit visual. */
function kitIds(w: Widget): Set<string> | undefined {
  const ids = new Set<string>();
  const add = (...v: (string | undefined)[]) => v.forEach((x) => x != null && ids.add(x));
  switch (w.kind) {
    case 'sketch': for (const m of w.sketch!.svg.matchAll(/\sid\s*=\s*["']([^"']+)["']/g)) add(m[1]); return ids;
    case 'chart': {
      const c = w.chart!;
      add(...c.labels); c.series.forEach((s) => add(s.id)); c.marks?.forEach((m) => add(m.id));
      return ids;
    }
    case 'diagram': {
      const d = w.diagram!;
      d.nodes.forEach((n) => add(n.id)); d.edges.forEach((e) => add(e.id ?? `${e.from}>${e.to}`));
      return ids;
    }
    case 'architecture': {
      const a = w.architecture!;
      a.groups?.forEach((g) => add(g.id)); a.nodes.forEach((n) => add(n.id)); a.edges.forEach((e) => add(e.id ?? `${e.from}>${e.to}`));
      return ids;
    }
    case 'timeline': {
      const t = w.timeline!;
      t.events.forEach((e) => add(e.id)); t.spans?.forEach((s) => add(s.id));
      return ids;
    }
    case 'compare': {
      const c = w.compare!;
      c.columns.forEach((col) => add(col.id));
      c.rows.forEach((r) => { add(r.id); c.columns.forEach((col) => add(`${r.id}.${col.id}`)); });
      return ids;
    }
    case 'points': w.points!.items.forEach((it) => add(it.id)); return ids;
    case 'passage': for (const m of w.passage!.text.matchAll(/\[\[([^|\]]+)\|[^\]]+\]\]/g)) add(m[1].trim()); return ids;
    case 'code': w.code!.states.forEach((st) => add(st.id)); return ids;
    case 'quiz': w.quiz!.questions.forEach((q) => add(q.id)); return ids;
    default: return undefined;
  }
}

/** How wide a line of text is drawn, in ems: a Han character is one, a Latin one about half. */
const ems = (s: string) => [...s].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e7f ? 1 : /[A-Z0-9mw]/.test(c) ? 0.62 : 0.5), 0);
const unescape = (s: string) => s.replace(/&(lt|gt|amp|quot|apos|#\d+);/g, 'x');
const attr = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tag)?.[1];
const TEXT_SIZE: [RegExp, number][] = [[/\bbig\b/, 20], [/\bgloss\b/, 13], [/\bnote\b/, 14]];

interface Label { text: string; x: number; y: number; w: number; h: number; from: number; to: number }

/** Where an element of a sketch is drawn and when; `skip` inside a rotated or scaled group. */
interface Place { dx: number; dy: number; from: number; to: number; skip: boolean }

/** Visits the elements `match` finds in a sketch, with the groups around each worked in. */
function walkSvg(svg: string, match: RegExp, visit: (el: string, at: Place) => void) {
  const stack: Place[] = [{ dx: 0, dy: 0, from: 0, to: Infinity, skip: false }];
  const enter = (tag: string): Place => {
    const up = stack[stack.length - 1];
    const t = attr(tag, 'transform');
    const move = t && /^\s*translate\(\s*(-?[\d.]+)[\s,]*(-?[\d.]+)?\s*\)\s*$/.exec(t);
    const st = /^\s*(\d+)\s*(?:-\s*(\d+))?/.exec(attr(tag, 'data-step') ?? '');
    return {
      dx: up.dx + (move ? Number(move[1]) : 0), dy: up.dy + (move ? Number(move[2] ?? 0) : 0),
      from: Math.max(up.from, st ? Number(st[1]) : 0), to: Math.min(up.to, st?.[2] ? Number(st[2]) : Infinity),
      skip: up.skip || (!!t && !move),
    };
  };
  for (const [el] of svg.matchAll(new RegExp(`<g\\b[^>]*>|</g>|${match.source}`, 'g'))) {
    if (el === '</g>') { if (stack.length > 1) stack.pop(); }
    else if (/^<g\b/.test(el)) { if (!el.endsWith('/>')) stack.push(enter(el)); }
    else visit(el, enter(/^<[^>]*>/.exec(el)![0]));
  }
}

/**
 * The lines of text in a sketch with where they land and the steps they show on. An estimate, for
 * finding labels written over; text inside a rotated or scaled group is left out.
 */
export function sketchLabels(svg: string): Label[] {
  const out: Label[] = [];
  walkSvg(svg, /<text\b[^>]*>[\s\S]*?<\/text>/, (el, at) => {
    if (at.skip) return;
    const [, open, inner] = /^(<text\b[^>]*>)([\s\S]*)<\/text>$/.exec(el)!;
    const cls = attr(open, 'class') ?? '';
    const size = parseFloat(attr(open, 'font-size') ?? '') || TEXT_SIZE.find(([re]) => re.test(cls))?.[1] || 15;
    const anchor = attr(open, 'text-anchor');
    // a tspan with its own x starts a new line; one without continues the line it is in
    const lines: { x: number; y: number; text: string }[] = [{ x: Number(attr(open, 'x') ?? 0), y: Number(attr(open, 'y') ?? 0), text: '' }];
    for (const p of inner.matchAll(/(<tspan\b[^>]*>)|<\/tspan>|([^<]+)/g)) {
      const last = lines[lines.length - 1];
      if (p[2]) { last.text += unescape(p[2]).replace(/\s+/g, ' '); continue; }
      if (!p[1]) continue;
      const x = attr(p[1], 'x'), y = attr(p[1], 'y'), dy = attr(p[1], 'dy');
      if (x == null && y == null) continue;
      const by = dy ? parseFloat(dy) * (/em\s*$/.test(dy) ? size : 1) : 0;
      lines.push({ x: x == null ? last.x : Number(x), y: (y == null ? last.y : Number(y)) + by, text: '' });
    }
    for (const l of lines) {
      const text = l.text.trim();
      if (!text) continue;
      const w = ems(text) * size;
      const left = l.x - (anchor === 'middle' ? w / 2 : anchor === 'end' ? w : 0);
      out.push({ text, x: left + at.dx, y: l.y - size * 0.85 + at.dy, w, h: size, from: at.from, to: at.to });
    }
  });
  return out;
}

interface Stroke { x1: number; y1: number; x2: number; y2: number; from: number; to: number }

/** The strokes of a sketch (lines and paths, with curves in short pieces; arcs are left out). */
export function sketchStrokes(svg: string): Stroke[] {
  const out: Stroke[] = [];
  walkSvg(svg, /<(?:path|line)\b[^>]*>/, (tag, at) => {
    if (at.skip || !/\bline\b/.test(attr(tag, 'class') ?? '')) return;
    const add = (x1: number, y1: number, x2: number, y2: number) => out.push({ x1: x1 + at.dx, y1: y1 + at.dy, x2: x2 + at.dx, y2: y2 + at.dy, from: at.from, to: at.to });
    if (tag.startsWith('<line')) { add(...(['x1', 'y1', 'x2', 'y2'].map((k) => Number(attr(tag, k) ?? 0)) as [number, number, number, number])); return; }
    let x = 0, y = 0, sx = 0, sy = 0;
    for (const [, cmd, rest] of (attr(tag, 'd') ?? '').matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
      const n = (rest.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
      const rel = cmd === cmd.toLowerCase(), c = cmd.toUpperCase();
      const size = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 }[c];
      if (c === 'Z') { add(x, y, sx, sy); x = sx; y = sy; continue; }
      if (!size) return;
      for (let i = 0; i + size <= n.length; i += size) {
        const p = n.slice(i, i + size);
        const ex = c === 'V' ? x : p[c === 'H' ? 0 : size - 2] + (rel ? x : 0);
        const ey = c === 'H' ? y : p[size - 1] + (rel ? y : 0);
        if (c === 'M' && i === 0) { sx = ex; sy = ey; } else if ('MLHV'.includes(c)) add(x, y, ex, ey);
        else if (c === 'C' || c === 'Q') {
          // a curve is followed in short straight pieces
          const [ax, ay, bx, by] = p.slice(0, size - 2).map((v, k) => v + (rel ? (k % 2 ? y : x) : 0));
          const on = (t: number, a: number, b: number, d: number, e: number) => c === 'Q'
            ? (1 - t) ** 2 * a + 2 * t * (1 - t) * b + t * t * e
            : (1 - t) ** 3 * a + 3 * t * (1 - t) ** 2 * b + 3 * t * t * (1 - t) * d + t ** 3 * e;
          for (let k = 0; k < 12; k++) add(on(k / 12, x, ax, bx, ex), on(k / 12, y, ay, by, ey), on((k + 1) / 12, x, ax, bx, ex), on((k + 1) / 12, y, ay, by, ey));
        }
        x = ex; y = ey;
      }
    }
  });
  return out;
}

/** How much of a stroke runs inside a label's letters (a little inside its box, which has slack). */
function crossing(s: Stroke, l: Label): number {
  const box = { l: l.x + 3, r: l.x + l.w - 3, t: l.y + 3, b: l.y + l.h - 2 };
  const dx = s.x2 - s.x1, dy = s.y2 - s.y1;
  let a = 0, b = 1;
  for (const [p, q] of [[-dx, s.x1 - box.l], [dx, box.r - s.x1], [-dy, s.y1 - box.t], [dy, box.b - s.y1]]) {
    if (p === 0) { if (q < 0) return 0; continue; }
    if (p < 0) a = Math.max(a, q / p); else b = Math.min(b, q / p);
  }
  return b > a ? (b - a) * Math.hypot(dx, dy) : 0;
}

/** Problems with a drawn picture: what the kit would drop, unknown icons, and labels over labels. */
export function sketchProblems(s: SketchSpec | undefined, steps?: number): string[] {
  const svg = s?.svg ?? '';
  if (!/<svg\b[\s\S]*<\/svg>\s*$/.test(svg.trim())) return ['the sketch needs one complete <svg>…</svg>'];
  const out: string[] = [];
  if (!/viewBox\s*=/.test(svg)) out.push('the sketch\'s <svg> has no viewBox');
  const bad = /<(script|style|foreignObject|image|a)\b/i.exec(svg);
  if (bad) out.push(`the sketch uses <${bad[1]}>, which is removed; draw with shapes, paths and text and style with the listed classes`);
  for (const m of svg.matchAll(/data-icon\s*=\s*["']([^"']+)["']/g)) if (!ICONS[m[1]]) out.push(`unknown icon "${m[1]}"`);
  const starts = [...svg.matchAll(/data-step\s*=\s*["']([^"']*)["']/g)].map((m) => m[1]);
  for (const v of new Set(starts)) {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(v);
    if (!m) out.push(`data-step "${v}" is not a step ("2") or a range ("2-3")`);
    else if (steps != null && Number(m[1]) >= steps) out.push(`data-step "${v}" never shows: this scene's steps are 0 to ${steps - 1}`);
  }
  if (/\$[^$\s][^$]*\$/.test([...svg.matchAll(/>([^<]+)</g)].map((m) => m[1]).join('\n'))) out.push('the sketch has LaTeX in its text, which is not typeset there; write plain Unicode maths');
  const labels = sketchLabels(svg);
  const hits: string[] = [];
  labels.forEach((a, i) => labels.slice(i + 1).forEach((b) => {
    if (a.from > b.to || b.from > a.to) return;
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (w > 8 && h > a.h * 0.35 && h > b.h * 0.35) hits.push(`「${a.text.slice(0, 18)}」 and 「${b.text.slice(0, 18)}」`);
  }));
  const struck = labels.filter((l) => sketchStrokes(svg).some((s) => s.from <= l.to && l.from <= s.to && crossing(s, l) > 5));
  if (struck.length) out.push(`a line in the sketch runs through text: ${struck.slice(0, 4).map((l) => `「${l.text.slice(0, 18)}」`).join('; ')}. Route the line around it or move the text beside it`);
  if (hits.length) out.push(`text in the sketch is written over other text: ${hits.slice(0, 4).join('; ')}. Move or shorten it (a Han character is as wide as its font size)`);
  return out;
}

/** Problems with a visual and the steps that drive it; empty when it is fine. */
export function problems(w: Widget, steps: Step[]): string[] {
  const out: string[] = [];
  const spec = (w as unknown as Record<string, unknown>)[w.kind];
  if (w.kind === 'bubble-sort') { if (!w.values?.length) out.push('bubble-sort has no values'); return out; }
  // one that has its compiled code was checked when it was written
  if (w.kind === 'jsx') return w.js ? [] : jsxProblems(w.jsx);
  if (w.kind === 'html') {
    if (!w.html?.trim()) return ['html widget is empty'];
    for (const m of w.html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)) {
      try { new Function(m[1]); } catch (e) { out.push(`a <script> in the html does not parse: ${(e as Error).message}`); }
    }
    for (const m of w.html.matchAll(/U\.icon(?:HTML)?\(\s*(?:[^,()]+,\s*)?['"]([\w-]+)['"]/g)) if (!ICONS[m[1]]) out.push(`unknown icon "${m[1]}"`);
    if (/\b(?:src|href)\s*=\s*["']https?:/i.test(w.html)) out.push('the html loads an external URL; it must be self-contained');
    return out;
  }
  if (w.kind === 'plot') {
    const p = w.plot;
    if (!p) return ['plot widget has no plot'];
    const params = new Set((p.params ?? []).map((q) => q.name));
    const tryExpr = (e: unknown, where: string) => {
      if (e == null || typeof e === 'number') return;
      try { compile(e as string); } catch (err) { out.push(`${where}: expression "${e}" does not parse (${(err as Error).message})`); }
    };
    p.items.forEach((it, k) => {
      for (const key of ['expr', 'x', 'y', 'a', 'b', 'n', 'at'] as const) tryExpr(it[key], `item ${k} ${key}`);
      it.from?.forEach((e) => tryExpr(e, `item ${k} from`)); it.to?.forEach((e) => tryExpr(e, `item ${k} to`));
      it.points?.forEach((pt) => pt.forEach((e) => tryExpr(e, `item ${k} points`)));
    });
    p.readouts?.forEach((r) => tryExpr(r.expr, `readout "${r.label}"`));
    steps.forEach((s, i) => s.set?.forEach((v) => { if (!params.has(v.name)) out.push(`step ${i} sets "${v.name}", which is not a param`); }));
    return out;
  }
  if (!spec) return [`a ${w.kind} widget needs its "${w.kind}" object`];
  const ids = kitIds(w)!;
  steps.forEach((s, i) => [...(s.reveal ?? []), ...(s.focus ?? [])].forEach((id) => {
    if (!ids.has(id)) out.push(`step ${i} names "${id}", which is not an id in the ${w.kind}`);
  }));
  if (w.kind === 'sketch') out.push(...sketchProblems(w.sketch, steps.length));
  if (w.kind === 'chart') {
    const c = w.chart!;
    c.series.forEach((s) => { if (c.type !== 'pie' && s.values.length !== c.labels.length) out.push(`series "${s.id}" has ${s.values.length} values for ${c.labels.length} labels`); });
    c.marks?.forEach((m) => { if (!c.labels.includes(m.label)) out.push(`mark "${m.id}" points at "${m.label}", which is not a label`); });
  }
  if (w.kind === 'diagram') {
    const nodes = new Set(w.diagram!.nodes.map((n) => n.id));
    w.diagram!.edges.forEach((e) => { if (!nodes.has(e.from) || !nodes.has(e.to)) out.push(`edge ${e.from}>${e.to} joins a node that does not exist`); });
  }
  if (w.kind === 'architecture') {
    const a = w.architecture!;
    const groups = new Set((a.groups ?? []).map((g) => g.id));
    const nodes = new Set(a.nodes.map((n) => n.id));
    a.nodes.forEach((n) => { if (n.group && !groups.has(n.group)) out.push(`node "${n.id}" sits in group "${n.group}", which does not exist`); });
    a.edges.forEach((e) => { if (!nodes.has(e.from) || !nodes.has(e.to)) out.push(`edge ${e.from}>${e.to} joins a node that does not exist`); });
    const seen = new Set<string>();
    for (const id of [...groups, ...a.nodes.map((n) => n.id)]) { if (seen.has(id)) out.push(`id "${id}" is used twice`); seen.add(id); }
  }
  if (w.kind === 'diagram' || w.kind === 'architecture') {
    const icons = (w.kind === 'diagram' ? w.diagram!.nodes : [...w.architecture!.nodes, ...(w.architecture!.groups ?? [])]).map((n) => n.icon);
    icons.forEach((ic) => { if (ic && !ICONS[ic]) out.push(`unknown icon "${ic}"`); });
  }
  if (w.kind === 'timeline') {
    const ev = new Set(w.timeline!.events.map((e) => e.id));
    w.timeline!.spans?.forEach((s) => { if (!ev.has(s.from) || !ev.has(s.to)) out.push(`span "${s.id}" names an event that does not exist`); });
  }
  if (w.kind === 'compare') {
    const n = w.compare!.columns.length;
    w.compare!.rows.forEach((r) => { if (r.cells.length !== n) out.push(`row "${r.id}" has ${r.cells.length} cells for ${n} columns`); });
  }
  if (w.kind === 'passage') {
    const spans = ids;
    const notes = w.passage!.notes ?? [];
    notes.forEach((n) => { if (!spans.has(n.id)) out.push(`note "${n.id}" has no [[${n.id}|...]] in the text`); });
    if (spans.size > 0 && !notes.length) {
      out.push('passage wraps [[id|...]] spans but has no "notes"; add a concise reference note for each highlighted span');
    }
  }
  if (w.kind === 'code') {
    const c = w.code!;
    if (!c.lines?.length) out.push('code widget has no lines');
    if (!c.states?.length) out.push('code widget has no states');
    const maxLine = c.lines?.length ?? 0;
    c.states?.forEach((st) => {
      st.lines.forEach((ln) => { if (ln < 1 || ln > maxLine) out.push(`code state "${st.id}" highlights line ${ln}, outside 1..${maxLine}`); });
    });
  }
  if (w.kind === 'quiz') {
    const qz = w.quiz!;
    if (!qz.questions?.length) out.push('quiz widget has no questions');
    const seen = new Set<string>();
    qz.questions?.forEach((q) => {
      const at = `quiz question "${q.id}"`;
      if (seen.has(q.id)) out.push(`${at}: the id is used twice`);
      seen.add(q.id);
      const type = q.type ?? 'choice';
      if (type === 'choice') {
        if ((q.options?.length ?? 0) < 2) out.push(`${at} needs at least 2 options`);
        if (!q.answer?.length) out.push(`${at} has no answer indices`);
        q.answer?.forEach((idx) => { if (idx < 0 || idx >= (q.options?.length ?? 0)) out.push(`${at} answer index ${idx} is out of range`); });
      } else if (type === 'blank') {
        const gaps = (q.prompt.match(/_{3,}/g) ?? []).length;
        if (!gaps) out.push(`${at} is a blank question but its prompt has no ___ gap`);
        if ((q.blanks?.length ?? 0) !== gaps) out.push(`${at} has ${gaps} ___ gap(s) in its prompt but ${q.blanks?.length ?? 0} entries in "blanks"; give one list of accepted answers per gap`);
        q.blanks?.forEach((acc, i) => { if (!acc.some((a) => a.trim())) out.push(`${at} gap ${i + 1} has no accepted answer`); });
      } else if (type === 'short') {
        if (q.accept && q.accept.some((a) => !a.trim())) out.push(`${at} has an empty accepted answer`);
      } else if (type === 'match') {
        const pairs = q.pairs ?? [];
        if (pairs.length < 2) out.push(`${at} is a match question and needs at least 2 pairs`);
        const lefts = new Set(pairs.map((p) => p.left.trim()));
        if (lefts.size !== pairs.length) out.push(`${at} has two pairs with the same left item`);
      }
    });
  }
  return out;
}

const opensScene = (st: Step) => !!st.scene || st.reuseScene != null;

/**
 * How many of a streamed chapter's first steps can be played: whole steps (one is whole once the
 * next has begun, or the steps are done), on scenes that pass the checks. A kit scene waits for all
 * of its steps, because what they reveal is shown from the start until a step says otherwise; a
 * sketch does too, so its steps can be checked against the picture.
 */
export function playableSteps(steps: Step[], closed: boolean, canPlay?: (w: Widget, count: number) => boolean): number {
  const done = closed ? steps.length : Math.max(0, steps.length - 1);
  if (!steps[0]?.scene || done === 0) return 0;
  const starts = steps.flatMap((st, k) => (opensScene(st) && k < done ? [k] : []));
  const seen: Widget[] = [];
  let ready = 0;
  for (let n = 0; n < starts.length; n++) {
    const s = starts[n];
    const next = steps.findIndex((st, k) => k > s && opensScene(st));
    const shut = closed || next >= 0;
    const end = Math.min(next >= 0 ? next : steps.length, done);
    const st = steps[s];
    if (st.scene && st.reuseScene != null) break;
    const w = st.scene ?? (st.reuseScene != null ? seen[st.reuseScene] : undefined);
    if (!w) break;
    seen.push(w);
    if (problems(w, steps.slice(s, end)).length) break;
    if (!shut && (KIT_KINDS as readonly string[]).includes(w.kind)) break;
    if (canPlay && !canPlay(w, end - s)) break;
    ready = end;
  }
  return ready;
}

export interface TrialTarget {
  widget: Widget;
  /** Number of steps that play on this scene (including earlier steps when extending the last scene). */
  count: number;
  /** Prefix matching sceneProblems ("the scene opened at step N: " or ""). */
  where: string;
}

/**
 * Walks a run of steps (with an optional earlier scene being extended) and returns every jsx/html
 * scene that should be trial-run along with its step count and error prefix.
 */
export function trialScenes(steps: Step[], base?: { widget: Widget; steps: Step[]; scenes?: Widget[] }): TrialTarget[] {
  const out: TrialTarget[] = [];
  const isCode = (w: Widget) => w.kind === 'html' || w.kind === 'jsx';
  const starts = steps.flatMap((st, k) => (opensScene(st) ? [k] : []));
  const seen: Widget[] = base ? [...(base.scenes ?? [base.widget])] : [];
  if (base) {
    const cont = steps.slice(0, starts[0] ?? steps.length);
    if (cont.length && isCode(base.widget)) {
      out.push({ widget: base.widget, count: base.steps.length + cont.length, where: '' });
    }
  }
  starts.forEach((s, n) => {
    const st = steps[s];
    const own = steps.slice(s, starts[n + 1] ?? steps.length);
    const where = starts.length > 1 || base ? `the scene opened at step ${s}: ` : '';
    if (st.scene && st.reuseScene != null) return;
    const w = st.scene ?? (st.reuseScene != null ? seen[st.reuseScene] : undefined);
    if (!w) return;
    seen.push(w);
    if (isCode(w)) out.push({ widget: w, count: own.length, where });
  });
  return out;
}

/**
 * Plot parameters nothing can move: whatever grows with one (a curve drawn up to it) never appears.
 * Told only once a scene is whole, since a later step may still set it.
 */
function stuckParams(w: Widget, steps: Step[]): string[] {
  if (w.kind !== 'plot' || !w.plot) return [];
  const moved = new Set([...steps.flatMap((st) => (st.set ?? []).map((a) => a.name)), ...w.plot.items.flatMap((it) => it.drag ?? [])]);
  const used = JSON.stringify(w.plot.items.map(({ label: _l, text: _t, ...it }) => it));
  return (w.plot.params ?? []).filter((p) => !p.slider && !moved.has(p.name) && new RegExp(`(?<![A-Za-z])${p.name}(?![A-Za-z(])`).test(used))
    .map((p) => `plot parameter "${p.name}" stays at ${p.value}: no step sets it and it has no slider or draggable point; set it where the picture should change, or write the number in its place`);
}

/**
 * Problems with the scenes a run of steps opens; `base` is the scene the steps before the first one
 * continue (a follow-up's steps on the chapter's last scene). Without it the first step must open one.
 */
export function sceneProblems(steps: Step[], base?: { widget: Widget; steps: Step[]; scenes?: Widget[] }): string[] {
  const bad: string[] = [];
  const starts = steps.flatMap((st, k) => (opensScene(st) ? [k] : []));
  const seen: Widget[] = base ? [...(base.scenes ?? [base.widget])] : [];
  if (base) {
    const cont = steps.slice(0, starts[0] ?? steps.length);
    if (cont.length) bad.push(...problems(base.widget, [...base.steps, ...cont]));
  } else if (!steps[0]?.scene) bad.push('the first step must open a scene ("scene")');
  starts.forEach((s, n) => {
    const st = steps[s];
    const own = steps.slice(s, starts[n + 1] ?? steps.length);
    const where = starts.length > 1 || base ? `the scene opened at step ${s}: ` : '';
    if (st.scene && st.reuseScene != null) {
      bad.push(`${where}cannot set both "scene" and "reuseScene"`);
      return;
    }
    let w: Widget | undefined = st.scene;
    if (!w && st.reuseScene != null) {
      w = seen[st.reuseScene];
      if (!w) {
        bad.push(`${where}reuseScene ${st.reuseScene} does not exist (only ${seen.length} earlier scene(s))`);
        return;
      }
    }
    if (!w) return;
    seen.push(w);
    bad.push(...problems(w, own).map((p) => where + p));
    if (st.scene) bad.push(...stuckParams(w, own).map((p) => where + p));
  });
  return bad;
}

/** Problems with a whole chapter, saved before scenes existed (one widget) or after. */
export const lessonProblems = (L: Lesson): string[] =>
  L.widget && !L.steps[0]?.scene ? problems(L.widget, L.steps) : sceneProblems(L.steps);

const PROSE = new Set(['text', 'explanation', 'hint', 'prompt', 'task']);
/**
 * Line breaks Claude escaped twice, which would show as a backslash and an n in the prose, made real
 * ones: only two in a row, or one before a Chinese character, so TeX (\neq) and code ("\n") stay as they are.
 */
export function realBreaks<T>(v: T, key = ''): T {
  if (typeof v === 'string') return (PROSE.has(key) ? v.replace(/(?:\\n){2,}|\\n(?=\p{Script=Han})/gu, (m) => '\n'.repeat(m.length / 2)) : v) as T;
  if (Array.isArray(v)) return v.map((x) => realBreaks(x, key)) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, realBreaks(x, k)])) as T;
  return v;
}
