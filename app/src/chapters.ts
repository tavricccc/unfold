// How a stored lesson reads as chapters. Shared by the app (what it shows) and the sidecar (what it
// tells Claude about earlier chapters), so both see the same numbering and the same current visuals.
import type { Board, Cost, Draft, Lesson, LessonMeta, LessonRecord, Note, Part, Step, Widget } from './lesson';

/** One thing the learner reads in order: a step that drives the visual, or a text-only reply. */
export interface Item {
  kind: 'step' | 'text';
  text: string;
  /** the chapter it belongs to */
  chapter: number;
  /** the chapter step it shows (an index into Chapter.steps) */
  local: number;
  /** which version of the chapter's visuals it shows */
  version: number;
  /** the part (0 = the lesson, then each follow-up) that wrote it */
  part: number;
  /** set on the first item of a follow-up: the question it answers */
  asked?: string;
  /** set on the first item of a follow-up: the highlighted snippet quoted */
  quote?: string;
  /** set on the first item of a follow-up: newly attached files/images */
  attachments?: string[];
  /** set on the last item of an answer: the reference files read to write it */
  sources?: string[];
  /** index among all items */
  i: number;
}

export interface Chapter {
  /** shown title: the learner's rename, else the one Claude wrote */
  title: string;
  /** the title Claude wrote */
  written: string;
  /** the question that opened the chapter (a planned course chapter: its goal) */
  question: string;
  /** the part index (0 = lesson, >= 1 = more[part - 1]) that created this chapter */
  part: number;
  /** one of the course's planned chapters, not opened by a question */
  planned?: boolean;
  /** still being written: only the steps finished so far, played while the rest arrives */
  live?: boolean;
  /**
   * every visual the chapter has had, oldest first: each scene a step opens, and each edit of one
   * (an edited scene replaces it for the steps after the edit)
   */
  versions: Widget[];
  /** per version: the chapter step its own step 0 is (scenes number their steps from their first) */
  from: number[];
  /** every step, in order (follow-ups that continue append here) */
  steps: Step[];
  /** per step: what to try, as of that step */
  tasks: string[];
  /** per step: the board beside the visual, as of that step */
  boards: (Board | undefined)[];
  items: Item[];
}

/** One version's visual and the steps it plays, numbered from its own step 0. */
export function sceneOf(ch: Chapter, version: number): { widget: Widget; steps: Step[] } {
  const from = ch.from[version];
  const end = Math.min(...ch.from.filter((f) => f > from), ch.steps.length);
  return { widget: ch.versions[version], steps: ch.steps.slice(from, end) };
}

/** Where a chapter step sits: its scene (0-based, in order) and its index within that scene. */
export function sceneAt(ch: Chapter, k: number): { scene: number; index: number; from: number } {
  const starts = [...new Set(ch.from)].sort((a, b) => a - b);
  let scene = 0;
  starts.forEach((f, n) => { if (f <= k) scene = n; });
  return { scene, index: k - starts[scene], from: starts[scene] };
}

/** The passage a quiz is about: the last one shown before it in the chapter, without its annotations. */
export function passageBefore(ch: Chapter, version: number): { text: string; source?: string } | undefined {
  for (let v = version - 1; v >= 0; v--) {
    const w = ch.versions[v];
    if (w.kind === 'passage' && w.passage?.text) {
      const text = w.passage.text.replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2');
      return { text, ...(w.passage.source ? { source: w.passage.source } : {}) };
    }
  }
  return undefined;
}

/** Follow-ups saved before reply modes existed are whole chapters. */
export const modeOf = (p: Part) => p.mode ?? 'chapter';

const isEmpty = (b?: Board) => !b || (!b.lines?.length && !b.values?.length);

/** Latest widget of an earlier 0-based scene in this chapter, for `reuseScene`. */
function sceneWidgetAt(ch: Chapter, sceneIndex: number): Widget | undefined {
  const starts = [...new Set(ch.from)].sort((a, b) => a - b);
  if (sceneIndex < 0 || sceneIndex >= starts.length) return undefined;
  return ch.versions[ch.from.lastIndexOf(starts[sceneIndex])];
}

/** Adds steps to a chapter: a step with a scene (or reuseScene) starts a new version, and tasks and boards carry on. */
function addSteps(ch: Chapter, steps: Step[], make: (st: Step, local: number, version: number) => Item) {
  for (const st of steps) {
    const k = ch.steps.length;
    const opened = st.scene ?? (st.reuseScene != null ? sceneWidgetAt(ch, st.reuseScene) : undefined);
    const opens = !!opened;
    if (opened) { ch.versions.push(opened); ch.from.push(k); }
    const version = ch.versions.length - 1;
    const prevTask = k > 0 ? ch.tasks[k - 1] : '';
    ch.tasks.push(st.task?.trim() || prevTask);
    const carried = opens || k === 0 ? undefined : ch.boards[k - 1];
    ch.boards.push(st.board ? (isEmpty(st.board) ? undefined : st.board) : carried);
    ch.steps.push(st);
    ch.items.push(make(st, k, version));
  }
}

/**
 * The lesson as chapters, each holding its items in reading order. With `live`, a chapter still
 * being written joins at the end with the steps that can already be played.
 */
