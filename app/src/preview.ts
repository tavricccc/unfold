// Lessons written by hand for the browser preview and the demo: one of each kind of visual.
import type { Lesson, Retell } from './lesson';
import deriv from '../fixtures/deriv.json';

/** A lesson saved before scenes existed, rewritten the way Claude now writes one: its visual opens on the first step. */
export const withScenes = (L: Lesson): Lesson => {
  if (!L.widget || L.steps[0]?.scene) return L;
  const { widget, task, ...rest } = L;
  return { ...rest, steps: L.steps.map((st, k) => (k === 0 ? { ...st, scene: widget, task } : st)) };
};

/** Two scenes and a board on every calculation: the derivative on a plot, then a summary of three views of it. */
function previewScenes(): Lesson {
  const L = withScenes(deriv.lesson as unknown as Lesson);
  const boards = [
    undefined,
    { lines: ['高度變化 = 3² − 1² = 9 − 1 = 8', '割線斜率 = 8 ÷ 2 = **4**'] },
    { lines: ['高度變化 = 2² − 1² = 4 − 1 = 3', '割線斜率 = 3 ÷ 1 = **3**'] },
    { values: [{ label: '間距 h', value: '0.001' }, { label: '割線斜率', value: '2.001' }] },
    { lines: ['[f(p+h) − f(p)] ÷ h = (2ph + h²) ÷ h', '= 2p + h', 'h → 0 ⇒ f′(p) = 2p', 'f′(1) = 2 × 1 = **2**'] },
    { lines: ['f′(x) = 2x', 'f′(2) = 2 × 2 = **4**'] },
  ];
  const steps = L.steps.map((st, k) => (boards[k] ? { ...st, board: boards[k] } : st));
  steps.push(
    {
      text: '換個角度整理：同一個導數，可以用**三種方式**來看。',
      task: '對照三張卡，把每一張連回前面看到的畫面。',
      scene: { kind: 'points', points: { center: '導數是什麼？', items: [
        { id: 'geo', title: '幾何', text: '曲線在那一點的切線斜率' },
        { id: 'lim', title: '極限', text: '割線斜率在 h → 0 時逼近的值' },
        { id: 'rate', title: '變化率', text: '那一瞬間變化得多快，例如瞬時速度' },
      ] } },
      reveal: ['geo'], focus: ['geo'],
    },
    { text: '割線斜率逼近的值，就是切線的斜率：**極限是算法，切線是它在圖上的樣子**。', reveal: ['lim'], focus: ['lim'] },
    { text: '而切線斜率說的，正是那一瞬間的變化快慢，所以**位置對時間的導數就是瞬時速度**。', reveal: ['rate'], focus: ['rate'] },
  );
  return { ...L, steps };
}
export const PREVIEW_SCENES = previewScenes();

/** Preview-only lessons demonstrating the code walkthrough and interactive quiz kit visuals. */
export const PREVIEW_CODE: Lesson = {
  title: '二分搜尋：每次砍掉一半',
  subject: 'algorithm',
  crumbs: ['演算法', '搜尋'],
  task: '觀察每一輪 `lo`、`hi` 與 `mid` 如何夾逼目標值 `13`，也可以點擊右側狀態列對照。',
  suggestions: ['為什麼條件是 lo <= hi 而不是 lo < hi？', '如果陣列沒排好順序會發生什麼？', '出幾題小測驗考考我'],
  steps: [
    { text: '要在已排序陣列 `[2, 5, 8, 13, 21, 34]` 中找 `13`，我們先設左右界 `lo = 0`、`hi = 5`。', focus: ['s0'] },
    { text: '算出中間索引 `mid = 2`，讀到 `arr[2] = 8`。因為 **8 比目標 13 小**，左半邊全部不可能。', focus: ['s1'] },
    { text: '把左界一口氣推到 `lo = mid + 1 = 3`，直接**丟掉前半段三個元素**。', focus: ['s2'] },
    { text: '新一輪 `mid = 4`，讀到 `arr[4] = 21`。這次比 13 大，所以把右界拉回 `hi = 3`。', focus: ['s3'] },
    { text: '最後只剩 `lo = hi = 3`，`arr[3]` 剛好是 `13`，**只比較 3 次就找到答案**，複雜度是 `O(log n)`。', focus: ['s4'] },
  ],
  widget: {
    kind: 'code',
    code: {
      title: 'binary_search.py',
      language: 'python',
      lines: [
        'def binary_search(arr, target):',
        '    lo, hi = 0, len(arr) - 1',
        '    while lo <= hi:',
        '        mid = (lo + hi) // 2',
        '        if arr[mid] == target:',
        '            return mid',
        '        elif arr[mid] < target:',
        '            lo = mid + 1',
        '        else:',
        '            hi = mid - 1',
        '    return -1',
      ],
      states: [
        { id: 's0', lines: [2], vars: { arr: '[2, 5, 8, 13, 21, 34]', target: '13', lo: '0', hi: '5' }, note: '搜尋區間涵蓋整個陣列 [0..5]' },
        { id: 's1', lines: [4, 7], vars: { lo: '0', hi: '5', mid: '2', 'arr[mid]': '8' }, note: '8 < 13，目標一定在右半邊' },
        { id: 's2', lines: [8], vars: { lo: '3', hi: '5', mid: '2', 'arr[mid]': '8' }, note: '排除索引 0、1、2' },
        { id: 's3', lines: [4, 9, 10], vars: { lo: '3', hi: '3', mid: '4', 'arr[mid]': '21' }, note: '21 > 13，將右界縮到 mid - 1' },
        { id: 's4', lines: [4, 5, 6], vars: { lo: '3', hi: '3', mid: '3', 'arr[mid]': '13' }, output: 'return 3', note: '命中目標，結束搜尋' },
      ],
    },
  },
};

