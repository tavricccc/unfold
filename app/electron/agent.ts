import { execFile, spawn, spawnSync, type ChildProcessByStdio } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';

export type JsonObject = Record<string, any>;

export interface AgentStore {
  readRecord(id: string): JsonObject;
  writeRecord(id: string, rec: JsonObject): void;
  lessonsDir?: string | (() => string);
  rememberRef?: (refPath: string) => void;
}

export interface AgentHandle {
  commands: Record<string, (args?: any) => any>;
  close: () => void;
}

type SidecarChild = ChildProcessByStdio<Writable, Readable, Readable>;

interface RunningJob {
  id: string;
  child: SidecarChild;
  pid: number;
  stdin: Writable;
}

interface ChapterLayout {
  part: number;
  versions: number[];
  from: number[];
  steps: number;
}

function isObject(v: unknown): v is JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isWin(): boolean {
  return process.platform === 'win32';
}

function userHome(): string | null {
  return process.env.USERPROFILE || process.env.HOME || os.homedir() || null;
}

function stripVerbatim(p: string): string {
  if (p.startsWith('\\\\?\\UNC\\')) {
    return '\\\\' + p.slice('\\\\?\\UNC\\'.length);
  }
  if (p.startsWith('\\\\?\\')) {
    return p.slice('\\\\?\\'.length);
  }
  return p;
}

function refPath(p: string): string {
  const trimmed = String(p ?? '').trim();
  let real: string;
  try {
    real = fs.realpathSync(trimmed);
  } catch (e: any) {
    throw new Error(`找不到路徑 ${trimmed}：${e?.message ?? String(e)}`);
  }
  const st = fs.statSync(real);
  if (!st.isDirectory() && !st.isFile()) {
    throw new Error(`${trimmed} 不是有效的檔案或資料夾`);
  }
  return stripVerbatim(real);
}

function trimCmdError(stderr: string, stdout: string, code: number | string | null): string {
  const pick = (s: string) => {
    const lines = s
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    return lines.length > 0 ? lines[lines.length - 1] : '';
  };
  let msg = pick(stderr);
  if (!msg) msg = pick(stdout);
  if (!msg) {
    return `exit code ${code ?? 'unknown'}`;
  }
  return msg.slice(0, 240);
}

function findOnPath(name: string, winPreferredExts?: string[]): string | null {
  const finder = isWin() ? 'where' : 'which';
  const r = spawnSync(finder, [name], {
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (r.status !== 0 || !r.stdout) return null;
  const lines = r.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return null;

  if (isWin() && winPreferredExts && winPreferredExts.length > 0) {
    for (const ext of winPreferredExts) {
      const hit = lines.find((l) => l.toLowerCase().endsWith(ext));
      if (hit) return hit;
    }
    return null;
  }
  return lines[0];
}

function claudePath(): string | null {
  const found = findOnPath('claude', ['.exe']);
  if (found) return found;
  const home = userHome();
  if (!home) return null;
  const p = path.join(home, '.local', 'bin', isWin() ? 'claude.exe' : 'claude');
  return fs.existsSync(p) ? p : null;
}

function agyPath(): string | null {
  const found = findOnPath('agy', ['.exe']);
  if (found) return found;
  if (isWin() && process.env.LOCALAPPDATA) {
    const p = path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');
    if (fs.existsSync(p)) return p;
  }
  const home = userHome();
  if (!home) return null;
  const p = path.join(home, '.local', 'bin', isWin() ? 'agy.exe' : 'agy');
  return fs.existsSync(p) ? p : null;
}

function codexPath(): string | null {
  const found = findOnPath('codex-acp', ['.exe', '.cmd', '.bat']);
  if (found) return found;
  if (isWin() && process.env.APPDATA) {
    const p = path.join(process.env.APPDATA, 'npm', 'codex-acp.cmd');
    if (fs.existsSync(p)) return p;
  }
  const home = userHome();
  if (!home) return null;
  const binName = isWin() ? 'codex-acp.exe' : 'codex-acp';
  for (const rel of [
    ['.local', 'bin'],
    ['.cargo', 'bin'],
  ]) {
    const p = path.join(home, rel[0], rel[1], binName);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function codexCliPath(): string | null {
  const found = findOnPath('codex', ['.exe', '.cmd', '.bat']);
  if (found) return found;
  if (isWin() && process.env.APPDATA) {
    const p = path.join(process.env.APPDATA, 'npm', 'codex.cmd');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function killTree(pid: number): void {
  if (!pid || pid <= 0) return;
  if (isWin()) {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], {
      windowsHide: true,
      stdio: 'ignore',
    });
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // process already exited
    }
  }
}

function runExecFile(file: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number | null; err?: NodeJS.ErrnoException }> {
  return new Promise((resolve) => {
    execFile(file, args, { encoding: 'utf8', windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const code = typeof (err as any).code === 'number' ? (err as any).code : null;
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '', code, err });
      } else {
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '', code: 0 });
      }
    });
  });
}

function psQuote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

function shQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

