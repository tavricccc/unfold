// The learning portfolio (學習歷程) report: what the learner studied, what they asked and how the
// quizzes went, as one self-contained HTML file they can open in a browser, fill in and print to
// PDF. Pure: it takes stored lessons and returns a string, so the app, remote devices and the
// checks all build the same report.
import katex from 'katex';
import { chaptersOf, itemsOf, modeOf } from './chapters';
import { SUBJECT_LABEL, type LessonRecord, type Mode, type QuizEntry, type QuizSpec, type Subject } from './lesson';
import { parseRich, type RichToken } from './rich';

/** One quiz question as the learner left it. */
export interface QuizResult {
  prompt: string;
  options: string[];
  answer: number[];
  explanation: string;
  /** the options picked when the answer was checked; empty when the question was never checked */
  picked: number[];
  checked: boolean;
  ok: boolean;
}

export interface QuizSummary {
  title?: string;
  /** 0-based chapter the quiz is in */
  chapter: number;
  questions: QuizResult[];
}

export interface FollowUp {
  question: string;
  mode: Mode;
  /** 0-based chapter it was asked in (a new chapter: the chapter it opened) */
  chapter: number;
  quote?: string;
}

export interface LessonSummary {
  id: string;
  title: string;
  subject: Subject;
  createdAt: number;
  question: string;
  /** what Claude asked before teaching and what the learner answered */
  answers: { question: string; answer: string }[];
  chapters: { title: string; question: string; planned: boolean; followUp: boolean }[];
  followUps: FollowUp[];
  quizzes: QuizSummary[];
  /** reference files read to write it, relative to their folder */
  sources: string[];
  /** how far the learner read: the item they are on (1-based) out of all items */
  read: number;
  total: number;
  done: boolean;
}

export interface Totals {
  lessons: number;
  chapters: number;
  followUps: number;
  /** quiz questions the learner checked, and how many of those were right */
  answered: number;
  correct: number;
  /** quiz questions in the lessons, checked or not */
  questions: number;
  finished: number;
  subjects: { subject: Subject; count: number }[];
  from?: number;
  to?: number;
}

/** What one stored lesson comes to for the report; null when it has nothing to show yet. */
export function summarize(r: LessonRecord): LessonSummary | null {
  if (!r.lesson) return null;
  const chs = chaptersOf(r);
  if (!chs.length) return null;
  const total = itemsOf(chs).length;

  const followUps: FollowUp[] = [];
  let chapter = 0;
  (r.more ?? []).forEach((p) => {
    const mode = modeOf(p);
    if (mode === 'chapter' && p.lesson) chapter++;
    if (p.course) return;
    const at = mode === 'chapter' ? chapter : Math.min(p.at ?? chapter, chapter);
    followUps.push({ question: p.question, mode, chapter: at, ...(p.quote ? { quote: p.quote } : {}) });
  });

  // every quiz scene, with what was saved for it; a scene kept twice (an edit that left the quiz as
  // it was) is listed once, with the answers of whichever copy has them
  const quizzes: QuizSummary[] = [];
  const seen = new Map<string, QuizSummary>();
  const saved = r.quiz ?? {};
  chs.forEach((ch, c) => {
    ch.versions.forEach((w, v) => {
      if (w.kind !== 'quiz' || !w.quiz?.questions?.length) return;
      const state = saved[`${c}-${v}`] ?? {};
      const sig = `${c}:${JSON.stringify(w.quiz.questions.map((q) => [q.id, q.prompt]))}`;
      const prev = seen.get(sig);
      const results = quizResults(w.quiz, state);
      if (prev) {
        prev.questions = prev.questions.map((q, n) => (q.checked ? q : results[n] ?? q));
        return;
      }
      const s: QuizSummary = { ...(w.quiz.title ? { title: w.quiz.title } : {}), chapter: c, questions: results };
      seen.set(sig, s);
      quizzes.push(s);
    });
  });

  const sources = [...new Set([
    ...(r.lesson.sources ?? []),
    ...(r.more ?? []).flatMap((p) => [...(p.sources ?? []), ...(p.lesson?.sources ?? [])]),
  ])];

  const read = Math.min(Math.max(r.step, 0) + 1, total);
  return {
    id: r.id,
    title: r.customTitle?.trim() || r.lesson.title,
    subject: r.lesson.subject,
    createdAt: r.createdAt,
    question: r.question,
    answers: (r.answers ?? []).filter((a) => a.answer.trim()),
    chapters: chs.map((ch, c) => ({ title: ch.title, question: ch.question, planned: !!ch.planned, followUp: c > 0 && !ch.planned })),
    followUps,
    quizzes,
    sources,
    read,
    total,
    done: total > 0 && read >= total,
  };
}