export function chaptersOf(r: LessonRecord, live = false): Chapter[] {
  const out: Chapter[] = [];
  const playable = (d?: Draft): Lesson | undefined => d?.mode === 'chapter' && d.ready && d.steps?.[0]?.scene
    ? { title: d.title ?? '', subject: d.subject ?? 'other', crumbs: d.crumbs ?? [], steps: d.steps.slice(0, d.ready), suggestions: [] }
    : undefined;
  const first = r.lesson ?? (live && r.status === 'generating' ? playable(r.draft) : undefined);
  if (!first) return [];
  const parts: (Part & { live?: boolean })[] = [{ question: r.course?.outline[0]?.goal ?? r.question, course: !!r.course, mode: 'chapter', lesson: first, live: !r.lesson }, ...(r.more ?? [])];
  const pend = live && r.lesson && r.pending?.status === 'generating' && r.pending.replacePart == null ? playable(r.pending.draft) : undefined;
  if (pend) parts.push({ question: r.pending!.question, mode: 'chapter', lesson: pend, course: r.pending!.course, quote: r.pending!.quote, refs: r.pending!.refs, live: true });
  parts.forEach((p, part) => {
    const mode = modeOf(p);
    if (mode === 'chapter' && p.lesson) {
      const c = out.length;
      const L = p.lesson;
      const ch: Chapter = {
        title: r.names?.[c] || L.title, written: L.title, question: p.question, part, planned: p.course, ...(p.live ? { live: true } : {}),
        versions: [], from: [], steps: [], tasks: [], boards: [], items: [],
      };
      // saved before scenes existed: one visual for every step, and one task
      if (L.widget && !L.steps[0]?.scene) { ch.versions.push(L.widget); ch.from.push(0); }
      addSteps(ch, L.steps, (st, local, version) => ({ kind: 'step', text: st.text, chapter: c, local, version, part, i: 0 }));
      if (L.task) ch.tasks = ch.tasks.map((t) => t || L.task!);
      out.push(ch);
      if (part > 0 && !p.course) {
        ch.items[0].asked = p.question;
        if (p.quote) ch.items[0].quote = p.quote;
        if (p.refs?.length) ch.items[0].attachments = p.refs;
      }
      if (L.sources?.length) ch.items[ch.items.length - 1].sources = L.sources;
      return;
    }
    const c = Math.min(p.at ?? out.length - 1, out.length - 1);
    const ch = out[c];
    if (mode === 'extend' && p.steps?.length) {
      const last = ch.versions.length - 1;
      if (p.edited) { ch.versions.push(p.edited); ch.from.push(ch.from[last]); }
      else if (p.widget) { ch.versions.push(p.widget); ch.from.push(0); }
      const first = ch.items.length;
      const task = p.widget ? p.task : undefined;
      addSteps(ch, p.steps, (st, local, version) => ({ kind: 'step', text: st.text, chapter: c, local, version, part, i: 0 }));
      if (task) for (let k = first; k < ch.steps.length; k++) if (!ch.steps[k].task) ch.tasks[k] = task;
      ch.items[first].asked = p.question;
      if (p.quote) ch.items[first].quote = p.quote;
      if (p.refs?.length) ch.items[first].attachments = p.refs;
      if (p.sources?.length) ch.items[ch.items.length - 1].sources = p.sources;
    } else if (mode === 'text' && p.text) {
      const last = ch.items[ch.items.length - 1];
      ch.items.push({
        kind: 'text', text: p.text, chapter: c, local: last.local, version: last.version, part, asked: p.question, i: 0,
        ...(p.quote ? { quote: p.quote } : {}),
        ...(p.refs?.length ? { attachments: p.refs } : {}),
        ...(p.sources?.length ? { sources: p.sources } : {}),
      });
    }
  });
  let i = 0;
  for (const ch of out) for (const it of ch.items) it.i = i++;
  return out;
}

/** Every item of every chapter, in reading order. */
export const itemsOf = (chs: Chapter[]) => chs.flatMap((c) => c.items);

/** The item a note was made on; undefined when that part is no longer there. */
export const noteItem = (chs: Chapter[], n: Pick<Note, 'part' | 'k'>): Item | undefined =>
  itemsOf(chs).filter((it) => it.part === n.part)[n.k];

/** Where an item sits within the part that wrote it, as notes file it. */
export const placeOf = (chs: Chapter[], it: Item): { part: number; k: number } =>
  ({ part: it.part, k: itemsOf(chs).filter((x) => x.part === it.part).findIndex((x) => x.i === it.i) });

/** Every answer's cost: the lesson and its chapters, follow-ups, side notes and retellings. */
export const costsOf = (r: LessonRecord): Cost[] => [
  r.cost, ...(r.more ?? []).map((p) => p.cost),
  ...(r.notes ?? []).flatMap((n) => (n.talk ?? []).map((t) => t.cost)),
  ...(r.retells ?? []).map((x) => x.cost),
].filter((c) => !!c);

/** The suggestions that came with the chapter's latest answer, for the composer. */
export function suggestionsFor(r: LessonRecord, ch: Chapter): string[] {
  const p = r.more?.[ch.items[ch.items.length - 1].part - 1];
  return (p ? p.suggestions ?? p.lesson?.suggestions : r.lesson?.suggestions) ?? [];
}

/** How many of the course's planned chapters are written (the lesson's first chapter is one). */
export const courseWritten = (r: LessonRecord) => (r.lesson ? 1 : 0) + (r.more ?? []).filter((p) => p.course).length;

/** How far the learner is through a lesson; chapters a course still has to write count as unread. */
export function readingOf(l: LessonMeta): { done: boolean; pct: number } {
  if (l.status !== 'ready' || !l.total) return { done: false, pct: 0 };
  const share = l.course ? Math.min(1, l.course.written / l.course.planned) : 1;
  return { done: share === 1 && l.step >= l.total - 1, pct: ((l.step + 1) / l.total) * share * 100 };
}
