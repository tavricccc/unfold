// The parts a jsx visual is built from, run inside the sandboxed frame after Preact and the `U` runtime.
// Claude writes `App` with them (see "Writing a jsx visual" in sidecar/prompt.ts); looks, dragging,
// keyboard use and the motion between steps live here, so a visual only says what it shows.
//   - state:    useSteps(states), useStep(), useClock(on)
//   - layout:   Scene, Row, Controls, Kit
//   - controls: Slider, Choice, Toggle, Button, Value
//   - drawing:  Axes, Curve, Area, Line, Arrow, Dot, Shape, Label, Icon, Drag, Show
// Drawing parts take the coordinates of what they sit in: the Scene's units, or the data inside Axes.
// Keep the names in step with PARTS in sidecar/jsx.ts.
/* eslint-disable */
(function () {
  'use strict';
  const { h, Fragment, Component, render, createContext, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useContext } = window.__PREACT;
  const COLORS = { accent: 'var(--acc)', soft: 'var(--acc-soft)', ink: 'var(--fg)', muted: 'var(--fg-2)', faint: 'var(--fg-3)', line: 'var(--line-2,var(--line))', fill: 'var(--sub)', paper: 'var(--bg)', none: 'none' };
  const paint = (c, or) => COLORS[c || or] || c;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  /** Told to the host like any other error, without stopping what is already drawn. */
  const complain = (err) => queueMicrotask(() => { throw err instanceof Error ? err : new Error(String(err)); });

  // ---------- steps & motion ----------
  let now = { index: 0, animate: false };
  const watchers = new Set();
  const useNow = () => {
    const [s, set] = useState(now);
    useLayoutEffect(() => { watchers.add(set); set(now); return () => watchers.delete(set); }, []);
    return s;
  };
  const useStep = () => useNow().index;
  const mix = (a, b, t) => {
    if (t >= 1) return b;
    if (Number.isFinite(a) && Number.isFinite(b)) return U.lerp(a, b, t);
    if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return b.map((v, i) => mix(a[i], v, t));
    return b;
  };
  /**
   * The state the picture is drawn from: states[step], with its numbers moving there when the step
   * changes. `set` is the learner's own change; it holds until the next step.
   */
  const useSteps = (states, { ms = 700 } = {}) => {
    const step = useNow();
    const at = (i) => states[Math.min(i, states.length - 1)] || {};
    const [v, show] = useState(() => at(step.index));
    // where the state rests or is heading, and which motion may still write to it
    const mine = useRef({ rest: v, seen: v, run: 0 }).current;
    const put = (next) => { mine.seen = next; show(next); };
    useLayoutEffect(() => {
      const from = mine.seen, to = at(step.index), run = ++mine.run;
      mine.rest = to;
      if (!step.animate) { put(to); return; }
      U.tween(ms, (t) => {
        if (run !== mine.run) return;
        const next = {};
        for (const k in to) next[k] = mix(from[k], to[k], t);
        put(next);
      });
    }, [step]);
    const set = useCallback((change) => {
      mine.run++;
      mine.rest = { ...mine.rest, ...(typeof change === 'function' ? change(mine.rest) : change) };
      put(mine.rest);
    }, []);
    return [v, set];
  };
  /** Seconds since it was first shown, for motion that never stops; stands still while `on` is false. */
  const useClock = (on = true) => {
    const [t, set] = useState(0);
    const sofar = useRef(0);
    useEffect(() => {
      if (!on) return;
      let id, last;
      const tick = (ms) => {
        // a frame that was hidden for a while carries on from where it was
        sofar.current += Math.min(0.1, (ms - (last ?? ms)) / 1000);
        last = ms;
        set(sofar.current);
        id = requestAnimationFrame(tick);
      };
      id = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(id);
    }, [on]);
    return t;
  };

  // ---------- layout ----------
  /** How coordinates map to the svg's units: x and y there, and back; `box` limits dragging. */
  const FLAT = { x: (v) => v, y: (v) => v, backX: (v) => v, backY: (v) => v };
  const Space = createContext(null);
  const useSpace = () => useContext(Space) || FLAT;

  const Scene = ({ w = 800, h: tall = 480, label, children }) => h('div', { class: 'x-scene' },
    h('svg', { viewBox: `0 0 ${w} ${tall}`, preserveAspectRatio: 'xMidYMid meet', role: label ? 'img' : null, 'aria-label': label, style: { maxWidth: `${w * 1.6}px`, maxHeight: `${tall * 1.6}px` } },
      h(Space.Provider, { value: { ...FLAT, w, h: tall, box: [0, 0, w, tall] } }, children)));
  const Row = ({ children }) => h('div', { class: 'x-row' }, children);
  const Controls = ({ children }) => h('div', { class: 'x-ctl' }, children);
  /** One of the kit's own visuals beside the rest; its steps are the scene's. */
  const Kit = ({ kind, spec, steps }) => {
    const host = useRef(null);
    useLayoutEffect(() => { U.mount(kind, spec, steps || [], host.current); }, []);
    return h('div', { class: 'x-kit', ref: host });
  };

  // ---------- controls ----------
  const decimals = (step) => clamp((String(step).split('.')[1] || '').length, 0, 6);
  const text = (v, digits, unit) => {
    if (typeof v !== 'number') return `${v ?? ''}${unit ? ` ${unit}` : ''}`;
    if (!Number.isFinite(v)) return '—';
    const s = (digits == null ? String(Number(v.toPrecision(4))) : v.toFixed(digits)).replace('-', '−');
    return unit ? `${s}${/^[°%′″]/.test(unit) ? '' : ' '}${unit}` : s;
  };
  const Slider = ({ label, value, min = 0, max = 1, step, unit, digits, onChange }) => {
    const by = step || (max - min) / 100;
    const share = clamp(((value - min) / (max - min || 1)) * 100, 0, 100);
    return h('label', { class: 'x-sl' },
      h('span', null, label),
      h('input', { type: 'range', min, max, step: by, value, style: { '--p': `${share}%` }, onInput: (e) => onChange && onChange(Number(e.currentTarget.value)) }),
      h('b', null, text(value, digits ?? decimals(step || Number(by.toPrecision(1))), unit)));
  };
  /** One of a few: options are words, or { value, label }. */
  const Choice = ({ label, options, value, onChange }) => h('div', { class: 'x-seg', role: 'group', 'aria-label': label },
    (options || []).map((o) => {
      const it = o && typeof o === 'object' ? o : { value: o, label: String(o) };
      return h('button', { type: 'button', key: String(it.value), 'aria-pressed': it.value === value ? 'true' : 'false', onClick: () => onChange && onChange(it.value) }, it.label);
    }));
  const Toggle = ({ label, value, onChange }) => h('button', { type: 'button', class: 'x-btn', 'aria-pressed': value ? 'true' : 'false', onClick: () => onChange && onChange(!value) }, label);
  const Button = ({ label, children, disabled, onClick }) => h('button', { type: 'button', class: 'x-btn', disabled, onClick }, label ?? children);
  const Value = ({ label, value, unit, digits }) => h('div', { class: 'x-val' }, h('span', null, label), h('b', null, text(value, digits, unit)));

  // ---------- drawing ----------
  const stroke = ({ color, width = 2, dashed }, or = 'ink') => ({ stroke: paint(color, or), 'stroke-width': width, 'stroke-dasharray': dashed ? '6 6' : null, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  const pathOf = (pts) => pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join('');

  const Label = ({ x = 0, y = 0, anchor = 'middle', size = 15, color, bold, opacity, children }) => {
    const s = useSpace();
    const lines = [children].flat(Infinity).filter((c) => c != null && typeof c !== 'boolean').map((c) => (typeof c === 'number' ? text(c) : String(c))).join('').split('\n');
    const px = s.x(x), py = s.y(y);
    return h('text', { class: 'x-lb', 'text-anchor': anchor, 'font-size': size, 'font-weight': bold ? 600 : null, fill: paint(color, 'ink'), opacity },
      lines.map((l, i) => h('tspan', { key: i, x: px, y: py + (i - (lines.length - 1) / 2) * size * 1.4, dy: '.35em' }, l)));
  };
  const Line = ({ from, to, opacity, ...o }) => {
    const s = useSpace();
    return h('line', { x1: s.x(from[0]), y1: s.y(from[1]), x2: s.x(to[0]), y2: s.y(to[1]), opacity, ...stroke(o) });
  };
  /** An arrow; bend > 0 curves it to the left of its direction. Shorter than its head, it is not drawn. */
  const Arrow = ({ from, to, bend = 0, both, label, opacity, ...o }) => {
    const s = useSpace();
    const [x1, y1, x2, y2] = [s.x(from[0]), s.y(from[1]), s.x(to[0]), s.y(to[1])];
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
    const head = 7 + (o.width || 2) * 1.5;
    if (!(len > 2)) return null;
    const cx = (x1 + x2) / 2 + (dy / len) * bend * len, cy = (y1 + y2) / 2 - (dx / len) * bend * len;
    const color = paint(o.color, 'ink'), reach = Math.min(head, len * 0.6);
    const tip = (x, y) => {
      const ex = x - cx, ey = y - cy, el = Math.hypot(ex, ey) || 1, ux = ex / el, uy = ey / el;
      return { base: [x - ux * reach * 0.9, y - uy * reach * 0.9], d: `M${x} ${y}L${x - ux * reach - uy * reach * 0.5} ${y - uy * reach + ux * reach * 0.5}L${x - ux * reach + uy * reach * 0.5} ${y - uy * reach - ux * reach * 0.5}z` };
    };
    const end = tip(x2, y2), start = both ? tip(x1, y1) : null;
    const a = start ? start.base : [x1, y1];
    const mx = (x1 + 2 * cx + x2) / 4, my = (y1 + 2 * cy + y2) / 4;
    // the label sits off the shaft, on the side it bends to (above it, when it is straight)
    const side = bend < 0 || (!bend && dx < 0) ? -1 : 1, nx = (dy / len) * side, ny = (-dx / len) * side;
    return h('g', { opacity },
      h('path', { d: `M${a[0]} ${a[1]}Q${cx} ${cy} ${end.base[0]} ${end.base[1]}`, fill: 'none', ...stroke(o) }),
      h('path', { d: end.d, fill: color }), start && h('path', { d: start.d, fill: color }),
      label && h(Space.Provider, { value: null }, h(Label, { x: mx + nx * 14, y: my + ny * 14, size: 14, color: o.color, anchor: Math.abs(nx) < 0.3 ? 'middle' : nx > 0 ? 'start' : 'end' }, label)));
  };
  const PLACE = { top: [0, -1, 'middle'], bottom: [0, 1, 'middle'], left: [-1, 0, 'end'], right: [1, 0, 'start'] };
  const Dot = ({ x, y, r = 6, color, label, place = 'top', opacity }) => {
    const s = useSpace();
    const [px, py] = [s.x(x), s.y(y)], [ox, oy, anchor] = PLACE[place] || PLACE.top;
    return h('g', { opacity }, h('circle', { cx: px, cy: py, r, fill: paint(color, 'accent') }),
      label != null && h(Space.Provider, { value: null }, h(Label, { x: px + ox * (r + 8), y: py + oy * (r + 13), anchor, size: 14 }, label)));
  };
  /** Straight lines through points; closed unless `open`. */
  const Shape = ({ points, open, fill, color, width = 2, dashed, opacity }) => {
    const s = useSpace();
    return h('path', { d: pathOf(points.map((p) => [s.x(p[0]), s.y(p[1])])) + (open ? '' : 'Z'), fill: open ? 'none' : paint(fill, 'soft'), opacity, ...stroke({ color, width, dashed }, 'accent') });
  };
  /** The stretches of y = f(x) that exist, as lists of svg points. */
  const sample = (s, f, from, to) => {
    const [a, b] = [from ?? s.xr?.[0] ?? 0, to ?? s.xr?.[1] ?? 1], runs = [];
    let run = null;
    for (let i = 0; i <= 200; i++) {
      const x = a + ((b - a) * i) / 200, y = f(x);
      if (!Number.isFinite(y)) { run = null; continue; }
      if (!run) runs.push(run = []);
      // far outside the view a steep curve would overflow the path
      run.push([s.x(x), clamp(s.y(y), -4000, 4000)]);
    }
    return runs;
  };
  const Curve = ({ f, from, to, opacity, ...o }) => {
    const s = useSpace();
    return h('path', { d: sample(s, f, from, to).map(pathOf).join(''), fill: 'none', opacity, 'clip-path': s.clip, ...stroke({ width: 2.5, ...o }, 'accent') });
  };
  /** The region between y = f(x) and `base` (0). */
  const Area = ({ f, from, to, base = 0, color, opacity }) => {
    const s = useSpace(), y0 = s.y(base);
    return h('path', { d: sample(s, f, from, to).filter((r) => r.length > 1).map((r) => `${pathOf(r)}L${r[r.length - 1][0]} ${y0}L${r[0][0]} ${y0}Z`).join(''), fill: paint(color, 'soft'), opacity, 'clip-path': s.clip });
  };

  const tickStep = (perUnit, room) => {
    const least = room / perUnit;
    if (!(least > 0) || !Number.isFinite(least)) return 1;
    const ten = 10 ** Math.floor(Math.log10(least));
    return [1, 2, 5, 10].map((m) => m * ten).find((s) => s >= least * (1 - 1e-9));
  };
  const ticksOf = ([a, b], by) => {
    const out = [];
    for (let k = Math.ceil(a / by - 1e-9); k * by <= b + by * 1e-9 && out.length < 60; k++) out.push(Number((k * by).toPrecision(10)));
    return out;
  };
  let clips = 0;
  /** A graph's axes in the box `at` = [left, top, width, height], its numbers and names included; children use data coordinates. */
  const Axes = ({ x, y, at, xLabel, yLabel, grid = true, equal, children }) => {
    const out = useSpace();
    const [L, T, W, H] = at || [0, 0, out.w || 800, out.h || 480];
    const id = useMemo(() => `x-clip-${++clips}`, []);
    let l = L + 46, t = T + (yLabel ? 30 : 12), w = W - 46 - 16, tall = H - (yLabel ? 30 : 12) - (xLabel ? 50 : 28);
    let kx = w / (x[1] - x[0]), ky = tall / (y[1] - y[0]);
    if (equal) {
      kx = ky = Math.min(kx, ky);
      const w2 = kx * (x[1] - x[0]), h2 = ky * (y[1] - y[0]);
      l += (w - w2) / 2; t += (tall - h2) / 2; w = w2; tall = h2;
    }
    const s = {
      x: (v) => l + (v - x[0]) * kx, y: (v) => t + tall - (v - y[0]) * ky,
      backX: (p) => x[0] + (p - l) / kx, backY: (p) => y[0] + (t + tall - p) / ky,
      box: [l, t, w, tall], xr: x, yr: y, clip: `url(#${id})`,
    };
    const by = equal ? tickStep(kx, 44) : null;
    const xs = ticksOf(x, by || tickStep(kx, 56)), ys = ticksOf(y, by || tickStep(ky, 38));
    // the axis lines stand at zero when it is in view, at the edge otherwise
    const x0 = s.x(clamp(0, x[0], x[1])), y0 = s.y(clamp(0, y[0], y[1]));
    const num = (v) => String(v).replace('-', '−');
    return h('g', null,
      h('clipPath', { id }, h('rect', { x: l, y: t - 1, width: w, height: tall + 2 })),
      grid && h('g', { stroke: 'var(--line)', 'stroke-width': 1 }, xs.map((v) => h('line', { key: `x${v}`, x1: s.x(v), x2: s.x(v), y1: t, y2: t + tall })), ys.map((v) => h('line', { key: `y${v}`, x1: l, x2: l + w, y1: s.y(v), y2: s.y(v) }))),
      h('path', { d: `M${l} ${y0}H${l + w}M${x0} ${t}V${t + tall}`, stroke: 'var(--fg-3)', 'stroke-width': 1.5, fill: 'none' }),
      h('g', { class: 'x-num', fill: 'var(--fg-3)', 'font-size': 13 },
        xs.map((v) => h('text', { key: `x${v}`, x: s.x(v), y: t + tall + 18, 'text-anchor': 'middle' }, num(v))),
        ys.map((v) => h('text', { key: `y${v}`, x: l - 9, y: s.y(v), dy: '.35em', 'text-anchor': 'end' }, num(v)))),
      xLabel && h('text', { x: l + w, y: t + tall + 40, 'text-anchor': 'end', 'font-size': 14, fill: 'var(--fg-2)' }, xLabel),
      yLabel && h('text', { x: Math.max(L, l - 40), y: t - 14, 'text-anchor': 'start', 'font-size': 14, fill: 'var(--fg-2)' }, yLabel),
      h(Space.Provider, { value: s }, children));
  };

  const ICONS = window.__UNFOLD_ICONS || {};
  const Icon = ({ name, x = 0, y = 0, size = 28, color, opacity }) => {
    const s = useSpace();
    useEffect(() => { if (!ICONS[name]) complain(`unknown icon "${name}"`); }, [name]);
    return h('g', {
      transform: `translate(${s.x(x) - size / 2} ${s.y(y) - size / 2}) scale(${size / 24})`, opacity, fill: 'none', stroke: paint(color, 'ink'),
      'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', dangerouslySetInnerHTML: { __html: ICONS[name] || '' },
    });
  };
  /**
   * Something the learner can move, by pointer or arrow keys. Its children are drawn around (0, 0) in
   * the Scene's units; without any it is a round handle. `onMove(x, y)` gets the place it is moved to.
   */
  const Drag = ({ x, y, onMove, label, r = 24, children }) => {
    const s = useSpace(), node = useRef(null), grab = useRef(null);
    const px = s.x(x), py = s.y(y);
    const go = (qx, qy) => {
      const [l, t, w, tall] = s.box || [-1e5, -1e5, 2e5, 2e5];
      onMove && onMove(s.backX(clamp(qx, l, l + w)), s.backY(clamp(qy, t, t + tall)));
    };
    const where = (e) => new DOMPoint(e.clientX, e.clientY).matrixTransform(node.current.ownerSVGElement.getScreenCTM().inverse());
    const drop = () => { grab.current = null; };
    return h('g', {
      ref: node, class: 'x-drag', transform: `translate(${px} ${py})`, tabindex: 0, role: 'button', 'aria-label': label || '可以拖曳',
      onPointerDown: (e) => {
        if (e.button) return;
        const p = where(e);
        grab.current = [px - p.x, py - p.y];
        node.current.setPointerCapture(e.pointerId);
        e.preventDefault();
        node.current.focus({ preventScroll: true });
      },
      onPointerMove: (e) => { if (grab.current) { const p = where(e); go(p.x + grab.current[0], p.y + grab.current[1]); } },
      onPointerUp: drop, onPointerCancel: drop,
      onKeyDown: (e) => {
        const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!d) return;
        e.preventDefault();
        const by = e.shiftKey ? 30 : 8;
        go(px + d[0] * by, py + d[1] * by);
      },
    },
    h('circle', { r, fill: 'transparent', class: 'x-hit' }),
    children && [children].flat(Infinity).some(Boolean) ? h(Space.Provider, { value: null }, children) : h('circle', { r: 9, class: 'x-knob' }));
  };
  /** Fades its children in and out; hidden, they keep their place. */
  const Show = ({ when, children }) => h(useContext(Drawn) ? 'g' : 'div', { 'data-u': '', class: when ? null : 'u-hid', 'aria-hidden': when ? null : 'true' }, children);
  const Drawn = createContext(false);

  // ---------- the visual itself ----------
  const css = `
  .x-app{position:absolute;inset:0;display:flex;flex-direction:column;gap:12px;padding:12px 16px 16px;box-sizing:border-box}
  .x-scene{flex:1 1 0;min-width:0;min-height:0;display:flex;align-items:center;justify-content:center}
  .x-scene>svg{display:block;width:100%;height:100%;overflow:visible;font-family:var(--sans)}
  .x-row{flex:1 1 0;min-height:0;display:flex;gap:16px}
  .x-row>*{flex:1 1 0;min-width:0}
  .x-kit{flex:1 1 0;min-width:0;min-height:0;position:relative}
  .x-ctl{flex:none;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:10px 20px;font-size:14px;color:var(--fg-2)}
  .x-lb{paint-order:stroke;stroke:var(--bg);stroke-width:4px;stroke-linejoin:round}
  .x-num,.x-sl b,.x-val b{font-variant-numeric:tabular-nums}
  .x-sl{display:flex;align-items:center;gap:12px;flex:1 1 240px;max-width:420px}
  .x-sl b{min-width:3.6em;text-align:right;font-weight:500;color:var(--fg)}
  .x-sl input{appearance:none;flex:1;min-width:80px;height:24px;margin:0;background:linear-gradient(to right,var(--acc) var(--p),var(--line) var(--p)) center/100% 4px no-repeat;border-radius:2px;cursor:pointer}
  .x-sl input::-webkit-slider-thumb{appearance:none;width:16px;height:16px;border-radius:50%;background:var(--raise);box-shadow:0 0 0 1.5px var(--acc),0 1px 3px rgb(0 0 0 / .15);cursor:grab;transition:transform .15s,box-shadow .15s}
  .x-sl input:active::-webkit-slider-thumb{cursor:grabbing;transform:scale(1.16);box-shadow:0 0 0 2px var(--acc),0 0 0 6px var(--acc-soft)}
  .x-seg{display:flex;flex-wrap:wrap;gap:2px;padding:3px;border-radius:10px;background:var(--sub)}
  .x-seg button,.x-btn{font:inherit;color:var(--fg-2);background:none;border:0;border-radius:7px;padding:5px 13px;cursor:pointer;transition:background-color .15s,color .15s}
  .x-btn{border-radius:9px;background:var(--sub)}
  .x-seg button[aria-pressed=true]{background:var(--raise);color:var(--fg);box-shadow:0 1px 2px rgb(16 32 40 / .1)}
  .x-btn[aria-pressed=true]{background:var(--acc-soft);color:var(--acc-ink)}
  .x-btn:active,.x-seg button:active{background:var(--line)}
  .x-btn:disabled{opacity:.5;cursor:default;pointer-events:none}
  .x-val{display:flex;align-items:baseline;gap:8px}
  .x-val b{font-size:18px;font-weight:600;color:var(--fg)}
  .x-drag{cursor:grab;touch-action:none;outline:none}
  .x-drag:active{cursor:grabbing}
  .x-knob{fill:var(--acc);stroke:var(--bg);stroke-width:3;transition:r .15s}
  .x-hit{transition:fill .15s}
  .x-drag:active .x-hit,.x-drag:focus-visible .x-hit{fill:var(--acc-soft)}
  .x-app button:focus-visible,.x-sl input:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
  @media (hover:hover) and (pointer:fine){
    .x-seg button:hover,.x-btn:hover{color:var(--fg)}
    .x-sl input:hover::-webkit-slider-thumb{transform:scale(1.16)}
    .x-drag:hover .x-knob{r:10.5px}
  }
  @media (pointer:coarse){.x-sl input{height:44px}.x-seg button,.x-btn{min-height:44px}}
  @media (max-width:520px){.x-row{flex-direction:column}.x-app{padding:8px 10px 12px}}`;

  class Guard extends Component {
    componentDidCatch(err) { complain(err); this.setState({ broken: true }); }
    render(props, state) { return state.broken ? null : props.children; }
  }
  const SceneOf = Scene;
  const P = Object.assign(Object.create(null), {
    __h: h, __Fragment: Fragment, Fragment, useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback,
    useSteps, useStep, useClock,
    Scene: (props) => h(Drawn.Provider, { value: true }, h(SceneOf, props)),
    Row, Controls, Kit, Slider, Choice, Toggle, Button, Value, Axes, Curve, Area, Line, Arrow, Dot, Shape, Label, Icon, Drag, Show,
  });
  /** Shows the visual that `make` defines from the parts, and hands it the steps. */
  U.play = (make) => {
    document.head.appendChild(Object.assign(document.createElement('style'), { textContent: css }));
    const root = document.createElement('div');
    root.className = 'x-app';
    document.body.appendChild(root);
    let App;
    try { App = make(P); } catch (err) { complain(err); return; }
    U.onStep((index, animate) => { now = { index, animate }; watchers.forEach((set) => set(now)); });
    render(h(Guard, null, h(App)), root);
  };
})();