export const PREVIEW_QUIZ: Lesson = {
  title: '隨堂檢核：導數與斜率觀念',
  subject: 'math',
  crumbs: ['數學', '微積分'],
  task: '每題作答後按「檢查答案」；填空和問答要自己打出答案。',
  suggestions: ['幫我用圖形再看一次切線斜率', '導數為零一定是極值嗎？'],
  steps: [
    { text: '先試第一題：確認你分得清楚**平均變化率**與**瞬時變化率**的差別。', focus: ['q1'] },
    { text: '第二題換個角度：當某一點的導數等於 `0` 時，幾何上代表什麼？', focus: ['q2'] },
    { text: '這題要**自己寫出答案**，不能用猜的。用前面推出的 $f\'(x) = 2x$ 算算看。', focus: ['q3'] },
    { text: '再算一個具體數字：位置函數在某一刻的導數，就是那一刻的速度。', focus: ['q4'] },
    { text: '把每個函數和它的導數配起來，注意常數的導數是什麼。', focus: ['q5'] },
    { text: '最後用你自己的話解釋。這題沒有標準答案，寫完按「請 Claude 批改」，它會告訴你哪裡講對、哪裡還缺。', focus: ['q6'] },
  ],
  widget: {
    kind: 'quiz',
    quiz: {
      title: '導數核心觀念檢核',
      questions: [
        {
          id: 'q1',
          prompt: '當我們把割線兩點的水平間距 h 一步步縮小趨近 0，割線斜率逼近的是什麼？',
          options: ['該點切線的斜率（瞬時變化率）', '函數在整個區間的平均值', '曲線下的面積大小', '函數在這一點的 y 座標'],
          answer: [0],
          hint: '回想割線從兩點慢慢收斂成只碰觸曲線一點的直線。',
          explanation: '割線斜率是區間平均變化率；當 h → 0，割線收斂為切線，其斜率即為該點的導數（瞬時變化率）。',
        },
        {
          id: 'q2',
          prompt: '若可微函數在 x = a 處滿足 f′(a) = 0，下列哪些敘述一定正確？（複選）',
          options: ['曲線在 x = a 處的切線是水平的', '函數在 x = a 處的瞬時變化率為 0', 'x = a 一定是最大值或最小值', 'f(a) 的數值一定等於 0'],
          answer: [0, 1],
          hint: '想想 y = x³ 在 x = 0 的切線，它是平的，但沒有折返。',
          explanation: 'f′(a) = 0 代表水平切線與零瞬時變化率，但不保證是極值（例如 x³ 在 0 點是反曲點），也不代表函數值 f(a) 為 0。',
        },
        {
          id: 'q3',
          type: 'blank',
          prompt: '$f(x) = x^2$ 在 $x = 3$ 的切線斜率是 ___，切點座標是 (3, ___)。',
          blanks: [['6'], ['9']],
          hint: '斜率用 $f\'(x) = 2x$，切點的 y 用 $f(3)$。',
          explanation: '$f\'(3) = 2 \\times 3 = 6$，而 $f(3) = 3^2 = 9$，所以切點是 (3, 9)。',
        },
        {
          id: 'q4',
          type: 'short',
          prompt: '一顆球的高度是 $h(t) = 20t - 5t^2$（公尺）。在 $t = 1$ 秒時，它往上的速度是每秒幾公尺？',
          accept: ['10', '10 m/s', '10m/s', '10 公尺/秒'],
          tolerance: 0.01,
          hint: '速度是高度對時間的導數：$h\'(t) = 20 - 10t$。',
          explanation: '$h\'(t) = 20 - 10t$，代入 $t = 1$ 得 $h\'(1) = 10$，也就是每秒 10 公尺往上。',
        },
        {
          id: 'q5',
          type: 'match',
          prompt: '把每個函數配上它的導數',
          pairs: [
            { left: '$x^3$', right: '$3x^2$' },
            { left: '$5x$', right: '$5$' },
            { left: '$7$', right: '$0$' },
            { left: '$x^2 + x$', right: '$2x + 1$' },
          ],
          explanation: '冪次法則把 $x^n$ 變成 $n x^{n-1}$；常數不會變化，所以導數是 0；相加的函數可以分開求導再相加。',
        },
        {
          id: 'q6',
          type: 'short',
          prompt: '用你自己的話解釋：為什麼「割線斜率在 h → 0 時的極限」就是切線斜率？',
          explanation: '割線通過曲線上相距 h 的兩點；h 越小，兩點越靠近，割線就越貼近只碰到一點的切線，所以它的斜率會逼近切線斜率。',
        },
      ],
    },
  },
};

