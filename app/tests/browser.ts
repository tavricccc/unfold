// Headless Edge driven over its debugging port, for the checks that need real input and motion.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { edge } from './page.ts';

export async function openBrowser(width = 800, height = 560) {
  if (!edge) throw new Error('needs Edge or Chrome');
  const dir = mkdtempSync(join(tmpdir(), 'unfold-browser-'));
  const proc = Bun.spawn([edge, '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--hide-scrollbars', `--window-size=${width},${height}`, 'about:blank'], { stdout: 'ignore', stderr: 'pipe' });
  let said = '', url = '';
  for await (const chunk of proc.stderr) { said += new TextDecoder().decode(chunk); url = /listening on (ws:\S+)/.exec(said)?.[1] ?? ''; if (url) break; }
  const ws = new WebSocket(url);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const waiting = new Map<number, { done: (v: any) => void; fail: (e: Error) => void }>();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    if (m.error) waiting.get(m.id)?.fail(new Error(m.error.message)); else waiting.get(m.id)?.done(m.result);
    waiting.delete(m.id);
  });
  const send = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((done, fail) => { waiting.set(++id, { done, fail }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const s = (method: string, params: object = {}) => send(method, params, sessionId);
  await s('Page.enable');
  await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  /** The value of an expression; undefined while the page is being replaced. */
  const evaluate = (expression: string) => s('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }).then((r) => r.result?.value, () => undefined);
  const mouse = (type: string, x: number, y: number) => s('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  return {
    evaluate,
    /** Opens a page made of this markup, and collects the errors its visual reports. */
    async open(html: string) {
      const f = join(dir, 'page.html');
      writeFileSync(f, html.replace('<head>', '<head><script>window.errors=[];addEventListener("message",e=>{if(e.data&&e.data.type==="widget-error")errors.push(e.data.message)})</script>'));
      await s('Page.navigate', { url: `file:///${f.replace(/\\/g, '/')}` });
      for (const end = Date.now() + 8000; Date.now() < end && !(await evaluate(`document.readyState==='complete'&&!!window.errors`)); ) await Bun.sleep(20);
      await Bun.sleep(60);
    },
    step: (index: number, animate: boolean) => evaluate(`postMessage({type:'step',index:${index},animate:${animate}},'*')`),
    async drag(from: [number, number], to: [number, number]) {
      await mouse('mousePressed', ...from);
      for (let k = 1; k <= 5; k++) await mouse('mouseMoved', from[0] + ((to[0] - from[0]) * k) / 5, from[1] + ((to[1] - from[1]) * k) / 5);
      await mouse('mouseReleased', ...to);
      await Bun.sleep(60);
    },
    async key(key: string) { for (const type of ['keyDown', 'keyUp']) await s('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[key] }); await Bun.sleep(60); },
    /** Opens an address, collecting everything the page fails on. */
    async go(url: string) {
      await s('Page.addScriptToEvaluateOnNewDocument', { source: 'window.failed=[];addEventListener("error",e=>failed.push(e.message));addEventListener("unhandledrejection",e=>failed.push(String(e.reason)))' });
      await s('Page.navigate', { url });
    },
    async shot(file: string) { writeFileSync(file, Buffer.from((await s('Page.captureScreenshot')).data, 'base64')); },
    /** Puts the page behind another tab, as when the learner's window is minimised. */
    async hide() { await send('Target.createTarget', { url: 'about:blank' }); await this.until('document.hidden'); },
    /** What the app's trial run (src/trial.ts) finds in this visual over its first `count` steps. */
    async trial(html: string, count: number): Promise<string[]> {
      await this.open(html.replace('<head>', '<head><script>addEventListener("message",e=>{if(e.data&&e.data.type==="trial-done")window.found=e.data.problems})</script>'));
      await evaluate(`postMessage({type:'trial',count:${count}},'*')`);
      return this.until<string[]>('window.found', 10_000);
    },
    /** Waits until the expression is true-ish, however busy the computer is, and returns it. */
    async until<T = unknown>(expression: string, ms = 5000): Promise<T> {
      for (const end = Date.now() + ms; ; await Bun.sleep(40)) {
        const v = await evaluate(expression);
        if (v || Date.now() > end) return v;
      }
    },
    async close() { ws.close(); proc.kill(); await proc.exited; try { rmSync(dir, { recursive: true, force: true }); } catch { /* Edge may still hold a file; it is in the temp folder */ } },
  };
}
