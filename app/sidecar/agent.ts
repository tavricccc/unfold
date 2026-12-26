// Unfold sidecar: answers one question of a lesson through the Claude Agent SDK.
// Protocol: one JSON request on stdin, NDJSON events on stdout.
//   in:  { "question": string, "model"?: string, "effort"?: "low" | "medium" | "high" | "xhigh" | "max",
//          "askFirst"?: boolean, "refs"?: string[], "record"?: LessonRecord, "at"?: number, "answers"?: Answer[], "course"?: true }
//        Without "record" it is the first question of a new lesson ("askFirst": the learner wants to be
//        asked first). With it: "answers" are the learner's answers to Claude's questions (the lesson is
//        "asking"); "course" writes the course's remaining chapters; otherwise it is a follow-up asked
//        while reading chapter "at". Calls on a record resume its session (record.session) so Claude
//        keeps its own earlier answers in context; if that session cannot be resumed they start a new
//        one from an outline of the lesson.
//        A new lesson is answered with questions ("ask"), one chapter, or a course: an outline whose
//        chapters are then written one after another in the same session.
//        "refs" (a new lesson; later calls take record.refs) are folders Claude may read for the whole
//        lesson with Read, Glob and Grep, and nothing outside them. The files it reads for an answer
//        are kept with the answer as "sources".
//   out: { "type": "status", "text": string }
//        { "type": "session", "id": string }                   the session this lesson now lives in
//        { "type": "partial", "lesson": Draft }                mode, title, steps or text so far
//        { "type": "ask", "ask": Ask, "model", "cost" }        questions for the learner; the run ends
//        { "type": "outline", "course": Course, "model", "cost" }  a course's plan; chapters follow
//        { "type": "lesson", "lesson": Lesson, "model", "cost", "next"? }   the first chapter
//        { "type": "part", "part": Part, "model", "cost", "next"? }         a follow-up's answer, or a course chapter
//          "next": { "question": string, "at": number }, the course chapter written next, so the
//          lesson never shows the course as stopped between two chapters
//        { "type": "note", "note": id, "turn": NoteTurn, "model", "cost" }   a question in a side note, answered
//        { "type": "retell", "retell": { part, said, text, sketches, suggestions }, "model", "cost" }
//        { "type": "error", "message": string }
// Env: UNFOLD_CLAUDE_PATH, the Claude Code executable to drive (set by the app);
//      UNFOLD_LESSONS_DIR, the lesson library get_progress reads the learner's other lessons from.
import { createSdkMcpServer, query, tool, type HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { chaptersOf, costsOf, courseWritten, noteItem, sceneAt, type Chapter } from '../src/chapters.ts';
import type { Answer as Reply, Ask, Cost, Course, Draft, LearnerProfile, Lesson, LessonRecord, Note, Part, QuizState, ReviewState, SketchSpec, Step, Widget } from '../src/lesson.ts';
import { attemptLine } from '../src/quiz.ts';
import { AcpAuthError, extractJson, runAcpPrompt, streamingJsonSlice } from './acp.ts';
import { CodexAuthError, runCodexPrompt } from './codex.ts';
import { CALC_HELP, calculate } from './calc.ts';
import { playableSteps, realBreaks, sceneProblems, sketchProblems, trialScenes, type TrialTarget } from './check.ts';
import { compiled, compiledSteps } from './jsx.ts';
import { closeTrials, isCodeVisual, readRequest, trialSource, trialsEnabled, tryVisual } from './trial.ts';
import { PROGRESS_HELP, pastLessons, progressReport, readLibrary } from './progress.ts';
import { REF_TOOLS, additionalDirs, isDirPath, refTarget, shortPath } from './refs.ts';
import { parsePartial, streamingSketch } from './partial.ts';
import { RESPONSE_SCHEMA, SYSTEM_PROMPT, profilePrompt, refsPrompt } from './prompt.ts';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const READ_TOOL = 'mcp__unfold__read_chapter';
const CALC_TOOL = 'mcp__unfold__calculate';
const PROGRESS_TOOL = 'mcp__unfold__get_progress';
/** Unfold's own tools: their input is a tool call, never the answer being written. */
const OWN_TOOLS = [READ_TOOL, CALC_TOOL, PROGRESS_TOOL];
const emit = (o: unknown) => process.stdout.write(JSON.stringify(o) + '\n');

interface Req {
  question: string; backend?: 'claude' | 'agy' | 'codex'; model?: string; agyModel?: string; codexModel?: string; effort?: string; askFirst?: boolean; refs?: string[];
  record?: LessonRecord; at?: number; step?: number; quote?: string; newRefs?: string[];
  answers?: Reply[]; course?: boolean; profile?: LearnerProfile;
  regenerate?: { chapter: number; replacePart: number; instruction?: string };
  /** `question` is asked in this side note of the record */
  note?: string;
  /** `question` is chapter `at` told back by the learner */
  retell?: boolean;
}

/** What Claude returns, before it is checked against its mode. */
interface Answer {
  mode: 'ask' | 'course' | 'chapter' | 'extend' | 'text' | 'retell';
  title?: string; subject?: Lesson['subject']; crumbs?: string[]; text?: string;
  questions?: Ask['questions']; outline?: Course['outline'];
  steps?: Step[]; suggestions?: string[];
  edits?: { find: string; replace: string }[];
  sketches?: SketchSpec[];
}

/** How a new lesson starts: questions first, a course plan, or the one chapter. */
type Start =
  | { kind: 'ask'; ask: Ask }
  | { kind: 'course'; course: Course & { subject: Lesson['subject']; crumbs: string[] } }
  | { kind: 'lesson'; lesson: Lesson };

/** One chapter as it is now, for read_chapter: its scenes as they are now, and its steps by scene. */
function chapterView(ch: Chapter, n: number) {
  const starts = [...new Set(ch.from)].sort((a, b) => a - b);
  // Claude edits the source; the compiled code is only for the app
  const scenes = starts.map((f, scene) => ({ scene: scene + 1, visual: { ...ch.versions[ch.from.lastIndexOf(f)], js: undefined } }));
  const steps = ch.steps.map(({ scene: _s, ...st }, k) => {
    const at = sceneAt(ch, k);
    return { scene: at.scene + 1, index: at.index, ...st, task: ch.tasks[k] || undefined };
  });
  const replies = ch.items.filter((it) => it.kind === 'text').map((it) => {
    const at = sceneAt(ch, it.local);
    return { afterStep: { scene: at.scene + 1, index: at.index }, question: it.asked, text: it.text };
  });
  return { chapter: n + 1, title: ch.title, question: ch.question, scenes, steps, replies };
}

/** The lesson in words, for a new session that has not seen it. */
function outline(chs: Chapter[]) {
  return chs.map((ch, n) => {
    const lines = ch.items.map((it) => {
      const q = it.asked ? `（學生追問：${it.asked}）\n` : '';
      const at = sceneAt(ch, it.local);
      return it.kind === 'step' ? `${q}${at.scene + 1}-${at.index}. ${it.text}` : `${q}（文字回覆）${it.text}`;
    });
    return `第 ${n + 1} 章「${ch.title}」（學生問：${ch.question}）\n${lines.join('\n')}`;
  }).join('\n\n');
}

function quizSummary(ch: Chapter, chapterIdx: number, quiz?: QuizState, review?: ReviewState): string {
  if (!quiz) return '';
  const notes: string[] = [];
  ch.versions.forEach((w, v) => {
    if (w.kind !== 'quiz' || !w.quiz) return;
    const saved = quiz[`${chapterIdx}-${v}`];
    if (!saved) return;
    w.quiz.questions.forEach((q, qi) => {
      const line = attemptLine(q, saved[q.id], review?.[`${chapterIdx}-${v}`]?.[q.id]);
      if (line) notes.push(`第 ${qi + 1} 題，${line}`);
    });
  });
  return notes.length ? `\n學生在這一章測驗的作答狀況：\n- ${notes.join('\n- ')}` : '';
}

function where(chs: Chapter[], at: number, stepLocal?: number, quiz?: QuizState, review?: ReviewState) {
  const ch = chs[at];
  const last = sceneAt(ch, ch.steps.length - 1);
  const scenes = last.scene + 1;
  let s = `學生正在讀第 ${at + 1} 章「${ch.title}」，這一章目前有 ${ch.steps.length} 步${scenes > 1 ? `、${scenes} 個畫面` : ''}。最後一個畫面是 ${ch.versions[ch.versions.length - 1].kind}，有 ${last.index + 1} 步（編號 0 到 ${last.index}），續寫的步驟從 ${last.index + 1} 接著編。`;
  if (typeof stepLocal === 'number' && stepLocal >= 0 && stepLocal < ch.steps.length) {
    const cur = sceneAt(ch, stepLocal);
    s += `\n學生目前停在這一章的第 ${stepLocal + 1} 步（畫面 ${cur.scene + 1} 的步驟 index ${cur.index}）：「${ch.steps[stepLocal].text}」。`;
  }
  s += quizSummary(ch, at, quiz, review);
  return s;
}

/** Text of a string value that is still being streamed, for a text-only reply. */
function streamingText(json: string): string | undefined {
  const m = /"text"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(json);
  if (!m) return undefined;
  try { return JSON.parse(`"${m[1].replace(/\\+$/, (b) => (b.length % 2 ? b.slice(1) : b))}"`); } catch { return undefined; }
}

/** A written answer with problems Claude can repair. */
class Fixable extends Error {
  constructor(readonly issues: string[]) { super(`the answer has problems: ${issues.join('; ')}`); }
}

/** Checks every scene the steps open; `base` is the scene the steps before the first one continue. */
function checkScenes(steps: Step[], base?: { widget: Widget; steps: Step[]; scenes?: Widget[] }) {
  const bad = sceneProblems(steps, base);
  if (bad.length) throw new Fixable(bad);
}

const lacking = (a: Answer, keys: readonly (keyof Answer)[]) =>
  keys.filter((k) => !a[k] || (Array.isArray(a[k]) && !(a[k] as unknown[]).length));

/** Turns a chapter answer into a chapter. */
function toLesson(a: Answer): Lesson {
  if (a.mode !== 'chapter') throw new Fixable([`this answer must be a chapter (mode "chapter"), got "${a.mode}"`]);
  const lacks = lacking(a, ['title', 'steps', 'subject', 'crumbs']);
  if (lacks.length) throw new Fixable([`a chapter needs ${lacks.join(', ')}`]);
  checkScenes(a.steps!);
  return { title: a.title!, subject: a.subject!, crumbs: a.crumbs!, steps: compiledSteps(a.steps!), suggestions: a.suggestions ?? [] };
}

/** Turns the first answer of a new lesson into how it starts; `mayAsk` is false once the learner answered. */
function toStart(a: Answer, mayAsk: boolean): Start {
  if (a.mode === 'ask') {
    if (!mayAsk) throw new Fixable(['the learner already answered your questions; do not ask again, teach with "chapter" or "course"']);
    const qs = (a.questions ?? []).filter((q) => q.text?.trim() && q.options?.length >= 2);
    if (!qs.length) throw new Fixable(['ask needs questions, each with at least two options']);
    return { kind: 'ask', ask: { ...(a.text?.trim() ? { text: a.text.trim() } : {}), questions: qs } };
  }
  if (a.mode === 'course') {
    const lacks = lacking(a, ['title', 'subject', 'crumbs', 'outline']);
    if (lacks.length) throw new Fixable([`a course needs ${lacks.join(', ')}`]);
    if (a.outline!.length < 2) throw new Fixable(['a course needs at least two chapters; for one, answer with "chapter"']);
    return { kind: 'course', course: { title: a.title!, subject: a.subject!, crumbs: a.crumbs!, outline: a.outline! } };
  }
  if (a.mode !== 'chapter') throw new Fixable([`a new lesson starts with "ask", "course" or "chapter", got "${a.mode}"`]);
  return { kind: 'lesson', lesson: toLesson(a) };
}

const answersText = (ask: Ask | undefined, answers: Reply[]) => answers.length
  ? `學生的回答：\n${answers.map((r) => `- ${r.question}：${r.answer}`).join('\n')}\n請依照這些回答開始教：用 "chapter"（一章講清楚）或 "course"（一整課），不要再問。`
  : `學生跳過了你的問題${ask ? `（${ask.questions.map((q) => q.text).join('；')}）` : ''}，請你自己判斷怎麼教最好：用 "chapter" 或 "course"，不要再問。`;

const chapterAsk = (course: Course, k: number) =>
  `現在寫第 ${k + 1} 章（共 ${course.outline.length} 章）：「${course.outline[k].title}」——${course.outline[k].goal}\n用 "chapter" 回答，接著前面的章節教，不重複已經教過的。`;

/** Turns a follow-up answer into a part, with any html edits applied to the chapter's current visual. */
function toPart(a: Answer, q: string, chs: Chapter[], at: number): Part {
  if (a.mode === 'retell') throw new Fixable(['"retell" is only for when the learner tells a chapter back; answer this follow-up with "chapter", "extend" or "text"']);
  if (a.mode === 'ask' || a.mode === 'course') throw new Fixable([`"${a.mode}" is only for the first answer of a new lesson; answer this follow-up with "chapter", "extend" or "text" (to ask the learner something, use "text" with the likely answers as "suggestions")`]);
  const base = { question: q, mode: a.mode, suggestions: a.suggestions ?? [] };
  if (a.mode === 'chapter') return { ...base, lesson: toLesson(a) };
  if (a.mode === 'text') {
    if (!a.text?.trim()) throw new Fixable(['the text reply is empty']);
    return { ...base, at, text: a.text };
  }
  if (!a.steps?.length) throw new Fixable(['extend needs steps']);
  const ch = chs[at];
  const lastV = ch.versions.length - 1;
  let edited: Widget | undefined;
  if (a.edits?.length && !a.steps[0].scene && a.steps[0].reuseScene == null) {
    const cur = ch.versions[lastV];
    const src = cur.kind === 'jsx' ? cur.jsx : cur.kind === 'html' ? cur.html : cur.kind === 'sketch' ? cur.sketch?.svg : undefined;
    if (!src) throw new Fixable(['edits only apply to a jsx, html or sketch scene; open a new scene on the first new step instead']);
    let html = src;
    for (const e of a.edits) {
      const k = html.indexOf(e.find);
      if (k < 0) throw new Fixable([`an edit's "find" text does not occur in the current ${cur.kind === 'sketch' ? 'svg' : cur.kind} (call read_chapter to see it): ${e.find.slice(0, 80)}`]);
      html = html.slice(0, k) + e.replace + html.slice(k + e.find.length);
    }
    edited = cur.kind === 'sketch' ? { kind: 'sketch', sketch: { ...cur.sketch!, svg: html } } : cur.kind === 'jsx' ? { kind: 'jsx', jsx: html } : { kind: 'html', html };
  }
  // new steps before the first scene they open continue the chapter's last scene, so they must fit it
  checkScenes(a.steps, extendBase(chs, at, edited));
  return { ...base, at, steps: compiledSteps(a.steps), ...(edited ? { edited: compiled(edited) } : {}) };
}

const checkSketches = (list: SketchSpec[]) => {
  const bad = list.flatMap((s, i) => sketchProblems(s).map((p) => `sketch ${i + 1}: ${p}`));
  if (bad.length) throw new Fixable(bad);
};

/** A side note's answer: a few words, and at most one small sketch. */
function toTurn(a: Answer): { a: string; sketch?: SketchSpec } {
  if (a.mode !== 'text' || !a.text?.trim()) throw new Fixable(['a side note is answered with "text": 1-4 sentences about the selected words']);
  const sketch = a.sketches?.[0];
  if (sketch) checkSketches([sketch]);
  return { a: a.text.trim(), ...(sketch ? { sketch } : {}) };
}

/** What the learner told back, drawn: their model, then the corrected one when something changed. */
function toRetell(a: Answer): { text: string; sketches: SketchSpec[]; suggestions: string[] } {
  if (a.mode !== 'retell') throw new Fixable([`the learner told the chapter back: answer with "retell", got "${a.mode}"`]);
  const lacks = lacking(a, ['text', 'sketches']);
  if (lacks.length) throw new Fixable([`a retell needs ${lacks.join(', ')}`]);
  const sketches = a.sketches!.slice(0, 2);
  checkSketches(sketches);
  if (/class\s*=\s*["'][^"']*\b(wrong|missing)\b/.test(sketches[0].svg) && sketches.length < 2)
    throw new Fixable(['the learner\'s model has parts marked wrong or missing, so the corrected model is needed as the second sketch']);
  return { text: a.text!.trim(), sketches, suggestions: a.suggestions ?? [] };
}

/** Side notes and retellings in words, for a new session that has not seen them. */
function aside(rec: LessonRecord): string {
  const notes = (rec.notes ?? []).flatMap((n: Note) => (n.talk ?? []).map((t) => `- 對「${n.quote}」問：${t.q}\n  你答：${t.a}`));
  const told = (rec.retells ?? []).map((r) => `- 學生說：${r.said}\n  你回：${r.text}`);
  return [
    notes.length ? `\n\n學生在旁註裡問過：\n${notes.join('\n')}` : '',
    told.length ? `\n\n學生用自己的話講過：\n${told.join('\n')}` : '',
  ].join('');
}

/** What a follow-up's steps continue: the chapter's last scene, as edited, and the scenes they may re-open. */
function extendBase(chs: Chapter[], at: number, edited?: Widget) {
  const ch = chs[at];
  const lastV = ch.versions.length - 1;
  const from = ch.from[lastV];
  const starts = [...new Set(ch.from)].sort((a, b) => a - b);
  const priorScenes = starts.map((f) => ch.versions[ch.from.lastIndexOf(f)]);
  if (edited && priorScenes.length) priorScenes[priorScenes.length - 1] = edited;
  return { widget: edited ?? ch.versions[lastV], steps: ch.steps.slice(from), scenes: priorScenes };
}

async function main() {
  const req = JSON.parse(await readRequest()) as Req;
  if (!req.question?.trim()) throw new Error('empty question');
  const rec = req.record;
  const chs = rec ? chaptersOf(rec) : [];
  const at = Math.max(0, Math.min(req.at ?? chs.length - 1, chs.length - 1));
  // Combined refs: lesson refs plus any newRefs attached in this request
  const rawRefs = [...((rec ? rec.refs : req.refs) ?? []), ...(req.newRefs ?? [])];
  const refs: string[] = [];
  for (const r of rawRefs) {
    if (typeof r === 'string' && isAbsolute(r) && !refs.some((x) => x.toLowerCase() === r.toLowerCase())) refs.push(r);
  }
  const profile = rec?.profile ?? req.profile;
  const sysParts = [SYSTEM_PROMPT, profilePrompt(profile), refs.length ? refsPrompt(refs) : ''].filter(Boolean);
  const systemPrompt = sysParts.join('\n\n');
  const addDirs = refs.length ? additionalDirs(refs) : [];
  /** the files read for the answer being written, shown to the learner as its sources */
  const reads = new Set<string>();
  const sourced = <T extends object>(v: T): T => {
    const sources = [...reads];
    reads.clear();
    return sources.length ? { ...v, sources } : v;
  };
  /** Keeps every file tool call inside the reference folders, whatever Claude Code would allow on its own. */
  const guard: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse' || !REF_TOOLS.includes(input.tool_name)) return {};
    const t = refTarget(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>, refs);
    if ('deny' in t) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: t.deny } };
    if (input.tool_name === 'Read') reads.add(shortPath(t.path, refs));
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } };
  };

  emit({ type: 'status', text: rec ? '正在讀你的追問…' : '正在讀你的問題…' });
  const rawBackend = req.backend ?? rec?.backend;
  const backend: 'claude' | 'agy' | 'codex' = rawBackend === 'agy' || rawBackend === 'codex' ? rawBackend : 'claude';
  let model = backend === 'agy'
    ? (req.agyModel?.trim() || '')
    : backend === 'codex'
      ? (req.codexModel?.trim() || '')
      : (req.model ?? 'sonnet');
  // Left out, the model runs at its own default; a level the model lacks is lowered by Claude Code.
  const effort = EFFORTS.find((e) => e === req.effort);

  // Always offered, so the tools Claude sees never change between a lesson's calls.
  const unfold = createSdkMcpServer({
    name: 'unfold', version: '1.0.0',
    tools: [
      tool(
        'read_chapter',
        'Read one chapter of this lesson as it is now: its steps (with the indices the visual uses), text replies, and the full current visual after earlier edits.',
        { chapter: z.number().int().min(1).describe('1-based chapter number') },
        async ({ chapter }) => {
          const ch = chs[chapter - 1];
          const body = ch ? JSON.stringify(chapterView(ch, chapter - 1)) : `There is no chapter ${chapter}; this lesson has ${chs.length}.`;
          return { content: [{ type: 'text', text: body }] };
        },
        { alwaysLoad: true },
      ),
      tool(
        'calculate',
        CALC_HELP,
        { lines: z.array(z.string()).min(1).max(60).describe('expressions, one per line, e.g. ["v = 20", "t = 3", "v*t", "sin(30deg)"]') },
        async ({ lines }) => ({ content: [{ type: 'text', text: calculate(lines).join('\n') }] }),
        { alwaysLoad: true },
      ),
      tool(
        'get_progress',
        PROGRESS_HELP,
        { scope: z.enum(['lesson', 'all']).optional().describe('"lesson" (default) or "all"') },
        async ({ scope }) => {
          const dir = process.env.UNFOLD_LESSONS_DIR;
          const others = scope === 'all' && dir ? readLibrary(dir, rec?.id) : undefined;
          return { content: [{ type: 'text', text: JSON.stringify(progressReport(rec, others, scope ?? 'lesson')) }] };
        },
        { alwaysLoad: true },
      ),
    ],
  });

  let sid: string | undefined;
  /**
   * What each session has cost so far. Claude Code reports a resumed session's running total, not the
   * run's own cost, so an answer costs the difference.
   */
  const spent = new Map<string, number>();
  if (rec?.session) {
    const costs = costsOf(rec);
    const known = costs.filter((c) => c.session === rec.session);
    // answers saved before sessions were noted hold the running total itself
    spent.set(rec.session, Math.max(0, ...(known.length ? known.map((c) => c.total ?? 0) : costs.map((c) => c.usd))));
  }
  let phase = '';
  /** while a course is written: which chapter, shown before every status */
  let prefix = '';
  const setPhase = (p: string) => { if (prefix + p !== phase) { phase = prefix + p; emit({ type: 'status', text: phase }); } };

  /** Shared streaming-JSON draft emitter used by both Claude Code and Antigravity ACP runs. */
  const makeDraftStreamer = (shown: { any: boolean }) => {
    let sent = '';
    /** how many streamed steps can be played, and the step count and closure it was worked out for */
    let ready = 0, playAt = '';
    /** throttle live sketch previews: last emit time and completed element count */
    let sketchAt = 0, sketchCount = 0;
    const trialSeen = new Set<string>();
    const trialOk = new Set<string>();
    let lastDraft: Answer | undefined;
    let lastClosed = false;
    let runDone = false;
    /** A draft of what has streamed. Only the playable steps go whole; the rest carry their text, so it stays small. */
    const draftOf = (d: Answer): Draft => ({
      mode: d.mode, title: d.title, subject: d.subject, crumbs: d.crumbs,
      steps: d.steps && [...compiledSteps(d.steps.slice(0, ready)), ...d.steps.slice(ready).map((st) => ({ text: st.text }))],
      ...(ready ? { ready } : {}),
    });
    /** Whether a streamed scene may play yet: a visual written as code first has to pass a trial, started here. */
    const canPlayDraft = (scene: Widget, count: number): boolean => {
      if (!trialsEnabled() || !isCodeVisual(scene)) return true;
      const w = compiled(scene);
      const key = `${w.kind}:${trialSource(w)}`;
      if (trialOk.has(key)) return true;
      if (!trialSeen.has(key)) {
        trialSeen.add(key);
        void tryVisual(w, count).then((found) => {
          if (found.length || runDone || !lastDraft?.steps) return;
          trialOk.add(key);
          const next = playableSteps(lastDraft.steps, lastClosed, canPlayDraft);
          if (next <= ready) return;
          ready = next;
          shown.any = true;
          emit({ type: 'partial', lesson: draftOf(lastDraft) });
        });
      }
      return false;
    };
    const push = (json: string) => {
      if (!json) return;
      const d = parsePartial(json) as (Answer & { suggestions?: unknown }) | undefined;
      if (!d) return;
      const steps = d.steps ?? [];
      // the steps are done once a field written after them has begun
      const sketching = 'sketches' in d || /"sketches"\s*:/.test(json);
      const closed = 'suggestions' in d || 'edits' in d;
      if (d.mode === 'chapter') {
        lastDraft = d;
        lastClosed = closed;
        const at = `${steps.length}|${closed}`;
        if (at !== playAt) { playAt = at; ready = Math.max(ready, playableSteps(steps, closed, canPlayDraft)); }
      } else ready = 0;
      const draft = draftOf(d);
      if (d.mode === 'text' || d.mode === 'retell') draft.text = streamingText(json) ?? d.text;
      // questions and a course plan arrive whole; only their title or opening line streams
      if (d.mode === 'ask') { draft.text = d.text; setPhase('正在想要先問你什麼…'); }
      if (d.mode === 'course') setPhase('正在規劃整課…');
      const sk = d.mode === 'chapter' && !ready ? streamingSketch(json) : undefined;
      const now = Date.now();
      const key = `${draft.mode}|${draft.title ?? ''}|${steps.length}|${ready}|${Math.floor((draft.text?.length ?? 0) / 12)}`;
      const baseChanged = (draft.title || draft.text || steps.length) && key !== sent;
      const sketchChanged = !!sk && sk.count > sketchCount && now - sketchAt >= 400;
      if (baseChanged || sketchChanged) {
        if (sk) {
          draft.sketching = sk.svg;
          if (sk.count > sketchCount) { sketchCount = sk.count; sketchAt = now; }
        }
        sent = key; shown.any = true;
        emit({ type: 'partial', lesson: draft });
      }
      const drawing = steps[steps.length - 1]?.scene;
      if (sketching) setPhase(d.mode === 'retell' ? '正在畫出你講的模型…' : '正在畫給你看…');
      else if (drawing || d.edits) setPhase(drawing?.kind === 'bubble-sort' ? '正在排好要比的數字…' : '正在畫給你看…');
      else if (draft.text) setPhase('正在回答…');
      else if (draft.steps?.length) setPhase('正在寫步驟…');
    };
    return { push, finish: () => { runDone = true; } };
  };

  /** Builds a prompt that instructs non-SDK backends to output valid JSON matching RESPONSE_SCHEMA. */
  const jsonPrompt = (prompt: string, resume: string | undefined) => {
    if (resume) {
      return `${prompt}\n\nRespond with ONLY a single valid JSON object matching the previously provided JSON Schema.`;
    }
    const schemaNote = [
      '# Output format',
      'Respond with ONLY a single valid JSON object matching this JSON Schema (no markdown commentary outside the JSON):',
      JSON.stringify(RESPONSE_SCHEMA),
    ].join('\n');
    return `${systemPrompt}\n\n${schemaNote}\n\n# Current request\n${prompt}`;
  };

  /** One run via `agy acp --stdio`. Returns the answer and usage. */
  const runAgy = async (prompt: string, resume: string | undefined, shown: { any: boolean }) => {
    const streamer = makeDraftStreamer(shown);
    try {
      setPhase('正在想怎麼教…');
      const res = await runAcpPrompt({
        cwd: process.cwd(),
        refs,
        addDirs,
        resume,
        model: model || undefined,
        prompt: jsonPrompt(prompt, resume),
        onSession: (id) => { sid = id; emit({ type: 'session', id, backend: 'agy' }); },
        onText: (_delta, acc) => streamer.push(streamingJsonSlice(acc)),
        onTool: (toolCall) => {
          const k = (toolCall.kind ?? '').toLowerCase();
          if (k === 'read' || k === 'search' || k === 'list') setPhase('正在讀資料…');
        },
        onRead: (p) => reads.add(shortPath(p, refs)),
      });
      model = res.model || model || 'agy';
      const parsed = extractJson(res.text);
      if (!parsed) throw new Error('agy acp 沒有回傳有效的 JSON 回答');
      return { answer: realBreaks(parsed) as unknown as Answer, cost: res.cost };
    } catch (e) {
      if (e instanceof AcpAuthError) throw new AccountError(AGY_LOGIN);
      throw e;
    } finally {
      streamer.finish();
    }
  };

  /** One run via `codex exec --json`. Returns the answer and usage. */
  const runCodex = async (prompt: string, resume: string | undefined, shown: { any: boolean }) => {
    const streamer = makeDraftStreamer(shown);
    try {
      setPhase('正在想怎麼教…');
      const res = await runCodexPrompt({
        cwd: process.cwd(),
        addDirs,
        resume,
        model: model || undefined,
        effort,
        prompt: jsonPrompt(prompt, resume),
        onSession: (id) => { sid = id; emit({ type: 'session', id, backend: 'codex' }); },
        onText: (text) => streamer.push(streamingJsonSlice(text)),
        onPhase: (p) => setPhase(p),
      });
      model = res.model || model || 'codex';
      const parsed = extractJson(res.text);
      if (!parsed) throw new Error('codex 沒有回傳有效的 JSON 回答');
      return { answer: realBreaks(parsed) as unknown as Answer, cost: res.cost };
    } catch (e) {
      if (e instanceof CodexAuthError) throw new AccountError(CODEX_LOGIN);
      throw e;
    } finally {
      streamer.finish();
    }
  };

  /** One run. Returns the answer and the run's cost; `shown` tells whether the learner saw any of it. */
  const run = async (prompt: string, resume: string | undefined, shown: { any: boolean }) => {
    if (backend === 'agy') return runAgy(prompt, resume, shown);
    if (backend === 'codex') return runCodex(prompt, resume, shown);
    let json = '';
    let block = '';
    const streamer = makeDraftStreamer(shown);
    const q = query({
      prompt,
      options: {
        systemPrompt,
        model,
        ...(effort ? { effort } : {}),
        ...(resume ? { resume } : {}),
        tools: refs.length ? [...REF_TOOLS, ...WEB_TOOLS] : [...WEB_TOOLS],
        mcpServers: { unfold },
        allowedTools: [...OWN_TOOLS, ...WEB_TOOLS],
        settingSources: [],
        // every tool call is a turn: reading a project, searching and reading pages, checking sums
        maxTurns: refs.length ? 56 : 32,
        ...(refs.length ? {
          additionalDirectories: addDirs,
          hooks: { PreToolUse: [{ matcher: REF_TOOLS.join('|'), hooks: [guard] }] },
          canUseTool: async (name: string, input: Record<string, unknown>) => {
            if (WEB_TOOLS.includes(name)) return { behavior: 'allow' as const, updatedInput: input };
            const t = REF_TOOLS.includes(name) ? refTarget(name, input, refs) : { deny: `${name} is not available` };
            return 'deny' in t ? { behavior: 'deny' as const, message: t.deny } : { behavior: 'allow' as const, updatedInput: input };
          },
        } : {}),
        includePartialMessages: true,
        outputFormat: { type: 'json_schema', schema: RESPONSE_SCHEMA },
        ...(process.env.UNFOLD_CLAUDE_PATH ? { pathToClaudeCodeExecutable: process.env.UNFOLD_CLAUDE_PATH } : {}),
      },
    });
    try {
      for await (const m of q as AsyncIterable<any>) {
        if (m.type === 'assistant' && m.error && ACCOUNT_ERRORS[m.error]) throw new AccountError(ACCOUNT_ERRORS[m.error]);
        if (m.type === 'system' && m.subtype === 'init') {
          if (m.model) model = m.model;
          if (m.session_id) { sid = m.session_id; emit({ type: 'session', id: m.session_id, backend: 'claude' }); }
        }
        if (m.type === 'stream_event') {
          const ev = m.event;
          if (ev?.type === 'message_start') setPhase('正在想怎麼教…');
          if (ev?.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
            block = ev.content_block.name ?? '';
            json = '';
            if (block === READ_TOOL) setPhase('正在看前面寫過的內容…');
            if (block === CALC_TOOL) setPhase('正在驗算數字…');
            if (block === PROGRESS_TOOL) setPhase('正在看你的學習紀錄…');
            if (block === WEB_SEARCH) setPhase('正在網路上查最新資料…');
            if (block === WEB_FETCH) setPhase('正在讀取網頁內容…');
            if (REF_TOOLS.includes(block)) setPhase(block === 'Read' ? '正在讀資料…' : block === 'Glob' ? '正在看資料夾裡有什麼…' : '正在資料裡搜尋…');
          }
          if (ev?.type === 'content_block_delta' && ev.delta?.type === 'input_json_delta' && (REF_TOOLS.includes(block) || WEB_TOOLS.includes(block))) {
            json += ev.delta.partial_json;
            continue;
          }
          if (ev?.type === 'content_block_stop' && block === WEB_SEARCH) {
            try {
              const inp = JSON.parse(json || '{}');
              if (typeof inp.query === 'string') setPhase(`正在網路上查「${inp.query.slice(0, 40)}」…`);
            } catch { /* the call itself is checked by Claude Code */ }
            block = '';
            continue;
          }
          if (ev?.type === 'content_block_stop' && block === WEB_FETCH) {
            try {
              const inp = JSON.parse(json || '{}');
              if (typeof inp.url === 'string') {
                const host = new URL(inp.url).hostname.replace(/^www\./, '');
                setPhase(`正在讀 ${host} 的內容…`);
              }
            } catch { /* the call itself is checked by Claude Code */ }
            block = '';
            continue;
          }
          if (ev?.type === 'content_block_stop' && REF_TOOLS.includes(block)) {
            try {
              const inp = JSON.parse(json || '{}');
              const where = typeof inp.file_path === 'string' ? shortPath(resolve(inp.file_path), refs) : typeof inp.path === 'string' ? shortPath(resolve(inp.path), refs) : '';
              if (block === 'Read' && where) setPhase(`正在讀 ${where}…`);
              else if (block === 'Grep' && typeof inp.pattern === 'string') setPhase(`正在搜尋「${inp.pattern.slice(0, 40)}」…`);
              else if (block === 'Glob' && where) setPhase(`正在看 ${where} 裡有什麼…`);
            } catch { /* a call that does not parse is refused by Claude Code itself */ }
            block = '';
            continue;
          }
          if (ev?.type === 'content_block_delta' && ev.delta?.type === 'input_json_delta' && !OWN_TOOLS.includes(block)) {
            json += ev.delta.partial_json;
            streamer.push(json);
          }
        }
        if (m.type === 'result') {
          if (m.subtype === 'success' && m.structured_output) {
            const u = m.usage ?? {};
            const total = m.total_cost_usd ?? 0;
            const before = resume ? spent.get(resume) ?? 0 : 0;
            if (sid) spent.set(sid, total);
            const cost: Cost = {
              // below the earlier total, the session had not saved one: this is the run's own cost
              usd: total >= before ? total - before : total,
              session: sid, total,
              input: u.input_tokens ?? 0, output: u.output_tokens ?? 0,
              cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0,
            };
            return { answer: realBreaks(m.structured_output) as Answer, cost };
          }
          throw new Error(`generation failed: ${m.subtype}${m.errors ? ' ' + JSON.stringify(m.errors) : ''}`);
        }
      }
      throw new Error('generation ended without a result');
    } finally {
      streamer.finish();
    }
  };

  /** Runs browser trials for the given code visuals while showing status to the learner. */
  const runTrials = async (targets: TrialTarget[]): Promise<string[]> => {
    if (!targets.length || !trialsEnabled()) return [];
    setPhase('正在試跑畫面…');
    const out: string[] = [];
    for (const t of targets) {
      const probs = await tryVisual(t.widget, t.count);
      for (const p of probs) out.push(t.where + p);
    }
    return out;
  };

  /**
   * Converts an answer; when it has problems Claude can fix, asks once in the same session for a
   * corrected answer. The costs of both runs are added up. After the repair, static checks still
   * apply, while remaining trial problems are logged and shown rather than failing the lesson.
   */
  const settle = async <T,>(
    first: { answer: Answer; cost: Cost },
    convert: (a: Answer) => T,
    verify?: (v: T) => Promise<string[]>,
  ): Promise<{ value: T; cost: Cost }> => {
    const check = async (a: Answer, allowTrialIssues: boolean): Promise<T> => {
      const value = convert(a);
      if (!verify) return value;
      const issues = await verify(value);
      if (!issues.length) return value;
      if (allowTrialIssues) {
        console.error(`showing visual despite trial problems: ${issues.join('; ')}`);
        return value;
      }
      throw new Fixable(issues);
    };
    try {
      return { value: await check(first.answer, false), cost: first.cost };
    } catch (e) {
      if (!(e instanceof Fixable) || !sid) throw e;
      console.error(`repairing: ${e.message}`);
      setPhase('正在檢查並修正…');
      const fix = await run(`你剛才的回答有這些問題，學生還沒看到它：\n- ${e.issues.join('\n- ')}\n請修正後重新輸出完整的回答（同樣的 mode，內容不變，只修正問題）。`, sid, { any: false });
      const c = fix.cost, p = first.cost;
      const value = await check(fix.answer, true);
      return { value, cost: { ...c, usd: p.usd + c.usd, input: p.input + c.input, output: p.output + c.output, cacheRead: p.cacheRead + c.cacheRead, cacheWrite: p.cacheWrite + c.cacheWrite } };
    }
  };

  /**
   * Writes the course's chapters from `from` on, in the current session; `first`, when given, runs
   * the first of them (to resume or rebuild a session).
   */
  const writeCourse = async (course: Course, from: number, written: number, first?: (prompt: string) => ReturnType<typeof run>) => {
    const n = course.outline.length;
    for (let k = from; k < n; k++) {
      prefix = `第 ${k + 1} / ${n} 章 · `;
      setPhase('正在想怎麼教…');
      const r = k === from && first ? await first(chapterAsk(course, k)) : await run(chapterAsk(course, k), sid, { any: false });
      const settled = await settle(r, toLesson, (v) => runTrials(trialScenes(v.steps)));
      const value = sourced(settled.value), cost = settled.cost;
      written++;
      const next = k + 1 < n ? { question: course.outline[k + 1].goal, at: written - 1 } : undefined;
      if (k === 0) emit({ type: 'lesson', lesson: value, model, cost, next });
      else emit({ type: 'part', part: { question: course.outline[k].goal, mode: 'chapter', course: true, lesson: value, suggestions: value.suggestions }, model, cost, next });
    }
  };

  /** Plays out how a new lesson starts. */
  const begin = async (first: { answer: Answer; cost: Cost }, mayAsk: boolean) => {
    const { value, cost } = await settle(first, (a) => toStart(a, mayAsk), (v) => v.kind === 'lesson' ? runTrials(trialScenes(v.lesson.steps)) : Promise.resolve([]));
    if (value.kind === 'ask') { reads.clear(); return emit({ type: 'ask', ask: value.ask, model, cost }); }
    if (value.kind === 'lesson') return emit({ type: 'lesson', lesson: sourced(value.lesson), model, cost });
    // what was read to plan the course counts toward its first chapter
    emit({ type: 'outline', course: value.course, model, cost });
    await writeCourse(value.course, 0, 0);
  };

  if (!rec) {
    const wish = req.askFirst ? '\n（學生打開了「先問我」：這次先用 "ask" 問清楚再教。）' : '';
    const attachedFiles = refs.filter((r) => !isDirPath(r));
    const fileNote = attachedFiles.length
      ? `\n附上的檔案／圖片（請先用 Read 查看）：\n${attachedFiles.map((f) => `- ${f}`).join('\n')}`
      : '';
    const past = process.env.UNFOLD_LESSONS_DIR ? pastLessons(readLibrary(process.env.UNFOLD_LESSONS_DIR)) : '';
    const pastNote = past ? `\n（學生上過的課，新到舊：${past}。有和這一課相關的，先用 get_progress 的 "all" 看他學過什麼、錯在哪，再決定怎麼教；都無關就不用查。）` : '';
    await begin(await run(`新的一課。學生問：${req.question}${fileNote}${pastNote}${wish}`, undefined, { any: false }), true);
    return;
  }

  // Resumes the lesson's session, or starts a new one from `fresh()` when it cannot be resumed.
  const resumeOr = async (prompt: string, fresh: () => string) => {
    if (rec.session && (rec.backend ?? 'claude') === backend) {
      const shown = { any: false };
      try {
        return await run(prompt, rec.session, shown);
      } catch (e) {
        // A session Claude Code no longer has (or one that broke) starts over from the outline,
        // unless the learner already saw part of this answer.
        if (shown.any || e instanceof AccountError) throw e;
        console.error(`resume failed, starting a new session: ${e instanceof Error ? e.message : e}`);
        setPhase('正在重新讀這一課…');
      }
    }
    return run(fresh(), undefined, { any: false });
  };

  if (req.answers) {
    const reply = answersText(rec.ask, req.answers);
    const asked = rec.ask ? `你先問了學生：\n${rec.ask.questions.map((q) => `- ${q.text}（${q.options.join('／')}）`).join('\n')}\n` : '';
    await begin(await resumeOr(reply, () => `新的一課。學生問：${rec.question}\n${asked}${reply}`), false);
    return;
  }

  if (req.course) {
    const course = rec.course;
    const from = courseWritten(rec);
    if (!course || from >= course.outline.length) throw new Error('這一課沒有還沒寫的章節');
    // a resumed session only needs the next chapter asked; a new one first reads the lesson so far
    const plan = course.outline.map((c, k) => `${k + 1}. ${c.title}：${c.goal}`).join('\n');
    const intro = `這是一堂整課「${course.title}」，你在新的對話裡接手，接下來會一章一章寫下去。課綱：\n${plan}\n\n已經寫好的內容（步驟前的「畫面-步驟」是第幾個畫面、畫面裡的第幾步，畫面用的步驟編號從 0 開始）：\n\n${outline(chs)}${aside(rec)}`;
    await writeCourse(course, from, chs.length, (p) => resumeOr(p, () => `${intro}\n\n${p}`));
    return;
  }

  if (req.regenerate) {
    const { chapter, replacePart, instruction } = req.regenerate;
    const target = chs[chapter];
    if (!target) throw new Error(`找不到第 ${chapter + 1} 章`);
    setPhase('正在重新寫這一章…');
    const note = instruction?.trim() ? `\n學生的調整要求：${instruction.trim()}` : '';
    const askRegen = `學生希望重新生成第 ${chapter + 1} 章「${target.title}」（原本的問題／目標：${target.question}）。${note}\n請用 "chapter" 重新寫一次這一章，換個更清楚的講法或更好的互動視覺；不要重複其他章節已經講過的內容。`;
    const freshRegen = `這是一堂已經在上的課，你在新的對話裡接手。以下是到目前為止的內容：\n\n${outline(chs)}${aside(rec)}\n\n${askRegen}`;
    const result = await resumeOr(askRegen, () => freshRegen);
    const { value, cost } = await settle(result, toLesson, (v) => runTrials(trialScenes(v.steps)));
    emit({ type: 'replace', replacePart, lesson: sourced(value), model, cost });
    return;
  }

  const freshWith = (ask: string) => `這是一堂已經在上的課，你在新的對話裡接手。以下是到目前為止的內容（步驟前的「畫面-步驟」是第幾個畫面、畫面裡的第幾步，畫面用的步驟編號從 0 開始）：\n\n${outline(chs)}${aside(rec)}\n\n要看某一章現在的完整視覺與步驟，用 read_chapter。\n\n${ask}`;

  if (req.note) {
    const note = rec.notes?.find((n) => n.id === req.note);
    if (!note) throw new Error('找不到這則旁註');
    const it = noteItem(chs, note);
    const from = it ? `第 ${it.chapter + 1} 章「${chs[it.chapter].title}」的這一段：「${it.text}」` : '課文裡';
    const place = note.start == null ? `${it ? `第 ${it.chapter + 1} 章這一步的畫面上（旁白：「${it.text}」）` : '畫面上'}` : from;
    // only this note's own earlier questions: the rest are already in the session
    const talked = (note.talk ?? []).map((t) => `學生：${t.q}\n你：${t.a}`).join('\n');
    const ask = `（旁註）學生在${place}選了「${note.quote}」。${talked ? `\n這則旁註先前的對話：\n${talked}` : ''}\n學生問：${req.question}\n用 "text" 簡短回答這幾個字就好，不要打斷課文。`;
    const { value, cost } = await settle(await resumeOr(ask, () => freshWith(ask)), toTurn);
    emit({ type: 'note', note: note.id, turn: sourced({ q: req.question, ...value }), model, cost });
    return;
  }

  if (req.retell) {
    const ch = chs[at];
    const before = (rec.retells ?? []).filter((r) => r.part === ch.part).length;
    const ask = `學生蓋住內容，用自己的話講第 ${at + 1} 章「${ch.title}」${before ? `（第 ${before + 1} 次講）` : ''}：\n「${req.question}」\n用 "retell" 回答：先照他說的畫出他腦中的模型，再視需要畫修正後的。`;
    const { value, cost } = await settle(await resumeOr(ask, () => freshWith(ask)), toRetell);
    emit({ type: 'retell', retell: { part: ch.part, said: req.question, ...value }, model, cost });
    return;
  }

  const quoteNote = req.quote?.trim() ? `\n學生選取並引用了這段內容來問：「${req.quote.trim()}」` : '';
  const newFilesNote = req.newRefs?.length
    ? `\n學生這次附上了以下檔案／圖片，請先用 Read 檢視：\n${req.newRefs.map((p) => `- ${p}`).join('\n')}`
    : '';
  const ask = `${where(chs, at, req.step, rec.quiz, rec.review)}${quoteNote}${newFilesNote}\n學生追問：${req.question}`;
  const result = await resumeOr(ask, () => freshWith(ask));
  const { value, cost } = await settle(
    result,
    (a) => toPart(a, req.question, chs, at),
    (v) => v.mode === 'chapter' && v.lesson
      ? runTrials(trialScenes(v.lesson.steps))
      : v.mode === 'extend' && v.steps
        ? runTrials(trialScenes(v.steps, extendBase(chs, at, v.edited)))
        : Promise.resolve([]),
  );
  emit({ type: 'part', part: value.lesson ? { ...value, lesson: sourced(value.lesson) } : sourced(value), model, cost });
}