function quizResults(quiz: QuizSpec, state: Record<string, QuizEntry>): QuizResult[] {
  return quiz.questions.map((q) => {
    const e = state[q.id];
    const checked = !!e?.checked;
    return {
      prompt: q.prompt,
      options: q.options,
      answer: q.answer,
      explanation: q.explanation,
      picked: checked ? e.picked : [],
      checked,
      ok: checked && !!e.ok,
    };
  });
}

export function totals(list: LessonSummary[]): Totals {
  const bySubject = new Map<Subject, number>();
  for (const l of list) bySubject.set(l.subject, (bySubject.get(l.subject) ?? 0) + 1);
  const qs = list.flatMap((l) => l.quizzes.flatMap((q) => q.questions));
  const times = list.map((l) => l.createdAt).filter((t) => t > 0);
  return {
    lessons: list.length,
    chapters: list.reduce((n, l) => n + l.chapters.length, 0),
    followUps: list.reduce((n, l) => n + l.followUps.length, 0),
    answered: qs.filter((q) => q.checked).length,
    correct: qs.filter((q) => q.ok).length,
    questions: qs.length,
    finished: list.filter((l) => l.done).length,
    subjects: [...bySubject].map(([subject, count]) => ({ subject, count })).sort((a, b) => b.count - a.count),
    ...(times.length ? { from: Math.min(...times), to: Math.max(...times) } : {}),
  };
}

// ---------- HTML ----------

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Lesson text with **bold**, `code` and $math$ (as MathML, so the file needs no fonts or scripts). */
export function richHtml(text: string): string {
  const walk = (tokens: RichToken[]): string => tokens.map((t) => {
    if (t.type === 'text') return esc(t.text);
    if (t.type === 'code') return `<code>${esc(t.text)}</code>`;
    if (t.type === 'bold') return `<b>${walk(t.children)}</b>`;
    return katex.renderToString(t.tex, { output: 'mathml', displayMode: t.display, throwOnError: false, strict: false });
  }).join('');
  return walk(parseRich(text));
}

const pad = (n: number) => String(n).padStart(2, '0');
/** A date as Taiwanese school documents write it: 2026/12/10. */
export const day = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
};

const MODE_LABEL: Record<Mode, string> = { chapter: '開了新章節', extend: '延伸這一章', text: '文字回答' };
const LETTERS = 'ABCDEFGHIJKLMNOP';
const picks = (idx: number[]) => idx.length ? idx.map((i) => LETTERS[i] ?? String(i + 1)).join('、') : '—';
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

