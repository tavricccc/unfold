import { extractMathMap, parseRich, stripRich } from '../src/rich.tsx';
import { profilePrompt } from '../sidecar/prompt.ts';

let bad = 0;
const assert = (cond: boolean, msg: string) => {
  if (!cond) {
    bad++;
    console.log('FAIL:', msg);
  }
};

// Basic bold, code, inline math, display math
const t1 = parseRich('斜率是 $f\'(x) = \\frac{dy}{dx}$，用 **重點 $x^2$** 與 `a$b$c` 表示。');
assert(t1.some((t) => t.type === 'math' && !t.display && t.tex === "f'(x) = \\frac{dy}{dx}"), 'parses inline math');
assert(t1.some((t) => t.type === 'code' && t.text === 'a$b$c'), 'does not parse $ inside inline code');
assert(t1.some((t) => t.type === 'bold' && t.children.some((c) => c.type === 'math' && c.tex === 'x^2')), 'parses math inside bold');

// Display math
const t2 = parseRich('公式：$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$ 結束');
assert(t2.some((t) => t.type === 'math' && t.display && t.tex.includes('\\int_0^1')), 'parses display math');

// Currency safety: must NOT be misparsed as math
const c1 = parseRich('這本書 $5 美元，那本 $10 美元。');
assert(c1.every((t) => t.type === 'text'), 'currency with space stays plain text');

const c2 = parseRich('價格在 $100～$200 之間。');
assert(c2.every((t) => t.type === 'text'), 'currency range followed by digits stays plain text');

const c3 = parseRich('本課花費 $0.021');
assert(c3.every((t) => t.type === 'text'), 'single dollar price stays plain text');

// Single number inside math followed by non-digit works
const m1 = parseRich('答案是 $5$ 公尺');
assert(m1.some((t) => t.type === 'math' && t.tex === '5'), 'single numeric math token parses');

// stripRich removes formatting cleanly
assert(stripRich('看 **$x^2$** 和 *backlash* 與 `foo`') === '看 x^2 和 backlash 與 foo', 'stripRich flattens bold, italic, math and code');

// Italic parsing and multiplication safety
const it1 = parseRich('常見搭配 *put on hold*，而 2 * 3 * 4 不應變斜體。');
assert(it1.some((t) => t.type === 'italic' && t.children[0]?.type === 'text' && t.children[0].text === 'put on hold'), 'parses single-asterisk italic');
assert(it1.filter((t) => t.type === 'italic').length === 1, 'does not turn spaced multiplication into italic');

// extractMathMap extracts MathML and skips code lines
const map = extractMathMap({
  prompt: '當 $f\'(a) = 0$ 時，$a < b$',
  lines: ['const price = "$1 + $2"; // $x^2$'],
});
assert(Object.keys(map).length === 2, 'extractMathMap collects unique formulas');
assert(map["$f'(a) = 0$"]?.includes('<math'), 'renders MathML for quiz formula');
assert(!map['$x^2$'], 'skips code lines when extracting math');

// Learner profile prompt
assert(profilePrompt(undefined) === '', 'no profile -> empty prompt');
assert(profilePrompt({ level: 'auto', style: 'balanced', custom: '   ' }) === '', 'default profile -> empty prompt');
const pp = profilePrompt({ level: 'college', style: 'rigorous', custom: '專有名詞附英文' });
assert(pp.includes('University') && pp.includes('derivations') && pp.includes('專有名詞附英文'), 'custom profile prompt includes level, style, custom');

console.log(bad ? `${bad} failed` : 'rich & profile checks ok');
if (bad) process.exit(1);