function moreSteps(rec: JsonObject): number {
  const more = Array.isArray(rec.more) ? rec.more : [];
  let sum = 0;
  for (const p of more) {
    if (!isObject(p)) continue;
    if (p.mode === 'text') {
      sum += 1;
    } else if (p.mode === 'extend') {
      sum += Array.isArray(p.steps) ? p.steps.length : 0;
    } else {
      sum += Array.isArray(p.lesson?.steps) ? p.lesson.steps.length : 0;
    }
  }
  return sum;
}

function addCost(total: any, c: any): any {
  if (!isObject(total)) return isObject(c) ? { ...c } : c;
  if (!isObject(c)) return { ...total };
  const out: JsonObject = { ...total };
  for (const k of ['usd', 'input', 'output', 'cacheRead', 'cacheWrite']) {
    const prev = typeof total[k] === 'number' ? total[k] : 0;
    const next = typeof c[k] === 'number' ? c[k] : 0;
    const v = prev + next;
    out[k] = k === 'usd' ? v : Math.trunc(v);
  }
  for (const k of ['session', 'total']) {
    if (c[k] !== undefined && c[k] !== null) {
      out[k] = c[k];
    }
  }
  return out;
}

// --- answers.rs helpers needed by generation commands & sidecar event handling ---

function isChapterPart(part: JsonObject): boolean {
  return (typeof part.mode === 'string' ? part.mode : 'chapter') === 'chapter';
}

function addChapterSteps(ch: ChapterLayout, part: number, steps: unknown): void {
  if (!Array.isArray(steps)) return;
  for (const st of steps) {
    const starts = Array.from(new Set(ch.from)).sort((a, b) => a - b);
    const reuses =
      isObject(st) &&
      typeof st.reuseScene === 'number' &&
      Number.isInteger(st.reuseScene) &&
      st.reuseScene >= 0 &&
      st.reuseScene < starts.length;
    if ((isObject(st) && isObject(st.scene)) || reuses) {
      ch.versions.push(part);
      ch.from.push(ch.steps);
    }
    ch.steps += 1;
  }
}

function openChapterLayout(part: number, lesson: JsonObject): ChapterLayout {
  const ch: ChapterLayout = { part, versions: [], from: [], steps: 0 };
  const firstStep = Array.isArray(lesson.steps) ? lesson.steps[0] : undefined;
  if (isObject(lesson.widget) && !(isObject(firstStep) && isObject(firstStep.scene))) {
    ch.versions.push(part);
    ch.from.push(0);
  }
  addChapterSteps(ch, part, lesson.steps);
  return ch;
}

function layoutOf(rec: JsonObject): ChapterLayout[] {
  const out: ChapterLayout[] = [];
  if (!isObject(rec.lesson)) return out;
  out.push(openChapterLayout(0, rec.lesson));
  const more = Array.isArray(rec.more) ? rec.more : [];
  for (let i = 0; i < more.length; i++) {
    const p = more[i];
    if (!isObject(p)) continue;
    const part = i + 1;
    if (isChapterPart(p)) {
      if (isObject(p.lesson)) {
        out.push(openChapterLayout(part, p.lesson));
      }
      continue;
    }
    if (p.mode !== 'extend' || !Array.isArray(p.steps) || p.steps.length === 0) {
      continue;
    }
    const last = out.length - 1;
    const idx = typeof p.at === 'number' && p.at >= 0 ? Math.min(Math.trunc(p.at), last) : last;
    const ch = out[idx];
    if (isObject(p.edited)) {
      const from = ch.from.length > 0 ? ch.from[ch.from.length - 1] : 0;
      ch.versions.push(part);
      ch.from.push(from);
    } else if (isObject(p.widget)) {
      ch.versions.push(part);
      ch.from.push(0);
    }
    addChapterSteps(ch, part, p.steps);
  }
  return out;
}

function placesOf(chapters: ChapterLayout[]): Map<string, string> {
  const out = new Map<string, string>();
  const seen = new Map<number, number>();
  for (let c = 0; c < chapters.length; c++) {
    const ch = chapters[c];
    for (let v = 0; v < ch.versions.length; v++) {
      const part = ch.versions[v];
      const nth = seen.get(part) ?? 0;
      out.set(`${part}:${nth}`, `${c}-${v}`);
      seen.set(part, nth + 1);
    }
  }
  return out;
}

function refile(rec: JsonObject, before: ChapterLayout[], moved: (part: number) => number | null): void {
  const now = placesOf(layoutOf(rec));
  const to = new Map<string, string>();
  for (const [key, oldPlace] of placesOf(before)) {
    const [partStr, nthStr] = key.split(':');
    const mp = moved(Number(partStr));
    if (mp !== null) {
      const newPlace = now.get(`${mp}:${nthStr}`);
      if (newPlace !== undefined) {
        to.set(oldPlace, newPlace);
      }
    }
  }
  for (const field of ['quiz', 'review']) {
    if (!isObject(rec[field])) continue;
    const next: JsonObject = {};
    for (const [k, v] of Object.entries(rec[field])) {
      const nk = to.get(k);
      if (nk !== undefined) {
        next[nk] = v;
      }
    }
    rec[field] = next;
  }
}

