// Lesson script as written by the sidecar (see sidecar/prompt.ts for the schema Claude follows).

export const SUBJECTS = ['math', 'physics', 'chemistry', 'biology', 'earth', 'history', 'geography', 'civics', 'language', 'algorithm', 'software', 'art', 'other'] as const;
export type Subject = typeof SUBJECTS[number];

export const SUBJECT_LABEL: Record<Subject, string> = {
  math: '數學',
  physics: '物理',
  chemistry: '化學',
  biology: '生物',
  earth: '地科',
  history: '歷史',
  geography: '地理',
  civics: '公民',
  language: '語文',
  algorithm: '演算法',
  software: '軟體',
  art: '藝術',
  other: '其他',
};

export interface Step {
  text: string;
  /**
   * opens a new scene at this step: the visual this step and the ones after it play on, until a
   * later step opens another. Its steps are numbered from 0 within the scene. The first step of a
   * chapter always opens one (chapters saved before scenes existed keep theirs in Lesson.widget).
   */
  scene?: Widget;
  /** re-opens an earlier scene of this chapter (0-based scene index) without repeating its visual */
  reuseScene?: number;
  /** what to look at or try now, shown above the visual until a later step changes it */
  task?: string;
  /** words beside the visual for this step; kept on later steps of the scene until one gives its own */
  board?: Board;
  /** bubble-sort: full passes completed when this step is shown */
  pass?: number;
  /** plot: parameter values to animate to when this step is shown */
  set?: { name: string; value: number }[];
  /** kit visuals: ids that appear at this step and stay */
  reveal?: string[];
  /** kit visuals: ids emphasised while this step is shown */
  focus?: string[];
}

/**
 * What the host writes beside the visual for a step, so the numbers and working the step talks
 * about are on screen without the visual having to place them: worked lines, then key values.
 * An empty board clears the one carried over from earlier steps.
 */
export interface Board {
  /** worked lines, top to bottom, e.g. "vx = 20 × cos 30° = 17.3 m/s"; the last is the result */
  lines?: string[];
  /** a few key quantities shown as large numbers */
  values?: { label: string; value: string }[];
}

/** The declarative visuals the kit draws (src/kit/runtime.js); their ids are what steps reveal and focus. */
export interface ChartSpec {
  type: 'bar' | 'stacked' | 'line' | 'pie';
  title?: string; unit?: string; yMin?: number; yMax?: number;
  labels: string[];
  series: { id: string; name?: string; values: number[] }[];
  marks?: { id: string; label: string; series?: string; text: string }[];
}
/** box: a card (default); terminal: start or end; decision: a yes/no branch; io: input or output; store: data at rest */
export const NODE_SHAPES = ['box', 'terminal', 'decision', 'io', 'store'] as const;
export type NodeShape = typeof NODE_SHAPES[number];
export const COMPONENT_KINDS = ['user', 'client', 'mobile', 'service', 'api', 'function', 'module', 'file', 'doc', 'db', 'cache', 'queue', 'storage', 'external', 'process', 'tool'] as const;
export type ComponentKind = typeof COMPONENT_KINDS[number];
export interface Edge { id?: string; from: string; to: string; label?: string; dashed?: boolean; both?: boolean }
export interface DiagramSpec {
  layout: 'flow' | 'down' | 'tree' | 'cycle' | 'hub' | 'free';
  title?: string;
  nodes: { id: string; label: string; text?: string; icon?: string; shape?: NodeShape; x?: number; y?: number }[];
  edges: Edge[];
}
/** A system as groups (layers, tiers, packages) of components joined by connections. */
export interface ArchitectureSpec {
  title?: string;
  /** down: groups stacked top to bottom (default); right: groups side by side */
  direction?: 'down' | 'right';
  groups?: { id: string; label: string; text?: string; icon?: string }[];
  nodes: { id: string; label: string; text?: string; group?: string; kind?: ComponentKind; icon?: string; shape?: NodeShape }[];
  edges: Edge[];
}
export interface TimelineSpec {
  title?: string;
  events: { id: string; when: string; at?: number; title: string; text?: string; icon?: string }[];
  spans?: { id: string; from: string; to: string; label?: string }[];
}
export interface CompareSpec {
  title?: string;
  columns: { id: string; title: string; icon?: string }[];
  rows: { id: string; label: string; cells: string[] }[];
}
export interface PointsSpec {
  title?: string; center?: string;
  items: { id: string; title: string; text?: string; icon?: string }[];
}
export interface PassageSpec {
  /** the text, with [[id|words]] around each part a step can point at */
  text: string;
  source?: string;
  notes?: { id: string; text: string }[];
}
/** Step-by-step code execution trace with highlighted lines, live variables and optional output. */
export interface CodeSpec {
  title?: string;
  language?: string;
  lines: string[];
  states: {
    id: string;
    /** 1-based line numbers highlighted at this state */
    lines: number[];
    /** variable name -> display value */
    vars?: Record<string, string>;
    output?: string;
    note?: string;
  }[];
}
/**
 * How a question is answered: choice picks options, blank fills the ___ gaps in the prompt, short
 * types a free answer, match pairs each left item with its right item.
 */