/** Preview-only: how a project lesson with a reference folder reads, drawn as an architecture. */
export const PREVIEW_ARCH: Lesson = {
  title: 'Unfold 的架構：一個問題怎麼變成一堂課',
  subject: 'software',
  crumbs: ['軟體', '專案架構'],
  task: '把滑鼠移到元件上看它連到誰；跟著亮起的箭頭走一次資料流。',
  suggestions: ['sidecar 為什麼要分成獨立的程式？', '追問時怎麼接著同一個 session？', '畫出回答出錯時的流程'],
  sources: ['README.md', 'src/views/Home.tsx', 'electron/agent.ts', 'sidecar/agent.ts', 'src/kit/runtime.js'],
  steps: [
    { text: '學生在 `src/views/Home.tsx` 打下問題。**介面只負責顯示**，自己不碰 Claude。', focus: ['learner', 'home', 'learner>home'] },
    { text: '介面用 Electron 的 `invoke` 呼叫 `electron/agent.ts` 的 `start_lesson`，它先**把這一課存成 JSON**。', reveal: ['core'], focus: ['home>lib', 'lib', 'lib>store', 'store'] },
    { text: '`electron/agent.ts` 接著啟動 sidecar `sidecar/agent.ts`，把問題當成**一行 JSON 從 stdin 送進去**。', reveal: ['agent'], focus: ['lib>agent', 'agent'] },
    { text: 'sidecar 用 Agent SDK 的 `query()` 驅動你電腦上的 Claude Code，回答是**照 schema 寫的結構化輸出**。', focus: ['agent>claude', 'claude'] },
    { text: '寫到一半的標題和步驟變成 NDJSON 事件，`electron/agent.ts` **一邊存檔一邊通知介面**（`lesson-event`）。', focus: ['agent>lib', 'lib', 'lib>store', 'lib>home'] },
    { text: '最後視覺放進沙盒 iframe，每換一步就用 `postMessage` **送一個 step 進去**，由 `src/kit/runtime.js` 畫出來。', focus: ['home>frame', 'frame'] },
  ],
  widget: {
    kind: 'architecture',
    architecture: {
      groups: [
        { id: 'ui', label: '介面', text: 'React · src/' },
        { id: 'core', label: '桌面殼', text: 'Electron · electron/' },
        { id: 'agent', label: 'Sidecar', text: 'Node.js · sidecar/' },
      ],
      nodes: [
        { id: 'learner', label: '學生', kind: 'user' },
        { id: 'home', label: 'Home / LessonView', text: 'src/views', group: 'ui', kind: 'client' },
        { id: 'frame', label: '視覺 iframe', text: 'kit/runtime.js', group: 'ui', kind: 'module' },
        { id: 'lib', label: 'electron/agent.ts', text: '命令與存檔', group: 'core', kind: 'service' },
        { id: 'store', label: '課程 JSON', text: 'app data/lessons', group: 'core', kind: 'db' },
        { id: 'agent', label: 'agent.ts', text: '一個問題一個行程', group: 'agent', kind: 'process' },
        { id: 'claude', label: 'Claude Code', text: 'Agent SDK', group: 'agent', kind: 'external' },
      ],
      edges: [
        { from: 'learner', to: 'home', label: '提問' },
        { from: 'home', to: 'lib', label: 'invoke' },
        { from: 'lib', to: 'home', label: 'lesson-event', dashed: true },
        { from: 'lib', to: 'store', label: '讀寫' },
        { from: 'lib', to: 'agent', label: 'stdin' },
        { from: 'agent', to: 'lib', label: 'NDJSON', dashed: true },
        { from: 'agent', to: 'claude', label: 'query()', both: true },
        { from: 'home', to: 'frame', label: 'step' },
      ],
    },
  },
};

