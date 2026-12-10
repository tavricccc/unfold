// The learning-portfolio report: what a stored lesson comes to (chapters, follow-ups, quiz results)
// and the HTML built from it.
import { portfolioHtml, reportFileName, richHtml, summarize, totals } from '../src/report.ts';
import type { LessonRecord, Step, Widget } from '../src/lesson.ts';

let bad = 0;
const eq = (what: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); }
};
const ok = (what: string, cond: boolean) => { if (!cond) { bad++; console.log(`FAIL: ${what}`); } };

const quiz: Widget = {
  kind: 'quiz',
  quiz: {
    title: '導數檢核',
    questions: [
      { id: 'q1', prompt: '$f\'(a)$ 是什麼？', options: ['切線斜率', '面積'], answer: [0], explanation: '割線收斂成切線。' },
      { id: 'q2', prompt: '哪些一定對？', options: ['水平切線', '一定是極值', '瞬時變化率為 0'], answer: [0, 2], explanation: '$x^3$ 在 0 不是極值。' },
      { id: 'q3', prompt: '還沒做的題目', options: ['是', '否'], answer: [1], explanation: '—' },
    ],
  },
};
const points: Widget = { kind: 'points', points: { items: [{ id: 'a', title: 'A' }] } };
const steps = (n: string, scene: Widget): Step[] => [{ text: `${n}0`, scene }, { text: `${n}1` }];

const rec: LessonRecord = {
  id: 'a', question: '導數是什麼 <script>alert(1)</script>', status: 'ready', createdAt: Date.UTC(2026, 10, 2, 4), step: 3,
  customTitle: '我的導數筆記',
  lesson: { title: '導數入門', subject: 'math', crumbs: [], steps: steps('a', points), suggestions: [], sources: ['notes/ch1.md'] },
  answers: [{ question: '你的程度？', answer: '高二' }, { question: '想看圖嗎？', answer: '' }],
  more: [
    { question: '第二章：練習', course: true, mode: 'chapter', lesson: { title: '練習', subject: 'math', crumbs: [], steps: steps('b', quiz), suggestions: [] } },
    { question: '為什麼 x³ 在 0 不是極值？', mode: 'text', at: 1, text: '因為…', quote: '一定是極值' },
    // an extend that keeps the quiz as it was: the same quiz, listed once
    { question: '再出一題', mode: 'extend', at: 1, steps: [{ text: 'c0' }], edited: quiz },
    { question: '那積分呢？', mode: 'chapter', lesson: { title: '積分', subject: 'math', crumbs: [], steps: steps('d', points), suggestions: [] } },
  ],
  quiz: {
    // saved on the extended copy of the quiz scene (chapter 1, version 1)
    '1-1': {
      q1: { picked: [0], checked: true, ok: true },
      q2: { picked: [0, 1], checked: true, ok: false },
      q3: { picked: [0], checked: false, ok: false },
    },
  },
};

const s = summarize(rec)!;
eq('title prefers the learner\'s', s.title, '我的導數筆記');
eq('chapters', s.chapters.map((c) => [c.title, c.planned, c.followUp]), [['導數入門', false, false], ['練習', true, false], ['積分', false, true]]);
eq('follow-ups skip planned chapters', s.followUps.map((f) => [f.question, f.mode, f.chapter]), [
  ['為什麼 x³ 在 0 不是極值？', 'text', 1], ['再出一題', 'extend', 1], ['那積分呢？', 'chapter', 2],
]);
eq('quote kept', s.followUps[0].quote, '一定是極值');
eq('blank answers dropped', s.answers.length, 1);
eq('one quiz', s.quizzes.length, 1);
eq('quiz chapter', s.quizzes[0].chapter, 1);
eq('quiz results', s.quizzes[0].questions.map((q) => [q.checked, q.ok, q.picked]), [[true, true, [0]], [true, false, [0, 1]], [false, false, []]]);
eq('sources', s.sources, ['notes/ch1.md']);
eq('progress', [s.read, s.total, s.done], [4, 8, false]);

const done = summarize({ ...rec, step: 99 })!;
eq('read to the end', [done.read, done.done], [8, true]);

const generating: LessonRecord = { id: 'g', question: '還在寫', status: 'generating', createdAt: 5, step: 0 };
eq('nothing written yet', summarize(generating), null);

const later: LessonRecord = {
  id: 'b', question: '光合作用', status: 'ready', createdAt: Date.UTC(2026, 11, 1, 4), step: 1,
  lesson: { title: '光合作用', subject: 'biology', crumbs: [], steps: steps('e', points), suggestions: [] },
};
const t = totals([s, summarize(later)!]);
eq('totals', [t.lessons, t.chapters, t.followUps, t.answered, t.correct, t.questions, t.finished], [2, 4, 3, 2, 1, 3, 1]);
eq('subjects', t.subjects, [{ subject: 'math', count: 1 }, { subject: 'biology', count: 1 }]);

const html = portfolioHtml([later, generating, rec], { scope: '全部課程', now: Date.UTC(2026, 11, 10, 4) });
ok('is a whole document', html.startsWith('<!doctype html>') && html.trimEnd().endsWith('</html>'));
ok('escapes what the learner typed', !html.includes('<script>') && html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
ok('runs no scripts', !/<script|\son[a-z]+="/i.test(html));
ok('math as MathML', html.includes('<math'));
ok('oldest lesson first', html.indexOf('我的導數筆記</h2>') < html.indexOf('光合作用</h2>'));
ok('skips lessons with nothing written', !html.includes('還在寫'));
ok('score in the summary', html.includes('50%') && html.includes('1 / 2 題'));
ok('wrong answer shows why', html.includes('不是極值') && html.includes('class="no"'));
ok('unanswered question marked', html.includes('未作答'));
ok('picked and correct letters', html.includes('A、B') && html.includes('A、C'));
ok('table of contents for several lessons', html.includes('class="toc"'));
ok('reflection space per lesson', (html.match(/class="reflect"/g) ?? []).length === 2);
ok('says the lessons were AI-written', html.includes('AI 家教'));
ok('mode labels', html.includes('文字回答') && html.includes('延伸這一章') && html.includes('開了新章節'));

const one = portfolioHtml([rec], { scope: '我的導數筆記' });
ok('no table of contents for one lesson', !one.includes('class="toc"'));
const none = portfolioHtml([generating], { scope: '空的' });
ok('empty report says so', none.includes('還沒有寫好的課程'));

eq('rich html', richHtml('**重點** `a<b` 和 <i>'), '<b>重點</b> <code>a&lt;b</code> 和 &lt;i&gt;');
eq('file name', reportFileName('數學/微積分: 第一章?', Date.UTC(2026, 11, 10, 4)), '學習歷程_數學 微積分 第一章_20261210.html');
eq('file name fallback', reportFileName('  ', Date.UTC(2026, 11, 10, 4)), '學習歷程_課程_20261210.html');

if (bad) {
  console.log(`${bad} report checks failed`);
  process.exit(1);
}
console.log('report checks ok');