/** Claude Code's web tools, offered in every lesson for current facts and real-world articles. */
const WEB_SEARCH = 'WebSearch';
const WEB_FETCH = 'WebFetch';
const WEB_TOOLS = [WEB_SEARCH, WEB_FETCH];

/** Problems with the learner's Claude account: retrying or a new session cannot fix them. */
class AccountError extends Error {}
const LOGIN = 'Claude Code 還沒登入：在終端機執行 claude，用 /login 登入後再試一次';
const AGY_LOGIN = 'Antigravity CLI 還沒登入：在終端機執行 agy login（或 agy acp --login）後再試一次';
const CODEX_LOGIN = 'Codex CLI 還沒登入：在終端機執行 codex login 後再試一次';
const ACCOUNT_ERRORS: Record<string, string> = {
  authentication_failed: LOGIN,
  oauth_org_not_allowed: '這個 Claude 帳號的組織不允許使用 Claude Code',
  account_on_hold: '這個 Claude 帳號目前被暫停',
  verification_required: 'Claude 帳號需要先完成驗證：在終端機執行 claude 照提示操作',
  billing_error: 'Claude 帳號的付款或用量有問題，請到 claude.ai 確認',
};

/** What the learner sees for a failure: account problems in plain words, anything else as it came. */
function explain(e: unknown): string {
  if (e instanceof AccountError) return e.message;
  const msg = e instanceof Error ? e.message : String(e);
  if (/not logged in|please run \/login|invalid api key|authentication_failed|\b401\b/i.test(msg)) return LOGIN;
  return msg;
}

main().catch((e) => {
  emit({ type: 'error', message: explain(e) });
  process.exitCode = 1;
}).finally(() => {
  closeTrials();
});