function moveAsides(rec: JsonObject, field: string, moved: (part: number) => number | null): void {
  if (!Array.isArray(rec[field])) return;
  const kept: any[] = [];
  for (const item of rec[field]) {
    if (!isObject(item) || typeof item.part !== 'number') continue;
    const mp = moved(Math.trunc(item.part));
    if (mp !== null) {
      item.part = mp;
      kept.push(item);
    }
  }
  rec[field] = kept;
}

function replaceChapter(rec: JsonObject, part: number, lesson: JsonObject): void {
  const before = layoutOf(rec);
  if (part === 0) {
    rec.lesson = lesson;
  } else if (Array.isArray(rec.more) && isObject(rec.more[part - 1])) {
    const slot = rec.more[part - 1];
    slot.lesson = lesson;
    slot.suggestions = lesson.suggestions;
  }
  refile(rec, before, (p) => (p !== part ? p : null));
  moveAsides(rec, 'notes', (p) => (p !== part ? p : null));
}

function hasNote(rec: JsonObject, id: string): boolean {
  return Array.isArray(rec.notes) && rec.notes.some((n: any) => isObject(n) && n.id === id);
}

function addTurn(rec: JsonObject, id: string, turn: JsonObject): boolean {
  if (!Array.isArray(rec.notes)) return false;
  const note = rec.notes.find((n: any) => isObject(n) && n.id === id);
  if (!note) return false;
  if (!Array.isArray(note.talk)) note.talk = [];
  note.talk.push(turn);
  return true;
}

function addRetell(rec: JsonObject, retell: JsonObject): void {
  if (!Array.isArray(rec.retells)) rec.retells = [];
  rec.retells.push(retell);
}

function clampStep(rec: JsonObject): void {
  const firstSteps = Array.isArray(rec.lesson?.steps) ? rec.lesson.steps.length : 0;
  const total = firstSteps + moreSteps(rec);
  const cur = typeof rec.step === 'number' ? Math.trunc(rec.step) : 0;
  if (total > 0 && cur >= total) {
    rec.step = total - 1;
  }
}