/** Preview-only: a flowchart, a diagram whose nodes have shapes. */
export const PREVIEW_FLOW: Lesson = {
  title: '回答出錯時：檢查、修正一次',
  subject: 'software',
  crumbs: ['軟體', '流程'],
  task: '跟著亮起的路徑走，比較「沒問題」和「有問題」兩條路。',
  suggestions: ['check.ts 會檢查哪些東西？', '為什麼只修正一次？'],
  sources: ['sidecar/agent.ts', 'sidecar/check.ts'],
  steps: [
    { text: 'Claude 寫完一章，sidecar **先不給你看**，而是交給 `sidecar/check.ts` 檢查。', focus: ['got', 'check', 'got>check'] },
    { text: '檢查視覺的每個 id、表達式和圖示。**沒有問題就直接存檔顯示**。', focus: ['bad', 'check>bad', 'bad>show', 'show'] },
    { text: '有問題時，在**同一個 session** 把問題列給 Claude，請它只修正、內容不變。', focus: ['bad>fix', 'fix'] },
    { text: '修好了就照常顯示；**還是不行才回報錯誤**，你可以再試一次。', focus: ['fix>ok', 'ok', 'ok>show', 'ok>err', 'err'] },
  ],
  widget: {
    kind: 'diagram',
    diagram: {
      layout: 'down',
      nodes: [
        { id: 'got', label: '收到回答', shape: 'terminal' },
        { id: 'check', label: '檢查視覺與步驟', text: 'check.ts' },
        { id: 'bad', label: '有問題？', shape: 'decision' },
        { id: 'fix', label: '請 Claude 修正', text: '同一個 session' },
        { id: 'ok', label: '修好了？', shape: 'decision' },
        { id: 'show', label: '存檔並顯示', shape: 'io' },
        { id: 'err', label: '回報錯誤', shape: 'terminal' },
      ],
      edges: [
        { from: 'got', to: 'check' },
        { from: 'check', to: 'bad' },
        { from: 'bad', to: 'show', label: '沒有' },
        { from: 'bad', to: 'fix', label: '有' },
        { from: 'fix', to: 'ok' },
        { from: 'ok', to: 'show', label: '是' },
        { from: 'ok', to: 'err', label: '否' },
      ],
    },
  },
};

