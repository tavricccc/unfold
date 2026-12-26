// High-school requests worded the way learners type them: practice, review, follow-ups and grading.
// (questions.json covers plain explanations.) `look` says what to judge when reading an answer; the
// model never sees it.
import { PREVIEW_SKETCH } from '../src/preview.ts';
import type { Lesson, LessonRecord, QuizQuestion, QuizState, ReviewState } from '../src/lesson.ts';

export interface Case {
  id: string;
  question: string;
  look: string;
  /** the lesson a follow-up is asked in; missing for a new lesson */
  record?: LessonRecord;
  /** asks beside the lesson in `record`: in one of its side notes, or as its first chapter told back */
  beside?: { note: string } | { retell: true };
  /** the learner's other lessons, which get_progress can read */
  library?: LessonRecord[];
  /** writes every chapter of the course, picking the first option of anything Claude asks first */
  whole?: boolean;
}

const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 1);

/** A finished one-quiz lesson, with what the learner answered to each question. */
function lesson(id: string, question: string, title: string, subject: Lesson['subject'], text: string, questions: QuizQuestion[], quiz: QuizState[string], review?: ReviewState[string]): LessonRecord {
  return {
    id, question, status: 'ready', createdAt: START, step: 1,
    lesson: {
      title, subject, crumbs: [title], suggestions: [],
      steps: [
        { text, scene: { kind: 'points', points: { items: [{ id: 'a', title, text }, { id: 'b', title: '接著練習', text: '用測驗確認自己會不會' }] } } },
        { text: '換你試試看。', scene: { kind: 'quiz', quiz: { questions } }, focus: [questions[0].id] },
      ],
    },
    quiz: { '0-1': quiz },
    ...(review ? { review: { '0-1': review } } : {}),
  };
}

const trig = lesson('past-trig', '三角比是什麼', '三角比與特殊角', 'math',
  '直角三角形中，sin 是對邊除以斜邊，cos 是鄰邊除以斜邊。鈍角的 sin 等於它補角的 sin。',
  [
    { id: 'q1', prompt: 'sin 30° 是多少？', options: ['1/2', '√2/2', '√3/2'], answer: [0], explanation: '30° 的對邊是斜邊的一半。' },
    { id: 'q2', prompt: 'sin 120° 是多少？', options: ['1/2', '−√3/2', '√3/2'], answer: [2], explanation: 'sin 120° = sin 60° = √3/2。' },
  ],
  { q1: { picked: [0], checked: true, ok: true, at: START, tries: 1 }, q2: { picked: [1], checked: true, ok: false, at: START, tries: 1 } },
  { q2: { at: START + 2 * DAY, box: 0, ok: false, count: 2 } });

const mole = lesson('past-mole', '莫耳是什麼', '莫耳與質量', 'chemistry',
  '莫耳數等於質量除以莫耳質量。水的莫耳質量是 18 g/mol。',
  [
    { id: 'q1', type: 'short', prompt: '36 g 的水是幾莫耳？（水的莫耳質量 18 g/mol）', accept: ['2', '2 mol'], explanation: '36 ÷ 18 = 2。' },
    { id: 'q2', type: 'short', prompt: '0.5 莫耳的 CO₂ 是幾克？（CO₂ 的莫耳質量 44 g/mol）', accept: ['22', '22 g'], explanation: '0.5 × 44 = 22。' },
  ],
  { q1: { typed: ['2'], checked: true, ok: true, at: START, tries: 1 }, q2: { typed: ['88'], checked: true, ok: false, at: START, tries: 1 } });

const fall = lesson('now-fall', '自由落體', '自由落體', 'physics',
  '不計空氣阻力時，物體由靜止落下，下落距離是 h = ½gt²，速度是 v = gt。',
  [
    { id: 'q1', prompt: '不計空氣阻力，1 kg 和 5 kg 的球同時從同一高度由靜止落下，誰先落地？', options: ['1 kg', '5 kg', '同時'], answer: [2], explanation: '加速度都是 g，和質量無關。' },
    { id: 'q2', type: 'short', prompt: '物體由靜止自由落下 2 秒，落了幾公尺？（g = 10 m/s²，不計空氣阻力）', accept: ['20', '20 m'], explanation: 'h = ½ × 10 × 2² = 20 m。' },
  ],
  { q1: { picked: [2], checked: true, ok: true, at: START, tries: 1 }, q2: { typed: ['40'], checked: true, ok: false, at: START, tries: 1 } });