export function createAgent(
  root: string,
  script: string,
  store: AgentStore,
  emit: (ev: any) => void,
): AgentHandle {
  const running = new Map<string, RunningJob>();
  const activeChildren = new Set<RunningJob>();
  const stopped = new Set<string>();
  let lastIdMs = 0;

  function nextHexId(): string {
    const now = Date.now();
    lastIdMs = now > lastIdMs ? now : lastIdMs + 1;
    return lastIdMs.toString(16);
  }

  function ensureSessionsDir(): string | null {
    try {
      const dir = path.join(root, 'sessions');
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    } catch {
      return null;
    }
  }

  function resolveLessonsDir(): string {
    const custom = typeof store.lessonsDir === 'function' ? store.lessonsDir() : store.lessonsDir;
    const dir = custom ? String(custom) : path.join(root, 'lessons');
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      // leave directory creation best-effort
    }
    return dir;
  }

  function normalizeRefs(refs: unknown, max: number): string[] {
    const out: string[] = [];
    const list = Array.isArray(refs) ? refs : [];
    for (const p of list) {
      if (typeof p !== 'string') continue;
      const target = refPath(p);
      if (typeof store.rememberRef === 'function') {
        store.rememberRef(target);
      }
      if (!out.some((x) => x.toLowerCase() === target.toLowerCase())) {
        out.push(target);
      }
    }
    if (out.length > max) {
      throw new Error(`最多附 ${max} 個檔案或資料夾`);
    }
    return out;
  }

  function failJob(id: string, msg: string): void {
    try {
      const r = store.readRecord(id);
      const t = isObject(r.pending) ? r.pending : r;
      t.status = 'error';
      t.error = msg;
      store.writeRecord(id, r);
    } catch {
      // record may have been deleted while running
    }
    emit({ id, type: 'error', message: msg });
  }

  function releaseJob(job: RunningJob): void {
    if (running.get(job.id) === job) {
      running.delete(job.id);
    }
  }

  function cleanupJob(job: RunningJob): void {
    releaseJob(job);
    activeChildren.delete(job);
  }

  function handleSidecarEvent(
    job: RunningJob,
    ev: JsonObject,
    setGotResult: () => void,
  ): boolean {
    const id = job.id;
    switch (ev.type) {
      case 'partial': {
        let more = false;
        try {
          const r = store.readRecord(id);
          more = isObject(r.pending);
          const t = more ? r.pending : r;
          t.draft = ev.lesson;
          store.writeRecord(id, r);
        } catch {
          // ignore draft write failure
        }
        emit({ id, type: 'partial', lesson: ev.lesson, more });
        return true;
      }
      case 'ask':
      case 'outline': {
        const kind = ev.type;
        let errMsg: string | null = null;
        try {
          const r = store.readRecord(id);
          if (kind === 'ask') {
            setGotResult();
            r.status = 'asking';
            r.ask = ev.ask;
          } else {
            r.course = ev.course;
          }
          delete r.draft;
          r.model = ev.model;
          r.cost = addCost(r.cost, ev.cost);
          store.writeRecord(id, r);
        } catch (e: any) {
          errMsg = `無法儲存課程：${e?.message ?? String(e)}`;
        }
        if (errMsg) {
          cleanupJob(job);
          failJob(id, errMsg);
          return false;
        }
        if (kind === 'ask') {
          releaseJob(job);
        }
        emit({ id, type: 'ready' });
        return true;
      }
      case 'session': {
        try {
          const r = store.readRecord(id);
          r.session = ev.id;
          if (typeof ev.backend === 'string') {
            r.backend = ev.backend;
          }
          store.writeRecord(id, r);
        } catch {
          // ignore session save failure
        }
        return true;
      }
      case 'replace': {
        setGotResult();
        let errMsg: string | null = null;
        try {
          const r = store.readRecord(id);
          const rp = typeof ev.replacePart === 'number' && ev.replacePart >= 0 ? Math.trunc(ev.replacePart) : 0;
          replaceChapter(r, rp, ev.lesson);
          if (rp === 0) {
            r.model = ev.model;
            r.cost = addCost(r.cost, ev.cost);
          } else if (Array.isArray(r.more) && isObject(r.more[rp - 1])) {
            const slot = r.more[rp - 1];
            slot.model = ev.model;
            slot.cost = addCost(slot.cost, ev.cost);
          }
          delete r.pending;
          clampStep(r);
          store.writeRecord(id, r);
        } catch (e: any) {
          errMsg = `無法儲存課程：${e?.message ?? String(e)}`;
        }
        if (errMsg) {
          cleanupJob(job);
          failJob(id, errMsg);
          return false;
        }
        releaseJob(job);
        emit({ id, type: 'ready' });
        return true;
      }
      case 'note':
      case 'retell': {
        setGotResult();
        let errMsg: string | null = null;
        try {
          const r = store.readRecord(id);
          const isNote = ev.type === 'note';
          const src = isNote ? ev.turn : ev.retell;
          const item: JsonObject = isObject(src) ? { ...src } : {};
          item.model = ev.model;
          item.cost = ev.cost;
          item.at = Date.now();
          if (isNote) {
            addTurn(r, typeof ev.note === 'string' ? ev.note : '', item);
          } else {
            item.id = `r${Date.now().toString(16)}`;
            addRetell(r, item);
          }
          delete r.pending;
          store.writeRecord(id, r);
        } catch (e: any) {
          errMsg = `無法儲存課程：${e?.message ?? String(e)}`;
        }
        if (errMsg) {
          cleanupJob(job);
          failJob(id, errMsg);
          return false;
        }
        releaseJob(job);
        emit({ id, type: 'ready' });
        return true;
      }
      case 'lesson':
      case 'part': {
        setGotResult();
        let errMsg: string | null = null;
        try {
          const r = store.readRecord(id);
          if (ev.type === 'part') {
            const part: JsonObject = isObject(ev.part) ? { ...ev.part } : {};
            part.model = ev.model;
            part.cost = ev.cost;
            if (isObject(r.pending)) {
              if (typeof r.pending.quote === 'string' && typeof part.quote !== 'string') {
                part.quote = r.pending.quote;
              }
              if (Array.isArray(r.pending.refs) && !Array.isArray(part.refs)) {
                part.refs = r.pending.refs;
              }
              if (typeof r.pending.atStep === 'number' && typeof part.atStep !== 'number') {
                part.atStep = r.pending.atStep;
              }
            }
            if (Array.isArray(r.more)) {
              r.more.push(part);
            } else {
              r.more = [part];
            }
            delete r.pending;
          } else {
            r.status = 'ready';
            r.lesson = ev.lesson;
            delete r.draft;
            r.model = ev.model;
            r.cost = addCost(r.cost, ev.cost);
          }
          if (isObject(ev.next)) {
            r.pending = {
              question: ev.next.question,
              status: 'generating',
              at: ev.next.at,
              course: true,
            };
          }
          store.writeRecord(id, r);
        } catch (e: any) {
          errMsg = `無法儲存課程：${e?.message ?? String(e)}`;
        }
        if (errMsg) {
          cleanupJob(job);
          failJob(id, errMsg);
          return false;
        }
        if (!isObject(ev.next)) {
          releaseJob(job);
        }
        emit({ id, type: 'ready' });
        return true;
      }
      case 'trial': {
        emit({
          id,
          type: 'visual-trial',
          trial: ev.trial,
          widget: ev.widget,
          count: ev.count,
        });
        return true;
      }
      case 'error': {
        setGotResult();
        releaseJob(job);
        failJob(id, typeof ev.message === 'string' ? ev.message : '未知錯誤');
        return true;
      }
      default: {
        emit({ ...ev, id });
        return true;
      }
    }
  }

  function spawnJob(id: string, req: JsonObject): void {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      UNFOLD_TRIAL: '1',
      UNFOLD_LESSONS_DIR: resolveLessonsDir(),
    };
    const claude = claudePath();
    if (claude) env.UNFOLD_CLAUDE_PATH = claude;
    const agy = agyPath();
    if (agy) env.UNFOLD_AGY_PATH = agy;
    const codex = codexPath();
    if (codex) env.UNFOLD_CODEX_ACP_PATH = codex;

    const cwd = ensureSessionsDir() ?? undefined;

    let child: SidecarChild;
    try {
      child = spawn(process.execPath, [script], {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: !isWin(),
        windowsHide: true,
      });
    } catch (e: any) {
      failJob(id, `無法啟動 sidecar：${e?.message ?? String(e)}`);
      return;
    }

    const pid = child.pid ?? 0;
    const job: RunningJob = { id, child, pid, stdin: child.stdin };
    running.set(id, job);
    activeChildren.add(job);

    // Prevent unhandled EPIPE if the sidecar exits before reading stdin.
    child.stdin.on('error', () => {});

    let gotResult = false;
    let failedEarly = false;
    let stderrBuf = '';
    let stdoutBuf = '';

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderrBuf += chunk;
    });

    const processLine = (rawLine: string) => {
      if (failedEarly) return;
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (!line.trim()) return;
      let ev: any;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (!isObject(ev)) return;
      const ok = handleSidecarEvent(job, ev, () => {
        gotResult = true;
      });
      if (!ok) {
        failedEarly = true;
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuf += chunk;
      let nl = stdoutBuf.indexOf('\n');
      while (nl !== -1) {
        const line = stdoutBuf.slice(0, nl);
        stdoutBuf = stdoutBuf.slice(nl + 1);
        processLine(line);
        nl = stdoutBuf.indexOf('\n');
      }
    });

    child.on('error', (err) => {
      if (failedEarly) return;
      failedEarly = true;
      cleanupJob(job);
      if (stopped.delete(id)) return;
      failJob(id, `無法啟動 sidecar：${err?.message ?? String(err)}`);
    });

    child.on('close', (code, signal) => {
      if (stdoutBuf.length > 0) {
        processLine(stdoutBuf);
        stdoutBuf = '';
      }
      cleanupJob(job);
      if (failedEarly) return;
      if (stopped.delete(id)) return;
      if (!gotResult) {
        const statusDesc = signal ? `signal ${signal}` : `code ${code}`;
        failJob(id, `sidecar 結束但沒有結果（${statusDesc}）${stderrBuf.trim()}`);
      }
    });

    try {
      child.stdin.write(JSON.stringify(req) + '\n');
    } catch (e: any) {
      cleanupJob(job);
      failedEarly = true;
      failJob(id, `無法傳送問題：${e?.message ?? String(e)}`);
    }
  }

  function emitChanged(id: string): void {
    emit({ id, type: 'changed' });
  }

  function modelOpts(a: JsonObject) {
    return {
      model: a.model ?? null,
      effort: a.effort ?? null,
      backend: a.backend ?? null,
      agyModel: a.agyModel ?? null,
      codexModel: a.codexModel ?? null,
    };
  }

  function askAside(
    id: string,
    question: string,
    opts: ReturnType<typeof modelOpts>,
    extra: JsonObject,
    pendingExtra: JsonObject,
  ): void {
    const q = String(question ?? '').trim();
    if (!q) throw new Error('內容是空的');
    if (running.has(id)) throw new Error('這一課還在生成');
    const rec = store.readRecord(id);
    if (rec.status !== 'ready') throw new Error('這一課還沒準備好');
    if (isObject(rec.pending) && rec.pending.status === 'generating') {
      throw new Error('上一個追問還在生成');
    }
    if (typeof extra.note === 'string' && !hasNote(rec, extra.note)) {
      throw new Error('找不到這則旁註');
    }
    const req: JsonObject = {
      question: q,
      ...opts,
      record: structuredClone(rec),
      profile: rec.profile ?? null,
      ...extra,
    };
    const slot: JsonObject = {
      question: q,
      status: 'generating',
      ...pendingExtra,
    };
    rec.pending = slot;
    store.writeRecord(id, rec);
    spawnJob(id, req);
    emitChanged(id);
  }

  const commands: Record<string, (args?: any) => any> = {
    async claude_status(): Promise<string> {
      const bin = claudePath();
      if (!bin) throw new Error('找不到 claude');
      const r = await runExecFile(bin, ['--version']);
      if (r.err) {
        if (r.err.code === 'ENOENT' || typeof r.err.code === 'string') {
          throw new Error(`找不到 claude：${r.err.message}`);
        }
        throw new Error(r.stderr.trim());
      }
      return r.stdout.trim();
    },

    async agy_status(): Promise<string> {
      const bin = agyPath();
      if (!bin) throw new Error('找不到 agy');
      const r = await runExecFile(bin, ['--version']);
      if (r.err) {
        if (r.err.code === 'ENOENT' || typeof r.err.code === 'string') {
          throw new Error(`找不到 agy：${r.err.message}`);
        }
        throw new Error(r.stderr.trim());
      }
      return r.stdout.trim();
    },

    async codex_status(): Promise<string> {
      const bin = codexPath();
      if (!bin) throw new Error('找不到 codex-acp');
      const isBatch = isWin() && /\.(cmd|bat)$/i.test(bin);
      const r = isBatch
        ? await runExecFile('cmd', ['/C', bin, '--version'])
        : await runExecFile(bin, ['--version']);
      if (r.err && (r.err.code === 'ENOENT' || typeof r.err.code === 'string')) {
        throw new Error(`找不到 codex-acp：${r.err.message}`);
      }
      if (!r.err) {
        const v = r.stdout.trim();
        if (v) return v;
      }
      return 'codex-acp';
    },

    async install_backend(args: any = {}): Promise<string> {
      const backend = String(args?.backend ?? '');
      let r: { stdout: string; stderr: string; code: number | null; err?: NodeJS.ErrnoException };
      if (backend === 'claude') {
        r = isWin()
          ? await runExecFile('powershell', [
              '-NoProfile',
              '-ExecutionPolicy',
              'Bypass',
              '-Command',
              'irm https://claude.ai/install.ps1 | iex',
            ])
          : await runExecFile('sh', ['-c', 'curl -fsSL https://claude.ai/install.sh | bash']);
        if (r.err && typeof r.err.code === 'string') {
          throw new Error(`無法執行安裝程式：${r.err.message}`);
        }
      } else if (backend === 'agy') {
        r = isWin()
          ? await runExecFile('powershell', [
              '-NoProfile',
              '-ExecutionPolicy',
              'Bypass',
              '-Command',
              'irm https://antigravity.google/cli/install.ps1 | iex',
            ])
          : await runExecFile('sh', ['-c', 'curl -fsSL https://antigravity.google/cli/install.sh | bash']);
        if (r.err && typeof r.err.code === 'string') {
          throw new Error(`無法執行安裝程式：${r.err.message}`);
        }
      } else if (backend === 'codex') {
        r = isWin()
          ? await runExecFile('cmd', ['/C', 'npm', 'install', '-g', '@agentclientprotocol/codex-acp'])
          : await runExecFile('npm', ['install', '-g', '@agentclientprotocol/codex-acp']);
        if (r.err && typeof r.err.code === 'string') {
          if (r.err.code === 'ENOENT') {
            throw new Error('找不到 npm：請先安裝 Node.js 後再試一次');
          }
          throw new Error(`無法執行 npm：${r.err.message}`);
        }
      } else {
        throw new Error(`不支援的引擎：${backend}`);
      }

      if (r.err) {
        throw new Error(`安裝失敗：${trimCmdError(r.stderr, r.stdout, r.code)}`);
      }
      return '安裝完成';
    },

    login_backend(args: any = {}): void {
      const backend = String(args?.backend ?? '');
      if (backend !== 'claude' && backend !== 'agy' && backend !== 'codex') {
        throw new Error(`不支援的引擎：${backend}`);
      }

      if (isWin()) {
        let body: string;
        if (backend === 'claude') {
          const bin = claudePath() ?? 'claude';
          body = `& ${psQuote(bin)} auth login`;
        } else if (backend === 'agy') {
          const bin = agyPath() ?? 'agy';
          body = `& ${psQuote(bin)} acp --login`;
        } else {
          const cli = codexCliPath();
          body = cli ? `& ${psQuote(cli)} login` : 'npx -y @openai/codex login';
        }
        const scriptBody = `${body}; Write-Host ''; Read-Host '登入完成後按 Enter 關閉視窗'`;
        const encoded = Buffer.from(scriptBody, 'utf16le').toString('base64');
        const launch = `Start-Process powershell -ArgumentList '-NoProfile','-EncodedCommand','${encoded}'`;
        const child = spawn('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', launch], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.on('error', () => {});
        child.unref();
        return;
      }

      if (process.platform === 'darwin') {
        let body: string;
        if (backend === 'claude') {
          body = `${shQuote(claudePath() ?? 'claude')} auth login`;
        } else if (backend === 'agy') {
          body = `${shQuote(agyPath() ?? 'agy')} acp --login`;
        } else {
          const cli = codexCliPath();
          body = cli ? `${shQuote(cli)} login` : 'npx -y @openai/codex login';
        }
        const escaped = body.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        const child = spawn(
          'osascript',
          [
            '-e',
            `tell application "Terminal" to do script "${escaped}"`,
            '-e',
            'tell application "Terminal" to activate',
          ],
          { detached: true, stdio: 'ignore' },
        );
        child.on('error', () => {});
        child.unref();
        return;
      }

      let body: string;
      if (backend === 'claude') {
        body = `${shQuote(claudePath() ?? 'claude')} auth login`;
      } else if (backend === 'agy') {
        body = `${shQuote(agyPath() ?? 'agy')} acp --login`;
      } else {
        const cli = codexCliPath();
        body = cli ? `${shQuote(cli)} login` : 'npx -y @openai/codex login';
      }
      const cmdStr = `${body}; echo ''; read -p '登入完成後按 Enter 關閉...' _`;
      const terms: [string, string][] = [
        ['x-terminal-emulator', '-e'],
        ['gnome-terminal', '--'],
        ['konsole', '-e'],
        ['xterm', '-e'],
      ];
      for (const [term, flag] of terms) {
        try {
          const r = spawnSync('which', [term], { stdio: 'ignore' });
          if (r.status === 0) {
            const child = spawn(term, [flag, 'sh', '-c', cmdStr], { detached: true, stdio: 'ignore' });
            child.on('error', () => {});
            child.unref();
            return;
          }
        } catch {
          // try next terminal
        }
      }
      throw new Error('找不到可用的終端機程式');
    },

    start_lesson(args: any = {}): string {
      const a = args ?? {};
      const question = String(a.question ?? '').trim();
      if (!question) throw new Error('問題是空的');
      const paths = normalizeRefs(a.refs, 16);
      const id = nextHexId();
      const rec: JsonObject = {
        id,
        question,
        status: 'generating',
        createdAt: Date.now(),
        step: 0,
      };
      if (a.backend === 'agy' || a.backend === 'codex') {
        rec.backend = a.backend;
      }
      if (a.askFirst === true) {
        rec.askFirst = true;
      }
      if (paths.length > 0) {
        rec.refs = paths;
      }
      if (isObject(a.profile)) {
        rec.profile = a.profile;
      }
      store.writeRecord(id, rec);
      spawnJob(id, {
        question,
        ...modelOpts(a),
        askFirst: Boolean(a.askFirst),
        refs: paths,
        profile: a.profile ?? null,
      });
      emitChanged(id);
      return id;
    },

    retry_lesson(args: any = {}): void {
      const a = args ?? {};
      const id = String(a.id ?? '');
      if (running.has(id)) throw new Error('這一課還在生成');
      const rec = store.readRecord(id);
      if (rec.status !== 'error' || isObject(rec.lesson)) {
        throw new Error('這一課目前不需要重試');
      }
      rec.status = 'generating';
      delete rec.error;
      delete rec.draft;
      store.writeRecord(id, rec);

      const req: JsonObject = Array.isArray(rec.answers)
        ? {
            question: rec.question,
            ...modelOpts(a),
            record: structuredClone(rec),
            answers: rec.answers,
            profile: rec.profile ?? null,
          }
        : {
            question: rec.question,
            ...modelOpts(a),
            askFirst: Boolean(rec.askFirst),
            refs: Array.isArray(rec.refs) ? rec.refs : [],
            profile: rec.profile ?? null,
          };
      spawnJob(id, req);
      emitChanged(id);
    },

    answer_lesson(args: any = {}): void {
      const a = args ?? {};
      const id = String(a.id ?? '');
      if (running.has(id)) throw new Error('這一課還在生成');
      const rec = store.readRecord(id);
      if (rec.status !== 'asking') throw new Error('這一課沒有在等你回答');
      const req: JsonObject = {
        question: rec.question,
        ...modelOpts(a),
        record: structuredClone(rec),
        answers: a.answers,
        profile: rec.profile ?? null,
      };
      rec.answers = a.answers;
      rec.status = 'generating';
      store.writeRecord(id, rec);
      spawnJob(id, req);
      emitChanged(id);
    },

    continue_course(args: any = {}): void {
      const a = args ?? {};
      const id = String(a.id ?? '');
      if (running.has(id)) throw new Error('這一課還在生成');
      const rec = store.readRecord(id);
      const outline = Array.isArray(rec.course?.outline) ? rec.course.outline : [];
      const more = Array.isArray(rec.more) ? rec.more : [];
      const written = 1 + more.filter((p: any) => isObject(p) && p.course === true).length;
      if (
        rec.status !== 'ready' ||
        written >= outline.length ||
        (isObject(rec.pending) && rec.pending.status === 'generating')
      ) {
        throw new Error('這一課沒有要接著寫的章節');
      }
      const req: JsonObject = {
        question: rec.question,
        ...modelOpts(a),
        record: structuredClone(rec),
        course: true,
        profile: rec.profile ?? null,
      };
      rec.pending = {
        question: outline[written]?.goal,
        status: 'generating',
        course: true,
      };
      store.writeRecord(id, rec);
      spawnJob(id, req);
      emitChanged(id);
    },

    continue_lesson(args: any = {}): void {
      const a = args ?? {};
      const id = String(a.id ?? '');
      const question = String(a.question ?? '').trim();
      if (!question) throw new Error('問題是空的');
      if (running.has(id)) throw new Error('這一課還在生成');
      const newRefs = normalizeRefs(a.refs, 8);
      const cleanQuote = typeof a.quote === 'string' && a.quote.trim().length > 0 ? a.quote.trim() : null;

      const rec = store.readRecord(id);
      if (isObject(rec.pending) && rec.pending.status === 'generating') {
        throw new Error('上一個追問還在生成');
      }
      if (rec.status !== 'ready') throw new Error('這一課還沒準備好');

      if (newRefs.length > 0) {
        const merged: string[] = Array.isArray(rec.refs)
          ? rec.refs.filter((v: any): v is string => typeof v === 'string')
          : [];
        for (const p of newRefs) {
          if (!merged.some((x) => x.toLowerCase() === p.toLowerCase())) {
            merged.push(p);
          }
        }
        if (merged.length > 24) {
          throw new Error('這堂課最多可累計附 24 個檔案或資料夾');
        }
        rec.refs = merged;
      }

      const req: JsonObject = {
        question,
        ...modelOpts(a),
        record: structuredClone(rec),
        at: a.chapter ?? null,
        step: a.step ?? null,
        quote: cleanQuote,
        newRefs,
        profile: rec.profile ?? null,
      };
      const pending: JsonObject = {
        question,
        status: 'generating',
        at: a.chapter ?? null,
      };
      if (typeof a.step === 'number') pending.atStep = a.step;
      if (cleanQuote !== null) pending.quote = cleanQuote;
      if (newRefs.length > 0) pending.refs = newRefs;
      rec.pending = pending;
      store.writeRecord(id, rec);
      spawnJob(id, req);
      emitChanged(id);
    },

    ask_note(args: any = {}): void {
      const a = args ?? {};
      const id = String(a.id ?? '');
      const note = String(a.note ?? '');
      askAside(id, a.question, modelOpts(a), { note }, { note });
    },

    ask_retell(args: any = {}): void {
      const a = args ?? {};
      const id = String(a.id ?? '');
      const chapter = Number(a.chapter ?? 0);
      const part = Number(a.part ?? 0);
      askAside(id, a.said, modelOpts(a), { retell: true, at: chapter }, { retell: part, at: chapter });
    },

    regenerate_chapter(args: any = {}): void {
      const a = args ?? {};
      const id = String(a.id ?? '');
      const chapter = Number(a.chapter ?? 0);
      if (running.has(id)) throw new Error('這一課還在生成');
      const rec = store.readRecord(id);
      if (rec.status !== 'ready') throw new Error('這一課還沒準備好');
      if (isObject(rec.pending) && rec.pending.status === 'generating') {
        throw new Error('上一個生成還在進行中');
      }

      let replacePart = 0;
      let origQuestion = '';
      if (chapter === 0) {
        replacePart = 0;
        origQuestion = typeof rec.question === 'string' ? rec.question : '';
      } else {
        let found: { part: number; q: string } | null = null;
        let chapIdx = 0;
        const more = Array.isArray(rec.more) ? rec.more : [];
        for (let mi = 0; mi < more.length; mi++) {
          const p = more[mi];
          if (isObject(p) && isChapterPart(p) && isObject(p.lesson)) {
            chapIdx += 1;
            if (chapIdx === chapter) {
              found = { part: mi + 1, q: typeof p.question === 'string' ? p.question : '' };
              break;
            }
          }
        }
        if (!found) {
          throw new Error(`找不到第 ${chapter + 1} 章`);
        }
        replacePart = found.part;
        origQuestion = found.q;
      }

      const instruction =
        typeof a.instruction === 'string' && a.instruction.trim().length > 0 ? a.instruction.trim() : null;
      const req: JsonObject = {
        question: origQuestion,
        ...modelOpts(a),
        record: structuredClone(rec),
        at: chapter,
        regenerate: { chapter, replacePart, instruction },
        profile: rec.profile ?? null,
      };
      rec.pending = {
        question: origQuestion,
        status: 'generating',
        at: chapter,
        replacePart,
      };
      store.writeRecord(id, rec);
      spawnJob(id, req);
      emitChanged(id);
    },

    cancel_lesson(args: any = {}): void {
      const id = String(args?.id ?? '');
      const job = running.get(id);
      if (!job) throw new Error('這一課已經不在生成了');
      running.delete(id);
      stopped.add(id);
      killTree(job.pid);
      const r = store.readRecord(id);
      if (isObject(r.pending)) {
        r.pending.status = 'error';
        r.pending.error = '你停止了這次生成';
      } else {
        r.status = 'error';
        r.error = '你停止了這次生成';
      }
      store.writeRecord(id, r);
      emit({ id, type: 'error', message: '你停止了這次生成' });
    },

    trial_result(args: any = {}): void {
      const id = String(args?.id ?? '');
      const job = running.get(id);
      if (!job) return;
      const payload = JSON.stringify({
        type: 'trial-result',
        trial: args?.trial,
        problems: Array.isArray(args?.problems) ? args.problems : [],
      });
      try {
        job.stdin.write(payload + '\n');
      } catch {
        running.delete(id);
      }
    },
  };

  function close(): void {
    for (const job of activeChildren) {
      stopped.add(job.id);
      killTree(job.pid);
    }
    running.clear();
    activeChildren.clear();
  }

  return { commands, close };
}
