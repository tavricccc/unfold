// Trial run client for the sidecar: asks the app's window to run a jsx or html visual inside a
// hidden sandboxed iframe and reads back any runtime or layout problems over NDJSON on stdin.
// Visual code never executes in the sidecar itself.
import { StringDecoder } from 'node:string_decoder';
import type { Widget } from '../src/lesson.ts';

const DEFAULT_TIMEOUT_MS = 8000;

export const isCodeVisual = (w: Widget): boolean => w.kind === 'html' || w.kind === 'jsx';

/** The executable source string of a code visual, or undefined for other kinds. */
export function trialSource(w: Widget): string | undefined {
  if (w.kind === 'html') return w.html;
  if (w.kind === 'jsx') return w.js;
  return undefined;
}

/** Cache key combining kind, step count and source. */
export function trialKey(w: Widget, count: number): string | undefined {
  const src = trialSource(w);
  return src != null ? `${w.kind}:${count}:${src}` : undefined;
}

interface PendingTrial {
  resolve: (problems: string[]) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface TrialInput {
  on: (event: string, listener: (...args: any[]) => void) => unknown;
  removeListener: (event: string, listener: (...args: any[]) => void) => unknown;
  resume?: () => unknown;
  pause?: () => unknown;
  unref?: () => unknown;
  destroy?: () => unknown;
}

export interface TrialOptions {
  /** Whether trials are enabled; defaults to process.env.UNFOLD_TRIAL === '1'. */
  enabled?: () => boolean;
  /** Emits a trial request event on stdout as NDJSON. */
  emit?: (o: unknown) => void;
  /** Max time to wait for a trial reply in ms (default: 8000). */
  timeoutMs?: number;
  /** Logger for timeout messages (default: console.error). */
  log?: (msg: string) => void;
  /** Input stream to read NDJSON lines from (default: process.stdin). */
  input?: TrialInput;
}

export interface TrialRunner {
  enabled: () => boolean;
  readRequest: () => Promise<string>;
  tryVisual: (widget: Widget, count: number) => Promise<string[]>;
  close: () => void;
}

export function createTrialRunner(opts: TrialOptions = {}): TrialRunner {
  const isEnabled = opts.enabled ?? (() => process.env.UNFOLD_TRIAL === '1');
  const send = opts.emit ?? ((o: unknown) => process.stdout.write(JSON.stringify(o) + '\n'));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const log = opts.log ?? ((msg: string) => console.error(msg));
  const input: TrialInput = opts.input ?? process.stdin;

  let buf = '';
  // a chunk may end in the middle of a Chinese character
  const decoder = new StringDecoder('utf8');
  let started = false;
  let closed = false;
  let eof = false;
  let reqResolve: ((line: string) => void) | undefined;
  let reqReject: ((err: unknown) => void) | undefined;
  let reqDone = false;
  let nextId = 1;
  const pending = new Map<number, PendingTrial>();
  const cache = new Map<string, Promise<string[]>>();

  const settleAll = (problems: string[]) => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.resolve(problems);
    }
  };

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (!reqDone) {
      reqDone = true;
      const r = reqResolve;
      reqResolve = undefined;
      reqReject = undefined;
      r?.(trimmed);
      return;
    }
    try {
      const msg = JSON.parse(trimmed) as { type?: unknown; trial?: unknown; problems?: unknown };
      if (msg.type === 'trial-result' && typeof msg.trial === 'number') {
        const entry = pending.get(msg.trial);
        if (entry) {
          clearTimeout(entry.timer);
          pending.delete(msg.trial);
          const list = Array.isArray(msg.problems) ? msg.problems.map(String) : [];
          entry.resolve(list);
        }
      }
    } catch {
      // Ignore malformed lines on stdin.
    }
  };

  const onData = (chunk: Buffer | string) => {
    buf += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      handleLine(line);
    }
  };

  const onEnd = () => {
    eof = true;
    if (buf.length > 0) {
      const rest = buf;
      buf = '';
      handleLine(rest);
    }
    if (!reqDone) {
      reqDone = true;
      const r = reqResolve;
      reqResolve = undefined;
      reqReject = undefined;
      r?.('');
    }
    // Pending trials can no longer receive a reply: treat as untried.
    settleAll([]);
  };

  const onError = (err: unknown) => {
    eof = true;
    if (!reqDone) {
      reqDone = true;
      const r = reqReject;
      reqResolve = undefined;
      reqReject = undefined;
      r?.(err);
    }
    settleAll([]);
  };

  const startReading = () => {
    if (started || closed) return;
    started = true;
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('close', onEnd);
    input.on('error', onError);
    if (typeof (input as { resume?: () => void }).resume === 'function') {
      (input as { resume: () => void }).resume();
    }
  };

  const readRequest = (): Promise<string> => {
    if (reqDone) return Promise.resolve('');
    startReading();
    return new Promise((resolve, reject) => {
      reqResolve = resolve;
      reqReject = reject;
    });
  };

  const tryVisual = (widget: Widget, count: number): Promise<string[]> => {
    if (!isEnabled() || eof || closed) return Promise.resolve([]);
    const key = trialKey(widget, count);
    if (!key) return Promise.resolve([]);
    const cached = cache.get(key);
    if (cached) return cached;

    startReading();
    const id = nextId++;
    const p = new Promise<string[]>((resolve) => {
      const timer = setTimeout(() => {
        if (!pending.delete(id)) return;
        log(`trial ${id} timed out after ${timeoutMs}ms`);
        resolve([]);
      }, timeoutMs);
      pending.set(id, { resolve, timer });
      try {
        send({ type: 'trial', trial: id, widget, count });
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        log(`trial ${id} emit failed: ${e instanceof Error ? e.message : e}`);
        resolve([]);
      }
    });
    cache.set(key, p);
    return p;
  };

  const close = () => {
    if (closed) return;
    closed = true;
    settleAll([]);
    if (started) {
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      input.removeListener('close', onEnd);
      input.removeListener('error', onError);
    }
    try { input.pause?.(); } catch { /* ignore */ }
    try { input.unref?.(); } catch { /* ignore */ }
    try { input.destroy?.(); } catch { /* ignore */ }
  };

  return { enabled: isEnabled, readRequest, tryVisual, close };
}

const defaultRunner = createTrialRunner();

export const trialsEnabled = () => defaultRunner.enabled();
export const readRequest = () => defaultRunner.readRequest();
export const tryVisual = (widget: Widget, count: number) => defaultRunner.tryVisual(widget, count);
export const closeTrials = () => defaultRunner.close();
