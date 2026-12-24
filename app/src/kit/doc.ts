import type { KitKind, QuizEntry, SketchSpec, Step, Widget } from '../lesson';
import { demoMode } from '../demo';
import { extractMathMap } from '../rich';
import { ICONS } from './icons';
import preact from './preact.js?raw';
import answer from './answer.js?raw';
import parts from './parts.js?raw';
import runtime from './runtime.js?raw';

/** JSON that is safe inside a <script> element. */
const js = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/** The kit, loaded ahead of every visual: its icons, the answer matcher and the `U` runtime. */
export const KIT_HEAD = `<script>window.__UNFOLD_ICONS=${js(ICONS)}</script><script>${answer}</script><script>${runtime}</script>`;

/**
 * Runs each inline script of a written visual inside a block, so its top-level const and let
 * cannot collide with the window's own names (a `const top` or `const name` would otherwise stop
 * the whole script). Function declarations still reach the global scope, for inline handlers.
 */
export function isolate(html: string): string {
  return html.replace(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi, (all, attrs = '', code: string) =>
    /\bsrc\s*=|type\s*=\s*["']?module/i.test(attrs) ? all : `<script${attrs}>{\n${code}\n}</script>`);
}

/** The whole page a sandboxed visual runs in: the host's theme, the kit, then the visual's own markup. No network. */
export const frameDoc = (body: string, vars: string) => `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:">
<style>:root{${vars}} html,body{margin:0;height:100%;overflow:hidden;background:transparent;color:var(--fg);font-family:var(--sans);font-size:var(--para-fs,15px);-webkit-font-smoothing:antialiased;font-kerning:normal} body>*:not(script):not(style){max-width:100%}</style>
${KIT_HEAD}</head><body>${isolate(body)}</body></html>`;

/** The markup of a jsx visual: Preact, the kit's parts, then the compiled code, which defines App. */
export const jsxBody = (code: string) =>
  `<script>${preact}</script><script>${parts}</script><script>U.play(function(P){with(P){return (function(){${code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')}\n;return App})()}})</script>`;

/** The markup of a visual that runs in the sandboxed frame, or undefined for the app's own (plot, bubble-sort). */
export function widgetBody(w: Widget, steps: Step[]): string | undefined {
  if (w.kind === 'html') return w.html;
  if (w.kind === 'jsx') return w.js && jsxBody(w.js);
  return (w as unknown as Record<string, unknown>)[w.kind] && w.kind !== 'plot' && w.kind !== 'bubble-sort' ? kitBody(w, steps) : undefined;
}

export interface QuizRef { text: string; source?: string }

/** The markup of one finished sketch, with everything in it on show (side notes, retold chapters). */
export const stillSketch = (spec: SketchSpec) => `<style>.u-root{padding:6px}</style><script>U.mount("sketch", ${js(spec)}, [])</script>`;

/** The markup of a declarative kit visual, driven by the chapter's steps. */
export function kitBody(w: Widget, steps: Step[], initialQuiz?: Record<string, QuizEntry>, quizRef?: QuizRef): string {
  const kind = w.kind as KitKind;
  const spec = w[kind];
  const lean = steps.map((s) => ({ reveal: s.reveal, focus: s.focus }));
  const math = extractMathMap(spec);
  const pre: string[] = [];
  if (Object.keys(math).length) pre.push(`window.__UNFOLD_MATH=${js(math)};`);
  if (initialQuiz && Object.keys(initialQuiz).length) pre.push(`window.__UNFOLD_QUIZ_STATE=${js(initialQuiz)};`);
  if (demoMode) pre.push('window.__UNFOLD_ALONE=true;');
  if (quizRef?.text) pre.push(`window.__UNFOLD_QUIZ_REF=${js(quizRef)};`);
  return `<script>${pre.join('')}U.mount(${js(kind)}, ${js(spec)}, ${js(lean)})</script>`;
}