export const QUESTION_TYPES = ['choice', 'blank', 'short', 'match'] as const;
export type QuestionType = typeof QUESTION_TYPES[number];
export interface QuizQuestion {
  id: string;
  /** missing on questions saved before other types existed: choice */
  type?: QuestionType;
  prompt: string;
  /** choice: the options */
  options?: string[];
  /** choice: 0-based indices of correct option(s) */
  answer?: number[];
  /** blank: accepted answers for each ___ in the prompt, in order */
  blanks?: string[][];
  /** short: accepted answers; none means Claude grades what the learner wrote */
  accept?: string[];
  /** blank and short: how far a numeric answer may be from an accepted one */
  tolerance?: number;
  /** match: the pairs, each left item shown with the right items shuffled */
  pairs?: { left: string; right: string }[];
  explanation: string;
  hint?: string;
}
/** Interactive formative check: questions of any type with instant feedback and explanations. */
export interface QuizSpec {
  title?: string;
  questions: QuizQuestion[];
  /** set by the review, never written by Claude: each question is answered once, with nothing after it */
  once?: boolean;
}
/**
 * A picture Claude draws as one SVG, built up over the scene's steps: `data-step="2"` appears at the
 * scene's step 2 and stays, `data-step="2-3"` shows only from 2 to 3. Its look comes from the kit's
 * classes (card, soft, line, term, note, …), so every sketch matches the app and its theme.
 */
export interface SketchSpec {
  title?: string;
  /** what the picture shows and the image or metaphor it uses, for later answers and screen readers */
  alt: string;
  svg: string;
}
export const KIT_KINDS = ['sketch', 'chart', 'diagram', 'architecture', 'timeline', 'compare', 'points', 'passage', 'code', 'quiz'] as const;
export type KitKind = typeof KIT_KINDS[number];

export type Expr = string | number;

export interface PlotItem {
  type: 'function' | 'area' | 'riemann' | 'tangent' | 'point' | 'vector' | 'segment' | 'polygon' | 'text';
  expr?: Expr;
  x?: Expr;
  y?: Expr;
  a?: Expr;
  b?: Expr;
  n?: Expr;
  at?: Expr;
  from?: [Expr, Expr];
  to?: [Expr, Expr];
  points?: [Expr, Expr][];
  drag?: string;
  label?: string;
  text?: string;
  color?: 'accent' | 'ink' | 'muted';
  dashed?: boolean;
  /** [first, last] 0-based steps where this item is visible */
  show?: [number, number?];
}

export interface PlotSpec {
  x: [number, number];
  y: [number, number];
  equalAxes?: boolean;
  params?: { name: string; label?: string; min: number; max: number; value: number; step?: number; slider?: boolean }[];
  items: PlotItem[];
  readouts?: { label: string; expr: string; digits?: number }[];
}

export interface Widget {
  kind: 'bubble-sort' | 'plot' | 'jsx' | 'html' | KitKind;
  values?: number[];
  plot?: PlotSpec;
  /** a visual Claude wrote from the kit's parts: its source, and the source compiled (sidecar/jsx.ts) for the frame to run */
  jsx?: string;
  js?: string;
  /** lessons saved before jsx visuals existed: a hand-written page */
  html?: string;
  sketch?: SketchSpec;
  chart?: ChartSpec;
  diagram?: DiagramSpec;
  architecture?: ArchitectureSpec;
  timeline?: TimelineSpec;
  compare?: CompareSpec;
  points?: PointsSpec;
  passage?: PassageSpec;
  code?: CodeSpec;
  quiz?: QuizSpec;
}

export interface Lesson {
  title: string;
  subject: Subject;
  crumbs: string[];
  /** saved before scenes existed: the chapter's one visual (now the first step's scene) */
  widget?: Widget;
  steps: Step[];
  /** saved before scenes existed: what to try (now each step's task) */
  task?: string;
  suggestions: string[];
  /** files Claude read from the reference folders to write it, relative to their folder */
  sources?: string[];
}

/** asking: Claude asked the learner questions and waits for their answers */
export type Status = 'generating' | 'asking' | 'ready' | 'error';

/** What one generation cost, as Claude Code reports it (API prices, also on a subscription). */
export interface Cost {
  usd: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** the session it ran in and that session's running total after it, which the next answer starts from */
  session?: string;
  total?: number;
}

