// Checks a written visual before the learner sees it. Every problem is described in words Claude
// can act on, so a failed check can be sent back for one repair.
import { compile } from '../src/widgets/expr.ts';
import { ICONS } from '../src/kit/icons.ts';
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

/**
 * The lines of text in a sketch with where they land and the steps they show on. An estimate, for
 * finding labels written over each other; text inside a rotated or scaled group is left out.
 */
export function sketchLabels(svg: string): Label[] {
  const out: Label[] = [];
  const stack: { dx: number; dy: number; from: number; to: number; skip: boolean }[] = [{ dx: 0, dy: 0, from: 0, to: Infinity, skip: false }];
  const enter = (tag: string) => {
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
  for (const m of svg.matchAll(/<g\b[^>]*?(\/)?>|<\/g>|(<text\b[^>]*>)([\s\S]*?)<\/text>/g)) {
    if (m[0] === '</g>') { if (stack.length > 1) stack.pop(); continue; }
    if (!m[2]) { if (!m[1]) stack.push(enter(m[0])); continue; }
    const at = enter(m[2]);
    if (at.skip) continue;
    const cls = attr(m[2], 'class') ?? '';
    const size = parseFloat(attr(m[2], 'font-size') ?? '') || TEXT_SIZE.find(([re]) => re.test(cls))?.[1] || 15;
    const anchor = attr(m[2], 'text-anchor');
    // a tspan with its own x starts a new line; one without continues the line it is in
    const lines: { x: number; y: number; text: string }[] = [{ x: Number(attr(m[2], 'x') ?? 0), y: Number(attr(m[2], 'y') ?? 0), text: '' }];
    for (const p of m[3].matchAll(/(<tspan\b[^>]*>)|<\/tspan>|([^<]+)/g)) {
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
  }
  return out;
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
  if (hits.length) out.push(`text in the sketch is written over other text: ${hits.slice(0, 4).join('; ')}. Move or shorten it (a Han character is as wide as its font size)`);
  return out;
}

/** Problems with a visual and the steps that drive it; empty when it is fine. */
export function problems(w: Widget, steps: Step[]): string[] {
  const out: string[] = [];
  const spec = (w as unknown as Record<string, unknown>)[w.kind];
  if (w.kind === 'bubble-sort') { if (!w.values?.length) out.push('bubble-sort has no values'); return out; }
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
export function playableSteps(steps: Step[], closed: boolean): number {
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
    ready = end;
  }
  return ready;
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
  });
  return bad;
}

/** Problems with a whole chapter, saved before scenes existed (one widget) or after. */
export const lessonProblems = (L: Lesson): string[] =>
  L.widget && !L.steps[0]?.scene ? problems(L.widget, L.steps) : sceneProblems(L.steps);
