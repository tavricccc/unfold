import { useMemo, useState } from 'react';
import { stillSketch } from '../kit/doc';
import type { SketchSpec } from '../lesson';
import { HtmlWidget } from './HtmlWidget';

/** Width over height of a sketch's own canvas: the frame's shape until the drawing reports its own. */
function ratioOf(svg: string): number {
  const [, , w, h] = (/viewBox\s*=\s*["']([^"']+)["']/.exec(svg)?.[1] ?? '').trim().split(/[\s,]+/).map(Number);
  return w > 0 && h > 0 ? w / h : 16 / 9;
}

/** A finished sketch with everything on show: in side notes, retellings and on the home screen. */
export function StillSketch({ sketch, className = '' }: { sketch: SketchSpec; className?: string }) {
  const { svg, alt } = sketch;
  const [drawn, setDrawn] = useState(0);
  // the title is written by whoever shows it, so the frame holds only the picture
  const html = useMemo(() => stillSketch({ svg, alt }), [svg, alt]);
  return (
    <div className={`still ${className}`} style={{ aspectRatio: drawn || ratioOf(svg) }}>
      <HtmlWidget html={html} kit step={0} animate={false} onRatio={setDrawn} />
    </div>
  );
}