/**
 * How Claude chose to answer a follow-up:
 * - chapter: a new chapter with its own visual (also how every lesson starts)
 * - extend:  more steps in the chapter being read, on its visual or on a redrawn one
 * - text:    a reply in words only; the visual stays as it is
 */
export type Mode = 'chapter' | 'extend' | 'text';

/** One question asked in a side note, and Claude's short answer. */
export interface NoteTurn {
  q: string;
  a: string;
  sketch?: SketchSpec;
  sources?: string[];
  model?: string;
  cost?: Cost;
  at: number;
}
/**
 * Words the learner marked in a lesson. With no `talk` it is only a mark; otherwise the questions
 * asked about those words, answered beside them so the chapter itself is not interrupted.
 */
export interface Note {
  id: string;
  /** the part whose text was marked (0 = the lesson, then each follow-up) */
  part: number;
  /** which of that part's items (steps or reply), counted from 0 */
  k: number;
  quote: string;
  /** where the quote sits in the item's shown text; left out for words marked in the visual */
  start?: number;
  end?: number;
  at: number;
  talk?: NoteTurn[];
}

/** A chapter told back in the learner's own words, and how Claude drew what they said. */
export interface Retell {
  id: string;
  /** the part that opened the chapter (0 = the lesson) */
  part: number;
  said: string;
  /** what was right, what to fix and why */
  text: string;
  /** the learner's model as they told it, then the corrected one when something had to change */
  sketches: SketchSpec[];
  suggestions?: string[];
  /** kept among the learner's mental models on the home screen */
  kept?: boolean;
  model?: string;
  cost?: Cost;
  at: number;
}
/** A kept retelling as the home screen lists it. */
export interface MentalModel { lesson: string; retell: string; title: string; at: number; sketch: SketchSpec }

/** A follow-up answered inside a lesson. */
export interface Part {
  question: string;
  /** missing on follow-ups saved before modes existed: those are chapters */
  mode?: Mode;
  /** chapter: the new chapter */
  lesson?: Lesson;
  /** extend and text: the chapter (0-based) the learner was reading when they asked */
  at?: number;
  /** the 0-based local step index within chapter `at` that the learner was viewing */
  atStep?: number;
  /** highlighted passage quoted by the learner when asking this follow-up */
  quote?: string;
  /** files/images/folders newly attached to this follow-up */
  refs?: string[];
  /** extend: the steps added, numbered on after the chapter's own */
  steps?: Step[];
  /** extend: the chapter's last scene with Claude's html edits applied; the new steps play on it, numbered on */
  edited?: Widget;
  /** extend, saved before scenes existed: a redrawn visual that plays the chapter's every step from 0 */
  widget?: Widget;
  /** extend, saved before scenes existed: what to try on the redrawn visual */
  task?: string;
  /** text: the reply */
  text?: string;
  suggestions?: string[];
  /** extend and text: files read from the reference folders to write it (a chapter keeps its own) */
  sources?: string[];
  /** chapter: one of the course's planned chapters (question holds its goal), not a follow-up */
  course?: boolean;
  model?: string;
  cost?: Cost;
}

/** Learner background and teaching preferences sent to the tutor. */
export type LearnerLevel = 'auto' | 'junior' | 'high' | 'college' | 'pro';
export type TeachStyle = 'balanced' | 'intuitive' | 'rigorous' | 'practice';
export interface LearnerProfile {
  level?: LearnerLevel;
  style?: TeachStyle;
  custom?: string;
}

/** Saved attempt for one quiz question. */
export interface QuizEntry {
  /** choice: the picked option indices */
  picked?: number[];
  /** blank: one answer per gap; short: the one answer */
  typed?: string[];
  /** match: for each pair in order, the index of the pair whose right item the learner chose (-1: none) */
  matched?: number[];
  checked: boolean;
  /** right on the last check; a short answer sent to Claude to grade stays false */
  ok: boolean;
  /** short without accepted answers: sent to Claude to grade */
  graded?: boolean;
  /** when it was last checked (ms) */
  at?: number;
  /** how many times it was checked */
  tries?: number;
}
/** Saved quiz attempts per scene key (`chapter-version`), keyed by question id. */
export type QuizState = Record<string, Record<string, QuizEntry>>;

/** How the last review of one question went (see review.ts). */
export interface ReviewEntry {
  /** Progress in the missed-question deck, independent of the regular interval. */
  missedBox?: number;
  /** when it was last reviewed (ms) */
  at: number;
  /** how many times in a row it was remembered: the interval it is waiting out */
  box: number;
  /** remembered on the last review */
  ok: boolean;
  /** how many times it was reviewed */
  count: number;
}
/** Reviews filed like QuizState: per scene key, by question id. */
export type ReviewState = Record<string, Record<string, ReviewEntry>>;