const STYLE = `
:root{--ink:#1f3038;--ink2:#46575f;--ink3:#66767e;--line:#dbe3e7;--soft:#f0f4f6;--acc:#0d7480;--acc-soft:#dcedef;--bad:#b3261e;--bad-soft:#f8e1e1}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:#e4eaed;color:var(--ink);font:15px/1.75 "Instrument Sans","Microsoft JhengHei","PingFang TC","Noto Sans TC",system-ui,sans-serif}
.doc{max-width:820px;margin:32px auto;background:#fff;padding:56px 64px;border-radius:14px}
h1{font-size:30px;line-height:1.3;margin:0 0 4px;letter-spacing:.01em}
h2{font-size:22px;line-height:1.4;margin:6px 0 14px}
h3{font-size:14px;letter-spacing:.06em;color:var(--ink3);margin:26px 0 8px;font-weight:600}
.kicker{color:var(--acc);font-weight:600;letter-spacing:.08em;font-size:13px;margin:0 0 10px}
.scope{font-size:17px;color:var(--ink2);margin:0}
.meta{color:var(--ink3);font-size:13px;margin:6px 0 0}
.who{margin:22px 0 0;display:grid;grid-template-columns:auto 1fr;gap:8px 12px;align-items:end;font-size:14px;color:var(--ink2)}
.who [contenteditable]{border-bottom:1px solid var(--line);min-height:1.6em;outline:none;color:var(--ink)}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:var(--line);border:1px solid var(--line);border-radius:10px;overflow:hidden;margin:28px 0 10px}
.stats div{background:#fff;padding:14px 16px}
.stats b{display:block;font-size:26px;line-height:1.2;font-variant-numeric:tabular-nums}
.stats span{font-size:12.5px;color:var(--ink3)}
.subjects{font-size:13.5px;color:var(--ink2);margin:8px 0 0}
.hint{margin:22px 0 0;padding:12px 14px;background:var(--acc-soft);border-radius:8px;font-size:13.5px;color:#0a5d67}
.toc{margin:34px 0 0;padding:0;list-style:none;border-top:1px solid var(--line)}
.toc li{display:flex;gap:12px;padding:9px 0;border-bottom:1px solid var(--line);font-size:14.5px}
.toc a{color:var(--ink);text-decoration:none;flex:1}
.toc .d{color:var(--ink3);font-variant-numeric:tabular-nums;font-size:13px}
.lesson{margin-top:56px;padding-top:36px;border-top:2px solid var(--ink)}
.lhead{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;font-size:13px;color:var(--ink3)}
.tag{background:var(--acc-soft);color:#0a5d67;padding:1px 10px;border-radius:99px;font-weight:600}
.start{background:var(--soft);border-radius:8px;padding:12px 16px;margin:0}
.start small{display:block;color:var(--ink3);font-size:12px;letter-spacing:.06em}
ol,ul{margin:0;padding-left:1.4em}
li{margin:3px 0}
.note{color:var(--ink3);font-size:13.5px}
.mode{display:inline-block;margin-left:8px;font-size:12px;color:var(--ink3);border:1px solid var(--line);border-radius:99px;padding:0 8px;vertical-align:1px}
blockquote{margin:4px 0 6px;padding:2px 12px;border-left:3px solid var(--line);color:var(--ink2);font-size:13.5px}
.quiz{margin:10px 0 16px}
.quiz p{margin:0 0 6px;font-size:14px}
.quiz p span{color:var(--ink3)}
table{width:100%;border-collapse:collapse;font-size:13.5px}
th,td{text-align:left;vertical-align:top;padding:8px 8px;border-bottom:1px solid var(--line)}
th{font-weight:600;color:var(--ink3);font-size:12px;letter-spacing:.04em}
td.c{white-space:nowrap;font-variant-numeric:tabular-nums}
.ok{color:var(--acc);font-weight:600}
.no{color:var(--bad);font-weight:600}
.skip{color:var(--ink3)}
.opts{margin:4px 0 0;padding:0;list-style:none;color:var(--ink2);font-size:12.5px}
.why{margin-top:6px;font-size:12.5px;color:var(--ink2);background:var(--soft);border-radius:6px;padding:6px 10px}
.reflect{min-height:7.5em;border:1px solid var(--line);border-radius:8px;padding:10px 14px;outline:none;white-space:pre-wrap;background:repeating-linear-gradient(#fff,#fff 1.74em,var(--line) 1.74em,var(--line) calc(1.74em + 1px));line-height:1.75em}
.reflect:empty::before{content:attr(data-placeholder);color:var(--ink3)}
code{font-family:"DM Mono",Consolas,ui-monospace,monospace;font-size:.92em;background:var(--soft);padding:0 4px;border-radius:4px}
math{font-size:1.05em}
footer{margin-top:56px;padding-top:16px;border-top:1px solid var(--line);font-size:12.5px;color:var(--ink3)}
@media (max-width:640px){.doc{margin:0;border-radius:0;padding:28px 20px}.stats{grid-template-columns:repeat(2,1fr)}}
@media print{
  @page{size:A4;margin:16mm 15mm}
  body{background:#fff;font-size:11pt}
  .doc{margin:0;padding:0;max-width:none;border-radius:0}
  .noprint{display:none}
  .lesson{break-before:page;margin-top:0;border-top:none;padding-top:0}
  .reflect:empty::before{content:""}
  tr,.quiz p,.start{break-inside:avoid}
  a{color:inherit;text-decoration:none}
}`;

