// Opens the real interface in headless Edge: the demo build, which plays the sample lessons without
// Claude. Catches what the type check and the build cannot, such as code that only runs outside a browser.
// Run: bun tests/app.browser.ts [folder for a screenshot]
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBrowser } from './browser.ts';

let bad = 0;
const ok = (cond: unknown, what: string, got?: unknown) => { if (!cond) { bad++; console.log('FAIL:', what, got ?? ''); } };
const app = join(import.meta.dir, '..'), out = mkdtempSync(join(tmpdir(), 'unfold-app-'));
const built = Bun.spawnSync([process.execPath, 'x', 'vite', 'build', '--mode', 'demo', '--base', './', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], { cwd: app });
if (built.exitCode) throw new Error(built.stderr.toString());
const server = Bun.serve({ port: 0, fetch: (r) => { const p = decodeURIComponent(new URL(r.url).pathname); return new Response(Bun.file(join(out, p === '/' ? 'index.html' : p))); } });
const b = await openBrowser(1280, 800);
await b.go(`http://localhost:${server.port}/`);
ok(await b.until(`document.querySelector('#root')?.innerText.length > 40`), 'the home screen shows', await b.evaluate('failed'));
const lesson = `[...document.querySelectorAll('button, a, [role=button]')].find((e) => /${process.env.LESSON ?? '月相'}/.test(e.textContent))`;
ok(await b.until(`!!${lesson}`), 'a lesson is listed');
await b.evaluate(`${lesson}.click()`);
ok(await b.until(`!!document.querySelector('iframe.hw.ready')`), 'its visual loads', await b.evaluate('document.body.innerText.slice(0, 300)'));
await b.key('ArrowRight');
await Bun.sleep(1200);
if (process.argv[2]) await b.shot(join(process.argv[2], 'app.png'));
ok(!(await b.evaluate(`!!document.querySelector('.werr')`)), 'no visual reports a problem');
ok(!((await b.evaluate('failed')) as string[]).length, 'nothing fails', await b.evaluate('failed'));
await b.close();
await server.stop(true);
rmSync(out, { recursive: true, force: true });
console.log(bad ? `${bad} failed` : 'app checks ok');
process.exit(bad ? 1 : 0);