/** A user-created folder for organizing lessons in the sidebar. */
export interface Folder {
  id: string;
  name: string;
  createdAt: number;
}

/** A full-text search hit inside a lesson. */
export interface SearchHit {
  id: string;
  title: string;
  snippet: string;
  step: number;
}

/** Before a new lesson is taught, Claude may ask the learner a few questions. */
export interface AskQuestion {
  id: string;
  text: string;
  options: string[];
  /** several options may be picked */
  multi?: boolean;
}
export interface Ask { text?: string; questions: AskQuestion[] }
/** The learner's answer to one question; an empty list of answers means they skipped. */
export interface Answer { question: string; answer: string }

/** A lesson taught as a whole course: Claude plans the chapters, then writes them one by one. */
export interface Course {
  title: string;
  outline: { title: string; goal: string }[];
}

/**
 * What Claude streams before it finishes: enough to show the reply as it is written. A chapter's
 * first `ready` steps are whole and checked, scenes included, and can be played while the rest is
 * still written; the steps after them carry only their text so far. While nothing is playable yet
 * and a sketch SVG is still streaming, `sketching` holds its well-formed preview so far.
 */
export type Draft = Partial<Lesson> & { mode?: Mode | 'ask' | 'course' | 'retell'; text?: string; ready?: number; sketching?: string };

/** A follow-up still being written, or one that failed. */
export interface Pending {
  question: string;
  status: 'generating' | 'error';
  /** the chapter being read when it was asked */
  at?: number;
  /** the 0-based local step index being read when it was asked */
  atStep?: number;
  /** highlighted quote attached to this follow-up */
  quote?: string;
  /** files/images attached to this follow-up */
  refs?: string[];
  draft?: Draft;
  error?: string;
  /** the course's next chapter, being written (or failed) */
  course?: boolean;
  /** when regenerating an existing part: 0 for lesson, >= 1 for more[replacePart - 1] */
  replacePart?: number;
  /** a question asked in this side note: it is answered there, not in the chapter */
  note?: string;
  /** the part of the chapter being told back; `question` holds what the learner said */
  retell?: number;
}

/** A lesson as stored on disk by the backend. */
export interface LessonRecord {
  id: string;
  question: string;
  status: Status;
  createdAt: number;
  step: number;
  lesson?: Lesson;
  /** title and steps written so far while generating */
  draft?: Draft;
  model?: string;
  cost?: Cost;
  error?: string;
  more?: Part[];
  pending?: Pending;
  /** the learner's own chapter titles, by chapter index */
  names?: Record<string, string>;
  /** the session the lesson was written in; follow-ups resume it */
  session?: string;
  /** which CLI backend created this lesson ('claude' by default) */
  backend?: 'claude' | 'agy' | 'codex';
  /** whether the learner toggled askFirst when starting this lesson */
  askFirst?: boolean;
  /** the questions Claude asked before teaching */
  ask?: Ask;
  /** what the learner answered (empty when they skipped) */
  answers?: Answer[];
  /** set when the lesson is a whole course */
  course?: Course;
  /** folders, files or pasted images Claude may read for this lesson (absolute paths) */
  refs?: string[];
  /** learner profile used for this lesson */
  profile?: LearnerProfile;
  /** persisted quiz answers per scene key (`chapter-version`) */
  quiz?: QuizState;
  /** when each answered question was last reviewed, filed like `quiz` */
  review?: ReviewState;
  notes?: Note[];
  retells?: Retell[];
  /** user folder id for sidebar organization */
  folderId?: string;
  /** pinned to top of sidebar */
  pinned?: boolean;
  /** user-defined lesson title overriding the generated title */
  customTitle?: string;
}

/** The light summary used by the sidebar and home. */
export interface LessonMeta {
  id: string;
  question: string;
  status: Status;
  createdAt: number;
  step: number;
  title?: string;
  customTitle?: string;
  subject?: Subject;
  total?: number;
  /** a course: how many of its planned chapters are written */
  course?: { written: number; planned: number };
  /** how many reference folders/files it reads from */
  refs?: number;
  folderId?: string;
  pinned?: boolean;
}

export type LessonEvent =
  | { id: string; type: 'status'; text: string }
  | { id: string; type: 'partial'; lesson: Draft; more?: boolean }
  | { id: string; type: 'ready' }
  | { id: string; type: 'error'; message: string }
  /** a window or device changed this lesson (`id`), or the list (`id` empty): reload it */
  | { id: string; type: 'changed' }
  /** events may have been missed (a device reconnected): reload whatever is on screen */
  | { id: string; type: 'resync' }
  /** the shared settings changed (another window or device, or a git pull): reload them */
  | { id: string; type: 'settings' };
