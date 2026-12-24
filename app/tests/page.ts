// Builds the page a visual runs in outside the app, from the app's own src/kit/doc.ts, for the checks
// that look at visuals in headless Edge and for eval/shot.ts.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Step, Widget } from '../src/lesson.ts';

const app = join(import.meta.dir, '..');
const built = await Bun.build({
  entrypoints: [join(app, 'src/kit/doc.ts')], target: 'bun',
  plugins: [{
    name: 'raw',
    setup(b) {
      b.onResolve({ filter: /\?raw$/ }, (a) => ({ path: resolve(dirname(a.importer), a.path.replace('?raw', '')), namespace: 'raw' }));
      // the demo's lessons are found by Vite, which is not here
      b.onLoad({ filter: /[\\/]src[\\/]demo\.ts$/ }, () => ({ contents: 'export const demoMode = false;', loader: 'js' }));
      b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: `export default ${JSON.stringify(readFileSync(a.path, 'utf8'))}`, loader: 'js' }));
    },
  }],
});
if (!built.success) throw new AggregateError(built.logs, 'could not build src/kit/doc.ts');
const url = URL.createObjectURL(new Blob([await built.outputs[0].text()], { type: 'text/javascript' }));
const doc = await import(url) as typeof import('../src/kit/doc.ts');

const css = readFileSync(join(app, 'src/styles.css'), 'utf8');
const block = (sel: string) => { const i = css.indexOf(`${sel} {`); if (i < 0) throw new Error(`no ${sel} in styles.css`); return css.slice(css.indexOf('{', i) + 1, css.indexOf('}', i)); };
/** The app's theme variables, light or dark. */
export const vars = (dark: boolean) => `${block(':root')};${dark ? block('[data-theme="dark"]') : ''}`.replace(/\/\*[\s\S]*?\*\//g, '');

/** The whole page of a sandboxed visual, as the app frames it; undefined for plot and bubble-sort. */
export function page(w: Widget, steps: Step[], dark = false): string | undefined {
  const body = doc.widgetBody(w, steps);
  return body && doc.frameDoc(body, vars(dark));
}
export const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => existsSync(p));
