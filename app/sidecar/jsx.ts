// Compiles a jsx visual when it is written, so the app can run it without carrying a compiler. The
// code is only translated here, never run: it runs in the sandboxed frame (src/kit/parts.js).
import { ICONS } from '../src/kit/icons.ts';
import type { Step, Widget } from '../src/lesson.ts';

/** The one part of Bun this needs (the app's own types leave Bun out). */
declare const Bun: { Transpiler: new (o: object) => { transformSync(code: string): string } };

/** What the frame gives a jsx visual; anything else it uses it has to define itself. */
export const PARTS = ['Scene', 'Row', 'Controls', 'Kit', 'Slider', 'Choice', 'Toggle', 'Button', 'Value', 'Axes', 'Curve', 'Area', 'Line', 'Arrow', 'Dot', 'Shape', 'Label', 'Icon', 'Drag', 'Show', 'Fragment'] as const;

let made: { transformSync(code: string): string } | undefined;
// Made when first used: the browser preview loads this file too (through check.ts), and has no Bun.
// The names are ones a visual would not pick for itself: `h` is what it calls a height.
const transpiler = () => made ??= new Bun.Transpiler({
  loader: 'jsx', target: 'browser',
  tsconfig: JSON.stringify({ compilerOptions: { jsx: 'react', jsxFactory: '__h', jsxFragmentFactory: '__Fragment' } }),
});
const done = new Map<string, { js: string } | { error: string }>();

/** The code the frame runs, or what is wrong with the source. */
export function compileJsx(source: string): { js: string } | { error: string } {
  const known = done.get(source);
  if (known) return known;
  let out: { js: string } | { error: string };
  try {
    out = { js: transpiler().transformSync(source.replace(/^\s*export\s+(?:default\s+)?(?=(?:async\s+)?(?:function|const|let|class)\b)/gm, '')) };
  } catch (e) {
    // a syntax error comes alone or as a list of them, each with the line it is on
    const list = (e instanceof AggregateError ? e.errors : [e]) as { message: string; position?: { line: number; lineText: string } | null }[];
    out = { error: list.slice(0, 3).map((x) => `${x.message}${x.position ? ` (line ${x.position.line}: ${x.position.lineText.trim().slice(0, 80)})` : ''}`).join('; ') };
  }
  done.set(source, out);
  return out;
}

/** Problems with a jsx visual's source that can be told without running it. */
export function jsxProblems(source: string | undefined): string[] {
  if (!source?.trim()) return ['the jsx visual is empty'];
  const built = compileJsx(source);
  if ('error' in built) return [`the jsx does not parse: ${built.error}`];
  const out: string[] = [];
  if (/^\s*import\b|\bimport\s*\(|\brequire\s*\(/m.test(source)) out.push('the jsx imports a module; every part and hook is already there, without importing');
  if (!/\b(?:function\s+App\b|(?:const|let|class)\s+App\b)/.test(source)) out.push('the jsx must define a component named App');
  // in the compiled code a part is always __h's first argument, so text and comparisons are not mistaken for one
  const used = new Set([...built.js.matchAll(/\b__h\(\s*([A-Z]\w*)/g)].map((m) => m[1]));
  for (const name of used) {
    if (!(PARTS as readonly string[]).includes(name) && !new RegExp(`\\b(?:function|const|let|class)\\s+${name}\\b`).test(source)) out.push(`<${name}> is not a part and is not defined`);
  }
  for (const m of source.matchAll(/<Icon\b[^>]*?\bname\s*=\s*(?:\{\s*)?["']([\w-]+)["']/g)) if (!ICONS[m[1]]) out.push(`unknown icon "${m[1]}"`);
  if (/\b(?:src|href)\s*=\s*\{?\s*["'`]https?:/i.test(source)) out.push('the jsx loads an external URL; it must be self-contained');
  return out;
}

/** The visual with its compiled code, for the app to run; other visuals as they are. */
export function compiled(w: Widget): Widget {
  if (w.kind !== 'jsx' || !w.jsx) return w;
  const built = compileJsx(w.jsx);
  return 'js' in built ? { ...w, js: built.js } : w;
}
export const compiledSteps = (steps: Step[]): Step[] => steps.map((st) => (st.scene?.kind === 'jsx' ? { ...st, scene: compiled(st.scene) } : st));
