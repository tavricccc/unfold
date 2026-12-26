import { useEffect, useMemo, useRef, useState } from 'react';
import { frameDoc } from '../kit/doc';
import { loadWidgetFonts, type FontPayload } from '../kit/fonts';
import { themeVars } from './HtmlWidget';

/**
 * Shows a streaming sketch SVG preview inside a single sandboxed iframe without reloading:
 * the frame loads once and receives `{ type: 'sketch-draft', svg }` messages as shapes arrive.
 */
export function SketchDraft({ svg }: { svg: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  const ready = useRef(false);
  const svgRef = useRef(svg);
  svgRef.current = svg;
  const fontsRef = useRef<FontPayload[] | null>(null);

  const doc = useMemo(() => frameDoc('', themeVars()), []);

  useEffect(() => {
    const pushTheme = () => {
      frame.current?.contentWindow?.postMessage({ type: 'theme', vars: themeVars() }, '*');
    };
    const mo = new MutationObserver(pushTheme);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent', 'data-size'] });
    return () => mo.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadWidgetFonts(svg).then((faces) => {
      if (cancelled || !faces.length) return;
      fontsRef.current = faces;
      if (ready.current) frame.current?.contentWindow?.postMessage({ type: 'fonts', faces }, '*');
    });
    return () => { cancelled = true; };
  }, [svg]);

  useEffect(() => {
    if (ready.current) frame.current?.contentWindow?.postMessage({ type: 'sketch-draft', svg }, '*');
  }, [svg]);

  return (
    <iframe
      ref={frame}
      className={`sk-draft${loaded ? ' ready' : ''}`}
      title="草圖預覽"
      sandbox="allow-scripts"
      srcDoc={doc}
      aria-hidden="true"
      tabIndex={-1}
      onLoad={() => {
        ready.current = true;
        const win = frame.current?.contentWindow;
        if (!win) return;
        win.postMessage({ type: 'theme', vars: themeVars() }, '*');
        if (fontsRef.current?.length) win.postMessage({ type: 'fonts', faces: fontsRef.current }, '*');
        win.postMessage({ type: 'sketch-draft', svg: svgRef.current }, '*');
        setLoaded(true);
      }}
    />
  );
}
