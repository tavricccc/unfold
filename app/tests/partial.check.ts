import { countSvgElements, parsePartial, partialSvg, streamingSketch, streamingSvg } from '../sidecar/partial.ts';
import vaccine from '../samples/vaccine.json';

const full = JSON.stringify({ title: '導數：斜率', subject: 'math', crumbs: ['數學', '微積分'], steps: [{ text: '第一步 "引號" 和 \\ 斜線' }, { text: '第二步', set: [{ name: 'a', value: 1.5 }] }], task: 't', widget: { kind: 'plot', plot: { x: [-1, 2] } } });
let bad = 0, lastSteps = -1;
const fail = (msg: string, ...args: unknown[]) => { bad++; console.log(msg, ...args); };

for (let n = 1; n <= full.length; n++) {
  const v = parsePartial(full.slice(0, n)) as any;
  if (v === undefined) continue;
  const steps = v.steps?.length ?? 0;
  if (steps < lastSteps) fail('steps went backwards at', n);
  lastSteps = steps;
  for (const s of v.steps ?? []) if (typeof s.text !== 'string' || !full.includes(JSON.stringify(s.text))) { fail('bad step text at', n, s); break; }
  if (v.title !== undefined && v.title !== '導數：斜率') fail('partial title leaked at', n, v.title);
}
const end = parsePartial(full);
if (JSON.stringify(end) !== full) fail('full parse mismatch');

/** Strict XML well-formedness check for streamed SVG previews. */
function xmlError(xml: string): string | undefined {
  const stack: string[] = [];
  let i = 0;
  let roots = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) break;
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end < 0) return 'unclosed comment';
      i = end + 3;
      continue;
    }
    let quote: '"' | "'" | null = null;
    let gt = -1;
    for (let j = lt + 1; j < xml.length; j++) {
      const c = xml[j];
      if (quote) { if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '<') return 'stray < inside tag';
      else if (c === '>') { gt = j; break; }
    }
    if (quote) return 'unclosed attribute quote';
    if (gt < 0) return 'unclosed tag';
    const inner = xml.slice(lt + 1, gt);
    i = gt + 1;
    if (inner.startsWith('/')) {
      const m = /^\/([a-zA-Z][\w:.-]*)$/.exec(inner);
      if (!m) return `bad close tag </${inner}>`;
      const top = stack.pop();
      if (top !== m[1]) return `mismatched close tag </${m[1]}> for <${top}>`;
      continue;
    }
    const m = /^([a-zA-Z][\w:.-]*)(?=[\s/>]|$)/.exec(inner);
    if (!m) return `bad open tag <${inner}>`;
    const name = m[1];
    if (stack.length === 0) {
      roots++;
      if (name !== 'svg') return `root is <${name}>, expected <svg>`;
      if (!/\bviewBox\s*=\s*(?:"[^"]+"|'[^']+')/.test(inner)) return 'root <svg> missing viewBox';
    }
    if (!inner.trimEnd().endsWith('/')) stack.push(name);
  }
  if (roots !== 1) return `expected 1 root element, got ${roots}`;
  if (stack.length) return `unclosed tags: ${stack.join(', ')}`;
  return undefined;
}

// 1. Real sketch SVG from vaccine.json streamed one character at a time.
const vaccineSvg: string = (vaccine as any).lesson.steps[0].scene.sketch.svg;
const streamed = JSON.stringify({
  mode: 'chapter',
  title: '疫苗與免疫記憶',
  subject: 'biology',
  crumbs: ['生物', '免疫學'],
  steps: [{ text: '先看四顆 B 細胞。', scene: { kind: 'sketch', sketch: { alt: 'B 細胞', svg: vaccineSvg } } }],
});

let lastCount = 0;
let lastPreview: string | undefined;
for (let n = 1; n <= streamed.length; n++) {
  const prefix = streamed.slice(0, n);
  let sk: { svg: string; count: number } | undefined;
  try {
    sk = streamingSketch(prefix);
  } catch (e) {
    fail('streamingSketch threw at', n, e);
    continue;
  }
  if (!sk) continue;
  const err = xmlError(sk.svg);
  if (err) { fail(`invalid XML at char ${n}: ${err}`); break; }
  if (sk.count < lastCount) fail(`element count decreased at char ${n}: ${sk.count} < ${lastCount}`);
  lastCount = sk.count;
  lastPreview = sk.svg;
}
if (lastPreview !== vaccineSvg) fail('final streamed sketch preview did not match full vaccine SVG');

