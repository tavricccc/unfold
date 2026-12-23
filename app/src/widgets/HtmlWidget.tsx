import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { isolate, KIT_HEAD } from '../kit/doc';
import { loadWidgetFonts, type FontPayload } from '../kit/fonts';
import type { QuizEntry } from '../lesson';
import type { WidgetHandle, WidgetProps } from './types';

const VARS = ['--fg', '--fg-2', '--fg-3', '--fg-4', '--line', '--line-2', '--sub', '--bg', '--raise', '--hover', '--acc', '--acc-soft', '--acc-ink', '--acc-fg', '--done', '--danger', '--sans', '--mono', '--para-fs', '--para-lh'];
/** How long after a step change an html widget counts as still animating. */
const ANIM_MS = 1600;

function themeVars() {
  const cs = getComputedStyle(document.documentElement);
  return VARS.map((v) => `${v}:${cs.getPropertyValue(v).trim()};`).join('');
}

/**
 * Runs a Claude-written widget (or declarative kit visual) in a sandboxed iframe: scripts allowed,
 * no same-origin access, no network (CSP), driven by postMessage({ type: 'step', index, animate }).
 * Theme & accent changes are pushed live over postMessage so the iframe never reloads or loses state.
 */
export const HtmlWidget = forwardRef<
  WidgetHandle,
  WidgetProps & {
    html: string;
    kit?: boolean;
    onError?: (message: string) => void;
    quizState?: Record<string, QuizEntry>;
    onQuizChange?: (state: Record<string, QuizEntry>) => void;
    /** `state`: the quiz's answers as the frame has them, which may be newer than the saved record */
    onQuizAsk?: (questionIds: string[], state?: Record<string, QuizEntry>) => void;
    onContextMenu?: (pos: { clientX: number; clientY: number; selection: string }) => void;
    /** width over height of a sketch as it was actually drawn */
    onRatio?: (ratio: number) => void;
    /** words selected inside the visual, and where they are on the page; empty text when let go */
    onSelect?: (sel: { text: string; clientX: number; clientY: number }) => void;
  }
>(function HtmlWidget({ html, kit, step, animate, onError, quizState, onQuizChange, onQuizAsk, onContextMenu, onSelect, onRatio }, ref) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  const changedAt = useRef(0);
  const replayTimer = useRef<number | undefined>(undefined);
  const stepRef = useRef(step);
  stepRef.current = step;
  const quizRef = useRef(quizState);
  quizRef.current = quizState;
  const fontsRef = useRef<FontPayload[] | null>(null);
  const frameReady = useRef(false);

  // Only capture initial vars when `html` changes; live theme & font-size updates flow via postMessage.
  const doc = useMemo(() => `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:">
<style>:root{${themeVars()}} html,body{margin:0;height:100%;overflow:hidden;background:transparent;color:var(--fg);font-family:var(--sans);font-size:var(--para-fs,15px);-webkit-font-smoothing:antialiased;font-kerning:normal} body>*:not(script):not(style){max-width:100%}</style>
${KIT_HEAD}</head><body>${isolate(html)}</body></html>`, [html]);

  useEffect(() => {
    setLoaded(false);
    frameReady.current = false;
    fontsRef.current = null;
    let cancelled = false;
    void loadWidgetFonts(html).then((faces) => {
      if (cancelled || !faces.length) return;
      fontsRef.current = faces;
      if (frameReady.current) frame.current?.contentWindow?.postMessage({ type: 'fonts', faces }, '*');
    });
    return () => { cancelled = true; };
  }, [doc, html]);

  // Push theme/accent/font-size changes live without reloading the iframe.
  useEffect(() => {
    const pushTheme = () => {
      frame.current?.contentWindow?.postMessage({ type: 'theme', vars: themeVars() }, '*');
    };
    const mo = new MutationObserver(pushTheme);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent', 'data-size'] });
    return () => mo.disconnect();
  }, []);

  const errRef = useRef(onError);
  errRef.current = onError;
  const quizChangeRef = useRef(onQuizChange);
  quizChangeRef.current = onQuizChange;
  const quizAskRef = useRef(onQuizAsk);
  quizAskRef.current = onQuizAsk;
  const ctxRef = useRef(onContextMenu);
  ctxRef.current = onContextMenu;
  const selRef = useRef(onSelect);
  selRef.current = onSelect;
  const ratioRef = useRef(onRatio);
  ratioRef.current = onRatio;

  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || !e.data) return;
      const d = e.data;
      if (d.type === 'widget-error') {
        console.error('widget error:', d.message);
        errRef.current?.(String(d.message));
      } else if (d.type === 'quiz-update' && d.state && typeof d.state === 'object') {
        quizChangeRef.current?.(d.state as Record<string, QuizEntry>);
      } else if (d.type === 'quiz-ask' && Array.isArray(d.questionIds)) {
        const state = d.state && typeof d.state === 'object' ? (d.state as Record<string, QuizEntry>) : undefined;
        quizAskRef.current?.(d.questionIds.map(String), state);
      } else if (d.type === 'widget-ratio' && Number(d.ratio) > 0) {
        ratioRef.current?.(Number(d.ratio));
      } else if (d.type === 'widget-select') {
        const rect = frame.current?.getBoundingClientRect();
        if (rect) selRef.current?.({ text: String(d.text ?? ''), clientX: rect.left + (Number(d.x) || 0), clientY: rect.top + (Number(d.y) || 0) });
      } else if (d.type === 'widget-contextmenu') {
        const rect = frame.current?.getBoundingClientRect();
        if (!rect) return;
        ctxRef.current?.({
          clientX: rect.left + (Number(d.x) || 0),
          clientY: rect.top + (Number(d.y) || 0),
          selection: typeof d.selection === 'string' ? d.selection : '',
        });
      }
    };
    addEventListener('message', on);
    return () => removeEventListener('message', on);
  }, []);

  const post = (msg: Record<string, unknown>) => frame.current?.contentWindow?.postMessage(msg, '*');

  useEffect(() => {
    window.clearTimeout(replayTimer.current);
    changedAt.current = animate ? Date.now() : 0;
    post({ type: 'step', index: step, animate });
  }, [step, animate]);

  useEffect(() => () => window.clearTimeout(replayTimer.current), []);

  useImperativeHandle(ref, () => ({
    busy: () => Date.now() - changedAt.current < ANIM_MS,
    finish: () => {
      window.clearTimeout(replayTimer.current);
      changedAt.current = 0;
      post({ type: 'step', index: stepRef.current, animate: false });
    },
    replay: () => {
      window.clearTimeout(replayTimer.current);
      changedAt.current = Date.now();
      if (kit) {
        post({ type: 'replay', index: stepRef.current });
      } else if (stepRef.current > 0) {
        post({ type: 'step', index: stepRef.current - 1, animate: false });
        replayTimer.current = window.setTimeout(() => post({ type: 'step', index: stepRef.current, animate: true }), 36);
      } else {
        post({ type: 'replay', index: 0 });
      }
    },
  }), [kit]);

  return (
    <iframe
      ref={frame} className={`hw${loaded ? ' ready' : ''}`} title="互動元件" sandbox="allow-scripts" srcDoc={doc}
      onLoad={() => {
        frameReady.current = true;
        post({ type: 'theme', vars: themeVars() });
        if (fontsRef.current?.length) post({ type: 'fonts', faces: fontsRef.current });
        if (quizRef.current && Object.keys(quizRef.current).length) {
          post({ type: 'quiz-state', state: quizRef.current });
        }
        post({ type: 'step', index: stepRef.current, animate: false });
        setLoaded(true);
      }}
    />
  );
});