/** Preview-only: a sketch that builds up over its steps, with a note beside each change. */
export const PREVIEW_SKETCH: Lesson = {
  title: '光合作用：先存能量，再做糖',
  subject: 'biology',
  crumbs: ['生物', '植物'],
  suggestions: ['晚上植物還會做糖嗎？', '為什麼一定要有水？'],
  steps: [
    { text: '葉子裡有一個個小廠房，叫做**葉綠體**：植物就在這裡把空氣做成糖。問題是，做糖要花能量，能量從哪來？', task: '先看清楚廠房裡有哪兩個地方。',
      scene: { kind: 'sketch', sketch: {
        alt: '葉綠體像一座廠房，左邊的類囊體用光充電，右邊的基質用充好的電把二氧化碳做成糖',
        svg: `<svg viewBox="0 0 800 440">
  <rect class="soft" x="150" y="90" width="500" height="260" rx="130"/>
  <text class="term" x="400" y="76" text-anchor="middle">葉綠體</text>
  <g><rect class="card" x="215" y="170" width="120" height="22" rx="11"/><rect class="card" x="215" y="198" width="120" height="22" rx="11"/><rect class="card" x="215" y="226" width="120" height="22" rx="11"/></g>
  <text class="term" x="275" y="284" text-anchor="middle">類囊體</text><text class="gloss" x="275" y="304" text-anchor="middle">一疊會吸光的膜</text>
  <circle class="card" id="calvin" cx="540" cy="205" r="48"/><text class="term" x="540" y="284" text-anchor="middle">基質</text><text class="gloss" x="540" y="304" text-anchor="middle">膜外面的液體</text>
  <g data-step="1"><g data-icon="sun" data-x="80" data-y="60" data-size="48"></g><path class="line arrow hot" d="M108 84L212 160"/><text class="note" x="178" y="98">光打在膜上</text></g>
  <g data-step="2"><path class="line arrow" d="M70 209H208"/><text class="term" x="64" y="214" text-anchor="end">水</text><path class="line arrow" d="M212 240C150 262 130 300 130 372"/><text class="term" x="130" y="398" text-anchor="middle">氧氣</text><text class="note" x="168" y="398">水被拆開，氧氣排掉</text></g>
  <g data-step="3"><path class="line arrow flow hot" d="M342 205H484"/><text class="term hot" x="412" y="190" text-anchor="middle">ATP</text><text class="gloss" x="412" y="232" text-anchor="middle">充好的電池</text></g>
  <g data-step="4"><path class="line arrow" d="M720 130L590 184"/><text class="term" x="728" y="124">CO₂</text><path class="line arrow hot" d="M586 226L700 290"/><text class="big hot" x="708" y="302">糖</text></g>
</svg>` } } },
    { text: '光照到**類囊體**，也就是那疊薄膜，膜上的葉綠素把光的能量接住。', focus: [] },
    { text: '接住的能量先用來拆水。植物要的是水裡的電子，剩下的氧用不到，就排出去，正好是我們呼吸的氧氣。' },
    { text: '拆水之後，能量被裝進 **ATP**，可以想成充好的電池：它能離開薄膜，把能量帶到別的地方用。' },
    { text: '電池送到**基質**，在那裡把 CO₂ 一個個接起來，做成糖。', focus: ['calvin'] },
    { text: '所以，如果突然把燈關掉，右邊不會馬上停：手上還有電池就能繼續做糖，等電池用完，才會跟著停下來。' },
  ],
};

/** Preview-only: how a chapter told back in the learner's words comes back. */
export const PREVIEW_RETELL: Pick<Retell, 'text' | 'sketches' | 'suggestions'> = {
  text: '「一直比旁邊兩個」說對了，這就是它唯一會做的事。\n\n要修的是**停下來的時機**：你說全部走一遍就排好了，可是走一遍只保證最大的到最右邊。如果最小的在最後面，它一輪只能往左一格，還要再走好幾遍。',
  suggestions: ['最小的在最後面時，要走幾遍？'],
  sketches: [
    { title: '泡泡排序：走幾遍才排好', alt: '學生的模型：相鄰比較，走一遍就排好', svg: '<svg viewBox="0 0 560 300"><rect class="card" x="30" y="100" width="190" height="80" rx="12"/><text class="term" x="125" y="146" text-anchor="middle">比旁邊兩個，大的往右</text><path class="line arrow wrong" d="M220 140H350"/><text class="note wrong" x="285" y="124" text-anchor="middle">走一遍</text><rect class="card wrong" x="358" y="100" width="170" height="80" rx="12"/><text class="term" x="443" y="146" text-anchor="middle">全部排好了</text><path class="line missing" d="M443 184C443 260 125 260 125 188"/><text class="missing" x="284" y="270" text-anchor="middle">還沒好要怎麼辦？</text></svg>' },
    { title: '泡泡排序：走幾遍才排好', alt: '修正後：走一遍只有最大的到位，重複到整輪沒有交換', svg: '<svg viewBox="0 0 560 300"><rect class="card" x="30" y="100" width="190" height="80" rx="12"/><text class="term" x="125" y="146" text-anchor="middle">比旁邊兩個，大的往右</text><path class="line arrow" d="M220 140H350"/><text class="note" x="285" y="124" text-anchor="middle">走一遍</text><rect class="card hot" x="358" y="100" width="170" height="80" rx="12"/><text class="term" x="443" y="146" text-anchor="middle">最大的到最右邊</text><path class="line arrow hot" d="M443 184C443 260 125 260 125 188"/><text class="hot" x="284" y="270" text-anchor="middle">剩下的再走一遍，直到沒有交換</text></svg>' },
  ],
};