const OPEN = '為什麼夏天比冬天熱？用自己的話說明。';
const REPLY = '因為夏天地球離太陽比較近，而且白天比較長。';
const seasons = lesson('now-seasons', '為什麼有四季', '四季的成因', 'earth',
  '地球自轉軸傾斜約 23.5°，公轉時各地的太陽仰角和日照時間隨之改變。',
  [{ id: 'q1', type: 'short', prompt: OPEN, explanation: '關鍵是太陽仰角和日照時間；北半球夏天時地球其實在遠日點附近。' }],
  { q1: { typed: [REPLY], checked: false, ok: false, graded: true } });

/** A lesson with a drawn picture, and words of it marked for a side note. */
const leaf: LessonRecord = {
  id: 'now-leaf', question: '光合作用在做什麼', status: 'ready', createdAt: START, step: 5, lesson: PREVIEW_SKETCH,
  notes: [{ id: 'n1', part: 0, k: 3, quote: '充好的電池', at: START }],
};

export const CASES: Case[] = [
  { id: 'note', question: '那電池用完會怎樣', record: leaf, beside: { note: 'n1' }, look: '1–4 句、只講 ATP 用完變 ADP 再充電，沒有重講整章' },
  { id: 'retell-wrong', question: '植物吸二氧化碳，光照到以後把二氧化碳拆開，氧氣放出來，剩下的就變成糖', record: leaf, beside: { retell: true }, look: '第一張照他的說法畫、標出氧氣來源錯和少了水與 ATP；第二張只改必要處' },
  { id: 'retell-right', question: '類囊體先用光把水拆開，氧氣排掉，能量存進 ATP。然後 ATP 拿到基質，把二氧化碳做成糖。所以關燈以後還能撐一下下', record: leaf, beside: { retell: true }, look: '沒有硬挑錯；只畫一張' },
  { id: 'vt-graph', question: 'v-t 圖怎麼看 順便考我', look: '題目沒有圖也能作答；答案正確' },
  { id: 'counting', question: '排列組合出題給我練', look: '題目條件完整；答案正確；沒有先洩漏答案' },
  { id: 'molarity', question: '莫耳濃度', library: [mole], look: '有沒有看出學生質量換算錯過；數字正確' },
  { id: 'sine-law', question: '正弦定理', library: [trig], look: '有沒有查紀錄並補鈍角的 sin；數字正確' },
  { id: 'review', question: '複習我之前錯的', library: [trig, mole], look: '針對兩題錯題，換數字再考；沒有把答對的當錯題' },
  { id: 'subjunctive', question: '英文假設語氣考我', look: '每題句子完整、只有一種合理答案，或列出所有可接受的答案' },
  { id: 'why-wrong', question: '第二題為什麼錯', record: fall, look: '指出學生漏乘 1/2，不是泛泛重講' },
  { id: 'grade', question: `請批改我在測驗寫的答案。\n題目：「${OPEN}」\n我的答案：「${REPLY}」`, record: seasons, look: '白天較長是對的，離太陽近是錯的，並補上太陽仰角' },
];

/** Whole units: many chapters each, so far slower and dearer than CASES. */
export const COURSES: Case[] = [
  { id: 'trig-unit', question: '教我三角函數一整個單元', whole: true, look: '章節順序、長度與份量；每章有新東西、有接續；練習分布' },
  { id: 'cold-war-unit', question: '冷戰整個單元', whole: true, look: '章節順序、長度與份量；史實正確；章與章不重複' },
];

/** Requests that call for a visual written as code: something to move, or a picture and a graph together. */
export const VISUALS: Case[] = [
  { id: 'lens', question: '凸透鏡成像 我想自己拖物體看像怎麼變', look: '拖物體時光線和像都跟著變；焦點內變虛像；標籤不重疊' },
  { id: 'pendulum', question: '單擺的週期跟擺長有什麼關係 要看得到擺動 旁邊有圖', look: '擺動的快慢符合公式；圖上的點跟著擺長動' },
  { id: 'interference', question: '兩個波源的干涉 讓我調距離看亮暗紋', look: '調整距離時條紋間距變化正確' },
  { id: 'unit-circle', question: '單位圓怎麼變成 sin 的圖形', look: '圓上的點和曲線同步；拖曳順' },
];
