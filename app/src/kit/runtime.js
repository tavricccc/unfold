// The kit every lesson visual runs with, inside its sandboxed frame. It is loaded before the
// visual's own markup and gives it `U`:
//   - steps:     U.onStep((index, animate) => ...), called for step 0 on load and on every change
//   - motion:    U.tween(ms, t => ...), U.lerp, U.ease; a new step finishes running tweens first
//   - drawing:   U.svg, U.el, U.text, U.icon, U.iconHTML, U.arrow
//   - visuals:   U.mount(kind, spec, steps) for sketch, chart, diagram, architecture, timeline, compare, points, passage,
//                code, quiz; each element revealed and focused by the steps' "reveal" and "focus" ids
// Errors are reported to the host as { type: 'widget-error', message }.
/* eslint-disable */
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const U = (window.U = {});
  const ICONS = window.__UNFOLD_ICONS || {};

  // ---------- errors ----------
  const trialErrors = [];
  const seenTrialErrors = new Set();
  const report = (msg) => {
    const text = String(msg).slice(0, 400);
    const stepLabel = U.step >= 0 ? `step ${U.step}` : 'load';
    const key = `${stepLabel}|${text}`;
    if (!seenTrialErrors.has(key)) {
      seenTrialErrors.add(key);
      trialErrors.push({ step: U.step, msg: text });
    }
    try { parent.postMessage({ type: 'widget-error', message: text }, '*'); } catch (_) {}
  };
  addEventListener('error', (e) => report(`${e.message}${e.lineno ? ` (line ${e.lineno})` : ''}`));
  addEventListener('unhandledrejection', (e) => report(e.reason && e.reason.message ? e.reason.message : e.reason));
  const safe = (fn, ...a) => { try { return fn(...a); } catch (err) { report(err && err.message ? err.message : err); } };

  // ---------- motion ----------
  U.ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  U.lerp = (a, b, t) => a + (b - a) * t;
  const running = new Set();
  U.tween = (ms, fn, ease = U.ease) => new Promise((done) => {
    const tw = { fn, done, end: () => { running.delete(tw); safe(fn, 1); done(); } };
    running.add(tw);
    const t0 = performance.now();
    const frame = (now) => {
      if (!running.has(tw)) return;
      const t = Math.min(1, (now - t0) / ms);
      safe(fn, ease(t));
      if (t < 1) requestAnimationFrame(frame); else { running.delete(tw); done(); }
    };
    requestAnimationFrame(frame);
  });
  U.finish = () => [...running].forEach((tw) => tw.end());

  // ---------- steps & live theme ----------
  const handlers = [];
  const replayHandlers = [];
  const quizHydrators = [];
  U.step = -1;
  U.onStep = (fn) => { handlers.push(fn); if (U.step >= 0) safe(fn, U.step, false); };
  addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const sel = String((window.getSelection && window.getSelection()) || '').trim();
    try { parent.postMessage({ type: 'widget-contextmenu', x: e.clientX, y: e.clientY, selection: sel }, '*'); } catch (_) {}
  });
  // words selected in the visual can be asked about, like the narration's
  const told = { text: '' };
  const tellSelection = () => {
    const sel = window.getSelection && window.getSelection();
    const text = sel && !sel.isCollapsed && sel.rangeCount && !(document.activeElement && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) ? String(sel).trim() : '';
    if (text === told.text) return;
    told.text = text;
    const r = text ? sel.getRangeAt(0).getBoundingClientRect() : { left: 0, top: 0, width: 0 };
    try { parent.postMessage({ type: 'widget-select', text, x: r.left + r.width / 2, y: r.top }, '*'); } catch (_) {}
  };
  addEventListener('mouseup', () => requestAnimationFrame(tellSelection));
  addEventListener('keyup', tellSelection);
  addEventListener('mousedown', () => { if (told.text) { told.text = ''; try { parent.postMessage({ type: 'widget-select', text: '' }, '*'); } catch (_) {} } });
  const go = (index, animate) => {
    U.finish();
    U.step = index;
    document.documentElement.classList.toggle('u-instant', !animate);
    handlers.forEach((h) => safe(h, index, animate));
  };
  const applyTheme = (vars) => {
    if (!vars) return;
    const root = document.documentElement.style;
    if (typeof vars === 'string') {
      vars.split(';').forEach((pair) => {
        const idx = pair.indexOf(':');
        if (idx > 0) root.setProperty(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
      });
    } else if (typeof vars === 'object') {
      for (const k in vars) root.setProperty(k, vars[k]);
    }
  };
  const loadedFonts = new Set();
  const applyFonts = (faces) => {
    if (!Array.isArray(faces) || typeof FontFace === 'undefined' || !document.fonts) return;
    for (const f of faces) {
      if (!f || !f.family || !f.data || (f.key && loadedFonts.has(f.key))) continue;
      if (f.key) loadedFonts.add(f.key);
      try {
        const desc = { weight: f.weight || '400', style: f.style || 'normal' };
        if (f.range) desc.unicodeRange = f.range;
        const face = new FontFace(f.family, f.data, desc);
        document.fonts.add(face);
        face.load().catch(() => {});
      } catch (_) {}
    }
  };
  // ---------- trial run ----------
  /**
   * Lets a step settle. A hidden window (the learner is doing something else meanwhile) runs timers
   * only once a second, so there it takes turns through messages, which are not slowed down.
   */
  const settle = async (ms) => {
    if (!document.hidden) return new Promise((r) => setTimeout(r, ms));
    for (let k = 0; k < 10; k++) await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });
  };
  const effOpacity = (el) => {
    let op = 1;
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      const cs = getComputedStyle(cur);
      if (cs.display === 'none' || cs.visibility === 'hidden') return 0;
      const v = parseFloat(cs.opacity);
      if (!Number.isNaN(v)) op *= v;
      if (op < 0.15) return op;
    }
    return op;
  };
  const sameBox = (a, b) =>
    Math.abs(a.left - b.left) < 2 && Math.abs(a.top - b.top) < 2 &&
    Math.abs(a.width - b.width) < 2 && Math.abs(a.height - b.height) < 2;
  const runTrial = async (count) => {
    const steps = Math.max(1, count | 0);
    const problems = [];
    const seen = new Set();
    const add = (key, msg) => {
      if (problems.length >= 6 || seen.has(key)) return;
      seen.add(key);
      problems.push(msg);
    };
    const flushErrors = () => {
      for (const err of trialErrors) {
        const where = err.step >= 0 ? `at step ${err.step}` : 'during load';
        const short = err.msg.replace(/\s+/g, ' ').trim().slice(0, 140);
        add(`err|${err.step}|${short}`, `Runtime error ${where}: ${short}. Fix the script error.`);
      }
    };
    const measure = (stepIdx) => {
      const fw = window.innerWidth || 820;
      const fh = window.innerHeight || 560;
      const svgs = [...document.querySelectorAll('svg')];
      for (const svg of svgs) {
        const sr = svg.getBoundingClientRect();
        if (sr.width <= 0 || sr.height <= 0 || effOpacity(svg) < 0.15) continue;
        const labels = [];
        for (const el of svg.querySelectorAll('text')) {
          const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
          if (!text) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          if (effOpacity(el) < 0.15) continue;
          labels.push({ el, text, r });
          const clipped =
            r.left < sr.left - 6 || r.right > sr.right + 6 ||
            r.top < sr.top - 6 || r.bottom > sr.bottom + 6 ||
            r.left < -6 || r.right > fw + 6 ||
            r.top < -6 || r.bottom > fh + 6;
          if (clipped) {
            const snippet = text.slice(0, 18);
            add(`clip|${snippet}`, `At step ${stepIdx}, text "${snippet}" is clipped outside its SVG or frame; widen the viewBox or move it inward.`);
          }
        }
        for (let i = 0; i < labels.length; i++) {
          const a = labels[i];
          for (let j = i + 1; j < labels.length; j++) {
            const b = labels[j];
            if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
            if (a.text === b.text && sameBox(a.r, b.r)) continue;
            const ox = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
            const oy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
            if (ox > 8 && oy > a.r.height * 0.4 && oy > b.r.height * 0.4) {
              const sa = a.text.slice(0, 18);
              const sb = b.text.slice(0, 18);
              const pair = sa < sb ? `${sa}|${sb}` : `${sb}|${sa}`;
              add(`ov|${pair}`, `At step ${stepIdx}, text "${sa}" overlaps "${sb}"; move or shorten one of them.`);
            }
          }
        }
      }
    };
    flushErrors();
    for (let i = 0; i < steps; i++) {
      go(i, false);
      await settle(60);
      flushErrors();
      measure(i);
      if (i > 0) {
        go(i, true);
        await settle(20);
        U.finish();
        flushErrors();
      }
    }
    try { parent.postMessage({ type: 'trial-done', problems: problems.slice(0, 6) }, '*'); } catch (_) {}
  };
  addEventListener('message', (e) => {
    const d = e.data;
    if (!d) return;
    if (d.type === 'step') go(d.index | 0, !!d.animate);
    else if (d.type === 'trial') void runTrial(d.count);
    else if (d.type === 'theme') applyTheme(d.vars);
    else if (d.type === 'fonts') applyFonts(d.faces);
    else if (d.type === 'sketch-draft') safe(drawSketchDraft, d.svg);
    else if (d.type === 'quiz-state') quizHydrators.forEach((fn) => safe(fn, d.state || {}));
    else if (d.type === 'replay') {
      const idx = d.index != null ? d.index | 0 : Math.max(0, U.step);
      if (replayHandlers.length) replayHandlers.forEach((fn) => safe(fn, idx));
      else if (idx > 0) { go(idx - 1, false); requestAnimationFrame(() => go(idx, true)); }
      else { go(0, true); }
    }
  });
  addEventListener('DOMContentLoaded', () => {
    const kids = [...document.body.children].filter((n) => !/^(SCRIPT|STYLE)$/.test(n.tagName));
    if (kids.length === 1 && kids[0].classList.contains('u-svg')) Object.assign(document.body.style, { display: 'flex', flexDirection: 'column', justifyContent: 'center' });
    if (U.step < 0) go(0, false);
  });

  // ---------- drawing ----------
  U.el = (parent, tag, attrs, text) => {
    const svgTag = parent ? parent.namespaceURI === NS && tag !== 'foreignObject' : true;
    const n = svgTag ? document.createElementNS(NS, tag) : document.createElement(tag);
    for (const k in attrs || {}) if (attrs[k] != null) n.setAttribute(k, attrs[k]);
    if (text != null) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  };
  U.svg = (w, h, parent) => {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', `0 0 ${w} ${h}`);
    s.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    s.setAttribute('class', 'u-svg');
    s.style.maxWidth = `${w * 1.6}px`;
    s.style.maxHeight = `${h * 1.6}px`;
    s.style.margin = '0 auto';
    (parent || document.body).appendChild(s);
    return s;
  };
  U.text = (parent, x, y, str, o = {}) => U.el(parent, 'text', {
    x, y, 'text-anchor': o.anchor || 'start', 'dominant-baseline': o.baseline || 'middle',
    'font-size': o.size || 14, 'font-weight': o.weight || null, fill: o.color || 'var(--fg)', class: o.class || null,
  }, str);
  U.icon = (parent, name, x, y, size = 24, o = {}) => {
    const g = U.el(parent, 'g', {
      transform: `translate(${x - size / 2} ${y - size / 2}) scale(${size / 24})`,
      fill: 'none', stroke: o.color || 'currentColor', 'stroke-width': o.width || 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: o.class || null,
    });
    if (!ICONS[name]) report(`unknown icon "${name}"`);
    g.innerHTML = ICONS[name] || ICONS['circle-question-mark'] || '';
    if (!o.color) g.style.color = 'var(--fg)';
    return g;
  };
  U.iconHTML = (name, size = 22) => {
    if (!ICONS[name]) report(`unknown icon "${name}"`);
    return `<svg class="u-ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  };
  /** An arrow from (x1, y1) to (x2, y2); bend > 0 curves it to the left of its direction. */
  U.arrow = (parent, x1, y1, x2, y2, o = {}) => {
    const g = U.el(parent, 'g', { class: o.class || null });
    const color = o.color || 'var(--fg-3)', w = o.width || 1.6, head = o.head || 7;
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len, bend = (o.bend || 0) * len;
    const cx = (x1 + x2) / 2 + nx * bend, cy = (y1 + y2) / 2 + ny * bend;
    const ex = x2 - cx, ey = y2 - cy, el = Math.hypot(ex, ey) || 1, ux = ex / el, uy = ey / el;
    const bx = x2 - ux * head * 0.9, by = y2 - uy * head * 0.9;
    const shaft = U.el(g, 'path', { d: o.bend ? `M${x1} ${y1}Q${cx} ${cy} ${bx} ${by}` : `M${x1} ${y1}L${bx} ${by}`, fill: 'none', stroke: color, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-dasharray': o.dashed ? '5 5' : null, class: o.dashed ? 'u-shaft u-dash' : 'u-shaft' });
    const hx = -uy, hy = ux;
    U.el(g, 'path', { d: `M${x2} ${y2}L${x2 - ux * head + hx * head * 0.55} ${y2 - uy * head + hy * head * 0.55}L${x2 - ux * head - hx * head * 0.55} ${y2 - uy * head - hy * head * 0.55}z`, fill: color, stroke: color, 'stroke-width': 1, 'stroke-linejoin': 'round', class: 'u-head' });
    if (o.both) U.el(g, 'path', { d: `M${x1} ${y1}L${x1 + ux * head - hx * head * 0.55} ${y1 + uy * head - hy * head * 0.55}L${x1 + ux * head + hx * head * 0.55} ${y1 + uy * head + hy * head * 0.55}z`, fill: color, class: 'u-head' });
    g.mid = { x: (x1 + 2 * cx + x2) / 4, y: (y1 + 2 * cy + y2) / 4 };
    g.shaft = shaft;
    return g;
  };

  // ---------- styles ----------
  const css = `
  .u-root,body{--u-bad:var(--danger,#d23f4a);--u-r:12px;--u-r-s:10px}
  .u-svg{display:block;width:100%;height:100%;overflow:visible}
  .u-root{position:absolute;inset:0;display:flex;flex-direction:column;padding:20px 24px;box-sizing:border-box;gap:14px}
  .u-title{font-size:13px;color:var(--fg-2);font-weight:500;text-align:center;letter-spacing:-.01em}
  .u-ic{flex:none;display:block}
  .u-code-inline{font-family:var(--mono);font-size:.9em;background:var(--sub);padding:1px 5px;border-radius:5px;color:var(--fg)}
  [data-u]{transition:opacity .48s cubic-bezier(.2,.7,.2,1),transform .55s cubic-bezier(.2,.7,.2,1),color .3s,background-color .3s,box-shadow .3s,fill .3s,stroke .3s}
  .u-instant [data-u],.u-instant [data-u] *,.u-instant .u-axis-fill{transition:none!important;animation:none!important}
  .u-hid{opacity:0!important;pointer-events:none}
  .u-dim{opacity:.42}
  .u-card{background:var(--raise,var(--bg));border-radius:var(--u-r);box-shadow:0 0 0 1px var(--line);color:var(--fg)}
  .u-focus.u-card,.u-card.u-focus{box-shadow:0 0 0 1.5px var(--acc),0 8px 22px -10px color-mix(in srgb,var(--acc) 48%,transparent)}
  .u-focus .u-ic{color:var(--acc)}
  /* shared floating hover tooltip */
  .u-tip{position:absolute;z-index:30;pointer-events:none;background:var(--fg);color:var(--bg);font-size:12px;line-height:1.45;padding:6px 10px;border-radius:8px;white-space:nowrap;box-shadow:0 8px 20px -8px rgb(0 0 0 / .35);transform:translate(-50%,calc(-100% - 10px)) scale(.96);opacity:0;transition:opacity .16s ease,transform .18s cubic-bezier(.2,.7,.2,1)}
  .u-tip.on{opacity:1;transform:translate(-50%,calc(-100% - 10px)) scale(1)}
  .u-tip b{font-weight:600;margin-right:6px}
  .u-tip em{font-style:normal;opacity:.75;margin-left:5px}
  /* what a step has just added lights up once, so the eye lands on it */
  @keyframes u-ring{0%,45%{box-shadow:0 0 0 2px var(--acc),0 0 0 7px var(--acc-soft)}}
  @keyframes u-ring-svg{0%,45%{stroke:var(--acc);stroke-width:2.4}}
  .u-card.u-new,.u-new>.u-card{animation:u-ring 1.5s ease-out}
  .u-node.sh.u-new{animation:none}
  .u-node.sh.u-new>.u-shape>*{animation:u-ring-svg 1.5s ease-out}
  @media (prefers-reduced-motion:reduce){.u-new,.u-new *{animation:none!important}}
  /* sketch: the classes a written SVG is styled by */
  .u-sk{flex:1;min-height:0;display:flex;position:relative}
  .u-sk svg{display:block;width:100%;height:100%;overflow:visible;font-family:var(--sans);font-size:15px;fill:none;stroke:none}
  .u-sk [data-step],.u-sk [data-u]{transition:opacity .4s cubic-bezier(.2,.7,.2,1)}
  .u-instant .u-sk [data-step]{transition:none}
  .u-sk .u-off{opacity:0;visibility:hidden;transition:none}
  .u-sk text:not([fill]){fill:var(--fg)}
  .u-sk .bare{fill:none;stroke:var(--fg-3);stroke-width:1.6}
  .u-sk .bare.hot{stroke:var(--acc)}
  .u-sk .bare.wrong{stroke:var(--u-bad)}
  .u-sk .bare.missing{stroke:var(--fg-4);stroke-dasharray:6 5}
  .u-sk .card{fill:var(--raise,var(--bg));stroke:var(--line-2,var(--line));stroke-width:1.3}
  .u-sk .soft{fill:var(--sub);stroke:none}
  .u-sk .line{fill:none;stroke:var(--fg-3);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
  .u-sk .solid{fill:var(--fg-3);stroke:none}
  .u-sk .dash{stroke-dasharray:5 5}
  .u-sk .flow{stroke-dasharray:6 7;animation:u-sk-flow 1.1s linear infinite}
  @keyframes u-sk-flow{from{stroke-dashoffset:13}to{stroke-dashoffset:0}}
  @media (prefers-reduced-motion:reduce){.u-sk .flow{animation:none}}
  .u-sk .card.hot{fill:var(--acc-soft);stroke:var(--acc);stroke-width:1.8}
  .u-sk .soft.hot{fill:var(--acc-soft)}
  .u-sk .line.hot{stroke:var(--acc);stroke-width:2.2}
  .u-sk .solid.hot{fill:var(--acc)}
  .u-sk .card.wrong,.u-sk .line.wrong{stroke:var(--u-bad);stroke-width:1.8}
  .u-sk .card.wrong{fill:color-mix(in srgb,var(--u-bad) 9%,var(--raise,var(--bg)))}
  .u-sk .solid.wrong{fill:var(--u-bad)}
  .u-sk .solid.missing{fill:var(--fg-4)}
  .u-sk .card.missing{fill:none;stroke:var(--fg-4);stroke-width:1.5;stroke-dasharray:6 5}
  .u-sk .line.missing{stroke:var(--fg-4);stroke-dasharray:6 5}
  .u-sk text.term{font-weight:600}
  .u-sk text.gloss{fill:var(--fg-2);font-size:13px}
  .u-sk text.note{fill:var(--fg);font-size:14px;transition:opacity .4s}
  .u-sk text.big{font-size:20px;font-weight:600}
  .u-sk text.hot,.u-sk tspan.hot{fill:var(--acc-ink,var(--acc))}
  .u-sk text.wrong,.u-sk tspan.wrong{fill:var(--u-bad)}
  .u-sk text.missing{fill:var(--fg-3)}
  .u-sk .u-said{opacity:.5}
  .u-sk .u-new.card{animation:u-ring-svg 1.5s ease-out}
  /* diagram */
  .u-dg{position:relative;flex:1;min-height:0}
  .u-dg>svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
  .u-node{position:absolute;transform:translate(-50%,-50%) scale(1);width:max-content;display:flex;align-items:center;gap:9px;padding:9px 13px;max-width:190px;box-sizing:border-box;font-size:14px;line-height:1.35;cursor:default}
  .u-node.u-hid{transform:translate(-50%,-50%) scale(.92)}
  .u-node:hover{z-index:6;box-shadow:0 0 0 1px var(--line-2),0 8px 20px -10px rgb(16 32 40 / .22)}
  .u-node.u-focus:hover{box-shadow:0 0 0 1.5px var(--acc),0 10px 24px -10px color-mix(in srgb,var(--acc) 55%,transparent)}
  .u-node.u-hover-rel{opacity:1!important}
  .u-node.u-hover-dim{opacity:.32!important}
  .u-node.v{flex-direction:column;text-align:center;gap:5px;padding:11px 13px}
  .u-node b{font-weight:600;display:block;text-wrap:balance}
  .u-node small{display:block;color:var(--fg-2);font-size:12px;margin-top:2px;text-wrap:balance}
  .u-elabel{font-size:12px;fill:var(--fg-2)}
  .u-edge .u-shaft{transition:stroke-dashoffset .65s cubic-bezier(.2,.7,.2,1),stroke .3s,stroke-width .3s}
  .u-edge.u-focus path{stroke:var(--acc)!important;fill:var(--acc)}
  .u-edge.u-focus path.u-shaft{fill:none;stroke-width:2.1}
  .u-edge.u-focus path.u-dash{animation:u-dash-flow 1.4s linear infinite}
  .u-edge.u-focus text{fill:var(--acc);font-weight:600}
  .u-edge.u-hover-rel{opacity:1!important}
  .u-edge.u-hover-rel path{stroke:var(--acc)!important;fill:var(--acc)}
  .u-edge.u-hover-rel path.u-shaft{fill:none;stroke-width:2}
  .u-edge.u-hover-dim{opacity:.2!important}
  @keyframes u-dash-flow{from{stroke-dashoffset:20}to{stroke-dashoffset:0}}
  .u-pulse{fill:var(--acc);opacity:0;transition:opacity .3s;pointer-events:none}
  .u-edge.u-focus .u-pulse{opacity:1}
  .u-instant .u-pulse{transition:none}
  /* node shapes: flowchart decision, input/output, data store, start/end */
  .u-node.term{border-radius:999px;padding-left:18px;padding-right:18px}
  .u-node.sh{background:none;box-shadow:none!important;justify-content:center;text-align:center}
  .u-node.sh>.u-shape{position:absolute;inset:0;width:100%;height:100%;overflow:visible;z-index:0;transition:filter .3s}
  .u-node.sh>.u-shape>*{fill:var(--raise,var(--bg));stroke:var(--line-2,var(--line));stroke-width:1.1;vector-effect:non-scaling-stroke;transition:stroke .3s,fill .3s}
  .u-node.sh>.u-shape>.lid{fill:none}
  .u-node.sh>:not(.u-shape){position:relative;z-index:1}
  .u-node.sh.u-focus>.u-shape>*{stroke:var(--acc);stroke-width:1.6}
  .u-node.sh.u-focus>.u-shape>:not(.lid){fill:color-mix(in srgb,var(--acc-soft) 70%,var(--raise,var(--bg)))}
  .u-node.sh.u-focus>.u-shape{filter:drop-shadow(0 6px 12px color-mix(in srgb,var(--acc) 30%,transparent))}
  .u-node.sh:hover>.u-shape{filter:drop-shadow(0 6px 12px rgb(16 32 40 / .16))}
  .u-node.decision{padding:13px 28px;min-width:112px;min-height:54px}
  .u-node.io{padding:10px 26px}
  .u-node.store{padding:17px 16px 11px}
  /* architecture */
  .u-grp{position:absolute;border-radius:14px;box-sizing:border-box;background:color-mix(in srgb,var(--sub) 65%,transparent);box-shadow:inset 0 0 0 1px var(--line)}
  .u-grp.u-hid{transform:scale(.985)}
  .u-grp-h{position:absolute;z-index:1;display:flex;align-items:center;gap:6px;padding:3px 6px;border-radius:7px;box-sizing:border-box;font-size:12px;line-height:1.2;color:var(--fg-3);white-space:nowrap;overflow:hidden;background:color-mix(in srgb,var(--sub) 65%,var(--bg));transition:opacity .48s cubic-bezier(.2,.7,.2,1),color .3s,background-color .3s}
  .u-grp-h b{font-weight:600;color:var(--fg-2);letter-spacing:.02em}
  .u-grp-h small{font-size:11.5px;color:var(--fg-3);overflow:hidden;text-overflow:ellipsis}
  .u-grp.u-focus{background:color-mix(in srgb,var(--acc-soft) 60%,transparent);box-shadow:inset 0 0 0 1.5px var(--acc)}
  .u-grp-h.u-focus{background:color-mix(in srgb,var(--acc-soft) 60%,var(--bg))}
  .u-grp-h.u-focus,.u-grp-h.u-focus b{color:var(--acc-ink,var(--acc))}
  .u-grp-h.u-dim{opacity:.6}
  .u-node.ext{background:transparent;box-shadow:none;outline:1.2px dashed var(--fg-3);outline-offset:-1px}
  .u-node.ext.u-focus{outline-color:var(--acc);box-shadow:none}
  .u-arch .u-node{font-size:13.5px}
  .u-arch .u-node.u-dim{opacity:.55}
  .u-arch .u-node.u-dim .u-ic{opacity:.7}
  .u-arch .u-edge.u-dim{opacity:.5}
  .u-arch>svg.u-labels{z-index:7;pointer-events:none}
  .u-elab-bg{fill:var(--bg);stroke:var(--line);stroke-width:.8;transition:stroke .3s}
  .u-arch .u-elab.u-dim,.u-arch .u-elab.u-hover-dim{opacity:1!important}
  .u-elab.u-dim .u-elabel,.u-elab.u-hover-dim .u-elabel{fill:var(--fg-4)}
  .u-elab.u-focus .u-elab-bg,.u-elab.u-hover-rel .u-elab-bg{stroke:color-mix(in srgb,var(--acc) 45%,var(--line))}
  .u-elab.u-hover-rel .u-elabel{fill:var(--acc)}
  /* chart */
  .u-ch{flex:1;min-height:0;position:relative}
  .u-legend{display:flex;justify-content:center;gap:16px;flex-wrap:wrap;font-size:12.5px;color:var(--fg-2)}
  .u-legend span{display:inline-flex;align-items:center;gap:6px}
  .u-legend i{width:10px;height:10px;border-radius:3px;display:inline-block}
  .u-axis{stroke:var(--line);stroke-width:1}
  .u-tick{font-size:11.5px;fill:var(--fg-3)}
  .u-lab{font-size:12.5px;fill:var(--fg-2)}
  .u-val{font-size:12px;fill:var(--fg-2);font-variant-numeric:tabular-nums}
  .u-bar{transform-box:fill-box;transform-origin:50% 100%;cursor:pointer}
  .u-bar rect{transition:filter .18s ease,opacity .25s ease}
  .u-bar:hover rect{filter:brightness(1.08)}
  .u-bar.u-hid{opacity:1!important;transform:scaleY(0)}
  .u-line-path{transition:stroke-dashoffset .8s cubic-bezier(.2,.7,.2,1),opacity .45s ease}
  .u-dot{cursor:pointer}
  .u-dot circle{transition:r .18s cubic-bezier(.2,.7,.2,1),stroke-width .18s}
  .u-dot:hover circle{r:6.5;stroke-width:2.5}
  .u-slice{cursor:pointer;transition:transform .32s cubic-bezier(.2,.7,.2,1),opacity .35s ease,filter .2s}
  .u-slice:hover{filter:brightness(1.06)}
  .u-pie-center{pointer-events:none;transition:opacity .25s ease}
  .u-focus .u-lab,.u-lab.u-focus{fill:var(--fg);font-weight:600}
  .u-mark{position:absolute;transform:translate(-50%,calc(-100% - 12px));background:var(--fg);color:var(--bg);font-size:12.5px;line-height:1.4;padding:6px 10px;border-radius:8px;max-width:200px;width:max-content;text-align:center;box-shadow:0 8px 20px -10px rgb(0 0 0 / .35);z-index:12}
  .u-mark::after{content:"";position:absolute;left:50%;bottom:-5px;margin-left:-5px;border:5px solid transparent;border-bottom:0;border-top-color:var(--fg)}
  .u-mark.u-hid{transform:translate(-50%,calc(-100% - 4px))}
  /* timeline */
  .u-tl{flex:1;position:relative;min-height:0}
  .u-tl .axis{position:absolute;left:0;right:0;top:50%;height:2px;margin-top:-1px;background:var(--line);border-radius:2px}
  .u-axis-fill{position:absolute;top:50%;height:2px;margin-top:-1px;background:var(--acc);border-radius:2px;transition:left .48s cubic-bezier(.2,.7,.2,1),width .48s cubic-bezier(.2,.7,.2,1),opacity .35s ease;pointer-events:none}
  .u-span{position:absolute;top:50%;height:8px;margin-top:-4px;border-radius:4px;background:var(--acc-soft)}
  .u-span em{position:absolute;left:50%;top:12px;z-index:3;padding:0 6px;border-radius:4px;background:var(--bg);transform:translateX(-50%);font-style:normal;font-size:12px;color:var(--fg-2);white-space:nowrap}
  .u-span.u-focus{background:var(--acc)}
  .u-ev{position:absolute;width:0;top:50%;z-index:2}
  .u-ev.u-focus{z-index:5}
  .u-ev:hover{z-index:9}
  .u-ev .dot{position:absolute;left:-6px;top:-6px;width:12px;height:12px;border-radius:50%;background:var(--bg);box-shadow:inset 0 0 0 2px var(--fg-3);transition:box-shadow .3s ease,transform .25s ease}
  .u-ev.u-focus .dot{box-shadow:inset 0 0 0 6px var(--acc),0 0 0 4px var(--acc-soft);transform:scale(1.15)}
  .u-ev .stem{position:absolute;left:-.5px;width:1px;background:var(--line);transition:background-color .3s}
  .u-ev.u-focus .stem{background:var(--acc)}
  .u-ev.u-focus .u-card{box-shadow:0 0 0 1.5px var(--acc),0 8px 22px -10px color-mix(in srgb,var(--acc) 48%,transparent)}
  .u-ev .u-card{position:absolute;left:0;transform:translateX(var(--tx,-50%)) translateY(0);padding:9px 12px;font-size:13px;line-height:1.4;box-sizing:border-box;transition:transform .42s cubic-bezier(.2,.7,.2,1),box-shadow .25s ease,opacity .42s ease}
  .u-ev.up.u-hid .u-card{transform:translateX(var(--tx,-50%)) translateY(-10px)}
  .u-ev.dn.u-hid .u-card{transform:translateX(var(--tx,-50%)) translateY(10px)}
  .u-ev:hover .u-card{box-shadow:0 0 0 1px var(--line-2),0 10px 24px -10px rgb(16 32 40 / .24)}
  .u-ev.u-focus:hover .u-card{box-shadow:0 0 0 1.5px var(--acc),0 10px 24px -10px color-mix(in srgb,var(--acc) 50%,transparent)}
  .u-ev .when{font-size:12px;color:var(--fg-3);font-variant-numeric:tabular-nums;margin-bottom:2px;display:flex;align-items:center;gap:6px}
  .u-ev.u-focus .when{color:var(--acc)}
  .u-ev b{font-weight:600;display:block}
  .u-ev small{display:block;color:var(--fg-2);font-size:12px;margin-top:3px}
  /* compare */
  .u-cmp{flex:1;min-height:0;display:grid;align-content:center;gap:0;font-size:14px;line-height:1.5}
  .u-cmp .h{display:flex;align-items:center;justify-content:center;gap:8px;font-weight:600;padding:10px 12px;border-radius:var(--u-r) var(--u-r) 0 0;transition:color .25s,background-color .25s}
  .u-cmp .h.u-focus{color:var(--acc-ink,var(--acc))}
  .u-cmp .rl{color:var(--fg-2);font-size:13px;padding:11px 12px 11px 0;display:flex;align-items:center}
  .u-cmp .c{padding:11px 14px;border-top:1px solid var(--line);transition:background-color .25s,color .25s,opacity .4s,transform .4s}
  .u-cmp .c.u-hid,.u-cmp .rl.u-hid{transform:translateY(6px)}
  .u-cmp .col{background:var(--raise,var(--bg));box-shadow:0 0 0 1px var(--line);border-radius:var(--u-r);transition:box-shadow .3s ease}
  .u-cmp .col.u-focus{box-shadow:0 0 0 1.5px var(--acc),0 8px 22px -12px color-mix(in srgb,var(--acc) 45%,transparent)}
  .u-cmp .c.u-focus,.u-cmp .rl.u-focus{color:var(--fg);font-weight:500}
  .u-cmp .c.u-focus{background:var(--acc-soft)}
  .u-cmp .c.u-row-hover:not(.u-focus){background:color-mix(in srgb,var(--sub) 55%,transparent)}
  .u-cmp .rl.u-row-hover{color:var(--fg)}
  /* points */
  .u-pts{flex:1;min-height:0;display:grid;gap:12px;align-content:center}
  .u-pts.one{width:100%;max-width:600px;margin:0 auto}
  .u-pt{padding:14px 16px;display:flex;gap:12px;align-items:flex-start;font-size:14px;line-height:1.5;transform:translateY(0) scale(1)}
  .u-pt.u-hid{transform:translateY(10px) scale(.97)}
  .u-pt:hover{box-shadow:0 0 0 1px var(--line-2),0 8px 20px -12px rgb(16 32 40 / .2)}
  .u-pt.u-focus:hover{box-shadow:0 0 0 1.5px var(--acc),0 10px 24px -10px color-mix(in srgb,var(--acc) 50%,transparent)}
  .u-pt .ib{width:36px;height:36px;border-radius:var(--u-r-s);background:var(--sub);display:grid;place-items:center;flex:none;color:var(--fg-2);transition:background-color .28s,color .28s,transform .32s cubic-bezier(.2,.7,.2,1)}
  .u-pt.u-focus .ib{background:var(--acc-soft);color:var(--acc);transform:scale(1.06)}
  .u-pt b{font-weight:600;display:block;margin-bottom:2px}
  .u-pt small{display:block;color:var(--fg-2);font-size:13px}
  .u-center{text-align:center;font-weight:600;font-size:15px}
  /* passage */
  .u-ps{flex:1;min-height:0;display:flex;flex-direction:column;justify-content:safe center;align-items:center;gap:16px;overflow-y:auto;scrollbar-width:thin;padding:4px 0}
  .u-ps-body{width:100%;max-width:66ch;display:flex;flex-direction:column;gap:14px}
  .u-ps.side{display:grid;grid-template-columns:minmax(0,1.45fr) minmax(0,1fr);align-items:start;gap:24px;overflow:hidden;padding:0}
  .u-ps.side .u-ps-body{max-width:none;height:100%;overflow-y:auto;scrollbar-width:thin;padding-right:6px;justify-content:safe center}
  .u-ps.side .u-notes{height:100%;overflow-y:auto;scrollbar-width:thin;justify-content:safe center;padding:2px 2px 2px 0;min-height:0}
  .u-ps.side .u-note{flex-direction:column;gap:5px}
  .u-ps.side .u-note q{white-space:normal}
  .u-ps .txt{font-family:var(--sans);font-size:calc(var(--para-fs,15px) * 1.24);line-height:2;letter-spacing:.01em;text-align:left;text-wrap:pretty;color:var(--fg)}
  .u-ps .txt.long{font-size:calc(var(--para-fs,15px) * 1.07);line-height:1.88}
  .u-ps .txt p{margin:0 0 .92em;transition:opacity .35s cubic-bezier(.2,.7,.2,1),filter .35s cubic-bezier(.2,.7,.2,1)}
  .u-ps .txt p:last-child{margin-bottom:0}
  .u-ps .txt p.u-ps-hd{font-size:1.15em;font-weight:600;line-height:1.45;letter-spacing:-.01em;margin-bottom:.75em;color:var(--fg)}
  .u-ps .txt p.u-p-dim{opacity:.42;filter:blur(.85px)}
  .u-ps .txt p.u-ps-hd.u-p-dim{opacity:.62;filter:none}
  .u-ps .txt p.u-p-dim:hover,.u-ps .txt p.u-p-dim:focus-within{opacity:.94;filter:none}
  .u-ps .src{font-size:12.5px;color:var(--fg-3);text-align:right}
  .u-hl{border-radius:4px;padding:1px 3px;margin:0 -2px;background-image:linear-gradient(var(--acc-soft),var(--acc-soft));background-size:100% 0;background-repeat:no-repeat;background-position:0 100%;transition:background-size .45s cubic-bezier(.2,.7,.2,1),color .25s,box-shadow .2s}
  .u-hl.on{background-size:100% 38%;cursor:pointer}
  .u-hl.on:hover{background-size:100% 65%}
  .u-hl.u-focus,.u-hl.u-pin{background-size:100% 100%;color:var(--fg)}
  .u-hl.u-pin{box-shadow:0 0 0 1px var(--acc)}
  .u-notes{display:flex;flex-direction:column;gap:8px;min-height:0}
  .u-ps:not(.side) .u-notes{width:100%;max-width:66ch}
  .u-note{padding:11px 14px;font-family:var(--sans);font-size:calc(var(--para-fs,15px) * 0.93);line-height:1.62;display:flex;gap:10px;animation:u-pop .28s cubic-bezier(.2,.7,.2,1) both}
  .u-note q{quotes:none;font-weight:600;color:var(--acc);white-space:nowrap}
  .u-note-hint{font-size:12.5px;color:var(--fg-3);text-align:center;padding:12px 8px}
  @keyframes u-pop{from{opacity:0;transform:translateY(6px) scale(.98)}to{opacity:1;transform:none}}
  /* code walkthrough */
  .u-code-wrap{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1.45fr) minmax(200px,.85fr);gap:12px}
  @media (max-width:560px){.u-code-wrap{grid-template-columns:1fr;grid-template-rows:minmax(0,1.3fr) minmax(0,.9fr)}}
  .u-code-pane,.u-vars-pane{display:flex;flex-direction:column;min-height:0;overflow:hidden;border-radius:var(--u-r);background:var(--raise,var(--bg));box-shadow:0 0 0 1px var(--line)}
  .u-pane-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 14px;border-bottom:1px solid var(--line);font-size:12px;color:var(--fg-3)}
  .u-pane-hd b{font-family:var(--mono);font-weight:500;color:var(--fg)}
  .u-lang{font-family:var(--mono);font-size:11px;padding:2px 7px;border-radius:999px;background:var(--sub);color:var(--fg-2)}
  .u-code-src{flex:1;overflow:auto;padding:10px 0;font-family:var(--mono);font-size:12.5px;line-height:1.9;scrollbar-width:thin}
  .u-cline{display:flex;align-items:baseline;padding:0 14px 0 0;color:var(--fg-2);white-space:pre;min-width:max-content;transition:background-color .28s,color .25s,box-shadow .28s}
  .u-cline .no{flex:none;width:42px;text-align:right;padding-right:14px;color:var(--fg-4);user-select:none;font-variant-numeric:tabular-nums}
  .u-cline.hl{background:var(--acc-soft);color:var(--fg);box-shadow:inset 3px 0 0 var(--acc)}
  .u-cline.hl .no{color:var(--acc-ink,var(--acc));font-weight:600}
  .u-tok-kw{color:var(--acc-ink,var(--acc));font-weight:500}
  .u-tok-str{color:var(--fg-2)}
  .u-tok-num{color:var(--acc)}
  .u-tok-cm{color:var(--fg-4)}
  .u-code-note{padding:9px 14px;border-top:1px solid var(--line);background:var(--sub);font-size:12.5px;color:var(--fg-2);line-height:1.5;animation:u-pop .24s ease both}
  .u-vars-body{flex:1;overflow:auto;padding:10px 12px;display:flex;flex-direction:column;gap:8px}
  .u-vrow{display:flex;align-items:baseline;justify-content:space-between;gap:10px;padding:7px 10px;border-radius:var(--u-r-s);background:var(--sub);font-family:var(--mono);font-size:12.5px;transition:background-color .35s,box-shadow .35s}
  .u-vrow.changed{background:var(--acc-soft);box-shadow:inset 0 0 0 1px var(--acc);animation:u-flash .6s ease}
  @keyframes u-flash{0%{transform:scale(1.02)}100%{transform:scale(1)}}
  .u-vrow .vk{color:var(--fg-3);font-weight:500}
  .u-vrow .vv{color:var(--fg);font-weight:600;text-align:right;word-break:break-all}
  .u-vrow.changed .vk,.u-vrow.changed .vv{color:var(--acc-ink,var(--acc))}
  .u-vrow .vprev{font-size:11px;color:var(--fg-4);text-decoration:line-through;margin-right:6px;font-weight:400}
  .u-vempty{margin:auto;font-size:12.5px;color:var(--fg-4);text-align:center}
  .u-out{border-top:1px solid var(--line);padding:9px 12px;background:color-mix(in srgb,var(--sub) 70%,transparent);font-family:var(--mono);font-size:12px}
  .u-out-lbl{font-family:var(--sans);font-size:11px;color:var(--fg-3);margin-bottom:4px}
  .u-out pre{margin:0;color:var(--fg);white-space:pre-wrap;word-break:break-word;animation:u-pop .24s ease both}
  .u-state-bar{display:flex;align-items:center;gap:5px;padding:8px 12px;border-top:1px solid var(--line);flex-wrap:wrap}
  .u-stbtn{font-family:var(--mono);font-size:11px;padding:2px 8px;border-radius:999px;background:var(--sub);color:var(--fg-3);border:0;cursor:pointer;transition:background-color .15s,color .15s}
  .u-stbtn:hover{color:var(--fg);background:var(--hover)}
  .u-stbtn.on{background:var(--raise,var(--bg));color:var(--fg);font-weight:600;box-shadow:0 0 0 1.5px var(--acc)}
  /* interactive quiz */
  .u-quiz{flex:1;min-height:0;display:flex;flex-direction:column;justify-content:safe center;align-items:center;overflow-y:auto;scrollbar-width:thin}
  .u-quiz.split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.12fr);gap:18px;align-items:stretch;overflow:hidden}
  .u-quiz.split.collapsed{display:flex;flex-direction:column;justify-content:safe center;align-items:center;overflow-y:auto}
  .u-qref{align-self:center;max-height:100%;display:flex;flex-direction:column;min-height:0;border-radius:var(--u-r);background:var(--raise,var(--bg));box-shadow:0 0 0 1px var(--line);overflow:hidden}
  .u-qref-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 14px;border-bottom:1px solid var(--line);font-size:12px;color:var(--fg-3);flex:none}
  .u-qref-hd b{font-weight:600;color:var(--fg-2)}
  .u-qref-tog{font:inherit;font-size:12px;color:var(--fg-2);background:var(--sub);border:0;border-radius:999px;padding:3px 10px;cursor:pointer;transition:background-color .15s,color .15s}
  .u-qref-tog:hover{background:var(--hover);color:var(--fg)}
  .u-qref-body{flex:0 1 auto;min-height:0;overflow-y:auto;scrollbar-width:thin;padding:14px 16px;font-family:var(--sans);font-size:calc(var(--para-fs,15px) * 0.96);line-height:1.82;color:var(--fg);text-align:left;text-wrap:pretty}
  .u-qref-body p{margin:0 0 .85em}
  .u-qref-body p:last-child{margin-bottom:0}
  .u-qref-body p.u-ps-hd{font-size:1.1em;font-weight:600;line-height:1.45;margin-bottom:.7em}
  .u-qref-src{padding:8px 16px;border-top:1px solid var(--line);font-size:12px;color:var(--fg-3);text-align:right;flex:none}
  .u-quiz-col{min-height:0;display:flex;flex-direction:column;justify-content:safe center;align-items:center;overflow-y:auto;scrollbar-width:thin;width:100%}
  .u-qref-pill{align-self:flex-start;margin-bottom:8px}
  @media (max-width:680px){
    .u-quiz.split{display:flex;flex-direction:column;justify-content:flex-start;align-items:center;overflow-y:auto;gap:12px}
    .u-qref{width:100%;max-width:560px;max-height:42vh;flex:none}
    .u-quiz-col{overflow:visible;flex:none}
  }
  .u-qbox{width:100%;max-width:560px;display:flex;flex-direction:column;gap:14px;animation:u-pop .3s cubic-bezier(.2,.7,.2,1) both}
  .u-qnav{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 10px}
  .u-qtabs{display:flex;gap:6px;flex-wrap:wrap}
  .u-qtab{font-size:12px;font-variant-numeric:tabular-nums;padding:4px 10px;border-radius:999px;border:0;background:var(--sub);color:var(--fg-2);cursor:pointer;display:inline-flex;align-items:center;gap:5px;transition:background-color .15s,color .15s,box-shadow .15s}
  .u-qtab:hover{background:var(--hover);color:var(--fg)}
  .u-qtab.on{background:var(--raise,var(--bg));color:var(--fg);font-weight:600;box-shadow:0 0 0 1.5px var(--acc)}
  .u-qtab.ok::after{content:"";width:6px;height:6px;border-radius:50%;background:var(--acc)}
  .u-qtab.no::after{content:"";width:6px;height:6px;border-radius:50%;background:var(--u-bad)}
  .u-qscore{font-size:12px;color:var(--fg-3);font-variant-numeric:tabular-nums}
  .u-qcard{padding:20px 22px;display:flex;flex-direction:column;gap:14px}
  .u-qprompt{font-family:var(--sans);font-size:calc(var(--para-fs,15px) * 1.05);font-weight:500;line-height:1.62;color:var(--fg)}
  .u-qmulti{display:inline-block;margin-left:8px;font-size:11.5px;font-weight:500;color:var(--fg-3);background:var(--sub);padding:1px 8px;border-radius:999px;vertical-align:middle}
  .u-qlist{display:flex;flex-direction:column;gap:8px}
  .u-qopt{width:100%;text-align:left;display:flex;align-items:center;gap:12px;padding:11px 14px;border-radius:var(--u-r-s);border:0;background:var(--bg);color:var(--fg);font:inherit;font-size:calc(var(--para-fs,15px) * 0.94);line-height:1.48;cursor:pointer;box-shadow:0 0 0 1px var(--line);transition:transform .16s cubic-bezier(.2,.7,.2,1),background-color .18s,box-shadow .18s,color .18s}
  .u-qopt:not(:disabled):hover{transform:translateY(-1px);box-shadow:0 0 0 1px var(--line-2),0 4px 12px -8px rgb(16 32 40 / .2)}
  .u-qopt:not(:disabled):active{transform:scale(.99)}
  .u-qopt .key{flex:none;width:24px;height:24px;border-radius:7px;display:grid;place-items:center;font-family:var(--mono);font-size:12px;font-weight:600;background:var(--sub);color:var(--fg-2);transition:background-color .18s,color .18s}
  .u-qopt.sel{background:var(--acc-soft);box-shadow:0 0 0 1.5px var(--acc)}
  .u-qopt.sel .key{background:var(--acc);color:var(--acc-fg,#fff)}
  .u-qopt.ok{background:var(--acc-soft);box-shadow:0 0 0 1.5px var(--acc)}
  .u-qopt.ok .key{background:var(--acc);color:var(--acc-fg,#fff)}
  .u-qopt.no{background:color-mix(in srgb,var(--u-bad) 12%,var(--bg));box-shadow:0 0 0 1.5px var(--u-bad)}
  .u-qopt.no .key{background:var(--u-bad);color:#fff}
  .u-qopt.missed{box-shadow:0 0 0 1.5px var(--acc);background:color-mix(in srgb,var(--acc-soft) 50%,var(--bg))}
  .u-qopt .tag{margin-left:auto;font-size:12px;font-weight:600}
  .u-qopt.ok .tag,.u-qopt.missed .tag{color:var(--acc-ink,var(--acc))}
  .u-qopt.no .tag{color:var(--u-bad)}
  .u-qact{display:flex;align-items:center;gap:10px;padding-top:2px}
  .u-qbtn{font:inherit;font-size:13.5px;font-weight:600;padding:8px 16px;border-radius:var(--u-r-s);border:0;cursor:pointer;transition:transform .16s,filter .15s,background-color .15s,opacity .15s}
  .u-qbtn.pri{background:var(--acc);color:var(--acc-fg,#fff)}
  .u-qbtn.pri:not(:disabled):hover{filter:brightness(1.08);transform:translateY(-1px)}
  .u-qbtn.pri:disabled{opacity:.42;cursor:default}
  .u-qbtn.ghost{background:var(--sub);color:var(--fg-2);font-weight:500}
  .u-qbtn.ghost:hover{background:var(--hover);color:var(--fg)}
  .u-qbtn.ask{background:var(--acc-soft);color:var(--acc-ink,var(--acc));font-weight:600}
  .u-qbtn.ask:hover{filter:brightness(.97);transform:translateY(-1px)}
  .u-qnav-r{display:flex;align-items:center;gap:8px;margin-left:auto;white-space:nowrap}
  .u-qwrong{font:inherit;font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;border:0;cursor:pointer;background:var(--acc-soft);color:var(--acc-ink,var(--acc));transition:filter .15s,transform .15s}
  .u-qwrong:hover{filter:brightness(.96);transform:translateY(-1px)}
  .u-math{display:inline-block;vertical-align:middle}
  .u-math-block{display:block;text-align:center;margin:6px 0;font-size:1.08em}
  .u-qhint{font-size:13px;color:var(--fg-2);background:var(--sub);padding:9px 13px;border-radius:var(--u-r-s);line-height:1.55;animation:u-pop .22s ease both}
  .u-qexp{font-size:13.5px;line-height:1.65;color:var(--fg);background:var(--sub);padding:12px 14px;border-radius:var(--u-r-s);box-shadow:inset 3px 0 0 var(--acc);animation:u-pop .26s ease both}
  .u-qexp.bad{box-shadow:inset 3px 0 0 var(--u-bad)}
  .u-qin{box-sizing:border-box;font:inherit;font-size:calc(var(--para-fs,15px) * 0.94);color:var(--fg);background:var(--bg);border:0;border-radius:var(--u-r-s);box-shadow:0 0 0 1px var(--line);padding:7px 11px;outline:none;transition:box-shadow .18s,background-color .18s}
  .u-qin:focus{box-shadow:0 0 0 1.5px var(--acc)}
  .u-qin:disabled{cursor:default}
  .u-qin.ok{background:var(--acc-soft);box-shadow:0 0 0 1.5px var(--acc)}
  .u-qin.no{background:color-mix(in srgb,var(--u-bad) 12%,var(--bg));box-shadow:0 0 0 1.5px var(--u-bad)}
  .u-qprompt:has(.u-qblank){line-height:2.65}
  .u-qblank{display:inline-block;width:8em;max-width:100%;margin:0 3px;padding:3px 9px;text-align:center;font-weight:500}
  .u-qfix{display:inline-block;margin:0 3px;font-size:12.5px;font-weight:600;color:var(--acc-ink,var(--acc))}
  .u-qshort{width:100%;min-height:76px;resize:vertical;line-height:1.6;display:block}
  .u-qsent{font-size:12.5px;color:var(--fg-3)}
  .u-qmatch{display:flex;flex-direction:column;gap:8px}
  .u-qpair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:center;gap:6px 12px;padding:7px 8px 7px 14px;border-radius:var(--u-r-s);background:var(--bg);box-shadow:0 0 0 1px var(--line);font-size:calc(var(--para-fs,15px) * 0.94);line-height:1.48;transition:background-color .18s,box-shadow .18s}
  .u-qpair.ok{background:var(--acc-soft);box-shadow:0 0 0 1.5px var(--acc)}
  .u-qpair.no{background:color-mix(in srgb,var(--u-bad) 12%,var(--bg));box-shadow:0 0 0 1.5px var(--u-bad)}
  .u-qpair .u-qfix{grid-column:2;margin:0;font-weight:500}
  .u-qslot{font:inherit;min-height:36px;padding:6px 12px;border:0;border-radius:var(--u-r-s);background:transparent;color:var(--fg-3);box-shadow:inset 0 0 0 1.5px var(--line-2,var(--line));text-align:left;cursor:pointer;transition:box-shadow .16s,background-color .16s,color .16s}
  .u-qslot:not(:disabled):hover{box-shadow:inset 0 0 0 1.5px var(--fg-4,var(--line-2))}
  .u-qslot.on{box-shadow:inset 0 0 0 2px var(--acc);color:var(--acc-ink,var(--acc))}
  .u-qslot.full{background:var(--raise,var(--bg));color:var(--fg);box-shadow:0 0 0 1px var(--line),0 1px 2px rgb(16 32 40 / .06)}
  .u-qslot:disabled{cursor:default;background:transparent;box-shadow:none;padding-left:0}
  .u-qbank{display:flex;flex-wrap:wrap;gap:8px;padding-top:2px}
  .u-qchip{font:inherit;font-size:calc(var(--para-fs,15px) * 0.92);padding:6px 13px;border:0;border-radius:999px;background:var(--sub);color:var(--fg);cursor:pointer;transition:transform .16s cubic-bezier(.2,.7,.2,1),background-color .16s,opacity .2s}
  .u-qchip:hover{background:var(--hover);transform:translateY(-1px)}
  .u-qchip.used{opacity:.4}
  .u-qtab.sent::after{content:"";width:6px;height:6px;border-radius:50%;background:var(--fg-3)}
  @media (max-width:520px){.u-qpair{grid-template-columns:1fr}.u-qpair .u-qfix{grid-column:1}}
  .u-qexp b{display:block;font-size:12.5px;margin-bottom:3px;color:var(--acc-ink,var(--acc))}
  .u-qexp.bad b{color:var(--u-bad)}
  `;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  // ---------- helpers ----------
  function stepper(reg, steps, after) {
    const firstAt = {};
    (steps || []).forEach((s, i) => (s && s.reveal || []).forEach((id) => { if (!(id in firstAt)) firstAt[id] = i; }));
    // an element may answer to several ids (a compare cell: its row, its column and itself), so its
    // state comes from all of them: shown once every id it has is revealed, focused when any is
    const ownersOf = () => {
      const owners = new Map();
      for (const id in reg) for (const n of reg[id]) (owners.get(n) || owners.set(n, []).get(n)).push(id);
      return owners;
    };
    const apply = (i) => {
      const focus = new Set((steps && steps[i] && steps[i].focus) || []);
      const any = [...focus].some((id) => reg[id]);
      for (const [n, ids] of ownersOf()) {
        const shown = ids.every((id) => !(id in firstAt) || i >= firstAt[id]);
        const focused = ids.some((id) => focus.has(id));
        const wasHid = n.classList.contains('u-hid');
        n.classList.toggle('u-hid', !shown);
        n.classList.toggle('u-focus', focused);
        if (n.dataset.dim !== 'no') n.classList.toggle('u-dim', any && shown && !focused && !n.dataset.keep);
        n.classList.toggle('u-new', wasHid && shown && !document.documentElement.classList.contains('u-instant'));
        if (wasHid && shown && n.dataset.drawLen) {
          const len = n.dataset.drawLen;
          const sh = n.querySelector('.u-shaft') || n;
          if (sh && !sh.classList.contains('u-dash')) {
            const instant = document.documentElement.classList.contains('u-instant');
            sh.style.transition = 'none';
            sh.style.strokeDasharray = len;
            sh.style.strokeDashoffset = instant ? '0' : len;
            if (!instant) {
              sh.getBoundingClientRect();
              sh.style.transition = '';
              sh.style.strokeDashoffset = '0';
            } else {
              sh.style.transition = '';
            }
          }
        }
      }
      if (after) after(i, focus, firstAt);
    };
    return apply;
  }
  const missing = (reg, steps) => {
    const bad = new Set();
    (steps || []).forEach((s) => [...(s.reveal || []), ...(s.focus || [])].forEach((id) => { if (!reg[id]) bad.add(id); }));
    if (bad.size) report(`steps name ids that are not in the visual: ${[...bad].join(', ')}`);
  };
  const put = (reg, id, n) => { if (id == null) return; n.setAttribute('data-u', ''); (reg[id] = reg[id] || []).push(n); };
  const h = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html != null) n.innerHTML = html; return n; };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const md = (s) => {
    let raw = String(s == null ? '' : s);
    const mathMap = window.__UNFOLD_MATH;
    const slots = [];
    if (mathMap && raw.includes('$')) {
      const keys = Object.keys(mathMap).sort((a, b) => b.length - a.length);
      for (const k of keys) {
        if (!raw.includes(k)) continue;
        const idx = slots.length;
        slots.push(mathMap[k]);
        raw = raw.split(k).join(`\uE000${idx}\uE001`);
      }
    }
    let out = esc(raw)
      .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/`([^`]+)`/g, '<code class="u-code-inline">$1</code>');
    if (slots.length) {
      out = out.replace(/\uE000(\d+)\uE001/g, (_, n) => slots[Number(n)] || '');
    }
    return out;
  };
  function sized(box, draw) {
    let last = '';
    const run = () => {
      const r = box.getBoundingClientRect();
      const key = `${Math.round(r.width)}x${Math.round(r.height)}`;
      if (key === last || r.width < 10 || r.height < 10) return;
      last = key;
      safe(draw, r.width, r.height);
    };
    new ResizeObserver(run).observe(box);
    run();
  }
  function makeTip(host) {
    const tip = h('div', 'u-tip');
    host.appendChild(tip);
    return {
      show(x, y, html) {
        tip.innerHTML = html;
        const W = host.clientWidth || 400;
        tip.style.left = `${Math.max(70, Math.min(W - 70, x))}px`;
        tip.style.top = `${Math.max(36, y)}px`;
        tip.classList.add('on');
      },
      hide() { tip.classList.remove('on'); },
    };
  }

  // ---------- chart ----------
  function chart(root, spec, steps) {
    const series = spec.series || [];
    const labels = spec.labels || [];
    const type = spec.type || 'bar';
    if (spec.title) root.appendChild(h('div', 'u-title', md(spec.title)));
    const box = h('div', 'u-ch');
    root.appendChild(box);
    const palette = (k) => (k === 0 ? 'var(--acc)' : ['var(--fg-2)', 'var(--fg-3)', 'color-mix(in srgb,var(--acc) 45%,var(--bg))', 'var(--line-2,var(--line))'][(k - 1) % 4]);
    if (type !== 'pie' && series.length > 1) {
      const lg = h('div', 'u-legend');
      series.forEach((s, k) => { const it = h('span', null, `<i style="background:${palette(k)}"></i>${md(s.name || s.id)}`); lg.appendChild(it); });
      root.appendChild(lg);
    }
    let apply = () => {};
    let reanimate = () => {};
    const unit = spec.unit ? ` ${spec.unit}` : '';
    const fmt = (v) => (Math.abs(v) >= 1000 ? v.toLocaleString() : String(Math.round(v * 100) / 100)) + unit;
    sized(box, (W, H) => {
      box.innerHTML = '';
      const tip = makeTip(box);
      const reg = {};
      const s = U.svg(W, H, box);
      if (type === 'pie') {
        const vals = (series[0] && series[0].values) || [];
        const tot = vals.reduce((a, b) => a + Math.max(0, b), 0) || 1;
        const r = Math.min(W * 0.35, H / 2 - 18), cx = W / 2 - (W > 420 ? r * 0.52 : 0), cy = H / 2;
        const centerG = U.el(s, 'g', { class: 'u-pie-center' });
        const cBig = U.text(centerG, cx, cy - 8, '', { anchor: 'middle', size: Math.max(18, Math.min(26, r * 0.28)), weight: 600 });
        const cSub = U.text(centerG, cx, cy + 16, '', { anchor: 'middle', size: 12.5, color: 'var(--fg-3)' });
        const slices = [];
        const setCenter = (k) => {
          if (k == null || k < 0 || k >= vals.length) { cBig.textContent = fmt(tot); cSub.textContent = '總計'; return; }
          const pct = `${Math.round((Math.max(0, vals[k]) / tot) * 1000) / 10}%`;
          cBig.textContent = pct;
          cSub.textContent = labels[k] || '';
        };
        let a0 = -Math.PI / 2;
        vals.forEach((v, k) => {
          const a1 = a0 + (Math.max(0, v) / tot) * Math.PI * 2;
          const mid = (a0 + a1) / 2;
          const large = a1 - a0 > Math.PI ? 1 : 0, ri = r * 0.58;
          const p = (a, rr) => `${cx + rr * Math.cos(a)} ${cy + rr * Math.sin(a)}`;
          const g = U.el(s, 'g', {});
          const slice = U.el(g, 'path', {
            class: 'u-slice',
            d: `M${p(a0, r)}A${r} ${r} 0 ${large} 1 ${p(a1, r)}L${p(a1, ri)}A${ri} ${ri} 0 ${large} 0 ${p(a0, ri)}z`,
            fill: palette(k), stroke: 'var(--bg)', 'stroke-width': 2,
          });
          const ox = Math.cos(mid) * 8, oy = Math.sin(mid) * 8;
          slices.push({ slice, ox, oy, label: labels[k], k });
          const pctStr = `${Math.round((Math.max(0, v) / tot) * 1000) / 10}%`;
          slice.addEventListener('mouseenter', () => {
            slice.style.transform = `translate(${ox}px, ${oy}px)`;
            setCenter(k);
            tip.show(cx + Math.cos(mid) * (r * 0.78), cy + Math.sin(mid) * (r * 0.78), `<b>${esc(labels[k] || '')}</b>${esc(fmt(v))}<em>${pctStr}</em>`);
          });
          slice.addEventListener('mouseleave', () => {
            slice.style.transform = g.classList.contains('u-focus') ? `translate(${ox}px, ${oy}px)` : '';
            const foc = slices.find((x) => x.slice.parentNode.classList.contains('u-focus'));
            setCenter(foc ? foc.k : null);
            tip.hide();
          });
          const lx = W > 420 ? cx + r + 28 : cx - r, ly = W > 420 ? cy - (vals.length - 1) * 13 + k * 26 : cy + r + 18 + k * 20;
          U.el(g, 'rect', { x: lx, y: ly - 5, width: 10, height: 10, rx: 3, fill: palette(k) });
          U.text(g, lx + 18, ly, `${labels[k] || ''}  ${pctStr}`, { anchor: 'start', size: 13, class: 'u-lab' });
          put(reg, labels[k], g);
          a0 = a1;
        });
        missing(reg, steps);
        apply = stepper(reg, steps, (_, focus) => {
          let activeK = null;
          slices.forEach(({ slice, ox, oy, label, k }) => {
            const on = focus.has(label);
            if (on && activeK == null) activeK = k;
            slice.style.transform = on ? `translate(${ox}px, ${oy}px)` : '';
          });
          setCenter(activeK);
        });
      } else {
        const stacked = type === 'stacked';
        const all = stacked ? labels.map((_, i) => series.reduce((a, se) => a + (se.values[i] || 0), 0)) : series.flatMap((se) => se.values);
        let lo = spec.yMin != null ? spec.yMin : Math.min(0, ...all), hi = spec.yMax != null ? spec.yMax : Math.max(...all, 0);
        if (hi === lo) hi = lo + 1;
        const stepv = niceStep((hi - lo) / 4);
        if (spec.yMax == null) hi = Math.ceil(hi / stepv) * stepv;
        if (spec.yMin == null) lo = Math.floor(lo / stepv) * stepv;
        const tickW = Math.max(...[lo, hi].map((v) => fmt(v).length)) * 7 + 14;
        const L = tickW, R = W - 10, T = 20, B = H - 30;
        const y = (v) => B - ((v - lo) / (hi - lo)) * (B - T);
        for (let v = lo; v <= hi + 1e-9; v += stepv) {
          U.el(s, 'line', { x1: L, x2: R, y1: y(v), y2: y(v), class: 'u-axis', 'stroke-dasharray': v === 0 ? null : '2 4' });
          U.text(s, L - 8, y(v), fmt(Math.round(v * 1e6) / 1e6), { anchor: 'end', class: 'u-tick' });
        }
        const bw = (R - L) / Math.max(1, labels.length);
        const cxAt = (i) => L + bw * (i + 0.5);
        labels.forEach((lab, i) => { const t = U.text(s, cxAt(i), B + 16, lab, { anchor: 'middle', class: 'u-lab' }); put(reg, lab, t); t.dataset.dim = 'no'; });
        const anchors = {};
        const animPaths = [];
        const animBars = [];
        if (type === 'line') {
          series.forEach((se, k) => {
            const g = U.el(s, 'g', {});
            const pts = se.values.map((v, i) => [cxAt(i), y(v)]);
            const pEl = U.el(g, 'path', { d: pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]} ${p[1]}`).join(''), fill: 'none', stroke: palette(k), 'stroke-width': k === 0 ? 2.5 : 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', class: 'u-line-path u-shaft' });
            const len = pEl.getTotalLength ? Math.ceil(pEl.getTotalLength()) : 0;
            if (len > 0) { g.dataset.drawLen = String(len); animPaths.push({ el: pEl, len }); }
            pts.forEach((p, i) => {
              const d = U.el(s, 'g', { class: 'u-dot' });
              U.el(d, 'circle', { cx: p[0], cy: p[1], r: 4.5, fill: 'var(--bg)', stroke: palette(k), 'stroke-width': 2 });
              if (series.length === 1) U.text(d, p[0], p[1] - 14, fmt(se.values[i]), { anchor: 'middle', class: 'u-val' });
              const tipHtml = `<b>${esc(labels[i] || '')}</b>${series.length > 1 ? `${esc(se.name || se.id)} · ` : ''}${esc(fmt(se.values[i]))}`;
              d.addEventListener('mouseenter', () => tip.show(p[0], p[1] - 6, tipHtml));
              d.addEventListener('mouseleave', () => tip.hide());
              put(reg, labels[i], d);
              (anchors[labels[i]] = anchors[labels[i]] || {})[se.id] = [p[0], p[1] - (series.length === 1 ? 26 : 8)];
            });
            put(reg, se.id, g);
          });
        } else {
          const n = stacked ? 1 : series.length, gw = Math.min(bw * 0.7, 46 * n), w = gw / n;
          const base = labels.map(() => 0);
          const totals = stacked ? labels.map((_, i) => series.reduce((a, se) => a + Math.max(0, se.values[i] || 0), 0)) : [];
          series.forEach((se, k) => {
            se.values.forEach((v, i) => {
              const x = stacked ? cxAt(i) - gw / 2 : cxAt(i) - gw / 2 + w * k;
              const v0 = stacked ? base[i] : 0, v1 = v0 + v;
              const top = Math.min(y(v0), y(v1)), ht = Math.abs(y(v1) - y(v0));
              const g = U.el(s, 'g', { class: 'u-bar' });
              g.style.transitionDelay = `${Math.min(i * 35 + k * 25, 220)}ms`;
              U.el(g, 'rect', { x: x + 1, y: top, width: Math.max(1, w - 2), height: Math.max(0.5, ht), rx: Math.min(4, w / 4), fill: palette(k) });
              if (!stacked && n === 1) U.text(g, x + w / 2, top - 10, fmt(v), { anchor: 'middle', class: 'u-val' });
              const share = stacked && totals[i] > 0 ? `<em>${Math.round((v / totals[i]) * 100)}%</em>` : '';
              const tipHtml = `<b>${esc(labels[i] || '')}</b>${series.length > 1 ? `${esc(se.name || se.id)} · ` : ''}${esc(fmt(v))}${share}`;
              g.addEventListener('mouseenter', () => tip.show(x + w / 2, top, tipHtml));
              g.addEventListener('mouseleave', () => tip.hide());
              if (stacked) base[i] = v1;
              put(reg, labels[i], g); put(reg, se.id, g);
              animBars.push(g);
              // a mark sits above the bar's value label, not on it
              (anchors[labels[i]] = anchors[labels[i]] || {})[se.id] = [x + w / 2, top - (!stacked && n === 1 ? 22 : 2)];
            });
          });
        }
        (spec.marks || []).forEach((m) => {
          const at = anchors[m.label] || {};
          const p = (m.series && at[m.series]) || Object.values(at).sort((a, b) => a[1] - b[1])[0];
          if (!p) { report(`mark "${m.id}" points at a label that is not in the chart: ${m.label}`); return; }
          const tipM = h('div', 'u-mark', md(m.text));
          tipM.style.left = `${Math.max(90, Math.min(W - 90, p[0]))}px`;
          tipM.style.top = `${p[1]}px`;
          tipM.dataset.dim = 'no';
          box.appendChild(tipM);
          put(reg, m.id, tipM);
        });
        reanimate = () => {
          document.documentElement.classList.remove('u-instant');
          animBars.forEach((b) => { if (!b.classList.contains('u-hid')) { b.classList.add('u-hid'); requestAnimationFrame(() => b.classList.remove('u-hid')); } });
          animPaths.forEach(({ el, len }) => {
            el.style.transition = 'none';
            el.style.strokeDasharray = String(len);
            el.style.strokeDashoffset = String(len);
            el.getBoundingClientRect();
            el.style.transition = '';
            el.style.strokeDashoffset = '0';
          });
        };
        missing(reg, steps);
        apply = stepper(reg, steps);
      }
      apply(Math.max(0, U.step));
    });
    replayHandlers.push((idx) => { reanimate(); apply(idx); });
    return (i) => apply(i);
  }
  function niceStep(x) {
    const p = Math.pow(10, Math.floor(Math.log10(Math.max(x, 1e-9)))), f = x / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
  }

  // ---------- node graphs: diagram (flowcharts too) and architecture ----------
  /** Outlines for node shapes other than the card, drawn in a 100 x 100 box stretched to the node. */
  const SHAPES = {
    decision: '<polygon points="50,1 99,50 50,99 1,50"/>',
    io: '<polygon points="13,1 99,1 87,99 1,99"/>',
    store: '<path d="M1 13C1-3 99-3 99 13V87C99 103 1 103 1 87Z"/><path class="lid" d="M1 13C1 29 99 29 99 13"/>',
  };
  function nodeEl(n, vertical, extra) {
    const shape = SHAPES[n.shape] ? n.shape : '';
    const cls = `u-node u-card${vertical ? ' v' : ''}${shape ? ` sh ${shape}` : ''}${n.shape === 'terminal' ? ' term' : ''}${extra || ''}`;
    const bg = shape ? `<svg class="u-shape" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${SHAPES[shape]}</svg>` : '';
    return h('div', cls, `${bg}${n.icon ? U.iconHTML(n.icon, vertical ? 26 : 22) : ''}<span><b>${md(n.label)}</b>${n.text ? `<small>${md(n.text)}</small>` : ''}</span>`);
  }
  /**
   * Steps where an element without its own "reveal" appears with the elements it depends on (an
   * edge with its two ends, a node with its group), so nothing floats before what it belongs to.
   * `deps` is [id, parentIds] in dependency order.
   */
  function inherit(steps, deps) {
    const out = (steps || []).map((s) => ({ ...s, reveal: [...((s && s.reveal) || [])] }));
    const firstAt = {};
    out.forEach((s, i) => s.reveal.forEach((id) => { if (!(id in firstAt)) firstAt[id] = i; }));
    deps.forEach(([id, parents]) => {
      if (id in firstAt) return;
      const k = Math.max(-1, ...parents.map((p) => (p in firstAt ? firstAt[p] : -1)));
      if (k >= 0 && out[k]) { out[k].reveal.push(id); firstAt[id] = k; }
    });
    return out;
  }
  /** Keeps every node inside the box. */
  function clampNodes(box, els, W, H) {
    const b = box.getBoundingClientRect();
    for (const id in els) {
      const r = els[id].getBoundingClientRect();
      const l = r.left - b.left, t = r.top - b.top;
      if (l < 0) els[id].style.left = `${parseFloat(els[id].style.left) - l}px`;
      if (l + r.width > W) els[id].style.left = `${parseFloat(els[id].style.left) - (l + r.width - W)}px`;
      if (t < 0) els[id].style.top = `${parseFloat(els[id].style.top) - t}px`;
      if (t + r.height > H) els[id].style.top = `${parseFloat(els[id].style.top) - (t + r.height - H)}px`;
    }
  }
  /**
   * Draws the edges between placed nodes; `bendOf(e, a, b)` may curve one (null: straight). Two edges
   * that join the same pair both ways run side by side, each labelled on its own side. Returns [{ e, g }].
   */
  function drawEdges(svg, box, edges, els, shapes, reg, bendOf) {
    const b0 = box.getBoundingClientRect();
    const geo = (id) => { const r = els[id].getBoundingClientRect(); return { x: r.left - b0.left + r.width / 2, y: r.top - b0.top + r.height / 2, w: r.width / 2 + 6, h: r.height / 2 + 6, diamond: shapes[id] === 'decision' }; };
    const clip = (c, tx, ty) => {
      const dx = tx - c.x, dy = ty - c.y;
      const k = c.diamond
        ? 1 / Math.max(1e-6, Math.abs(dx) / c.w + Math.abs(dy) / c.h)
        : Math.min(Math.abs(dx) > 1e-6 ? c.w / Math.abs(dx) : Infinity, Math.abs(dy) > 1e-6 ? c.h / Math.abs(dy) : Infinity);
      return [c.x + dx * k, c.y + dy * k];
    };
    const list = [];
    edges.forEach((e) => {
      if (!els[e.from] || !els[e.to]) return;
      let a = geo(e.from), b = geo(e.to);
      // the length the arrow is drawn over, between the two outlines, which is what a bend scales by
      const [sx1, sy1] = clip(a, b.x, b.y), [sx2, sy2] = clip(b, a.x, a.y);
      let bend = bendOf(e, a, b, Math.hypot(sx2 - sx1, sy2 - sy1));
      // a two-way pair: shift each edge off the line between the centres, to opposite sides
      let side = null;
      if (bend == null && edges.some((o) => o.from === e.to && o.to === e.from)) {
        const sign = e.from < e.to ? 1 : -1;
        const dx = (b.x - a.x) * sign, dy = (b.y - a.y) * sign, len = Math.hypot(dx, dy) || 1;
        side = { x: (-dy / len) * sign, y: (dx / len) * sign };
        const off = 7;
        a = { ...a, x: a.x + side.x * off, y: a.y + side.y * off };
        b = { ...b, x: b.x + side.x * off, y: b.y + side.y * off };
      }
      const [x1, y1] = clip(a, b.x, b.y), [x2, y2] = clip(b, a.x, a.y);
      const g = U.arrow(svg, x1, y1, x2, y2, { bend: bend || 0, dashed: e.dashed, both: e.both, class: 'u-edge' });
      const len = g.shaft && g.shaft.getTotalLength ? Math.ceil(g.shaft.getTotalLength()) : 0;
      if (len > 0) g.dataset.drawLen = String(len);
      // a dot that runs along the edge while it is in focus: what flows, and which way
      const dot = U.el(g, 'circle', { r: 3.6, class: 'u-pulse' });
      U.el(dot, 'animateMotion', { dur: `${Math.max(0.9, Math.min(2.4, len / 160)).toFixed(2)}s`, repeatCount: 'indefinite', path: g.shaft.getAttribute('d') });
      if (e.label) {
        const across = side && Math.abs(side.x) > 0.6;
        const lx = g.mid.x + (side ? side.x * (across ? 10 : 0) : 0), ly = g.mid.y + (side && !across ? side.y * 13 : 0);
        const t = U.text(g, lx, ly, e.label, { anchor: across ? (side.x > 0 ? 'start' : 'end') : 'middle', class: 'u-elabel' });
        const bb = t.getBBox();
        const bg = U.el(g, 'rect', { x: bb.x - 6, y: bb.y - 2.5, width: bb.width + 12, height: bb.height + 5, rx: 6, fill: 'var(--bg)', stroke: 'var(--line)', 'stroke-width': 0.8 });
        g.insertBefore(bg, t);
      }
      put(reg, e.id, g);
      list.push({ e, g });
    });
    return list;
  }
  /** A connection whose two ends are both in focus is in focus too. */
  function focusBetween(edgeEls, focus) {
    edgeEls.forEach(({ e, g, lab }) => {
      if (!focus.has(e.from) || !focus.has(e.to) || g.classList.contains('u-hid')) return;
      for (const x of lab ? [g, lab] : [g]) { x.classList.add('u-focus'); x.classList.remove('u-dim'); }
    });
  }
  /** Hovering a node lights up its edges and neighbours. */
  function hoverLinks(els, edgeEls) {
    for (const nid in els) {
      const el = els[nid];
      el.addEventListener('mouseenter', () => {
        const adj = new Set([nid]);
        edgeEls.forEach(({ e, g, lab }) => {
          const rel = e.from === nid || e.to === nid;
          if (rel) { adj.add(e.from); adj.add(e.to); }
          for (const x of lab ? [g, lab] : [g]) { x.classList.toggle('u-hover-rel', rel); x.classList.toggle('u-hover-dim', !rel); }
        });
        for (const id in els) {
          els[id].classList.toggle('u-hover-rel', adj.has(id));
          els[id].classList.toggle('u-hover-dim', !adj.has(id));
        }
      });
      el.addEventListener('mouseleave', () => {
        edgeEls.forEach(({ g, lab }) => { g.classList.remove('u-hover-rel', 'u-hover-dim'); if (lab) lab.classList.remove('u-hover-rel', 'u-hover-dim'); });
        for (const id in els) els[id].classList.remove('u-hover-rel', 'u-hover-dim');
      });
    }
  }
  /** Draws the visible edges again, for replay. */
  function redraw(edgeEls) {
    document.documentElement.classList.remove('u-instant');
    edgeEls.forEach(({ g }) => {
      if (!g.classList.contains('u-hid') && g.dataset.drawLen && g.shaft && !g.shaft.classList.contains('u-dash')) {
        const len = g.dataset.drawLen;
        g.shaft.style.transition = 'none';
        g.shaft.style.strokeDasharray = len;
        g.shaft.style.strokeDashoffset = len;
        g.shaft.getBoundingClientRect();
        g.shaft.style.transition = '';
        g.shaft.style.strokeDashoffset = '0';
      }
    });
  }

  // ---------- diagram ----------
  function diagram(root, spec, steps) {
    const nodes = spec.nodes || [], edges = (spec.edges || []).map((e) => ({ ...e, id: e.id || `${e.from}>${e.to}` }));
    const layout = spec.layout || 'flow';
    if (spec.title) root.appendChild(h('div', 'u-title', md(spec.title)));
    const box = h('div', 'u-dg');
    root.appendChild(box);
    const byId = {};
    nodes.forEach((n) => (byId[n.id] = n));
    edges.forEach((e) => { if (!byId[e.from] || !byId[e.to]) report(`edge ${e.id} joins a node that does not exist`); });
    const shapes = {};
    nodes.forEach((n) => (shapes[n.id] = n.shape));
    const eff = inherit(steps, edges.map((e) => [e.id, [e.from, e.to]]));
    let apply = () => {};
    let edgeEls = [];
    sized(box, (W, H) => {
      box.innerHTML = '';
      const reg = {};
      const svg = U.svg(W, H, box);
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      const { pos, maxW } = place(nodes, edges, layout, W, H);
      const els = {};
      nodes.forEach((n) => {
        const p = pos[n.id];
        const vertical = !!n.icon && n.shape !== 'decision' && (layout === 'down' || layout === 'tree' || layout === 'hub' || layout === 'cycle' || maxW < 150);
        const d = nodeEl(n, vertical);
        d.style.left = `${p.x}px`;
        d.style.top = `${p.y}px`;
        d.style.maxWidth = `${n.shape === 'decision' ? maxW * 1.25 : maxW}px`;
        box.appendChild(d);
        els[n.id] = d;
        put(reg, n.id, d);
      });
      clampNodes(box, els, W, H);
      // an edge whose straight line would run through another node (a flowchart's "no" branch that
      // skips a step) curves around it instead of hiding behind it
      const b0 = box.getBoundingClientRect();
      const rects = {};
      for (const id in els) { const r = els[id].getBoundingClientRect(); rects[id] = { l: r.left - b0.left - 4, r: r.right - b0.left + 4, t: r.top - b0.top - 4, b: r.bottom - b0.top + 4 }; }
      /** how far sideways the edge's middle must move to clear the nodes on its line (0: none there) */
      const clearance = (e, a, b) => {
        let need = 0;
        for (const id in rects) {
          if (id === e.from || id === e.to) continue;
          const q = rects[id];
          for (let k = 1; k < 24; k++) {
            const x = a.x + ((b.x - a.x) * k) / 24, y = a.y + ((b.y - a.y) * k) / 24;
            if (x > q.l && x < q.r && y > q.t && y < q.b) { need = Math.max(need, Math.max(q.r - q.l, q.b - q.t) / 2 + 18); break; }
          }
        }
        return need;
      };
      edgeEls = drawEdges(svg, box, edges, els, shapes, reg, (e, a, b, len) => {
        if (e.bend != null) return e.bend;
        if (layout === 'cycle') return 0.18;
        const need = clearance(e, a, b);
        // a quadratic curve's middle travels half as far as its control point
        return need ? Math.min(2, (2 * need) / (len || 1)) : null;
      });
      hoverLinks(els, edgeEls);
      missing(reg, steps);
      apply = stepper(reg, eff, (_, focus) => focusBetween(edgeEls, focus));
      apply(Math.max(0, U.step));
    });
    replayHandlers.push((idx) => { redraw(edgeEls); apply(idx); });
    return (i) => apply(i);
  }

  // ---------- architecture ----------
  /** The icon (and shape) a component kind gets unless it names its own. */
  const ARCH_ICON = {
    user: 'user', client: 'monitor', mobile: 'smartphone', service: 'server', api: 'workflow', function: 'code',
    module: 'package', file: 'file-code', doc: 'file-text', db: 'database', cache: 'zap', queue: 'inbox',
    storage: 'hard-drive', external: 'cloud', process: 'cpu', tool: 'terminal',
  };
  /**
   * A system drawn as groups (layers, tiers, packages, processes) holding components, joined by
   * labelled connections. Groups stack top to bottom, or sit side by side with direction "right".
   */
  function architecture(root, spec, steps) {
    const groups = spec.groups || [];
    const nodes = (spec.nodes || []).map((n) => ({ ...n, icon: n.icon || ARCH_ICON[n.kind], shape: n.shape || (n.kind === 'db' ? 'store' : undefined) }));
    const edges = (spec.edges || []).map((e) => ({ ...e, id: e.id || `${e.from}>${e.to}` }));
    const across = spec.direction === 'right';
    if (spec.title) root.appendChild(h('div', 'u-title', md(spec.title)));
    const box = h('div', 'u-dg u-arch');
    root.appendChild(box);
    const byId = {};
    nodes.forEach((n) => (byId[n.id] = n));
    const gids = new Set(groups.map((g) => g.id));
    nodes.forEach((n) => { if (n.group && !gids.has(n.group)) report(`node ${n.id} names group "${n.group}", which does not exist`); });
    edges.forEach((e) => { if (!byId[e.from] || !byId[e.to]) report(`edge ${e.id} joins a node that does not exist`); });
    const groupOf = (id) => (byId[id] && gids.has(byId[id].group) ? byId[id].group : null);
    // components outside every group (a user, an outside service) get a band of their own, first
    const loose = nodes.filter((n) => !groupOf(n.id));
    const bands = [...(loose.length ? [{ g: null, nodes: loose }] : []), ...groups.map((g) => ({ g, nodes: nodes.filter((n) => n.group === g.id) }))];
    // order each band toward the components it connects to in earlier bands, keeping some of the written order
    const slot = {};
    bands.forEach((b) => {
      const at = (k) => (b.nodes.length === 1 ? 0.5 : k / (b.nodes.length - 1));
      const keyed = b.nodes.map((n, k) => {
        const nb = edges.filter((e) => e.from === n.id || e.to === n.id).map((e) => (e.from === n.id ? e.to : e.from)).filter((o) => o in slot);
        return { n, k: nb.length ? (nb.reduce((s, o) => s + slot[o], 0) / nb.length) * 0.6 + at(k) * 0.4 : at(k) };
      });
      keyed.sort((p, q) => p.k - q.k);
      b.nodes = keyed.map((x) => x.n);
      b.nodes.forEach((n, k) => (slot[n.id] = at(k)));
    });
    const band = {};
    bands.forEach((b, i) => b.nodes.forEach((n, k) => (band[n.id] = { i, k })));
    const shapes = {};
    nodes.forEach((n) => (shapes[n.id] = n.shape));
    const eff = inherit(steps, [
      ...nodes.filter((n) => groupOf(n.id)).map((n) => [n.id, [n.group]]),
      ...edges.map((e) => [e.id, [e.from, e.to]]),
    ]);
    let apply = () => {};
    let edgeEls = [];
    sized(box, (W, H) => {
      box.innerHTML = '';
      const reg = {};
      const B = Math.max(1, bands.length), head = 28, pad = 2;
      // the gap after band i holds one lane per connection that crosses it
      const crossing = bands.map(() => 0);
      edges.forEach((e) => {
        const p = band[e.from], q = band[e.to];
        if (!p || !q || p.i === q.i) return;
        const lo = Math.min(p.i, q.i), hi = Math.max(p.i, q.i);
        crossing[lo]++;
        if (hi - lo > 1) crossing[hi - 1]++;
      });
      const gaps = bands.slice(0, -1).map((_, i) => Math.max(across ? 18 : 16, Math.min(44, 10 + crossing[i] * 7)));
      const span = (across ? W : H) - 2 * pad - gaps.reduce((a, b) => a + b, 0);
      let at = pad;
      const rects = bands.map((_, i) => {
        const size = span / B, r = across ? { x: at, y: pad, w: size, h: H - 2 * pad } : { x: pad, y: at, w: W - 2 * pad, h: size };
        at += size + (gaps[i] || 0);
        return r;
      });
      const grpEls = {};
      bands.forEach((b, i) => {
        if (!b.g) return;
        const r = rects[i];
        const d = h('div', 'u-grp');
        Object.assign(d.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
        box.appendChild(d);
        grpEls[b.g.id] = d;
        put(reg, b.g.id, d);
      });
      const svg = U.svg(W, H, box);
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      // headings sit above the lines, so a line passes behind a heading, never through it
      const heads = [];
      bands.forEach((b, i) => {
        if (!b.g) return;
        const r = rects[i];
        const d = h('span', 'u-grp-h', `${b.g.icon ? U.iconHTML(b.g.icon, 14) : ''}<b>${md(b.g.label)}</b>${b.g.text ? `<small>${md(b.g.text)}</small>` : ''}`);
        Object.assign(d.style, { left: `${r.x + 8}px`, top: `${r.y + 5}px`, maxWidth: `${r.w - 16}px` });
        box.appendChild(d);
        heads.push(d);
        put(reg, b.g.id, d);
      });
      const els = {};
      bands.forEach((b, i) => {
        const r = rects[i], n = b.nodes.length, top = b.g ? head : 0;
        b.nodes.forEach((nd, k) => {
          let x, y, maxW;
          if (across) { const ch = (r.h - top) / n; x = r.x + r.w / 2; y = r.y + top + ch * (k + 0.5); maxW = Math.min(220, r.w - 24); }
          else { const cw = r.w / n; x = r.x + cw * (k + 0.5); y = r.y + top + (r.h - top - 6) / 2; maxW = Math.min(220, cw - 20); }
          const d = nodeEl(nd, !!nd.icon && !across && maxW < 150, nd.kind === 'external' ? ' ext' : '');
          d.style.left = `${x}px`;
          d.style.top = `${y}px`;
          d.style.maxWidth = `${Math.max(84, maxW)}px`;
          box.appendChild(d);
          els[nd.id] = d;
          put(reg, nd.id, d);
        });
      });
      clampNodes(box, els, W, H);
      // node boxes from layout, not from the screen, so a scaled (hidden) node measures true
      const rect = {};
      for (const id in els) {
        const d = els[id], w = d.offsetWidth, hh = d.offsetHeight;
        rect[id] = { x: parseFloat(d.style.left) - w / 2, y: parseFloat(d.style.top) - hh / 2, w, h: hh };
      }
      const routes = routeArch(edges, rect, band, bands, rects, across);
      edgeEls = [];
      edges.forEach((e) => {
        const pts = routes[e.id];
        if (!pts || pts.length < 2) return;
        const g = polyArrow(svg, pts, { dashed: e.dashed, both: e.both, class: 'u-edge' });
        const len = g.shaft.getTotalLength ? Math.ceil(g.shaft.getTotalLength()) : 0;
        if (len > 0) g.dataset.drawLen = String(len);
        const dot = U.el(g, 'circle', { r: 3.6, class: 'u-pulse' });
        U.el(dot, 'animateMotion', { dur: `${Math.max(0.9, Math.min(2.4, len / 160)).toFixed(2)}s`, repeatCount: 'indefinite', path: g.shaft.getAttribute('d') });
        put(reg, e.id, g);
        edgeEls.push({ e, g });
      });
      const lsvg = U.svg(W, H, box);
      lsvg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      lsvg.classList.add('u-labels');
      const blocks = [
        ...Object.values(rect).map((r) => ({ x: r.x - 3, y: r.y - 3, w: r.w + 6, h: r.h + 6 })),
        ...heads.map((d) => ({ x: d.offsetLeft - 2, y: d.offsetTop - 2, w: d.offsetWidth + 4, h: d.offsetHeight + 4 })),
      ];
      placeLabels(lsvg, edgeEls, blocks, W, H);
      edgeEls.forEach((it) => { if (it.lab) put(reg, it.e.id, it.lab); });
      hoverLinks(els, edgeEls);
      missing(reg, steps);
      apply = stepper(reg, eff, (_, focus) => {
        focusBetween(edgeEls, focus);
        // a focused group keeps its own components and connections lit; a focused component keeps its group's frame
        focus.forEach((id) => {
          if (grpEls[id]) {
            nodes.forEach((n) => { if (groupOf(n.id) === id && els[n.id]) els[n.id].classList.remove('u-dim'); });
            edgeEls.forEach(({ e, g }) => { if (groupOf(e.from) === id && groupOf(e.to) === id) g.classList.remove('u-dim'); });
          }
          const g = groupOf(id);
          if (g && grpEls[g]) grpEls[g].classList.remove('u-dim');
        });
      });
      apply(Math.max(0, U.step));
    });
    replayHandlers.push((idx) => { redraw(edgeEls); apply(idx); });
    return (i) => apply(i);
  }
  /**
   * Routes architecture connections as right-angled lines between ports on the node sides, in
   * flow space (bands stack along y; "right" layouts are drawn transposed). Connections between
   * bands run their crossing leg in the gap between the bands, each in a lane of its own; ones
   * inside a band either join neighbours side to side or pass underneath the band's components.
   * Returns { id: [[x, y], ...] } in box coordinates.
   */
  function routeArch(edges, rect, bandOf, bands, rects, across) {
    const F = across ? (r) => ({ x: r.y, y: r.x, w: r.h, h: r.w }) : (r) => r;
    const P = across ? (p) => [p[1], p[0]] : (p) => p;
    const nr = {};
    for (const id in rect) nr[id] = F(rect[id]);
    const br = rects.map(F);
    const M = 5; // ports sit this far off the node
    const plan = edges.filter((e) => nr[e.from] && nr[e.to] && e.from !== e.to).map((e) => {
      const p = bandOf[e.from], q = bandOf[e.to];
      if (p.i === q.i) {
        if (Math.abs(p.k - q.k) === 1) { const right = q.k > p.k; return { e, kind: 'side', s: right ? 'r' : 'l', t: right ? 'l' : 'r' }; }
        return { e, kind: 'under', s: 'b', t: 'b' };
      }
      const down = q.i > p.i;
      return { e, kind: 'cross', s: down ? 'b' : 't', t: down ? 't' : 'b', down };
    });
    // spread several ports on one side, ordered by where the other end lies
    const cx = (id) => nr[id].x + nr[id].w / 2, cy = (id) => nr[id].y + nr[id].h / 2;
    const req = {};
    plan.forEach((pl) => {
      [['s', pl.e.from, pl.e.to], ['t', pl.e.to, pl.e.from]].forEach(([end, id, other]) => {
        const side = pl[end];
        (req[`${id}|${side}`] = req[`${id}|${side}`] || []).push({ pl, end, key: side === 'l' || side === 'r' ? cy(other) : cx(other) });
      });
    });
    for (const k in req) {
      const [id, side] = k.split('|'), r = nr[id], list = req[k].sort((a, b) => a.key - b.key), n = list.length;
      const vert = side === 'l' || side === 'r', len = vert ? r.h : r.w;
      const step = n > 1 ? Math.min(vert ? 12 : 22, (len - 18) / (n - 1)) : 0;
      list.forEach((o, j) => {
        const off = (j - (n - 1) / 2) * step;
        o.pl[`${o.end}p`] = side === 't' ? [r.x + r.w / 2 + off, r.y - M] : side === 'b' ? [r.x + r.w / 2 + off, r.y + r.h + M]
          : side === 'l' ? [r.x - M, r.y + r.h / 2 + off] : [r.x + r.w + M, r.y + r.h / 2 + off];
      });
    }
    // a crossing whose ends nearly line up runs straight
    plan.forEach((pl) => {
      if (pl.kind !== 'cross') return;
      const t = nr[pl.e.to];
      const near = (req[`${pl.e.to}|${pl.t}`] || []).some((o) => o.pl !== pl && Math.abs(o.pl[`${o.end}p`][0] - pl.sp[0]) < 12);
      if (!near && Math.abs(pl.sp[0] - pl.tp[0]) < 14 && pl.sp[0] > t.x + 8 && pl.sp[0] < t.x + t.w - 8) pl.tp[0] = pl.sp[0];
    });
    // a crossing over a band: find a column clear of that band's components
    const clear = (x, from, to) => { for (let b = from; b <= to; b++) for (const id in nr) if (bandOf[id].i === b && x > nr[id].x - 10 && x < nr[id].x + nr[id].w + 10) return false; return true; };
    plan.forEach((pl) => {
      if (pl.kind !== 'cross') return;
      const i = bandOf[pl.e.from].i, j = bandOf[pl.e.to].i;
      if (Math.abs(i - j) < 2) return;
      const lo = Math.min(i, j) + 1, hi = Math.max(i, j) - 1;
      const cand = [pl.tp[0], pl.sp[0]];
      for (let b = lo; b <= hi; b++) {
        const xs = Object.keys(nr).filter((id) => bandOf[id].i === b).map((id) => nr[id]).sort((a, c) => a.x - c.x);
        cand.push(br[b].x + 10, br[b].x + br[b].w - 10);
        for (let k = 1; k < xs.length; k++) cand.push((xs[k - 1].x + xs[k - 1].w + xs[k].x) / 2);
      }
      const ok = cand.filter((x) => clear(x, lo, hi));
      pl.dx = (ok.length ? ok : cand).sort((a, c) => Math.abs(a - pl.sp[0]) + Math.abs(a - pl.tp[0]) - Math.abs(c - pl.sp[0]) - Math.abs(c - pl.tp[0]))[0];
    });
    // lanes: every horizontal run gets its own track in the gap it uses
    const runs = {};
    const addRun = (key, pl, slot, a, b) => (runs[key] = runs[key] || []).push({ pl, slot, lo: Math.min(a, b), hi: Math.max(a, b) });
    plan.forEach((pl) => {
      const i = bandOf[pl.e.from].i, j = bandOf[pl.e.to].i;
      if (pl.kind === 'under') addRun(`u${i}`, pl, 'y1', pl.sp[0], pl.tp[0]);
      if (pl.kind !== 'cross') return;
      const c1 = pl.down ? i : i - 1, c2 = pl.down ? j - 1 : j;
      if (pl.dx == null) { if (pl.sp[0] !== pl.tp[0]) addRun(`c${c1}`, pl, 'y1', pl.sp[0], pl.tp[0]); }
      else { addRun(`c${c1}`, pl, 'y1', pl.sp[0], pl.dx); addRun(`c${c2}`, pl, 'y2', pl.dx, pl.tp[0]); }
      pl.c1 = c1; pl.c2 = c2;
    });
    for (const key in runs) {
      const list = runs[key].sort((a, b) => a.lo - b.lo), lanes = [];
      list.forEach((r) => { let L = lanes.findIndex((end) => end < r.lo - 10); if (L < 0) { L = lanes.length; lanes.push(0); } lanes[L] = r.hi; r.lane = L; });
      const n = lanes.length;
      let at;
      if (key[0] === 'c') {
        const c = +key.slice(1), top = br[c].y + br[c].h, bot = br[c + 1].y, mid = (top + bot) / 2, st = Math.min(7, (bot - top - 6) / Math.max(1, n));
        at = (L) => mid + (L - (n - 1) / 2) * st;
      } else {
        const b = +key.slice(1), ids = Object.keys(nr).filter((id) => bandOf[id].i === b);
        const base = Math.max(...ids.map((id) => nr[id].y + nr[id].h)) + 12, lim = br[b].y + br[b].h - 5;
        at = (L) => Math.min(lim, base + L * 7);
      }
      list.forEach((r) => (r.pl[r.slot] = at(r.lane)));
    }
    const out = {};
    plan.forEach((pl) => {
      const s = pl.sp, t = pl.tp;
      let pts;
      if (pl.kind === 'side') pts = Math.abs(s[1] - t[1]) < 1 ? [s, t] : [s, [(s[0] + t[0]) / 2, s[1]], [(s[0] + t[0]) / 2, t[1]], t];
      else if (pl.kind === 'under') pts = [s, [s[0], pl.y1], [t[0], pl.y1], t];
      else if (pl.dx == null) pts = s[0] === t[0] ? [s, t] : [s, [s[0], pl.y1], [t[0], pl.y1], t];
      else pts = [s, [s[0], pl.y1], [pl.dx, pl.y1], [pl.dx, pl.y2], [t[0], pl.y2], t];
      out[pl.e.id] = pts.filter((p, k) => k === 0 || Math.hypot(p[0] - pts[k - 1][0], p[1] - pts[k - 1][1]) > 0.5).map(P);
    });
    return out;
  }
  /** A right-angled arrow through `pts`, corners rounded. */
  function polyArrow(parent, pts, o = {}) {
    const g = U.el(parent, 'g', { class: o.class || null });
    const color = 'var(--fg-3)', head = 7;
    const last = pts[pts.length - 1], prev = pts[pts.length - 2];
    const seg = (a, b) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l, l]; };
    const [ux, uy] = seg(prev, last);
    const p = pts.map((q) => [...q]);
    p[p.length - 1] = [last[0] - ux * head * 0.9, last[1] - uy * head * 0.9];
    let first = pts[0];
    const [vx, vy] = seg(pts[1], pts[0]);
    if (o.both) p[0] = [first[0] - vx * head * 0.9, first[1] - vy * head * 0.9];
    let d = `M${p[0][0]} ${p[0][1]}`;
    for (let k = 1; k < p.length - 1; k++) {
      const [ax, ay, la] = seg(p[k], p[k - 1]), [bx, by, lb] = seg(p[k], p[k + 1]);
      const r = Math.min(9, la / 2, lb / 2);
      d += `L${p[k][0] + ax * r} ${p[k][1] + ay * r}Q${p[k][0]} ${p[k][1]} ${p[k][0] + bx * r} ${p[k][1] + by * r}`;
    }
    d += `L${p[p.length - 1][0]} ${p[p.length - 1][1]}`;
    g.shaft = U.el(g, 'path', { d, fill: 'none', stroke: color, 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-dasharray': o.dashed ? '5 5' : null, class: o.dashed ? 'u-shaft u-dash' : 'u-shaft' });
    const tip = (x, y, dx, dy) => U.el(g, 'path', { d: `M${x} ${y}L${x - dx * head - dy * head * 0.55} ${y - dy * head + dx * head * 0.55}L${x - dx * head + dy * head * 0.55} ${y - dy * head - dx * head * 0.55}z`, fill: color, stroke: color, 'stroke-width': 1, 'stroke-linejoin': 'round', class: 'u-head' });
    tip(last[0], last[1], ux, uy);
    if (o.both) tip(first[0], first[1], vx, vy);
    g.pts = pts;
    return g;
  }
  /** A point at fraction f of a polyline's length. */
  function along(pts, f) {
    const ls = pts.slice(1).map((q, k) => Math.hypot(q[0] - pts[k][0], q[1] - pts[k][1]));
    let rest = ls.reduce((a, b) => a + b, 0) * f;
    for (let k = 0; k < ls.length; k++) {
      if (rest <= ls[k] || k === ls.length - 1) { const t = ls[k] ? Math.min(1, rest / ls[k]) : 0; return [pts[k][0] + (pts[k + 1][0] - pts[k][0]) * t, pts[k][1] + (pts[k + 1][1] - pts[k][1]) * t]; }
      rest -= ls[k];
    }
    return pts[0];
  }
  /** Puts each label on its line where it covers no component, group heading or other label. */
  function placeLabels(lsvg, list, blocks, W, H) {
    const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const taken = [];
    const fr = [0.5, 0.4, 0.6, 0.3, 0.7, 0.22, 0.78, 0.15, 0.85, 0.1, 0.9];
    const OFFS = [];
    for (const a of [0, 0.6, -0.6, 1.1, -1.1, 1.8, -1.8]) for (const b of [0, 0.7, -0.7, 1.4, -1.4, 2.2, -2.2, 3, -3]) OFFS.push([a, b]);
    list.forEach((it) => {
      if (!it.e.label) return;
      const lg = U.el(lsvg, 'g', { class: 'u-edge u-elab' });
      const bg = U.el(lg, 'rect', { rx: 6, class: 'u-elab-bg' });
      const t = U.text(lg, 0, 0, it.e.label, { anchor: 'middle', class: 'u-elabel' });
      const bb = t.getBBox(), w = bb.width + 12, hh = bb.height + 5;
      let best = null, bestCost = Infinity;
      for (const f of fr) {
        const [x, y] = along(it.g.pts, f);
        for (const [ox, oy] of OFFS.map(([a, b]) => [a * w, b * hh])) {
          const r = { x: x + ox - w / 2, y: y + oy - hh / 2, w, h: hh };
          if (r.x < 0 || r.y < 0 || r.x + r.w > W || r.y + r.h > H) continue;
          const bad = blocks.filter((b) => hit(r, b)).length * 10 + taken.filter((b) => hit(r, b)).length * 10;
          const cost = bad + Math.abs(f - 0.5) + Math.hypot(ox / w, oy / hh) * 0.9;
          if (cost < bestCost) { bestCost = cost; best = r; }
        }
        if (bestCost < 1) break;
      }
      if (!best) { const [x, y] = along(it.g.pts, 0.5); best = { x: x - w / 2, y: y - hh / 2, w, h: hh }; }
      taken.push(best);
      t.setAttribute('x', best.x + w / 2);
      t.setAttribute('y', best.y + hh / 2);
      Object.entries({ x: best.x, y: best.y, width: w, height: hh }).forEach(([k, v]) => bg.setAttribute(k, v));
      it.lab = lg;
    });
  }
  function place(nodes, edges, layout, W, H) {
    const pos = {};
    const px = Math.min(90, W * 0.12), py = Math.min(48, H * 0.1);
    const Wa = W - 2 * px, Ha = H - 2 * py;
    if (layout === 'free') {
      nodes.forEach((v) => (pos[v.id] = { x: px + ((v.x != null ? v.x : 50) / 100) * Wa, y: py + ((v.y != null ? v.y : 50) / 100) * Ha }));
      return { pos, maxW: Math.max(110, Math.min(190, Wa / 3.2)) };
    }
    if (layout === 'cycle' || layout === 'hub') {
      const ring = layout === 'hub' ? nodes.slice(1) : nodes;
      const ry = Ha / 2, rx = Math.min(Wa / 2, ry * 1.5);
      if (layout === 'hub' && nodes[0]) pos[nodes[0].id] = { x: W / 2, y: H / 2 };
      ring.forEach((v, k) => { const a = -Math.PI / 2 + (k / ring.length) * Math.PI * 2; pos[v.id] = { x: W / 2 + rx * Math.cos(a), y: H / 2 + ry * Math.sin(a) }; });
      const arc = (2 * Math.PI * Math.min(rx, ry)) / Math.max(3, ring.length);
      return { pos, maxW: Math.max(100, Math.min(180, arc * 0.8)) };
    }
    const out = {}, rank = {};
    nodes.forEach((v) => { out[v.id] = []; rank[v.id] = 0; });
    edges.forEach((e) => { if (out[e.from] && out[e.to] !== undefined) out[e.from].push(e.to); });
    const order = [], seen = {}, onStack = {}, back = new Set();
    const dfs = (u) => { seen[u] = 1; onStack[u] = 1; for (const w of out[u]) { if (onStack[w]) back.add(`${u}>${w}`); else if (!seen[w]) dfs(w); } onStack[u] = 0; order.push(u); };
    nodes.forEach((v) => { if (!seen[v.id]) dfs(v.id); });
    order.reverse().forEach((u) => out[u].forEach((w) => { if (!back.has(`${u}>${w}`)) rank[w] = Math.max(rank[w], rank[u] + 1); }));
    const layers = [];
    nodes.forEach((v) => (layers[rank[v.id]] = layers[rank[v.id]] || []).push(v.id));
    const L = layers.length, widest = Math.max(...layers.map((l) => l.length));
    if (layout === 'flow') {
      const per = widest > 1 ? L : Math.max(2, Math.min(L, Math.floor(Wa / 150) + 1));
      const rows = Math.ceil(L / per);
      const colW = per === 1 ? Wa : Wa / (per - 1), bandH = Ha / rows;
      layers.forEach((ids, r) => ids.forEach((id, k) => {
        const row = Math.floor(r / per), col = r % per;
        const inRow = Math.min(per, L - row * per);
        const x = inRow === 1 ? W / 2 : px + (col + (per - inRow) / 2) * colW;
        const y = py + bandH * (row + (ids.length === 1 ? 0.5 : (k + 0.5) / ids.length));
        pos[id] = { x, y };
      }));
      return { pos, maxW: Math.max(96, Math.min(190, colW * 0.86)) };
    }
    const rowH = L === 1 ? Ha : Ha / (L - 1);
    const gap = Math.min(220, Wa / Math.max(1, widest - 1));
    const maxW = Math.max(96, Math.min(190, gap * 0.86));
    const xs = {};
    const spread = (ids) => ids.forEach((id, k) => (xs[id] = (k - (ids.length - 1) / 2) * gap));
    spread(layers[L - 1]);
    for (let r = L - 2; r >= 0; r--) {
      const ids = layers[r];
      const kids = (id) => out[id].filter((w) => rank[w] === r + 1 && !back.has(`${id}>${w}`));
      const fixed = ids.filter((id) => kids(id).length);
      fixed.forEach((id) => { const k = kids(id); xs[id] = k.reduce((a, w) => a + xs[w], 0) / k.length; });
      if (!fixed.length) { spread(ids); continue; }
      let edge = Math.max(...fixed.map((id) => xs[id]));
      ids.filter((id) => !kids(id).length).forEach((id) => (xs[id] = edge += gap));
      const sorted = [...ids].sort((a, b) => xs[a] - xs[b]);
      for (let k = 1; k < sorted.length; k++) xs[sorted[k]] = Math.max(xs[sorted[k]], xs[sorted[k - 1]] + gap);
    }
    const all = Object.values(xs), lo = Math.min(...all), hi = Math.max(...all);
    const k = hi - lo > Wa ? Wa / (hi - lo) : 1;
    layers.forEach((ids, r) => ids.forEach((id) => {
      pos[id] = { x: W / 2 + (xs[id] - (lo + hi) / 2) * k, y: L === 1 ? H / 2 : py + r * rowH };
    }));
    return { pos, maxW: Math.max(96, Math.min(maxW, gap * k * 0.86)) };
  }

  // ---------- timeline ----------
  function timeline(root, spec, steps) {
    const evs = spec.events || [];
    if (spec.title) root.appendChild(h('div', 'u-title', md(spec.title)));
    const box = h('div', 'u-tl');
    root.appendChild(box);
    let apply = () => {};
    sized(box, (W, H) => {
      box.innerHTML = '<div class="axis"></div><div class="u-axis-fill"></div>';
      const fill = box.querySelector('.u-axis-fill');
      const reg = {};
      const n = evs.length;
      // the widest cards that leave a gap between neighbours on the same side, with the end cards inside the frame
      const cardW = Math.min(176, Math.max(96, (2 * W - 12 * (n - 1)) / (n + 1))), pad = cardW / 2;
      const nums = evs.map((e) => (typeof e.at === 'number' ? e.at : null));
      const even = (k) => (n === 1 ? 0.5 : k / (n - 1));
      let scaled = nums.every((v) => v != null) && n > 1 && nums[n - 1] > nums[0];
      if (scaled) for (let k = 2; k < n; k++) if (((nums[k] - nums[k - 2]) / (nums[n - 1] - nums[0])) * (W - 2 * pad) < cardW + 8) scaled = false;
      const xOf = (k) => pad + (scaled ? (nums[k] - nums[0]) / (nums[n - 1] - nums[0]) : even(k)) * (W - 2 * pad);
      const idx = {};
      evs.forEach((e, k) => (idx[e.id] = k));
      (spec.spans || []).forEach((sp) => {
        if (!(sp.from in idx) || !(sp.to in idx)) { report(`span ${sp.id} names an event that does not exist`); return; }
        const a = xOf(idx[sp.from]), b = xOf(idx[sp.to]);
        const d = h('div', 'u-span', sp.label ? `<em>${md(sp.label)}</em>` : '');
        d.style.left = `${Math.min(a, b)}px`; d.style.width = `${Math.abs(b - a)}px`;
        box.appendChild(d);
        put(reg, sp.id, d);
      });
      evs.forEach((e, k) => {
        const up = k % 2 === 0, gap = Math.min(46, H * 0.12);
        const d = h('div', `u-ev ${up ? 'up' : 'dn'}`);
        d.style.left = `${xOf(k)}px`;
        d.innerHTML = `<div class="stem" style="${up ? `bottom:0;height:${gap}px` : `top:0;height:${gap}px`}"></div><div class="dot"></div>`;
        const c = h('div', 'u-card', `<div class="when">${e.icon ? U.iconHTML(e.icon, 15) : ''}${esc(e.when)}</div><b>${md(e.title)}</b>${e.text ? `<small>${md(e.text)}</small>` : ''}`);
        c.style.width = `${cardW}px`;
        c.style[up ? 'bottom' : 'top'] = `${gap}px`;
        const left = xOf(k) - cardW / 2;
        if (left < 0) c.style.setProperty('--tx', `calc(-50% + ${-left}px)`);
        if (left + cardW > W) c.style.setProperty('--tx', `calc(-50% - ${left + cardW - W}px)`);
        d.appendChild(c);
        box.appendChild(d);
        put(reg, e.id, d);
      });
      missing(reg, steps);
      apply = stepper(reg, steps, (_, focus) => {
        const focusedXs = evs.filter((e) => focus.has(e.id)).map((e) => xOf(idx[e.id]));
        const shownXs = evs.filter((e) => reg[e.id] && !reg[e.id][0].classList.contains('u-hid')).map((e) => xOf(idx[e.id]));
        const xs = focusedXs.length ? [Math.min(...shownXs, ...focusedXs), Math.max(...focusedXs)] : shownXs.length > 1 ? [Math.min(...shownXs), Math.max(...shownXs)] : null;
        if (xs && xs[1] > xs[0]) { fill.style.left = `${xs[0]}px`; fill.style.width = `${xs[1] - xs[0]}px`; fill.style.opacity = '1'; }
        else { fill.style.opacity = '0'; }
      });
      apply(Math.max(0, U.step));
    });
    return (i) => apply(i);
  }

  // ---------- compare ----------
  function compare(root, spec, steps) {
    const cols = spec.columns || [], rows = spec.rows || [];
    if (spec.title) root.appendChild(h('div', 'u-title', md(spec.title)));
    const reg = {};
    const g = h('div', 'u-cmp');
    g.style.gridTemplateColumns = `minmax(64px,auto) repeat(${cols.length}, minmax(0,1fr))`;
    g.style.columnGap = '12px';
    root.appendChild(g);
    cols.forEach((c, k) => {
      const bg = h('div', 'col');
      bg.style.gridColumn = `${k + 2}`; bg.style.gridRow = `1 / span ${rows.length + 1}`;
      g.appendChild(bg);
      put(reg, c.id, bg); bg.dataset.dim = 'no';
    });
    cols.forEach((c, k) => {
      const hd = h('div', 'h', `${c.icon ? U.iconHTML(c.icon, 20) : ''}${md(c.title)}`);
      hd.style.gridColumn = `${k + 2}`; hd.style.gridRow = '1';
      g.appendChild(hd);
      put(reg, c.id, hd);
    });
    const rowEls = [];
    rows.forEach((r, i) => {
      const group = [];
      const rl = h('div', 'rl', md(r.label));
      rl.style.gridRow = `${i + 2}`; rl.style.gridColumn = '1';
      g.appendChild(rl);
      put(reg, r.id, rl);
      group.push(rl);
      cols.forEach((c, k) => {
        const cell = h('div', 'c', md((r.cells || [])[k] || ''));
        cell.style.gridRow = `${i + 2}`; cell.style.gridColumn = `${k + 2}`;
        cell.style.transitionDelay = `${Math.min(i * 30 + k * 20, 180)}ms`;
        g.appendChild(cell);
        put(reg, r.id, cell); put(reg, c.id, cell);
        put(reg, `${r.id}.${c.id}`, cell);
        group.push(cell);
      });
      group.forEach((el) => {
        el.addEventListener('mouseenter', () => group.forEach((x) => x.classList.add('u-row-hover')));
        el.addEventListener('mouseleave', () => group.forEach((x) => x.classList.remove('u-row-hover')));
      });
      rowEls.push(group);
    });
    missing(reg, steps);
    return stepper(reg, steps);
  }

  // ---------- points ----------
  function points(root, spec, steps) {
    const items = spec.items || [];
    const reg = {};
    if (spec.title) root.appendChild(h('div', 'u-title', md(spec.title)));
    const g = h('div', 'u-pts');
    const cols = items.length <= 3 ? 1 : items.length === 4 ? 2 : items.length <= 6 ? 2 : 3;
    g.style.gridTemplateColumns = `repeat(${cols}, minmax(0,1fr))`;
    if (cols === 1) g.classList.add('one');
    if (spec.center) g.appendChild(Object.assign(h('div', 'u-center', md(spec.center)), { style: `grid-column:1/-1` }));
    items.forEach((it, idx) => {
      const c = h('div', 'u-pt u-card', `${it.icon ? `<span class="ib">${U.iconHTML(it.icon, 20)}</span>` : ''}<span><b>${md(it.title)}</b>${it.text ? `<small>${md(it.text)}</small>` : ''}</span>`);
      c.style.transitionDelay = `${Math.min(idx * 45, 220)}ms`;
      g.appendChild(c);
      put(reg, it.id, c);
    });
    root.appendChild(g);
    missing(reg, steps);
    return stepper(reg, steps);
  }

  // ---------- passage ----------
  function formatPassageHTML(raw, withSpans) {
    const clean = String(raw || '').replace(/\r\n/g, '\n').trim();
    if (!clean) return '';
    const paras = clean.split(/\n{2,}/);
    const strip = (s) => s.replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2');
    const firstPlain = strip(paras[0]).trim();
    const isHeadline = paras.length >= 2 && !firstPlain.includes('\n') && firstPlain.length <= 120 && !/[。！？.!?]$/.test(firstPlain);
    return paras.map((p, idx) => {
      const inner = (withSpans
        ? esc(p).replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, (_, id, t) => `<span class="u-hl" data-id="${id.trim()}">${t}</span>`)
        : esc(strip(p))
      ).replace(/\n/g, '<br>');
      return `<p${idx === 0 && isHeadline ? ' class="u-ps-hd"' : ''}>${inner}</p>`;
    }).join('');
  }
  function passage(root, spec, steps) {
    const reg = {};
    const notes = {};
    (spec.notes || []).forEach((n) => (notes[n.id] = n.text));
    const plain = String(spec.text || '').replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2');
    const hasActiveNotes = (steps || []).some((s) => [...((s && s.focus) || []), ...((s && s.reveal) || [])].some((id) => notes[id]));
    const side = plain.length > 120 && hasActiveNotes;
    const wrap = h('div', `u-ps${side ? ' side' : ''}`);
    const body = h('div', 'u-ps-body');
    const txt = h('div', `txt${plain.length > 90 ? ' long' : ''}`);
    const spans = {};
    txt.innerHTML = formatPassageHTML(spec.text || '', true);
    txt.querySelectorAll('.u-hl').forEach((s) => { const id = s.dataset.id; spans[id] = s; put(reg, id, s); s.dataset.dim = 'no'; });
    body.appendChild(txt);
    if (spec.source) body.appendChild(h('div', 'src', md(spec.source)));
    wrap.appendChild(body);
    const nb = hasActiveNotes ? h('div', 'u-notes') : null;
    if (nb) wrap.appendChild(nb);
    root.appendChild(wrap);
    for (const id in notes) if (!spans[id]) report(`note "${id}" has no [[${id}|...]] span in the text`);
    const firstAt = {};
    (steps || []).forEach((s, i) => [...(s.reveal || []), ...(s.focus || [])].forEach((id) => { if (!(id in firstAt)) firstAt[id] = i; }));
    let pinned = null;
    let curStep = 0;
    const renderNotes = (ids) => {
      if (!nb) return;
      nb.innerHTML = '';
      const active = ids.filter((id) => notes[id]);
      if (active.length) {
        active.forEach((id) => {
          nb.appendChild(h('div', 'u-note u-card', `<q>${spans[id] ? spans[id].textContent : ''}</q><span>${md(notes[id])}</span>`));
        });
      } else if (Object.keys(spans).some((id) => spans[id].classList.contains('on'))) {
        nb.appendChild(h('div', 'u-note-hint', '點擊文章裡畫線的詞句可重看註解'));
      }
    };
    const paras = [...txt.querySelectorAll('p')];
    const render = () => {
      const focus = (steps && steps[curStep] && steps[curStep].focus) || [];
      const activeIds = pinned ? [pinned] : focus;
      for (const id in spans) {
        const revealed = id in firstAt && curStep >= firstAt[id];
        spans[id].classList.toggle('on', revealed);
        spans[id].classList.toggle('u-focus', focus.includes(id));
        spans[id].classList.toggle('u-pin', pinned === id);
        if (revealed && notes[id]) spans[id].setAttribute('tabindex', '0'); else spans[id].removeAttribute('tabindex');
      }
      const activeParas = new Set();
      activeIds.forEach((id) => {
        const p = spans[id] && spans[id].closest('p');
        if (p) activeParas.add(p);
      });
      const dimOthers = paras.length > 1 && activeParas.size > 0;
      let firstActive = null;
      paras.forEach((p) => {
        const dim = dimOthers && !activeParas.has(p);
        p.classList.toggle('u-p-dim', dim);
        if (!dim && activeParas.has(p) && !firstActive) firstActive = p;
      });
      if (firstActive && firstActive.scrollIntoView) {
        firstActive.scrollIntoView({ block: 'nearest', behavior: document.documentElement.classList.contains('u-instant') ? 'auto' : 'smooth' });
      }
      renderNotes(activeIds);
    };
    for (const id in spans) {
      const toggle = () => {
        if (!spans[id].classList.contains('on') || !notes[id]) return;
        pinned = pinned === id ? null : id;
        render();
      };
      spans[id].addEventListener('click', toggle);
      spans[id].addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); } });
    }
    const apply = (i) => { curStep = i; pinned = null; render(); };
    const bad = new Set();
    (steps || []).forEach((s) => [...(s.reveal || []), ...(s.focus || [])].forEach((id) => { if (!spans[id]) bad.add(id); }));
    if (bad.size) report(`steps name spans that are not in the text: ${[...bad].join(', ')}`);
    return apply;
  }

  // ---------- code walkthrough ----------
  const CODE_KW = /^(def|return|if|elif|else|for|while|in|and|or|not|class|import|from|as|try|except|with|yield|lambda|pass|break|continue|True|False|None|function|const|let|var|new|switch|case|default|async|await|true|false|null|undefined|int|float|double|char|void|bool|struct|public|private|static|fn|mut|pub|match|loop|enum|impl|struct)$/;
  function highlightCode(line) {
    const out = [];
    const re = /(#.*$|\/\/.*$|"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*\b)/g;
    let last = 0, m;
    while ((m = re.exec(line))) {
      if (m.index > last) out.push(esc(line.slice(last, m.index)));
      const tok = m[0];
      if (tok.startsWith('#') || tok.startsWith('//')) out.push(`<span class="u-tok-cm">${esc(tok)}</span>`);
      else if (tok.startsWith('"') || tok.startsWith("'")) out.push(`<span class="u-tok-str">${esc(tok)}</span>`);
      else if (/^\d/.test(tok)) out.push(`<span class="u-tok-num">${esc(tok)}</span>`);
      else if (CODE_KW.test(tok)) out.push(`<span class="u-tok-kw">${esc(tok)}</span>`);
      else out.push(esc(tok));
      last = m.index + tok.length;
    }
    if (last < line.length) out.push(esc(line.slice(last)));
    return out.join('');
  }
  function code(root, spec, steps) {
    const lines = spec.lines || [];
    const states = spec.states || [];
    const byId = {};
    states.forEach((st, idx) => (byId[st.id] = idx));
    const bad = new Set();
    (steps || []).forEach((s) => [...(s.reveal || []), ...(s.focus || [])].forEach((id) => { if (!(id in byId)) bad.add(id); }));
    if (bad.size) report(`steps name code states that do not exist: ${[...bad].join(', ')}`);

    const wrap = h('div', 'u-code-wrap');
    const left = h('div', 'u-code-pane');
    const hd = h('div', 'u-pane-hd', `<b>${md(spec.title || '程式追蹤')}</b>${spec.language ? `<span class="u-lang">${esc(spec.language)}</span>` : ''}`);
    const src = h('div', 'u-code-src');
    const lineEls = lines.map((ln, idx) => {
      const row = h('div', 'u-cline', `<span class="no">${idx + 1}</span><span>${highlightCode(ln)}</span>`);
      src.appendChild(row);
      return row;
    });
    const noteBar = h('div', 'u-code-note');
    noteBar.style.display = 'none';
    left.appendChild(hd);
    left.appendChild(src);
    left.appendChild(noteBar);

    const right = h('div', 'u-vars-pane');
    const rhd = h('div', 'u-pane-hd', `<b>變數狀態</b><span class="u-stidx"></span>`);
    const stIdxLbl = rhd.querySelector('.u-stidx');
    const varsBody = h('div', 'u-vars-body');
    const outBox = h('div', 'u-out');
    outBox.style.display = 'none';
    const stateBar = h('div', 'u-state-bar');
    right.appendChild(rhd);
    right.appendChild(varsBody);
    right.appendChild(outBox);
    if (states.length > 1) right.appendChild(stateBar);

    wrap.appendChild(left);
    wrap.appendChild(right);
    root.appendChild(wrap);

    let activeIdx = 0;
    let prevVars = {};
    const stBtns = states.map((st, idx) => {
      const b = h('button', 'u-stbtn', `#${idx + 1}`);
      b.type = 'button';
      b.addEventListener('click', () => showState(idx, activeIdx));
      stateBar.appendChild(b);
      return b;
    });

    const showState = (idx, fromIdx) => {
      if (!states.length) return;
      const clamped = Math.max(0, Math.min(states.length - 1, idx));
      const st = states[clamped];
      const prev = fromIdx != null && fromIdx >= 0 && fromIdx < states.length && fromIdx !== clamped ? (states[fromIdx].vars || {}) : prevVars;
      activeIdx = clamped;
      const hlSet = new Set(st.lines || []);
      let firstHl = null;
      lineEls.forEach((el, k) => {
        const on = hlSet.has(k + 1);
        el.classList.toggle('hl', on);
        if (on && !firstHl) firstHl = el;
      });
      if (firstHl && firstHl.scrollIntoView) firstHl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      if (st.note) { noteBar.style.display = ''; noteBar.innerHTML = md(st.note); }
      else { noteBar.style.display = 'none'; }
      stIdxLbl.textContent = states.length > 1 ? `${clamped + 1} / ${states.length}` : '';
      stBtns.forEach((b, k) => b.classList.toggle('on', k === clamped));
      const vars = st.vars || {};
      const keys = Object.keys(vars);
      varsBody.innerHTML = '';
      if (!keys.length) {
        varsBody.appendChild(h('div', 'u-vempty', '這一步沒有變數更新'));
      } else {
        keys.forEach((k) => {
          const val = String(vars[k]);
          const old = prev[k] != null ? String(prev[k]) : null;
          const changed = old !== null && old !== val;
          const row = h('div', `u-vrow${changed ? ' changed' : ''}`, `<span class="vk">${esc(k)}</span><span class="vv">${changed ? `<span class="vprev">${esc(old)}</span>` : ''}${esc(val)}</span>`);
          varsBody.appendChild(row);
        });
      }
      prevVars = { ...vars };
      if (st.output) {
        outBox.style.display = '';
        outBox.innerHTML = `<div class="u-out-lbl">輸出</div><pre>${esc(st.output)}</pre>`;
      } else {
        outBox.style.display = 'none';
      }
    };

    const resolveStep = (i) => {
      const s = steps && steps[i];
      const focus = (s && s.focus) || [];
      for (let k = focus.length - 1; k >= 0; k--) if (focus[k] in byId) return byId[focus[k]];
      const rev = (s && s.reveal) || [];
      for (let k = rev.length - 1; k >= 0; k--) if (rev[k] in byId) return byId[rev[k]];
      return Math.min(i, Math.max(0, states.length - 1));
    };

    const apply = (i) => {
      const target = resolveStep(i);
      const prevIdx = i > 0 ? resolveStep(i - 1) : -1;
      showState(target, prevIdx);
    };
    replayHandlers.push((idx) => {
      const target = resolveStep(idx);
      const prevIdx = idx > 0 ? resolveStep(idx - 1) : -1;
      showState(target, prevIdx);
    });
    return apply;
  }

  // ---------- interactive quiz ----------
  function quiz(root, spec, steps) {
    const qs = spec.questions || [];
    const byId = {};
    qs.forEach((q, idx) => (byId[q.id] = idx));
    const bad = new Set();
    (steps || []).forEach((s) => [...(s.reveal || []), ...(s.focus || [])].forEach((id) => { if (!(id in byId)) bad.add(id); }));
    if (bad.size) report(`steps name quiz questions that do not exist: ${[...bad].join(', ')}`);

    if (spec.title) root.appendChild(h('div', 'u-title', md(spec.title)));
    const ref = spec.reference || window.__UNFOLD_QUIZ_REF;
    const hasRef = !!(ref && ref.text);
    let refOpen = hasRef;
    const wrap = h('div', `u-quiz${hasRef ? ' split' : ''}`);
    let refPane = null;
    let expandBtn = null;
    const syncRef = () => {
      if (!hasRef) return;
      wrap.classList.toggle('collapsed', !refOpen);
      if (refPane) refPane.style.display = refOpen ? '' : 'none';
      if (expandBtn) expandBtn.style.display = refOpen ? 'none' : '';
    };
    if (hasRef) {
      refPane = h('div', 'u-qref');
      const rhd = h('div', 'u-qref-hd', '<b>原文對照</b>');
      const hideBtn = h('button', 'u-qref-tog', '收合原文');
      hideBtn.type = 'button';
      hideBtn.addEventListener('click', () => { refOpen = false; syncRef(); });
      rhd.appendChild(hideBtn);
      refPane.appendChild(rhd);
      const rbody = h('div', 'u-qref-body');
      rbody.innerHTML = formatPassageHTML(ref.text, false);
      refPane.appendChild(rbody);
      if (ref.source) refPane.appendChild(h('div', 'u-qref-src', md(ref.source)));
      wrap.appendChild(refPane);
    }
    const col = hasRef ? h('div', 'u-quiz-col') : wrap;
    if (hasRef) {
      expandBtn = h('button', 'u-qref-tog u-qref-pill', '展開原文對照');
      expandBtn.type = 'button';
      expandBtn.style.display = 'none';
      expandBtn.addEventListener('click', () => { refOpen = true; syncRef(); });
      col.appendChild(expandBtn);
      wrap.appendChild(col);
    }
    const box = h('div', 'u-qbox');
    col.appendChild(box);
    root.appendChild(wrap);
    syncRef();

    const typeOf = (q) => (q.type === 'blank' || q.type === 'short' || q.type === 'match' ? q.type : 'choice');
    /** blank: the prompt around its ___ gaps */
    const partsOf = (q) => String(q.prompt || '').split(/_{3,}/);
    const accepts = (given, accepted, q) => {
      try { return typeof unfoldAnswerMatches === 'function' && unfoldAnswerMatches(given, accepted, q.tolerance); } catch (_) { return false; }
    };
    /** match: the right items in a shuffled order that stays the same for this question */
    const orderOf = (q) => {
      const n = (q.pairs || []).length;
      let seed = 7;
      for (const ch of String(q.id)) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
      const idx = [...Array(n).keys()];
      for (let i = n - 1; i > 0; i--) {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        const j = seed % (i + 1);
        [idx[i], idx[j]] = [idx[j], idx[i]];
      }
      if (n > 1 && idx.every((v, i) => v === i)) idx.push(idx.shift());
      return idx;
    };
    /** short without accepted answers: Claude grades it */
    // the web demo has no Claude behind it: an open answer is compared with the explanation instead
    const alone = !!window.__UNFOLD_ALONE;
    const byClaude = (q) => typeOf(q) === 'short' && !(q.accept || []).length;
    const fresh = (q) => ({ picked: new Set(), typed: [], matched: (q.pairs || []).map(() => -1), active: -1, checked: false, ok: false, graded: false, hint: false, at: 0, tries: 0 });
    const state = qs.map(fresh);
    let cur = 0;
    const LETTERS = 'ABCDEFGH';

    const answered = (q, st) => {
      const t = typeOf(q);
      if (t === 'choice') return st.picked.size > 0;
      if (t === 'blank') {
        const n = partsOf(q).length - 1;
        return n > 0 && [...Array(n).keys()].every((i) => String(st.typed[i] || '').trim());
      }
      if (t === 'short') return !!String(st.typed[0] || '').trim();
      return st.matched.length > 0 && st.matched.every((m) => m >= 0);
    };
    const pairRight = (q, st, i) => {
      const m = st.matched[i];
      return m >= 0 && q.pairs[m] && q.pairs[m].right === q.pairs[i].right;
    };
    const correct = (q, st) => {
      const t = typeOf(q);
      if (t === 'choice') {
        const ans = new Set(q.answer || []);
        return st.picked.size === ans.size && [...ans].every((x) => st.picked.has(x));
      }
      if (t === 'blank') return (q.blanks || []).every((acc, i) => accepts(st.typed[i], acc, q));
      if (t === 'short') return accepts(st.typed[0], q.accept, q);
      return st.matched.every((_, i) => pairRight(q, st, i));
    };

    const serialize = () => {
      const out = {};
      qs.forEach((q, k) => {
        const st = state[k];
        const t = typeOf(q);
        const touched = st.checked || st.graded || st.tries || st.picked.size || st.typed.some((x) => x) || st.matched.some((m) => m >= 0);
        if (!touched) return;
        const e = { checked: st.checked, ok: st.ok };
        if (t === 'choice') e.picked = [...st.picked].sort((a, b) => a - b);
        else if (t === 'match') e.matched = st.matched.slice();
        else e.typed = st.typed.map((x) => String(x || ''));
        if (st.graded) e.graded = true;
        if (st.at) e.at = st.at;
        if (st.tries) e.tries = st.tries;
        out[q.id] = e;
      });
      return out;
    };
    const emitUpdate = () => {
      try { parent.postMessage({ type: 'quiz-update', state: serialize() }, '*'); } catch (_) {}
    };
    const emitAsk = (questionIds) => {
      try { parent.postMessage({ type: 'quiz-ask', questionIds, state: serialize() }, '*'); } catch (_) {}
    };
    const hydrate = (saved) => {
      if (!saved || typeof saved !== 'object') return;
      let changed = false;
      qs.forEach((q, k) => {
        const entry = saved[q.id];
        if (!entry) return;
        const st = state[k];
        st.picked = new Set(Array.isArray(entry.picked) ? entry.picked : []);
        st.typed = Array.isArray(entry.typed) ? entry.typed.map((x) => String(x == null ? '' : x)) : [];
        st.matched = (q.pairs || []).map((_, i) => (Array.isArray(entry.matched) && Number.isInteger(entry.matched[i]) ? entry.matched[i] : -1));
        st.checked = !!entry.checked;
        st.ok = !!entry.ok;
        st.graded = !!entry.graded;
        st.at = Number(entry.at) || 0;
        st.tries = Number(entry.tries) || 0;
        changed = true;
      });
      if (changed) render();
    };
    quizHydrators.push(hydrate);

    /** choice: the option buttons */
    const choiceBody = (q, st) => {
      const multi = (q.answer || []).length > 1;
      const ansSet = new Set(q.answer || []);
      const list = h('div', 'u-qlist');
      (q.options || []).forEach((opt, oi) => {
        const picked = st.picked.has(oi);
        const right = ansSet.has(oi);
        let cls = 'u-qopt';
        let tag = '';
        if (st.checked) {
          if (picked && right) { cls += ' ok'; tag = '正確'; }
          else if (picked && !right) { cls += ' no'; tag = '不對'; }
          else if (!picked && right) { cls += ' missed'; tag = '正解'; }
        } else if (picked) {
          cls += ' sel';
        }
        const btn = h('button', cls, `<span class="key">${LETTERS[oi] || oi + 1}</span><span>${md(opt)}</span>${tag ? `<span class="tag">${tag}</span>` : ''}`);
        btn.type = 'button';
        btn.disabled = st.checked;
        btn.addEventListener('click', () => {
          if (multi) { if (st.picked.has(oi)) st.picked.delete(oi); else st.picked.add(oi); }
          else { st.picked.clear(); st.picked.add(oi); }
          emitUpdate();
          render();
        });
        list.appendChild(btn);
      });
      return list;
    };
    /** a text field that keeps the learner's typing without redrawing the card */
    const field = (tag, cls, value, st, i, onChange) => {
      const el = document.createElement(tag);
      el.className = cls;
      el.value = value || '';
      el.disabled = st.checked || st.graded;
      el.spellcheck = false;
      el.setAttribute('autocomplete', 'off');
      el.addEventListener('input', () => { st.typed[i] = el.value; onChange(); });
      el.addEventListener('change', emitUpdate);
      return el;
    };

    const render = () => {
      box.innerHTML = '';
      if (!qs.length) return;
      const q = qs[cur];
      const st = state[cur];
      const t = typeOf(q);
      const wrongIds = qs.filter((_, k) => state[k].checked && !state[k].ok).map((x) => x.id);

      if (qs.length > 1) {
        const nav = h('div', 'u-qnav');
        const tabs = h('div', 'u-qtabs');
        qs.forEach((_, k) => {
          const s = state[k];
          const cls = `u-qtab${k === cur ? ' on' : ''}${s.checked ? (s.ok ? ' ok' : ' no') : s.graded ? ' sent' : ''}`;
          const b = h('button', cls, `第 ${k + 1} 題`);
          b.type = 'button';
          b.addEventListener('click', () => { cur = k; render(); });
          tabs.appendChild(b);
        });
        const done = state.filter((s) => s.checked).length;
        const rightCount = state.filter((s) => s.checked && s.ok).length;
        const rightBox = h('div', 'u-qnav-r');
        rightBox.appendChild(h('span', 'u-qscore', done ? `已答對 ${rightCount} / ${qs.length}` : `共 ${qs.length} 題`));
        if (wrongIds.length > 0 && !alone) {
          const askWrong = h('button', 'u-qwrong', `針對答錯的 ${wrongIds.length} 題再講一次`);
          askWrong.type = 'button';
          askWrong.addEventListener('click', () => emitAsk(wrongIds));
          rightBox.appendChild(askWrong);
        }
        nav.appendChild(tabs);
        nav.appendChild(rightBox);
        box.appendChild(nav);
      }

      const card = h('div', 'u-card u-qcard');
      let checkBtn = null;
      const sync = () => { if (checkBtn) checkBtn.disabled = !answered(q, st); };

      if (t === 'blank') {
        const p = h('div', 'u-qprompt');
        const parts = partsOf(q);
        parts.forEach((part, i) => {
          if (part) p.appendChild(h('span', '', md(part)));
          if (i === parts.length - 1) return;
          const acc = (q.blanks || [])[i] || [];
          const ok = st.checked && accepts(st.typed[i], acc, q);
          const inp = field('input', `u-qin u-qblank${st.checked ? (ok ? ' ok' : ' no') : ''}`, st.typed[i], st, i, sync);
          inp.setAttribute('aria-label', `第 ${i + 1} 格`);
          inp.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' || e.isComposing) return;
            e.preventDefault();
            const empty = [...p.querySelectorAll('input')].find((x) => !x.value.trim());
            if (empty) empty.focus(); else checkBtn.click();
          });
          p.appendChild(inp);
          if (st.checked && !ok && acc.length) p.appendChild(h('span', 'u-qfix', esc(acc[0])));
        });
        card.appendChild(p);
      } else {
        const multi = t === 'choice' && (q.answer || []).length > 1;
        card.appendChild(h('div', 'u-qprompt', `${md(q.prompt)}${multi ? '<span class="u-qmulti">可複選</span>' : ''}`));
      }

      if (t === 'choice') card.appendChild(choiceBody(q, st));
      if (t === 'short') {
        const ok = st.checked && st.ok;
        const ta = field('textarea', `u-qin u-qshort${st.checked ? (ok ? ' ok' : ' no') : ''}`, st.typed[0], st, 0, sync);
        ta.placeholder = '寫下你的答案';
        card.appendChild(ta);
        if (st.checked && !ok && (q.accept || []).length) card.appendChild(h('div', 'u-qsent', `參考答案：${md(q.accept[0])}`));
        if (st.graded && !alone) card.appendChild(h('div', 'u-qsent', '已交給 Claude 批改，回覆會出現在左邊。'));
      }
      if (t === 'match') {
        // pick a slot (the first empty one is picked for you), then tap the answer that goes there
        const pairs = q.pairs || [];
        if (!(st.active >= 0 && st.matched[st.active] < 0)) st.active = st.matched.findIndex((m) => m < 0);
        const list = h('div', 'u-qmatch');
        pairs.forEach((pair, i) => {
          const ok = st.checked && pairRight(q, st, i);
          const row = h('div', `u-qpair${st.checked ? (ok ? ' ok' : ' no') : ''}`);
          row.appendChild(h('div', 'u-qleft', md(pair.left)));
          const m = st.matched[i];
          const slot = h('button', `u-qslot${m >= 0 ? ' full' : ''}${!st.checked && st.active === i ? ' on' : ''}`, m >= 0 ? md(pairs[m].right) : '選一個');
          slot.type = 'button';
          slot.disabled = st.checked;
          slot.addEventListener('click', () => {
            if (st.matched[i] >= 0) { st.matched[i] = -1; emitUpdate(); }
            st.active = i;
            render();
          });
          row.appendChild(slot);
          if (st.checked && !ok) row.appendChild(h('span', 'u-qfix', `正解：${md(pair.right)}`));
          list.appendChild(row);
        });
        card.appendChild(list);
        if (!st.checked) {
          const bank = h('div', 'u-qbank');
          orderOf(q).forEach((m) => {
            const chip = h('button', `u-qchip${st.matched.includes(m) ? ' used' : ''}`, md(pairs[m].right));
            chip.type = 'button';
            chip.addEventListener('click', () => {
              const at = st.active >= 0 ? st.active : st.matched.findIndex((x) => x < 0);
              if (at < 0) return;
              const was = st.matched.indexOf(m);
              if (was >= 0) st.matched[was] = -1;
              st.matched[at] = m;
              st.active = st.matched.findIndex((x) => x < 0);
              emitUpdate();
              render();
            });
            bank.appendChild(chip);
          });
          card.appendChild(bank);
        }
      }

      if (st.hint && q.hint && !st.checked) {
        card.appendChild(h('div', 'u-qhint', `提示：${md(q.hint)}`));
      }

      const act = h('div', 'u-qact');
      if (!st.checked && !st.graded) {
        checkBtn = h('button', 'u-qbtn pri', !byClaude(q) ? '檢查答案' : alone ? '對照參考說明' : '請 Claude 批改');
        checkBtn.type = 'button';
        checkBtn.addEventListener('click', () => {
          st.at = Date.now();
          st.tries += 1;
          if (byClaude(q)) {
            st.graded = true;
            emitUpdate();
            render();
            if (!alone) emitAsk([q.id]);
            return;
          }
          st.checked = true;
          st.ok = correct(q, st);
          emitUpdate();
          render();
        });
        act.appendChild(checkBtn);
        sync();
        if (q.hint && !st.hint) {
          const hintBtn = h('button', 'u-qbtn ghost', '看提示');
          hintBtn.type = 'button';
          hintBtn.addEventListener('click', () => { st.hint = true; render(); });
          act.appendChild(hintBtn);
        }
      } else {
        const retryBtn = h('button', 'u-qbtn ghost', '再試一次');
        retryBtn.type = 'button';
        retryBtn.addEventListener('click', () => {
          const keep = { at: st.at, tries: st.tries };
          state[cur] = Object.assign(fresh(q), keep);
          emitUpdate();
          render();
        });
        if (!spec.once) act.appendChild(retryBtn);
        if (st.checked && !st.ok && !spec.once && !alone) {
          const askBtn = h('button', 'u-qbtn ask', '請 Claude 解說這題');
          askBtn.type = 'button';
          askBtn.addEventListener('click', () => emitAsk([q.id]));
          act.appendChild(askBtn);
        }
        if (cur < qs.length - 1) {
          const nextBtn = h('button', 'u-qbtn pri', '下一題');
          nextBtn.type = 'button';
          nextBtn.addEventListener('click', () => { cur += 1; render(); });
          act.appendChild(nextBtn);
        }
      }
      if (act.childElementCount) card.appendChild(act);

      if (st.checked && q.explanation) {
        card.appendChild(h('div', `u-qexp${st.ok ? '' : ' bad'}`, `<b>${st.ok ? '答對了' : '再看一眼'}</b>${md(q.explanation)}`));
      }
      if (st.graded && alone && q.explanation) card.appendChild(h('div', 'u-qexp', `<b>參考說明</b>${md(q.explanation)}`));
      box.appendChild(card);
    };

    if (window.__UNFOLD_QUIZ_STATE) hydrate(window.__UNFOLD_QUIZ_STATE);

    const apply = (i) => {
      const s = steps && steps[i];
      const ids = [...((s && s.focus) || []), ...((s && s.reveal) || [])];
      for (let k = ids.length - 1; k >= 0; k--) {
        if (ids[k] in byId) { cur = byId[ids[k]]; break; }
      }
      if (!ids.length && qs.length) cur = Math.min(i, qs.length - 1);
      render();
    };
    return apply;
  }

  // ---------- sketch ----------
  /** The scene steps an element is on show for: "2" from 2 on, "2-3" from 2 to 3. */
  const span = (v) => {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(v || '');
    return m ? [Number(m[1]), m[2] == null ? Infinity : Number(m[2])] : [0, Infinity];
  };
  /** Arrowheads are drawn from the line's own end, so they take its colour in every browser. */
  function arrowhead(line, atStart) {
    const len = line.getTotalLength();
    if (!(len > 1)) return;
    const tip = line.getPointAtLength(atStart ? 0 : len), back = line.getPointAtLength(atStart ? Math.min(6, len) : Math.max(0, len - 6));
    const d = Math.hypot(tip.x - back.x, tip.y - back.y) || 1, ux = (tip.x - back.x) / d, uy = (tip.y - back.y) / d, s = 9;
    const p = (a, b) => `${tip.x + ux * a - uy * b} ${tip.y + uy * a + ux * b}`;
    const head = document.createElementNS(NS, 'path');
    head.setAttribute('d', `M${p(2, 0)}L${p(-s, s * 0.52)}L${p(-s, -s * 0.52)}z`);
    head.setAttribute('class', `solid${['hot', 'wrong', 'missing'].filter((c) => line.classList.contains(c)).map((c) => ` ${c}`).join('')}`);
    for (const k of ['data-step', 'transform']) if (line.hasAttribute(k)) head.setAttribute(k, line.getAttribute(k));
    line.after(head);
    return head;
  }
  /** Strips unsafe elements, normalizes sizing and unstyled shapes, and places kit icons in a sketch SVG. */
  function cleanSketch(host, svg, alt) {
    host.querySelectorAll('script,style,foreignObject,image,a').forEach((n) => n.remove());
    svg.removeAttribute('width'); svg.removeAttribute('height');
    svg.setAttribute('role', 'img');
    if (alt) svg.setAttribute('aria-label', alt);
    svg.querySelectorAll('rect,circle,ellipse,polygon,path,line,polyline').forEach((n) => {
      // a shape nothing styles would be invisible: it gets a plain outline
      const styled = n.closest('.card,.soft,.line,.solid,[fill]:not(svg),[stroke]:not(svg),[style]:not(svg)');
      if (!styled || !svg.contains(styled)) n.classList.add('bare');
    });
    svg.querySelectorAll('[data-icon]').forEach((g) => {
      const num = (k, d) => Number(g.getAttribute(k) || d);
      U.icon(g, g.getAttribute('data-icon'), num('data-x', 0), num('data-y', 0), num('data-size', 28), { color: g.classList.contains('hot') ? 'var(--acc)' : 'var(--fg-2)' });
    });
  }
  /** Adds arrowheads drawn from each `.arrow` / `.arrows` line's end so they share its colour. */
  function addArrowheads(svg, reg) {
    svg.querySelectorAll('.arrow,.arrows').forEach((n) => {
      if (!n.getTotalLength) return;
      // a head dims and lights up with its line
      for (const atStart of n.classList.contains('arrows') ? [false, true] : [false]) {
        const head = arrowhead(n, atStart);
        if (head && reg && n.id) put(reg, n.id, head);
      }
    });
  }
  const DRAFT_SEL = 'rect,circle,ellipse,polygon,path,line,polyline,text,use,[data-icon]';
  let draftHost = null, draftBox = '', draftSeen = 0;
  /** Redraws a streaming sketch preview in place using its own viewBox so the view never jumps. */
  function drawSketchDraft(markup) {
    if (!draftHost) {
      const root = h('div', 'u-root');
      draftHost = h('div', 'u-sk');
      root.appendChild(draftHost);
      document.body.innerHTML = '';
      document.body.appendChild(root);
    }
    const tmp = document.createElement('div');
    tmp.innerHTML = String(markup || '');
    const svg = tmp.querySelector('svg');
    if (!svg) return;
    cleanSketch(tmp, svg);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    const vb = (svg.getAttribute('viewBox') || '').trim();
    const parts = vb.split(/[\s,]+/).map(Number);
    if (parts[2] > 0) { svg.style.maxWidth = `${parts[2] * 1.5}px`; svg.style.margin = '0 auto'; }
    if (vb !== draftBox) { draftBox = vb; draftSeen = 0; }
    const els = [...svg.querySelectorAll(DRAFT_SEL)];
    const fresh = els.slice(draftSeen);
    draftSeen = els.length;
    draftHost.replaceChildren(svg);
    addArrowheads(svg);
    const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
    if (!calm && fresh.length) {
      fresh.forEach((n) => {
        if (n.animate) n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 360, easing: 'ease-out' });
        const next = n.nextElementSibling;
        if (next && next.matches('.solid') && n.matches('.arrow,.arrows') && next.animate) {
          next.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 360, easing: 'ease-out' });
        }
      });
    }
  }
  function sketch(root, spec, steps) {
    if (spec.title) root.appendChild(h('div', 'u-title', md(spec.title)));
    const host = h('div', 'u-sk', String(spec.svg || ''));
    root.appendChild(host);
    const svg = host.querySelector('svg');
    if (!svg) { report('the sketch has no <svg>'); return; }
    cleanSketch(host, svg, spec.alt);
    const reg = {};
    addArrowheads(svg, reg);
    // the view is what was drawn: nothing past the canvas is cut off, and empty margins do not shrink it
    const fit = () => {
      const box = svg.getBBox(), m = 12;
      if (!box.width || !box.height) return;
      const w = box.width + m * 2, tall = box.height + m * 2;
      svg.setAttribute('viewBox', `${box.x - m} ${box.y - m} ${w} ${tall}`);
      svg.style.maxWidth = `${w * 1.5}px`; svg.style.margin = '0 auto';
      // whoever frames a finished sketch sizes the frame to it
      try { parent.postMessage({ type: 'widget-ratio', ratio: w / tall }, '*'); } catch (_) {}
    };
    fit();
    // a new frame has no size yet, and nothing in it can be measured until it does; fonts come later still
    if (typeof ResizeObserver !== 'undefined') {
      const wait = new ResizeObserver(() => { if (svg.clientWidth) { wait.disconnect(); fit(); } });
      wait.observe(host);
    }
    if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', fit);
    svg.querySelectorAll('[id]').forEach((n) => { put(reg, n.id, n); });
    missing(reg, steps);
    const focusStep = stepper(reg, steps);
    const timed = [...svg.querySelectorAll('[data-step]')].map((n) => ({ n, on: span(n.getAttribute('data-step')) }));
    const notes = [...svg.querySelectorAll('.note')].map((n) => ({ n, from: Math.max(...[n, n.closest('[data-step]')].map((x) => (x ? span(x.getAttribute('data-step'))[0] : 0))) }));
    const still = !(steps || []).length;
    /** a line that has just appeared is drawn from its start */
    const draw = (n) => {
      if (n.matches('.dash,.flow,.missing') || !n.getTotalLength || !n.animate) return;
      const len = n.getTotalLength();
      n.animate([{ strokeDasharray: `${len} ${len}`, strokeDashoffset: len }, { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0 }], { duration: 620, easing: 'cubic-bezier(.2,.7,.2,1)' });
    };
    return (i) => {
      const calm = document.documentElement.classList.contains('u-instant') || matchMedia('(prefers-reduced-motion:reduce)').matches;
      focusStep(i);
      svg.querySelectorAll('.u-new').forEach((n) => n.classList.remove('u-new'));
      for (const { n, on } of timed) {
        const show = still || (i >= on[0] && i <= on[1]);
        const fresh = show && n.classList.contains('u-off');
        n.classList.toggle('u-off', !show);
        if (!fresh || calm) continue;
        n.animate([{ opacity: 0 }, { opacity: n.classList.contains('u-dim') ? 0.42 : 1 }], { duration: 420, easing: 'ease-out' });
        const inside = [n, ...n.querySelectorAll('*')];
        inside.forEach((x) => { if (x.matches('.card')) x.classList.add('u-new'); if (x.matches('.line')) draw(x); });
      }
      notes.forEach(({ n, from }) => n.classList.toggle('u-said', !still && i > from));
    };
  }

  const KINDS = { sketch, chart, diagram, architecture, timeline, compare, points, passage, code, quiz };
  /** Mounts a declarative visual into `parent` (default: the whole frame) and drives it by the steps. */
  U.mount = (kind, spec, steps, parent) => {
    const make = KINDS[kind];
    if (!make) { report(`unknown visual kind "${kind}"`); return; }
    const root = h('div', 'u-root');
    (parent || document.body).appendChild(root);
    const apply = safe(make, root, spec || {}, steps || []);
    if (apply) U.onStep((i) => apply(i));
    return root;
  };
  U.kinds = Object.keys(KINDS);
})();