// 2. Quoted attributes containing `>`, comments, and self-closing tags.
const trickySvg = `<svg viewBox="0 0 200 100"><!-- a > b < c --><rect class="card" data-note="x > y" x="10" y="10" width="40" height="20" /><circle class="soft" data-k='1 > 0' cx="90" cy="30" r="10"/><g data-step="1"><rect class="card" x="120" y="10" width="20" height="20"/>`;
const trickyOut = partialSvg(trickySvg);
if (!trickyOut) fail('trickySvg returned undefined');
else {
  const err = xmlError(trickyOut);
  if (err) fail('trickySvg invalid XML:', err, trickyOut);
  if (countSvgElements(trickyOut) !== 3) fail('trickySvg expected 3 drawing elements, got', countSvgElements(trickyOut));
  if (!trickyOut.endsWith('</g></svg>')) fail('trickySvg did not close nested <g> and <svg>:', trickyOut);
}

// 3. Unclosed trailing <text> and <tspan> are dropped, never leaked half-written.
const textCut = partialSvg('<svg viewBox="0 0 200 100"><rect class="card" x="0" y="0" width="10" height="10"/><text x="20" y="20">你好<tspan x="20" dy="1.4em">世');
if (!textCut || textCut.includes('<text') || textCut.includes('<tspan') || xmlError(textCut)) {
  fail('trailing unclosed text/tspan was not dropped cleanly:', textCut);
}
const textCutOnly = partialSvg('<svg viewBox="0 0 200 100"><text x="20" y="20">只有未完成文字');
if (textCutOnly !== undefined) fail('expected undefined when only unclosed text exists, got:', textCutOnly);

const textCutComment = partialSvg('<svg viewBox="0 0 200 100"><rect class="card" x="0" y="0" width="10" height="10"/><!-- half comment');
if (!textCutComment || textCutComment.includes('half comment') || xmlError(textCutComment)) {
  fail('unclosed comment was not dropped cleanly:', textCutComment);
}

// 4. Escapes and cut-off escapes (including half of \uXXXX).
if (streamingSvg('{"svg":"<svg viewBox=\\"0 0 10 10\\">\\u67') !== '<svg viewBox="0 0 10 10">') {
  fail('half \\uXXXX escape was not stripped cleanly');
}
if (streamingSvg('{"svg":"<svg viewBox=\\"0 0 10 10\\">\\u6708</svg>"}') !== '<svg viewBox="0 0 10 10">月</svg>') {
  fail('complete \\uXXXX escape did not decode');
}
if (streamingSvg('{"svg":"<svg viewBox=\\"0 0 10 10\\">\\\\') !== '<svg viewBox="0 0 10 10">\\') {
  fail('escaped trailing backslash was mis-handled');
}
if (streamingSvg('{"svg":"<svg viewBox=\\"0 0 10 10\\">\\') !== '<svg viewBox="0 0 10 10">') {
  fail('dangling trailing backslash was not stripped');
}
// Escaped key name inside a prose string must be ignored.
if (streamingSvg('{"text":"foo \\"svg\\": \\"<svg viewBox=\\\\\\"0 0 1 1\\\\\\"><rect/>\\" bar"}') !== undefined) {
  fail('fake "svg" inside string value should be ignored');
}

// 5. Missing viewBox returns undefined; no drawing element returns undefined.
if (partialSvg('<svg width="100" height="100"><rect x="0" y="0" width="10" height="10"/></svg>') !== undefined) {
  fail('missing viewBox should return undefined');
}
if (partialSvg('<svg viewBox="0 0 100 100"><g data-step="1"></g>') !== undefined) {
  fail('empty group with no drawing elements should return undefined');
}

// 6. Second sketch scene: streamingSvg returns the LAST sketch, not the first.
const firstSvg: string = (vaccine as any).lesson.steps[0].scene.sketch.svg;
const secondSvg: string = (vaccine as any).lesson.steps[6].scene.sketch.svg;
const twoScenes = JSON.stringify({
  mode: 'chapter',
  steps: [
    { text: '場景一', scene: { kind: 'sketch', sketch: { alt: 'one', svg: firstSvg } } },
    { text: '場景二', scene: { kind: 'sketch', sketch: { alt: 'two', svg: secondSvg } } },
  ],
});
const secondStart = twoScenes.lastIndexOf(JSON.stringify(secondSvg).slice(1, 50));
const partialTwo = twoScenes.slice(0, secondStart + 160);
const rawSecond = streamingSvg(partialTwo);
if (!rawSecond || !rawSecond.startsWith('<svg viewBox="0 0 800 460"><rect class="soft" data-step="4"')) {
  fail('streamingSvg did not switch to the second sketch scene');
}
if (streamingSvg(twoScenes) !== secondSvg) {
  fail('streamingSvg did not return the complete second sketch scene');
}

console.log(bad ? `${bad} failed` : 'partial parser ok');
if (bad) process.exit(1);
