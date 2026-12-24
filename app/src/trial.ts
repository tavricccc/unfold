// Runs a Claude-written jsx or html visual inside a hidden sandboxed iframe so runtime and
// layout problems can be caught before the learner sees it. Trials run one at a time.
import { frameDoc, widgetBody } from './kit/doc';
import type { Widget } from './lesson';
import { themeVars } from './widgets/HtmlWidget';

const TIMEOUT_MS = 6000;
let queue: Promise<void> = Promise.resolve();

function runOne(widget: Widget, count: number): Promise<string[]> {
  const body = widgetBody(widget, []);
  if (!body || typeof document === 'undefined') return Promise.resolve([]);
  const doc = frameDoc(body, themeVars());
  return new Promise<string[]>((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.title = '畫面試跑';
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.tabIndex = -1;
    // Keep inside the viewport behind everything: offscreen frames get throttled by the browser.
    Object.assign(iframe.style, {
      position: 'fixed',
      left: '0',
      top: '0',
      width: '820px',
      height: '560px',
      border: '0',
      opacity: '0',
      pointerEvents: 'none',
      zIndex: '-1',
    });

    let done = false;
    const finish = (problems: string[]) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      removeEventListener('message', onMsg);
      iframe.removeEventListener('load', onLoad);
      iframe.remove();
      resolve(problems);
    };

    const onMsg = (e: MessageEvent) => {
      if (e.source !== iframe.contentWindow || !e.data) return;
      const d = e.data as { type?: unknown; problems?: unknown };
      if (d.type === 'trial-done') {
        finish(Array.isArray(d.problems) ? d.problems.map(String) : []);
      }
    };

    const onLoad = () => {
      iframe.contentWindow?.postMessage({ type: 'trial', count }, '*');
    };

    const timer = window.setTimeout(() => finish([]), TIMEOUT_MS);
    addEventListener('message', onMsg);
    iframe.addEventListener('load', onLoad, { once: true });
    iframe.srcdoc = doc;
    document.body.appendChild(iframe);
  });
}

/** Runs a trial of `widget` through steps 0..count-1, serialized so only one hidden frame runs at once. */
export function runTrial(widget: Widget, count: number): Promise<string[]> {
  const res = queue.then(() => runOne(widget, count), () => runOne(widget, count));
  queue = res.then(() => undefined, () => undefined);
  return res;
}