function lessonHtml(l: LessonSummary, n: number): string {
  const out: string[] = [];
  const progress = l.done ? '已讀完' : `讀到 ${pct(l.read, l.total)}%`;
  out.push(`<section class="lesson" id="l${n}">`);
  out.push(`<div class="lhead"><span class="tag">${esc(SUBJECT_LABEL[l.subject] ?? '其他')}</span><span>${day(l.createdAt)}</span><span>${l.chapters.length} 章 · ${progress}</span></div>`);
  out.push(`<h2>${richHtml(l.title)}</h2>`);
  out.push(`<p class="start"><small>我一開始問的</small>${richHtml(l.question)}</p>`);

  if (l.answers.length) {
    out.push('<h3>開始前的釐清</h3><ul>');
    for (const a of l.answers) out.push(`<li>${richHtml(a.question)}：<b>${richHtml(a.answer)}</b></li>`);
    out.push('</ul>');
  }

  out.push('<h3>學習內容</h3><ol>');
  for (const c of l.chapters) {
    const from = c.followUp && c.question ? ` <span class="note">（從我的提問展開）</span>` : '';
    out.push(`<li>${richHtml(c.title)}${from}</li>`);
  }
  out.push('</ol>');

  out.push('<h3>我的提問</h3>');
  if (l.followUps.length) {
    out.push('<ol>');
    for (const f of l.followUps) {
      const quote = f.quote ? `<blockquote>${richHtml(f.quote)}</blockquote>` : '';
      out.push(`<li>${richHtml(f.question)}<span class="mode">第 ${f.chapter + 1} 章 · ${MODE_LABEL[f.mode]}</span>${quote}</li>`);
    }
    out.push('</ol>');
  } else {
    out.push('<p class="note">這堂課沒有追問。</p>');
  }

  if (l.quizzes.length) {
    out.push('<h3>隨堂測驗</h3>');
    for (const q of l.quizzes) {
      const done = q.questions.filter((x) => x.checked);
      const right = done.filter((x) => x.ok).length;
      const score = done.length ? `答對 ${right} / ${done.length}` : '還沒作答';
      out.push(`<div class="quiz"><p><b>${richHtml(q.title || '測驗')}</b> <span>· 第 ${q.chapter + 1} 章 · ${score}</span></p>`);
      out.push('<table><thead><tr><th>題目</th><th>我的答案</th><th>正確答案</th><th>結果</th></tr></thead><tbody>');
      for (const x of q.questions) {
        const opts = x.options.map((o, i) => `<li>${LETTERS[i] ?? i + 1}. ${richHtml(o)}</li>`).join('');
        const why = x.checked && !x.ok && x.explanation ? `<div class="why">${richHtml(x.explanation)}</div>` : '';
        const result = !x.checked ? '<span class="skip">未作答</span>' : x.ok ? '<span class="ok">答對</span>' : '<span class="no">答錯</span>';
        out.push(`<tr><td>${richHtml(x.prompt)}<ul class="opts">${opts}</ul>${why}</td><td class="c">${picks(x.picked)}</td><td class="c">${picks(x.answer)}</td><td class="c">${result}</td></tr>`);
      }
      out.push('</tbody></table></div>');
    }
  }

  if (l.sources.length) {
    out.push('<h3>參考的資料</h3><ul>');
    for (const s of l.sources) out.push(`<li><code>${esc(s)}</code></li>`);
    out.push('</ul>');
  }

  out.push('<h3>心得與反思</h3>');
  out.push('<div class="reflect" contenteditable="true" data-placeholder="點這裡寫下：我學到了什麼、哪裡卡住、接下來還想弄懂什麼。"></div>');
  out.push('</section>');
  return out.join('\n');
}

export interface ReportOptions {
  /** what was exported, e.g. 全部課程, a folder's name or one lesson's title */
  scope: string;
  /** when it was exported (defaults to now) */
  now?: number;
}

/** The whole report for these lessons, oldest first, as one HTML file. */
export function portfolioHtml(records: LessonRecord[], opts: ReportOptions): string {
  const list = records
    .map(summarize)
    .filter((l): l is LessonSummary => !!l)
    .sort((a, b) => a.createdAt - b.createdAt);
  const t = totals(list);
  const now = opts.now ?? Date.now();
  const span = t.from != null && t.to != null
    ? (day(t.from) === day(t.to) ? day(t.from) : `${day(t.from)} – ${day(t.to)}`)
    : '';
  const quizCell = t.answered
    ? `<b>${pct(t.correct, t.answered)}%</b><span>測驗答對（${t.correct} / ${t.answered} 題）</span>`
    : `<b>—</b><span>${t.questions ? `測驗 ${t.questions} 題，還沒作答` : '沒有測驗'}</span>`;
  const subjects = t.subjects.map((s) => `${esc(SUBJECT_LABEL[s.subject] ?? '其他')} ${s.count}`).join(' · ');

  const body: string[] = [];
  body.push('<header>');
  body.push('<p class="kicker">UNFOLD 學習歷程紀錄</p>');
  body.push(`<h1>${esc(opts.scope)}</h1>`);
  body.push(`<p class="meta">${span ? `學習期間 ${span} · ` : ''}匯出於 ${day(now)}</p>`);
  body.push('<div class="who"><span>姓名</span><div contenteditable="true"></div><span>班級／座號</span><div contenteditable="true"></div></div>');
  body.push('<div class="stats">');
  body.push(`<div><b>${t.lessons}</b><span>堂課（${t.finished} 堂讀完）</span></div>`);
  body.push(`<div><b>${t.chapters}</b><span>個章節</span></div>`);
  body.push(`<div><b>${t.followUps}</b><span>次追問</span></div>`);
  body.push(`<div>${quizCell}</div>`);
  body.push('</div>');
  if (subjects) body.push(`<p class="subjects">科目：${subjects}</p>`);
  body.push('<p class="hint noprint">姓名、班級和每堂課最後的「心得與反思」可以直接點進去打字。寫好後按 Ctrl+P（Mac 是 ⌘P），目的地選「另存為 PDF」，就能上傳到學習歷程檔案。</p>');
  body.push('</header>');

  if (list.length > 1) {
    body.push('<ol class="toc">');
    list.forEach((l, n) => body.push(`<li><a href="#l${n + 1}">${richHtml(l.title)}</a><span class="d">${day(l.createdAt)}</span></li>`));
    body.push('</ol>');
  }
  if (!list.length) body.push('<p class="note">這裡還沒有寫好的課程。</p>');
  list.forEach((l, n) => body.push(lessonHtml(l, n + 1)));
  body.push('<footer>課程內容由 AI 家教（Claude，透過 Unfold）依我的提問生成；提問、測驗作答與閱讀進度由 Unfold 自動記錄。</footer>');

  return [
    '<!doctype html>',
    '<html lang="zh-Hant">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    // the file runs no scripts and loads nothing: everything it shows is in it
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`,
    `<title>學習歷程紀錄 · ${esc(opts.scope)}</title>`,
    `<style>${STYLE}</style>`,
    '</head>',
    '<body><main class="doc">',
    body.join('\n'),
    '</main></body>',
    '</html>',
  ].join('\n');
}

/** A file name for the report: 學習歷程_<scope>_<date>.html, without characters Windows refuses. */
export function reportFileName(scope: string, now = Date.now()): string {
  const safe = scope.replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || '課程';
  return `學習歷程_${safe}_${day(now).replace(/\//g, '')}.html`;
}
