/**
 * Electron persistence layer.
 *
 * Manages the app data directory (`root`), custom library directory (`storage.json`),
 * lesson JSON records (`lessons/*.json`), folders (`folders.json`), shared settings
 * (`settings.json`), git sync, bundle export/import, clipboard/reference path tracking,
 * quiz/review/note/retell mutations, and helpers needed by the generation runner.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ---------- Exported Types ----------

export type JsonObject = Record<string, any>;
export type JsonValue = any;

export type RefKind = 'dir' | 'image' | 'file';

export interface RefInfo {
  path: string;
  name: string;
  kind: RefKind;
}

export interface Folder {
  id: string;
  name: string;
  createdAt: number;
}

export interface LessonSummary {
  id: string;
  question: string | undefined;
  status: string | undefined;
  createdAt: number | undefined;
  step: number | undefined;
  title: string | undefined;
  customTitle: string | undefined;
  subject: string | undefined;
  total: number | undefined;
  course: { written: number; planned: number } | undefined;
  refs: number | undefined;
  folderId: string | undefined;
  pinned: boolean | undefined;
}

export interface SearchHit {
  id: string;
  title: string;
  snippet: string;
  step: number;
}

export interface ModelItem {
  lesson: JsonValue;
  retell: JsonValue;
  title: string;
  at: JsonValue;
  sketch: JsonValue;
}

export interface LibraryStatus {
  path: string;
  custom: boolean;
  defaultPath: string;
  copied?: number;
}

export interface GitStatus {
  git: boolean;
  repo?: boolean;
  branch?: string | null;
  changes?: number;
  ahead?: number;
  behind?: number;
  upstream?: string | null;
  remote?: string | null;
  last?: { at: number; message: string } | null;
  note?: string | null;
}

export interface ImportResult {
  added: number;
  skipped: number;
}

export interface StoreEvent {
  id: string;
  type: string;
  [key: string]: any;
}

export interface StoreOptions {
  /** Called when a lesson, folder list, or settings change should be broadcast to windows/clients. */
  emit?: (ev: StoreEvent) => void;
  /** Returns true when a generation is running (for `id`, or any generation when `id` is omitted). */
  isBusy?: (id?: string) => boolean;
}

export interface Store {
  /** App data directory (`root`). */
  readonly root: string;
  /** Desktop command table keyed by snake_case command name with camelCase args. */
  readonly commands: Record<string, (args?: any) => any>;

  // ---- Directories & Paths ----
  dataDir(): string;
  tempDir(): string;
  sessionsDir(): string;
  libraryDir(): string;
  lessonsDir(): string;
  foldersPath(): string;
  lessonPath(id: string): string;
  isCustomLibrary(): boolean;

  // ---- Record I/O ----
  readRecord(id: string): JsonObject;
  writeRecord(id: string, rec: JsonObject): void;
  changeRecord(id: string, fn: (rec: JsonObject) => void): void;
  listLessonIds(): string[];
  /** Marks any `generating` lesson or `pending` slot as interrupted error (called at app startup). */
  resetInterrupted(): number;

  // ---- Folders ----
  readFolders(): Folder[];
  writeFolders(list: Folder[]): void;

  // ---- Helpers for Generation ----
  nowMs(): number;
  nextSeq(): number;
  addCost(total: JsonValue, cost: JsonValue): JsonValue;
  courseWritten(rec: JsonObject): number;
  moreSteps(rec: JsonObject): number;
  lessonDisplayTitle(rec: JsonObject): string;
  emit(ev: StoreEvent): void;

  // ---- Reference & File Helpers ----
  rememberRef(p: string): void;
  normalizeRefs(refs: string[] | null | undefined, max: number): string[];
  isAllowedPath(targetPath: string): boolean;
  isDangerousExec(targetPath: string): boolean;
  cleanupSessionFiles(sid: string): void;
  cleanupTempRefs(candidateRefs: string[]): void;

  // ---- Answers / Aside Helpers (ported from answers.rs) ----
  saveNoteOnRecord(rec: JsonObject, note: JsonObject): void;
  hasNote(rec: JsonObject, id: string): boolean;
  addTurn(rec: JsonObject, id: string, turn: JsonObject): boolean;
  addRetell(rec: JsonObject, retell: JsonObject): void;
  removeAside(rec: JsonObject, field: 'notes' | 'retells', id: string): void;
  keepRetellOnRecord(rec: JsonObject, id: string, kept: boolean): void;
  modelsOf(rec: JsonObject): ModelItem[];
  deletePartOnRecord(rec: JsonObject, part: number): void;
  replaceChapterOnRecord(rec: JsonObject, part: number, lesson: JsonObject): void;
  setReviewOnRecord(rec: JsonObject, sceneKey: string, question: string, entry: JsonValue): void;
  reviewRecordOf(rec: JsonObject): JsonObject | null;
}

// ---------- Constants ----------

const SETTINGS = 'settings.json';
const STORAGE_CONFIG = 'storage.json';
const BUNDLE = 'unfold-lessons';
const FILED = ['quiz', 'review'] as const;
const MAX_SETTINGS_BYTES = 16 * 1024;
const MAX_CLIPBOARD_BASE64 = 35_000_000;
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico']);
const DANGEROUS_EXTS = new Set([
  'exe', 'bat', 'cmd', 'com', 'msi', 'ps1', 'vbs', 'vbe', 'jse', 'wsf', 'wsh', 'scr', 'pif', 'reg', 'hta', 'lnk', 'url', 'js', 'msc', 'cpl', 'appref-ms', 'msix', 'application', 'command', 'desktop',
]);
const MUTATING_COMMANDS = new Set([
  'create_folder',
  'rename_folder',
  'delete_folder',
  'update_lesson_meta',
  'rename_chapter',
  'delete_lesson',
  'delete_part',
  'dismiss_pending',
  'save_note',
  'delete_note',
  'keep_retell',
  'delete_retell',
]);

// ---------- Generic Helpers ----------

const isObj = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0;

function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  ensureDir(path.dirname(filePath));
  const tmp = filePath.replace(/\.json$/i, '') + '.json.tmp';
  const targetTmp = tmp === filePath ? `${filePath}.tmp` : tmp;
  fs.writeFileSync(targetTmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(targetTmp, filePath);
}

function readJsonOrNull(filePath: string): JsonValue | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const ak = Object.keys(a as JsonObject);
    const bk = Object.keys(b as JsonObject);
    if (ak.length !== bk.length) return false;
    return ak.every((k) =>
      Object.prototype.hasOwnProperty.call(b, k) &&
      deepEqual((a as JsonObject)[k], (b as JsonObject)[k]),
    );
  }
  return false;
}

function clone<T>(v: T): T {
  return v === undefined ? v : JSON.parse(JSON.stringify(v));
}

function isValidId(id: string): boolean {
  return id.length > 0 && id.length <= 64 && /^[A-Za-z0-9-]+$/.test(id);
}

function isLessonId(id: string): boolean {
  return id.length > 0 && /^[A-Za-z0-9-]+$/.test(id);
}

function reqStr(args: JsonObject, key: string): string {
  const v = args?.[key];
  if (typeof v !== 'string') throw new Error(`${key}: expected string`);
  return v;
}

function reqNum(args: JsonObject, key: string): number {
  const v = args?.[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${key}: expected number`);
  return v;
}

function reqBool(args: JsonObject, key: string): boolean {
  const v = args?.[key];
  if (typeof v !== 'boolean') throw new Error(`${key}: expected boolean`);
  return v;
}

function optStr(args: JsonObject, key: string): string | null {
  const v = args?.[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') throw new Error(`${key}: expected string or null`);
  return v;
}

function optBool(args: JsonObject, key: string): boolean | null {
  const v = args?.[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'boolean') throw new Error(`${key}: expected boolean or null`);
  return v;
}

function optStrArray(args: JsonObject, key: string): string[] | null {
  const v = args?.[key];
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) {
    throw new Error(`${key}: expected string[] or null`);
  }
  return v;
}

function stripVerbatim(p: string): string {
  if (p.startsWith('\\\\?\\UNC\\')) return `\\\\${p.slice(8)}`;
  if (p.startsWith('\\\\?\\')) return p.slice(4);
  return p;
}

function canonicalize(p: string): string {
  return stripVerbatim(fs.realpathSync(p));
}

function tryCanonicalize(p: string): string | null {
  try {
    return canonicalize(p);
  } catch {
    return null;
  }
}

function refPath(p: string): string {
  const trimmed = p.trim();
  let real: string;
  try {
    real = canonicalize(trimmed);
  } catch (e: any) {
    throw new Error(`找不到路徑 ${p}：${e?.message ?? e}`);
  }
  const st = fs.statSync(real);
  if (!st.isDirectory() && !st.isFile()) {
    throw new Error(`${p} 不是有效的檔案或資料夾`);
  }
  return real;
}

function refKind(p: string): RefKind {
  try {
    if (fs.statSync(p).isDirectory()) return 'dir';
  } catch {
    // fall through to extension check
  }
  const ext = path.extname(p).replace(/^\./, '').toLowerCase();
  return IMAGE_EXTS.has(ext) ? 'image' : 'file';
}

function isDangerousExec(p: string): boolean {
  try {
    if (!fs.statSync(p).isFile()) return false;
  } catch {
    return false;
  }
  const ext = path.extname(p).replace(/^\./, '').toLowerCase();
  return DANGEROUS_EXTS.has(ext);
}

function pathWithin(target: string, root: string): boolean {
  if (process.platform === 'win32') {
    const t = target.toLowerCase();
    const r = root.toLowerCase().replace(/[\\/]+$/, '');
    return t === r || t.startsWith(`${r}\\`) || t.startsWith(`${r}/`);
  }
  const r = root.length > 1 ? root.replace(/\/+$/, '') : root;
  return target === r || target.startsWith(r === '/' ? '/' : `${r}/`);
}

function decodeBase64(input: string): Buffer {
  const clean = input.replace(/\s+/g, '');
  if (clean.length % 4 !== 0) {
    throw new Error('無效的圖片編碼');
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    throw new Error('無效的圖片編碼字元');
  }
  // Reject non-canonical padding
  const eq = clean.indexOf('=');
  if (eq !== -1 && eq < clean.length - 2) {
    throw new Error('無效的圖片編碼字元');
  }
  return Buffer.from(clean, 'base64');
}

function makeSnippet(text: string, queryLower: string): string {
  const clean = text.replace(/[\r\n]/g, ' ');
  const lower = clean.toLowerCase();
  const idx = lower.indexOf(queryLower);
  if (idx !== -1) {
    const chars = Array.from(clean);
    const charPos = Array.from(clean.slice(0, idx)).length;
    const qLen = Array.from(queryLower).length;
    const start = Math.max(0, charPos - 24);
    const end = Math.min(chars.length, charPos + qLen + 48);
    let s = chars.slice(start, end).join('');
    if (start > 0) s = `…${s}`;
    if (end < chars.length) s += '…';
    return s;
  }
  const chars = Array.from(clean);
  return chars.length > 72 ? `${chars.slice(0, 72).join('')}…` : clean;
}

// ---------- answers.rs port ----------

interface ChapterLayout {
  part: number;
  versions: number[];
  from: number[];
  steps: number;
}

export function isChapterPart(part: JsonObject): boolean {
  const mode = typeof part?.mode === 'string' ? part.mode : 'chapter';
  return mode === 'chapter';
}

function addLayoutSteps(ch: ChapterLayout, part: number, steps: unknown): void {
  if (!Array.isArray(steps)) return;
  for (const st of steps) {
    const starts = [...new Set(ch.from)].sort((a, b) => a - b);
    const reuse = st?.reuseScene;
    const reuses = isNonNegInt(reuse) && reuse < starts.length;
    if (isObj(st?.scene) || reuses) {
      ch.versions.push(part);
      ch.from.push(ch.steps);
    }
    ch.steps += 1;
  }
}

function layoutOf(rec: JsonObject): ChapterLayout[] {
  const out: ChapterLayout[] = [];
  if (!isObj(rec?.lesson)) return out;

  const open = (part: number, lesson: JsonObject): ChapterLayout => {
    const ch: ChapterLayout = { part, versions: [], from: [], steps: 0 };
    if (isObj(lesson.widget) && !isObj(lesson.steps?.[0]?.scene)) {
      ch.versions.push(part);
      ch.from.push(0);
    }
    addLayoutSteps(ch, part, lesson.steps);
    return ch;
  };

  out.push(open(0, rec.lesson));
  const more = Array.isArray(rec.more) ? rec.more : [];
  for (let i = 0; i < more.length; i++) {
    const p = more[i];
    const part = i + 1;
    if (isChapterPart(p)) {
      if (isObj(p?.lesson)) {
        out.push(open(part, p.lesson));
      }
      continue;
    }
    if (p?.mode !== 'extend' || !Array.isArray(p?.steps) || p.steps.length === 0) {
      continue;
    }
    const last = out.length - 1;
    const at = isNonNegInt(p.at) ? Math.min(p.at, last) : last;
    const ch = out[at];
    if (isObj(p.edited)) {
      const from = ch.from.length > 0 ? ch.from[ch.from.length - 1] : 0;
      ch.versions.push(part);
      ch.from.push(from);
    } else if (isObj(p.widget)) {
      ch.versions.push(part);
      ch.from.push(0);
    }
    addLayoutSteps(ch, part, p.steps);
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

function refile(
  rec: JsonObject,
  before: ChapterLayout[],
  moved: (part: number) => number | null,
): void {
  const now = placesOf(layoutOf(rec));
  const to = new Map<string, string>();
  for (const [partNth, oldKey] of placesOf(before)) {
    const [pStr, nStr] = partNth.split(':');
    const np = moved(Number(pStr));
    if (np !== null) {
      const newKey = now.get(`${np}:${nStr}`);
      if (newKey !== undefined) {
        to.set(oldKey, newKey);
      }
    }
  }
  for (const field of FILED) {
    if (isObj(rec[field])) {
      const next: JsonObject = {};
      for (const [k, v] of Object.entries(rec[field])) {
        const nk = to.get(k);
        if (nk !== undefined) next[nk] = v;
      }
      rec[field] = next;
    }
  }
}

function moveAsides(
  rec: JsonObject,
  field: 'notes' | 'retells',
  moved: (part: number) => number | null,
): void {
  if (!Array.isArray(rec[field])) return;
  const kept: JsonObject[] = [];
  for (const n of rec[field]) {
    if (isNonNegInt(n?.part)) {
      const np = moved(n.part);
      if (np !== null) {
        n.part = np;
        kept.push(n);
      }
    }
  }
  rec[field] = kept;
}

function findAside(rec: JsonObject, field: 'notes' | 'retells', id: string): JsonObject | undefined {
  if (!Array.isArray(rec[field])) return undefined;
  return rec[field].find((n: any) => n?.id === id);
}

function pushTo(target: JsonObject, field: string, item: JsonValue): void {
  if (Array.isArray(target[field])) {
    target[field].push(item);
  } else {
    target[field] = [item];
  }
}

function saveNoteOnRecord(rec: JsonObject, noteInput: JsonObject): void {
  if (!isObj(noteInput)) throw new Error('旁註沒有編號');
  const note = clone(noteInput);
  const id = typeof note.id === 'string' && note.id.length > 0 ? note.id : null;
  if (!id) throw new Error('旁註沒有編號');
  if (
    typeof note.quote !== 'string' ||
    note.quote.trim().length === 0 ||
    !isNonNegInt(note.part) ||
    !isNonNegInt(note.k)
  ) {
    throw new Error('旁註沒有對到課文');
  }
  delete note.talk;
  const list = Array.isArray(rec.notes) ? rec.notes : null;
  const idx = list ? list.findIndex((n: any) => n?.id === id) : -1;
  if (idx !== -1 && list) {
    const old = list[idx];
    if (Array.isArray(old?.talk)) {
      note.talk = old.talk;
    }
    list[idx] = note;
  } else {
    pushTo(rec, 'notes', note);
  }
}

export function hasNote(rec: JsonObject, id: string): boolean {
  return Array.isArray(rec?.notes) && rec.notes.some((n: any) => n?.id === id);
}

export function addTurn(rec: JsonObject, id: string, turn: JsonObject): boolean {
  const note = findAside(rec, 'notes', id);
  if (!note) return false;
  pushTo(note, 'talk', turn);
  return true;
}

export function addRetell(rec: JsonObject, retell: JsonObject): void {
  pushTo(rec, 'retells', retell);
}

function removeAside(rec: JsonObject, field: 'notes' | 'retells', id: string): void {
  if (Array.isArray(rec[field])) {
    rec[field] = rec[field].filter((n: any) => n?.id !== id);
  }
}

function keepRetellOnRecord(rec: JsonObject, id: string, kept: boolean): void {
  const r = findAside(rec, 'retells', id);
  if (!r) throw new Error('找不到這次的複述');
  r.kept = kept;
}

function modelsOf(rec: JsonObject): ModelItem[] {
  if (!Array.isArray(rec?.retells)) return [];
  const out: ModelItem[] = [];
  for (const r of rec.retells) {
    if (r?.kept !== true) continue;
    if (!Array.isArray(r.sketches) || r.sketches.length === 0) continue;
    const sketch = r.sketches[r.sketches.length - 1];
    const sketchTitle = typeof sketch?.title === 'string' && sketch.title.trim().length > 0
      ? sketch.title
      : null;
    const lessonTitle = typeof rec?.lesson?.title === 'string' ? rec.lesson.title : '';
    out.push({
      lesson: rec.id,
      retell: r.id,
      title: sketchTitle ?? lessonTitle,
      at: r.at,
      sketch,
    });
  }
  return out;
}

function deletePartOnRecord(rec: JsonObject, part: number): void {
  const before = layoutOf(rec);
  if (!Array.isArray(rec.more)) throw new Error('沒有可以撤銷的追問');
  if (part === 0 || part > rec.more.length) throw new Error('找不到這個追問');

  const more = clone(rec.more) as JsonObject[];
  const chapterIdx = before.findIndex((ch) => ch.part === part);
  const newPart = new Map<number, number>([[0, 0]]);
  const kept: JsonObject[] = [];

  for (let i = 0; i < more.length; i++) {
    const p = more[i];
    let gone = i + 1 === part;
    if (chapterIdx !== -1 && !isChapterPart(p) && isNonNegInt(p?.at)) {
      if (p.at === chapterIdx) gone = true;
      if (p.at > chapterIdx) p.at -= 1;
    }
    if (!gone) {
      kept.push(p);
      newPart.set(i + 1, kept.length);
    }
  }
  rec.more = kept;

  if (chapterIdx !== -1) {
    if (isObj(rec.names)) {
      const nextNames: JsonObject = {};
      for (const [k, v] of Object.entries(rec.names)) {
        if (/^\d+$/.test(k)) {
          const n = Number(k);
          if (n === chapterIdx) continue;
          if (n > chapterIdx) {
            nextNames[String(n - 1)] = v;
            continue;
          }
        }
        nextNames[k] = v;
      }
      rec.names = nextNames;
    }
    if (isObj(rec.pending) && isNonNegInt(rec.pending.at)) {
      if (rec.pending.at === chapterIdx) {
        delete rec.pending;
      } else if (rec.pending.at > chapterIdx) {
        rec.pending.at -= 1;
      }
    }
  }

  const moved = (p: number): number | null => newPart.get(p) ?? null;
  refile(rec, before, moved);
  if (isObj(rec.pending) && (rec.pending.note != null || rec.pending.retell != null)) {
    delete rec.pending;
  }
  moveAsides(rec, 'notes', moved);
  moveAsides(rec, 'retells', moved);
}

export function replaceChapterOnRecord(rec: JsonObject, part: number, lesson: JsonObject): void {
  const before = layoutOf(rec);
  if (part === 0) {
    rec.lesson = clone(lesson);
  } else if (Array.isArray(rec.more) && rec.more[part - 1]) {
    rec.more[part - 1].lesson = clone(lesson);
    rec.more[part - 1].suggestions = clone(lesson.suggestions ?? null);
  }
  refile(rec, before, (p) => (p !== part ? p : null));
  moveAsides(rec, 'notes', (p) => (p !== part ? p : null));
}

function setReviewOnRecord(
  rec: JsonObject,
  sceneKey: string,
  question: string,
  entry: JsonValue,
): void {
  if (!isObj(rec.review)) rec.review = {};
  if (!isObj(rec.review[sceneKey])) rec.review[sceneKey] = {};
  rec.review[sceneKey][question] = entry;
}

function slimWidget(w: unknown): void {
  if (!isObj(w)) return;
  if (w.kind !== 'quiz' && w.kind !== 'passage') {
    const kind = w.kind;
    for (const k of Object.keys(w)) delete w[k];
    w.kind = kind;
  }
}

function slimPart(v: unknown, key: string): void {
  if (!isObj(v)) return;
  for (const k of [key, 'widget']) {
    if (k in v) slimWidget(v[k]);
  }
  if (Array.isArray(v.steps)) {
    for (const st of v.steps) {
      if (isObj(st) && 'scene' in st) slimWidget(st.scene);
    }
  }
}

function reviewRecordOf(rec: JsonObject): JsonObject | null {
  if (!isObj(rec?.lesson)) return null;
  if (!isObj(rec.quiz) || Object.keys(rec.quiz).length === 0) return null;
  const keep = [
    'id', 'question', 'status', 'createdAt', 'step', 'customTitle',
    'course', 'names', 'lesson', 'more', 'quiz', 'review',
  ];
  const out: JsonObject = {};
  for (const k of keep) {
    if (rec[k] !== undefined && rec[k] !== null) {
      out[k] = clone(rec[k]);
    }
  }
  slimPart(out.lesson, 'widget');
  if (Array.isArray(out.more)) {
    for (const p of out.more) {
      if (isObj(p?.lesson)) slimPart(p.lesson, 'widget');
      slimPart(p, 'edited');
    }
  }
  return out;
}

// ---------- lib.rs pure helpers ----------

function courseWritten(rec: JsonObject): number {
  const first = isObj(rec?.lesson) ? 1 : 0;
  const rest = Array.isArray(rec?.more)
    ? rec.more.filter((p: any) => p?.course === true).length
    : 0;
  return first + rest;
}

export function moreSteps(rec: JsonObject): number {
  if (!Array.isArray(rec?.more)) return 0;
  let sum = 0;
  for (const p of rec.more) {
    if (p?.mode === 'text') sum += 1;
    else if (p?.mode === 'extend') sum += Array.isArray(p?.steps) ? p.steps.length : 0;
    else sum += Array.isArray(p?.lesson?.steps) ? p.lesson.steps.length : 0;
  }
  return sum;
}

function lessonDisplayTitle(rec: JsonObject): string {
  for (const cand of [
    rec?.customTitle,
    rec?.course?.title,
    rec?.lesson?.title,
    rec?.question,
  ]) {
    if (typeof cand === 'string' && cand.trim().length > 0) {
      return cand.trim();
    }
  }
  return '';
}

export function addCost(total: JsonValue, c: JsonValue): JsonValue {
  if (!isObj(total)) return clone(c);
  const out: JsonObject = clone(total);
  for (const k of ['usd', 'input', 'output', 'cacheRead', 'cacheWrite']) {
    const a = typeof total[k] === 'number' ? total[k] : 0;
    const b = isObj(c) && typeof c[k] === 'number' ? c[k] : 0;
    const sum = a + b;
    out[k] = k === 'usd' ? sum : Math.trunc(sum);
  }
  if (isObj(c)) {
    for (const k of ['session', 'total']) {
      if (c[k] !== undefined && c[k] !== null) {
        out[k] = clone(c[k]);
      }
    }
  }
  return out;
}

// ---------- Git helpers (library.rs port) ----------

function runGit(dir: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      {
        cwd: dir,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        maxBuffer: 16 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            reject(new Error('找不到 git，先安裝 Git 再試'));
          } else {
            const se = (stderr ?? '').trim();
            const so = (stdout ?? '').trim();
            const msg = se || so || err.message;
            reject(new Error(`git ${args[0] ?? ''}：${msg}`));
          }
          return;
        }
        resolve((stdout ?? '').replace(/\s+$/, ''));
      },
    );
    child.stdin?.on('error', reject);
    child.stdin?.end(input);
  });
}

async function gitAvailable(): Promise<boolean> {
  try {
    await runGit(os.tmpdir(), ['--version']);
    return true;
  } catch {
    return false;
  }
}

async function gitInRepo(dir: string): Promise<boolean> {
  try {
    return (await runGit(dir, ['rev-parse', '--is-inside-work-tree'])) === 'true';
  } catch {
    return false;
  }
}

async function gitUpstream(dir: string): Promise<string | null> {
  try {
    const s = await runGit(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    return s.length > 0 ? s : null;
  } catch {
    return null;
  }
}

async function gitOrigin(dir: string): Promise<string | null> {
  try {
    const s = await runGit(dir, ['remote', 'get-url', 'origin']);
    return s.length > 0 ? s : null;
  } catch {
    return null;
  }
}

// The default library shares its parent with login secrets, attachments and sessions.
const libraryFiles = ['lessons/*.json', 'folders.json', 'settings.json', '.gitignore'];

async function gitStatusOf(dir: string): Promise<GitStatus> {
  if (!(await gitAvailable())) return { git: false };
  if (!(await gitInRepo(dir))) return { git: true, repo: false };

  let branch: string | null = null;
  let ahead = 0;
  let behind = 0;
  let changes = 0;

  try {
    const s = await runGit(dir, ['status', '--porcelain=v2', '--branch', '--', ...libraryFiles]);
    for (const line of s.split(/\r?\n/)) {
      if (line.startsWith('# branch.head ')) {
        branch = line.slice('# branch.head '.length);
      } else if (line.startsWith('# branch.ab ')) {
        const parts = line.slice('# branch.ab '.length).trim().split(/\s+/);
        ahead = Number((parts[0] ?? '0').replace(/^\+/, '')) || 0;
        behind = Number((parts[1] ?? '0').replace(/^-/, '')) || 0;
      } else if (line.length > 0 && !line.startsWith('#')) {
        changes += 1;
      }
    }
  } catch {
    // keep defaults
  }

  let last: { at: number; message: string } | null = null;
  try {
    const s = await runGit(dir, ['log', '-1', '--format=%ct%x09%s']);
    const tab = s.indexOf('\t');
    if (tab !== -1) {
      const ts = Number(s.slice(0, tab));
      if (Number.isFinite(ts)) {
        last = { at: ts * 1000, message: s.slice(tab + 1) };
      }
    }
  } catch {
    // empty repo has no commits yet
  }

  return {
    git: true,
    repo: true,
    branch,
    changes,
    ahead,
    behind,
    upstream: await gitUpstream(dir),
    remote: await gitOrigin(dir),
    last,
  };
}

function commitMessage(): string {
  const host = process.env.COMPUTERNAME || process.env.HOSTNAME || '';
  return host ? `Update lessons from ${host}` : 'Update lessons';
}

async function gitCommit(dir: string): Promise<boolean> {
  // Git rejects unmatched paths on the first commit. Include deleted files via
  // the index and pass a NUL-delimited list so paths are never parsed as options.
  const files = (await runGit(dir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...libraryFiles]))
    .split('\0').filter(Boolean);
  if (!files.length) return false;
  const input = files.join('\0') + '\0';
  const paths = ['--pathspec-from-file=-', '--pathspec-file-nul'];
  await runGit(dir, ['add', '-A', ...paths], input);
  if (!(await runGit(dir, ['diff', '--cached', '--name-only', '--', ...libraryFiles]))) return false;
  await runGit(dir, ['commit', '--only', '-m', commitMessage(), ...paths], input);
  return true;
}

async function gitPull(dir: string): Promise<void> {
  const up = await gitUpstream(dir);
  if (!up) throw new Error('這個分支還沒有追蹤遠端，先推送一次');
  await runGit(dir, ['fetch', '--quiet']);
  try {
    await runGit(dir, ['rebase', '--autostash', up]);
  } catch (e: any) {
    try {
      await runGit(dir, ['rebase', '--abort']);
    } catch {
      // ignore
    }
    throw new Error(`合併時有衝突，已還原，沒有改動任何課程。${e?.message ?? e}`);
  }
}

async function gitPush(dir: string): Promise<void> {
  if (await gitUpstream(dir)) {
    await runGit(dir, ['push', '--quiet']);
  } else if (await gitOrigin(dir)) {
    await runGit(dir, ['push', '--quiet', '-u', 'origin', 'HEAD']);
  } else {
    throw new Error('還沒有設定遠端');
  }
}

async function gitSetRemote(dir: string, url: string): Promise<void> {
  if (!url || url.startsWith('-') || /\s/.test(url)) {
    throw new Error('遠端網址格式不對');
  }
  if (await gitOrigin(dir)) {
    await runGit(dir, ['remote', 'set-url', 'origin', url]);
  } else {
    await runGit(dir, ['remote', 'add', 'origin', url]);
  }
}

// ---------- Factory ----------

export function createStore(root: string, options: StoreOptions = {}): Store {
  const dataRoot = path.resolve(root);
  ensureDir(dataRoot);

  let customLibrary: string | null = null;
  let seq = 1;
  const knownRefs = new Set<string>();
  const emitFn = options.emit ?? (() => {});
  const isBusyFn = options.isBusy ?? (() => false);

  const nowMs = () => Date.now();
  const nextSeq = () => seq++;

  const configPath = () => {
    ensureDir(dataRoot);
    return path.join(dataRoot, STORAGE_CONFIG);
  };

  // library::boot
  {
    const v = readJsonOrNull(configPath());
    if (isObj(v) && typeof v.library === 'string' && v.library.length > 0) {
      try {
        if (fs.statSync(v.library).isDirectory()) {
          customLibrary = v.library;
        }
      } catch {
        // missing custom library falls back to app data folder
      }
    }
  }

  const dataDir = () => dataRoot;
  const tempDir = () => ensureDir(path.join(dataRoot, 'temp'));
  const sessionsDir = () => ensureDir(path.join(dataRoot, 'sessions'));
  const libraryDir = () => customLibrary ?? dataRoot;
  const isCustomLibrary = () => customLibrary !== null;
  const lessonsDir = () => ensureDir(path.join(libraryDir(), 'lessons'));
  const foldersPath = () => {
    ensureDir(libraryDir());
    return path.join(libraryDir(), 'folders.json');
  };

  const lessonPath = (id: string): string => {
    if (!isLessonId(id)) throw new Error(`bad lesson id: ${id}`);
    return path.join(lessonsDir(), `${id}.json`);
  };

  const readRecord = (id: string): JsonObject => {
    const raw = fs.readFileSync(lessonPath(id), 'utf8');
    return JSON.parse(raw);
  };

  const writeRecord = (id: string, rec: JsonObject): void => {
    writeJsonAtomic(lessonPath(id), rec);
  };

  const changeRecord = (id: string, fn: (rec: JsonObject) => void): void => {
    const rec = readRecord(id);
    fn(rec);
    writeRecord(id, rec);
  };

  const listLessonIds = (): string[] => {
    const dir = lessonsDir();
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.json')) {
        out.push(entry.name.slice(0, -5));
      }
    }
    return out;
  };

  const resetInterrupted = (): number => {
    let count = 0;
    for (const id of listLessonIds()) {
      try {
        const r = readRecord(id);
        const target = isObj(r.pending) ? r.pending : r;
        if (target.status === 'generating') {
          target.status = 'error';
          target.error = '上次生成到一半被中斷了';
          writeRecord(id, r);
          count += 1;
        }
      } catch {
        // skip malformed records
      }
    }
    return count;
  };

  const readFolders = (): Folder[] => {
    const p = foldersPath();
    if (!fs.existsSync(p)) return [];
    const v = readJsonOrNull(p);
    return Array.isArray(v) ? v : [];
  };

  const writeFolders = (list: Folder[]): void => {
    writeJsonAtomic(foldersPath(), list);
  };

  const rememberRef = (p: string): void => {
    knownRefs.add(p);
  };

  const normalizeRefs = (refs: string[] | null | undefined, max: number): string[] => {
    const out: string[] = [];
    for (const p of refs ?? []) {
      const target = refPath(p);
      rememberRef(target);
      if (!out.some((x) => x.toLowerCase() === target.toLowerCase())) {
        out.push(target);
      }
    }
    if (out.length > max) {
      throw new Error(`最多附 ${max} 個檔案或資料夾`);
    }
    return out;
  };

  const isAllowedPath = (targetPath: string): boolean => {
    const td = tryCanonicalize(tempDir());
    if (td && pathWithin(targetPath, td)) return true;
    for (const r of knownRefs) {
      if (pathWithin(targetPath, r)) return true;
    }
    for (const id of listLessonIds()) {
      const rec = readJsonOrNull(path.join(lessonsDir(), `${id}.json`));
      if (isObj(rec) && Array.isArray(rec.refs)) {
        for (const item of rec.refs) {
          if (typeof item === 'string' && pathWithin(targetPath, item)) {
            return true;
          }
        }
      }
    }
    return false;
  };

  const cleanupSessionFiles = (sid: string): void => {
    if (!sid || !/^[A-Za-z0-9_-]+$/.test(sid)) return;
    const jsonlName = `${sid}.jsonl`;
    const removeIn = (dir: string) => {
      const f = path.join(dir, jsonlName);
      try {
        if (fs.existsSync(f) && fs.statSync(f).isFile()) fs.unlinkSync(f);
      } catch {
        // ignore
      }
      const sub = path.join(dir, sid);
      try {
        if (fs.existsSync(sub) && fs.statSync(sub).isDirectory()) {
          fs.rmSync(sub, { recursive: true, force: true });
        }
      } catch {
        // ignore
      }
    };
    removeIn(sessionsDir());
    const home = process.env.USERPROFILE || process.env.HOME;
    if (home) {
      // Only this app's workspace can own the transcript. Imported record IDs
      // must never trigger removal in unrelated Claude projects.
      const project = sessionsDir().replace(/[^a-zA-Z0-9]/g, '-');
      removeIn(path.join(home, '.claude', 'projects', project));
    }
  };

  const cleanupTempRefs = (candidateRefs: string[]): void => {
    const td = tryCanonicalize(tempDir());
    if (!td) return;
    const tempCandidates: string[] = [];
    for (const r of candidateRefs) {
      const c = tryCanonicalize(r);
      if (c && pathWithin(c, td)) {
        try {
          if (fs.statSync(c).isFile()) tempCandidates.push(c);
        } catch {
          // ignore
        }
      }
    }
    if (tempCandidates.length === 0) return;

    const inUse: string[] = [];
    for (const id of listLessonIds()) {
      const rec = readJsonOrNull(path.join(lessonsDir(), `${id}.json`));
      if (isObj(rec) && Array.isArray(rec.refs)) {
        for (const item of rec.refs) {
          if (typeof item === 'string') {
            const c = tryCanonicalize(item);
            if (c) inUse.push(c);
          }
        }
      }
    }
    for (const cand of tempCandidates) {
      const stillUsed = inUse.some((u) => pathWithin(cand, u) && pathWithin(u, cand));
      if (!stillUsed) {
        try {
          fs.unlinkSync(cand);
        } catch {
          // ignore
        }
      }
    }
  };

  const libraryStatusJson = (): LibraryStatus => ({
    path: libraryDir(),
    custom: isCustomLibrary(),
    defaultPath: dataDir(),
  });

  const mergeInto = (from: string, to: string): number => {
    const src = path.join(from, 'lessons');
    const dst = path.join(to, 'lessons');
    try {
      ensureDir(dst);
    } catch (e: any) {
      throw new Error(`無法建立 lessons 資料夾：${e?.message ?? e}`);
    }
    let copied = 0;
    if (fs.existsSync(src) && path.resolve(src) !== path.resolve(dst)) {
      for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const target = path.join(dst, entry.name);
        if (!fs.existsSync(target)) {
          const sp = path.join(src, entry.name);
          try {
            fs.copyFileSync(sp, target);
            copied += 1;
          } catch (e: any) {
            throw new Error(`無法複製 ${sp}：${e?.message ?? e}`);
          }
        }
      }
    }
    const readArr = (p: string): JsonObject[] => {
      const v = readJsonOrNull(p);
      return Array.isArray(v) ? v : [];
    };
    const toFolders = path.join(to, 'folders.json');
    const list = readArr(toFolders);
    const before = list.length;
    for (const f of readArr(path.join(from, 'folders.json'))) {
      if (!list.some((x) => deepEqual(x?.id, f?.id))) {
        list.push(f);
      }
    }
    if (list.length !== before || !fs.existsSync(toFolders)) {
      writeJsonAtomic(toFolders, list);
    }
    const fromSettings = path.join(from, SETTINGS);
    const toSettings = path.join(to, SETTINGS);
    if (fs.existsSync(fromSettings) && !fs.existsSync(toSettings)) {
      fs.copyFileSync(fromSettings, toSettings);
    }
    return copied;
  };

  const importBundle = (v: JsonValue, keepExisting: boolean): ImportResult => {
    let lessons: JsonObject[];
    let folders: JsonObject[];
    if (isObj(v) && v.format === BUNDLE) {
      lessons = Array.isArray(v.lessons) ? v.lessons : [];
      folders = Array.isArray(v.folders) ? v.folders : [];
    } else if (isObj(v) && typeof v.id === 'string' && typeof v.question === 'string') {
      lessons = [v];
      folders = [];
    } else {
      throw new Error('這不是 Unfold 的課程檔');
    }

    const fList = readFolders();
    const fBefore = fList.length;
    for (const f of folders) {
      if (
        isObj(f) &&
        typeof f.id === 'string' &&
        isValidId(f.id) &&
        typeof f.name === 'string' &&
        !fList.some((x) => x.id === f.id)
      ) {
        fList.push(f as Folder);
      }
    }
    if (fList.length !== fBefore) {
      writeFolders(fList);
    }

    let added = 0;
    let skipped = 0;
    for (const rawRec of lessons) {
      if (!isObj(rawRec) || typeof rawRec.id !== 'string' || !isValidId(rawRec.id)) {
        skipped += 1;
        continue;
      }
      if (typeof rawRec.question !== 'string') {
        skipped += 1;
        continue;
      }
      const rec = clone(rawRec);
      if (rec.status === 'generating') {
        rec.status = 'error';
        rec.error = '匯出時還在生成';
      }
      if (isObj(rec.pending) && rec.pending.status === 'generating') {
        rec.pending.status = 'error';
        rec.pending.error = '匯出時還在生成';
      }

      const id = rawRec.id;
      let newId = id;
      if (fs.existsSync(lessonPath(id))) {
        let existing: JsonObject | null = null;
        try {
          existing = readRecord(id);
        } catch {
          existing = null;
        }
        if (existing !== null && (keepExisting || deepEqual(existing, rec))) {
          skipped += 1;
          continue;
        }
        let n = 2;
        while (fs.existsSync(path.join(lessonsDir(), `${id}-${n}.json`))) {
          n += 1;
        }
        newId = `${id}-${n}`;
        rec.id = newId;
      }
      writeRecord(newId, rec);
      added += 1;
    }
    emitFn({ id: '', type: 'changed' });
    return { added, skipped };
  };

  async function onLibrary(
    reload: boolean,
    fn: (dir: string) => Promise<string | null>,
  ): Promise<GitStatus> {
    const dir = libraryDir();
    let note: string | null = null;
    try {
      note = await fn(dir);
    } finally {
      if (reload) {
        emitFn({ id: '', type: 'changed' });
        emitFn({ id: '', type: 'settings' });
      }
    }
    const st = await gitStatusOf(dir);
    st.note = note;
    return st;
  }

  // ---- Desktop command handlers ----

  const rawCommands: Record<string, (args?: any) => any> = {
    inspect_ref(args = {}): RefInfo {
      const target = refPath(reqStr(args, 'path'));
      rememberRef(target);
      const name = path.basename(target) || target;
      return { path: target, name, kind: refKind(target) };
    },

    save_clipboard_image(args = {}): RefInfo {
      const dataBase64 = reqStr(args, 'dataBase64');
      if (dataBase64.length > MAX_CLIPBOARD_BASE64) {
        throw new Error('圖片過大（上限約 25 MB）');
      }
      const bytes = decodeBase64(dataBase64);
      if (bytes.length === 0) {
        throw new Error('剪貼簿圖片是空的');
      }
      const rawExt = (optStr(args, 'ext') ?? 'png').toLowerCase().replace(/^\./, '');
      const safeExt =
        rawExt === 'jpg' || rawExt === 'jpeg' ? 'jpg'
          : rawExt === 'gif' ? 'gif'
            : rawExt === 'webp' ? 'webp'
              : rawExt === 'bmp' ? 'bmp'
                : 'png';
      const s = nextSeq();
      const ts = nowMs().toString(16);
      const rawName = optStr(args, 'name')?.trim() || '';
      let fileName: string;
      if (rawName) {
        const parsedStem = path.parse(rawName).name || 'clip';
        const stem = parsedStem.replace(/[^0-9A-Za-z\u00C0-\u024F\u4E00-\u9FFF\-_ ]/g, '').slice(0, 40).trim();
        fileName = stem ? `${stem}-${s}.${safeExt}` : `截圖-${ts}-${s}.${safeExt}`;
      } else {
        fileName = `截圖-${ts}-${s}.${safeExt}`;
      }
      const dest = path.join(tempDir(), fileName);
      try {
        fs.writeFileSync(dest, bytes);
      } catch (e: any) {
        throw new Error(`無法儲存剪貼簿圖片：${e?.message ?? e}`);
      }
      const canon = refPath(dest);
      rememberRef(canon);
      return { path: canon, name: fileName, kind: 'image' };
    },

    list_folders(): Folder[] {
      return readFolders();
    },

    create_folder(args = {}): Folder {
      const name = reqStr(args, 'name').trim();
      if (!name) throw new Error('資料夾名稱不能是空的');
      const list = readFolders();
      const ts = nowMs();
      const folder: Folder = {
        id: `f-${ts.toString(16)}-${nextSeq()}`,
        name,
        createdAt: ts,
      };
      list.push(folder);
      writeFolders(list);
      return folder;
    },

    rename_folder(args = {}): null {
      const id = reqStr(args, 'id');
      const name = reqStr(args, 'name').trim();
      if (!name) throw new Error('資料夾名稱不能是空的');
      const list = readFolders();
      const item = list.find((f) => f.id === id);
      if (!item) throw new Error('找不到這個資料夾');
      item.name = name;
      writeFolders(list);
      return null;
    },

    delete_folder(args = {}): null {
      const id = reqStr(args, 'id');
      const list = readFolders().filter((f) => f.id !== id);
      writeFolders(list);
      for (const lid of listLessonIds()) {
        try {
          const rec = readRecord(lid);
          if (rec.folderId === id) {
            delete rec.folderId;
            writeRecord(lid, rec);
          }
        } catch {
          // ignore unreadable records
        }
      }
      return null;
    },

    list_lessons(): LessonSummary[] {
      const out: LessonSummary[] = [];
      for (const id of listLessonIds()) {
        const rec = readJsonOrNull(path.join(lessonsDir(), `${id}.json`));
        if (!isObj(rec)) continue;
        const l = isObj(rec.lesson) ? rec.lesson : undefined;
        const title =
          typeof rec.customTitle === 'string' ? rec.customTitle
            : typeof rec.course?.title === 'string' ? rec.course.title
              : l?.title;
        out.push({
          id: rec.id,
          question: rec.question,
          status: rec.status,
          createdAt: rec.createdAt,
          step: rec.step,
          title,
          customTitle: rec.customTitle,
          subject: l?.subject,
          total: Array.isArray(l?.steps) ? l.steps.length + moreSteps(rec) : undefined,
          course: Array.isArray(rec.course?.outline)
            ? { written: courseWritten(rec), planned: rec.course.outline.length }
            : undefined,
          refs: Array.isArray(rec.refs) ? rec.refs.length : undefined,
          folderId: rec.folderId,
          pinned: rec.pinned,
        });
      }
      out.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      return out;
    },

    search_lessons(args = {}): SearchHit[] {
      const q = reqStr(args, 'query').trim().toLowerCase();
      if (!q) return [];
      const terms = q.split(/\s+/).filter(Boolean);
      const matchesAll = (s: string) => {
        const low = s.toLowerCase();
        return terms.every((t) => low.includes(t));
      };

      const hits: { ts: number; hit: SearchHit }[] = [];
      for (const lid of listLessonIds()) {
        const rec = readJsonOrNull(path.join(lessonsDir(), `${lid}.json`));
        if (!isObj(rec) || typeof rec.id !== 'string') continue;
        const created = typeof rec.createdAt === 'number' ? rec.createdAt : 0;
        const title = lessonDisplayTitle(rec);

        let found: { step: number; snippet: string } | null = null;
        if (matchesAll(title)) {
          found = {
            step: isNonNegInt(rec.step) ? rec.step : 0,
            snippet: typeof rec.question === 'string' ? rec.question : '',
          };
        } else if (typeof rec.question === 'string' && matchesAll(rec.question)) {
          found = { step: 0, snippet: makeSnippet(rec.question, terms[0]) };
        }

        if (!found) {
          const chapters: string[][] = [];
          if (Array.isArray(rec.lesson?.steps)) {
            chapters.push(rec.lesson.steps.map((st: any) => (typeof st?.text === 'string' ? st.text : '')));
          }
          if (Array.isArray(rec.more)) {
            for (const p of rec.more) {
              const mode = typeof p?.mode === 'string' ? p.mode : 'chapter';
              if (mode === 'chapter') {
                if (Array.isArray(p?.lesson?.steps)) {
                  chapters.push(p.lesson.steps.map((st: any) => (typeof st?.text === 'string' ? st.text : '')));
                }
              } else if (chapters.length > 0) {
                const c = isNonNegInt(p?.at) ? Math.min(p.at, chapters.length - 1) : chapters.length - 1;
                if (mode === 'extend' && Array.isArray(p?.steps)) {
                  for (const st of p.steps) {
                    chapters[c].push(typeof st?.text === 'string' ? st.text : '');
                  }
                } else if (mode === 'text' && typeof p?.text === 'string') {
                  chapters[c].push(p.text);
                }
              }
            }
          }
          let idx = 0;
          outer: for (const items of chapters) {
            for (const txt of items) {
              if (matchesAll(txt)) {
                found = { step: idx, snippet: makeSnippet(txt, terms[0]) };
                break outer;
              }
              idx += 1;
            }
          }
        }

        if (found) {
          hits.push({
            ts: created,
            hit: { id: rec.id, title, snippet: found.snippet, step: found.step },
          });
        }
      }
      hits.sort((a, b) => b.ts - a.ts);
      return hits.slice(0, 30).map((h) => h.hit);
    },

    get_lesson(args = {}): JsonObject {
      return readRecord(reqStr(args, 'id'));
    },

    set_progress(args = {}): null {
      const id = reqStr(args, 'id');
      const step = Math.trunc(reqNum(args, 'step'));
      changeRecord(id, (rec) => {
        rec.step = step;
      });
      return null;
    },

    save_quiz(args = {}): null {
      const id = reqStr(args, 'id');
      const sceneKey = reqStr(args, 'sceneKey');
      const state = args.state;
      changeRecord(id, (rec) => {
        if (!isObj(rec.quiz)) rec.quiz = {};
        rec.quiz[sceneKey] = state;
      });
      return null;
    },

    review_lessons(): JsonObject[] {
      const out: JsonObject[] = [];
      for (const id of listLessonIds()) {
        const rec = readJsonOrNull(path.join(lessonsDir(), `${id}.json`));
        if (!isObj(rec)) continue;
        const slim = reviewRecordOf(rec);
        if (slim) out.push(slim);
      }
      return out;
    },

    save_review(args = {}): null {
      const id = reqStr(args, 'id');
      const sceneKey = reqStr(args, 'sceneKey');
      const questionId = reqStr(args, 'questionId');
      const entry = args.entry;
      changeRecord(id, (rec) => {
        setReviewOnRecord(rec, sceneKey, questionId, entry);
      });
      return null;
    },

    save_note(args = {}): null {
      const id = reqStr(args, 'id');
      changeRecord(id, (rec) => {
        saveNoteOnRecord(rec, args.note);
      });
      return null;
    },

    delete_note(args = {}): null {
      const id = reqStr(args, 'id');
      const note = reqStr(args, 'note');
      changeRecord(id, (rec) => {
        if (isObj(rec.pending) && rec.pending.note === note) {
          if (rec.pending.status === 'generating') {
            throw new Error('這則旁註還在回答');
          }
          delete rec.pending;
        }
        removeAside(rec, 'notes', note);
      });
      return null;
    },

    keep_retell(args = {}): null {
      const id = reqStr(args, 'id');
      const retell = reqStr(args, 'retell');
      const kept = reqBool(args, 'kept');
      changeRecord(id, (rec) => {
        keepRetellOnRecord(rec, retell, kept);
      });
      return null;
    },

    delete_retell(args = {}): null {
      const id = reqStr(args, 'id');
      const retell = reqStr(args, 'retell');
      changeRecord(id, (rec) => {
        removeAside(rec, 'retells', retell);
      });
      return null;
    },

    list_models(): ModelItem[] {
      const out: ModelItem[] = [];
      for (const id of listLessonIds()) {
        const rec = readJsonOrNull(path.join(lessonsDir(), `${id}.json`));
        if (!isObj(rec)) continue;
        out.push(...modelsOf(rec));
      }
      out.sort((a, b) => (typeof b.at === 'number' ? b.at : 0) - (typeof a.at === 'number' ? a.at : 0));
      return out;
    },

    update_lesson_meta(args = {}): null {
      const id = reqStr(args, 'id');
      const pinned = optBool(args, 'pinned');
      const folderId = optStr(args, 'folderId');
      const title = optStr(args, 'title');
      changeRecord(id, (rec) => {
        if (!isObj(rec)) throw new Error('課程格式不正確');
        if (pinned !== null) {
          if (pinned) rec.pinned = true;
          else delete rec.pinned;
        }
        if (folderId !== null) {
          const fid = folderId.trim();
          if (fid) rec.folderId = fid;
          else delete rec.folderId;
        }
        if (title !== null) {
          const t = title.trim();
          if (t) rec.customTitle = t;
          else delete rec.customTitle;
        }
      });
      return null;
    },

    rename_chapter(args = {}): null {
      const id = reqStr(args, 'id');
      const chapter = Math.trunc(reqNum(args, 'chapter'));
      const name = reqStr(args, 'name').trim();
      changeRecord(id, (rec) => {
        if (!isObj(rec.names)) rec.names = {};
        if (!name) delete rec.names[String(chapter)];
        else rec.names[String(chapter)] = name;
      });
      return null;
    },

    delete_lesson(args = {}): null {
      const id = reqStr(args, 'id');
      let old: JsonObject | null = null;
      try {
        old = readRecord(id);
      } catch {
        old = null;
      }
      fs.unlinkSync(lessonPath(id));
      if (old) {
        if (typeof old.session === 'string') {
          cleanupSessionFiles(old.session);
        }
        if (Array.isArray(old.refs)) {
          const refs = old.refs.filter((v: any): v is string => typeof v === 'string');
          cleanupTempRefs(refs);
        }
      }
      return null;
    },

    delete_part(args = {}): null {
      const id = reqStr(args, 'id');
      const part = Math.trunc(reqNum(args, 'part'));
      if (part === 0) throw new Error('不能刪除第一章');
      if (isBusyFn(id)) throw new Error('這一課還在生成');
      changeRecord(id, (rec) => {
        deletePartOnRecord(rec, part);
        const firstSteps = Array.isArray(rec.lesson?.steps) ? rec.lesson.steps.length : 0;
        const total = firstSteps + moreSteps(rec);
        const curStep = isNonNegInt(rec.step) ? rec.step : 0;
        if (total > 0 && curStep >= total) {
          rec.step = total - 1;
        }
      });
      return null;
    },

    dismiss_pending(args = {}): null {
      const id = reqStr(args, 'id');
      if (isBusyFn(id)) throw new Error('這一課還在生成');
      changeRecord(id, (rec) => {
        if (isObj(rec.pending) && rec.pending.status !== 'generating') {
          delete rec.pending;
        }
      });
      return null;
    },

    get_settings(): JsonObject | null {
      const v = readJsonOrNull(path.join(libraryDir(), SETTINGS));
      return isObj(v) ? v : null;
    },

    set_settings(args = {}): null {
      const settings = args.settings;
      if (!isObj(settings) || Buffer.byteLength(JSON.stringify(settings), 'utf8') > MAX_SETTINGS_BYTES) {
        throw new Error('設定格式不對');
      }
      const dir = ensureDir(libraryDir());
      const p = path.join(dir, SETTINGS);
      const existing = readJsonOrNull(p);
      if (existing !== null && deepEqual(existing, settings)) {
        return null;
      }
      writeJsonAtomic(p, settings);
      emitFn({ id: '', type: 'settings' });
      return null;
    },

    library_status(): LibraryStatus {
      return libraryStatusJson();
    },

    library_set_dir(args = {}): LibraryStatus {
      if (isBusyFn()) {
        throw new Error('還有課程在生成，等它寫完再換位置');
      }
      const rawPath = optStr(args, 'path')?.trim() || '';
      let target: string | null = null;
      if (rawPath) {
        if (!path.isAbsolute(rawPath)) {
          throw new Error('找不到這個資料夾');
        }
        try {
          if (!fs.statSync(rawPath).isDirectory()) {
            throw new Error('找不到這個資料夾');
          }
        } catch {
          throw new Error('找不到這個資料夾');
        }
        target = rawPath;
      }
      const to = target ?? dataDir();
      const from = libraryDir();
      const fromCanon = tryCanonicalize(from) ?? path.resolve(from);
      const toCanon = tryCanonicalize(to) ?? path.resolve(to);
      const same = process.platform === 'win32'
        ? fromCanon.toLowerCase() === toCanon.toLowerCase()
        : fromCanon === toCanon;
      const copied = same ? 0 : mergeInto(from, to);
      writeJsonAtomic(configPath(), { library: target });
      customLibrary = target;
      emitFn({ id: '', type: 'changed' });
      emitFn({ id: '', type: 'settings' });
      const st = libraryStatusJson();
      st.copied = copied;
      return st;
    },

    library_git_status(): Promise<GitStatus> {
      return onLibrary(false, async () => null);
    },

    library_git_init(args = {}): Promise<GitStatus> {
      const remote = optStr(args, 'remote')?.trim() || '';
      return onLibrary(false, async (dir) => {
        if (!(await gitInRepo(dir))) {
          await runGit(dir, ['init', '--quiet']);
        }
        const ignore = path.join(dir, '.gitignore');
        if (!fs.existsSync(ignore)) {
          fs.writeFileSync(ignore, '*.tmp\n/remote.json\n/storage.json\n/sessions/\n/temp/\n', 'utf8');
        }
        if (remote) {
          await gitSetRemote(dir, remote);
        }
        await gitCommit(dir);
        return '已建立 git 儲存庫';
      });
    },

    library_git_remote(args = {}): Promise<GitStatus> {
      const url = reqStr(args, 'url').trim();
      return onLibrary(false, async (dir) => {
        await gitSetRemote(dir, url);
        return '已設定遠端';
      });
    },

    library_git(args = {}): Promise<GitStatus> {
      const action = reqStr(args, 'action');
      const reload = action === 'pull' || action === 'sync';
      return onLibrary(reload, async (dir) => {
        if (!(await gitInRepo(dir))) {
          throw new Error('課程資料夾還不是 git 儲存庫');
        }
        if (action === 'commit') {
          return (await gitCommit(dir)) ? '已提交' : '沒有新的變更';
        }
        if (action === 'pull') {
          await gitCommit(dir);
          await gitPull(dir);
          return '已拉取';
        }
        if (action === 'push') {
          await gitCommit(dir);
          await gitPush(dir);
          return '已推送';
        }
        if (action === 'sync') {
          await gitCommit(dir);
          if (await gitUpstream(dir)) {
            await gitPull(dir);
          }
          await gitPush(dir);
          return '已同步';
        }
        throw new Error(`unknown git action: ${action}`);
      });
    },

    export_lessons(args = {}): number {
      const outPath = reqStr(args, 'path');
      const ids = optStrArray(args, 'ids');
      const idSet = ids ? new Set(ids) : null;
      const lessons: JsonObject[] = [];
      for (const lid of listLessonIds()) {
        const rec = readJsonOrNull(path.join(lessonsDir(), `${lid}.json`));
        if (!isObj(rec)) continue;
        const id = typeof rec.id === 'string' ? rec.id : '';
        if (!idSet || idSet.has(id)) {
          lessons.push(rec);
        }
      }
      if (lessons.length === 0) {
        throw new Error('沒有可以匯出的課程');
      }
      lessons.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
      const used = new Set(
        lessons.map((r) => r.folderId).filter((fid): fid is string => typeof fid === 'string'),
      );
      const folders = readFolders().filter((f) => used.has(f.id));
      const bundle = {
        format: BUNDLE,
        version: 1,
        exportedAt: nowMs(),
        folders,
        lessons,
      };
      try {
        fs.writeFileSync(outPath, JSON.stringify(bundle, null, 2), 'utf8');
      } catch (e: any) {
        throw new Error(`無法寫入檔案：${e?.message ?? e}`);
      }
      return lessons.length;
    },

    import_lessons(args = {}): ImportResult {
      const inPath = reqStr(args, 'path');
      let raw: string;
      try {
        raw = fs.readFileSync(inPath, 'utf8');
      } catch (e: any) {
        throw new Error(`無法讀取檔案：${e?.message ?? e}`);
      }
      let v: JsonValue;
      try {
        v = JSON.parse(raw);
      } catch {
        throw new Error('這不是 Unfold 的課程檔');
      }
      return importBundle(v, false);
    },

    import_samples(args = {}): ImportResult {
      const bundle = args.bundle;
      if (!isObj(bundle) || bundle.format !== BUNDLE) {
        throw new Error('範例課程格式不正確');
      }
      return importBundle(bundle, true);
    },
  };

  // Wrap mutating commands so connected windows/devices receive change notifications,
  // matching `with_notify` + `after_call` in Rust `lib.rs`.
  const commands: Record<string, (args?: any) => any> = {};
  for (const [cmd, fn] of Object.entries(rawCommands)) {
    if (MUTATING_COMMANDS.has(cmd)) {
      commands[cmd] = (args: any = {}) => {
        const res = fn(args);
        const id = cmd.endsWith('_folder') ? '' : typeof args?.id === 'string' ? args.id : '';
        emitFn({ id, type: 'changed' });
        return res;
      };
    } else {
      commands[cmd] = fn;
    }
  }

  return {
    root: dataRoot,
    commands,

    dataDir,
    tempDir,
    sessionsDir,
    libraryDir,
    lessonsDir,
    foldersPath,
    lessonPath,
    isCustomLibrary,

    readRecord,
    writeRecord,
    changeRecord,
    listLessonIds,
    resetInterrupted,

    readFolders,
    writeFolders,

    nowMs,
    nextSeq,
    addCost,
    courseWritten,
    moreSteps,
    lessonDisplayTitle,
    emit: emitFn,

    rememberRef,
    normalizeRefs,
    isAllowedPath,
    isDangerousExec,
    cleanupSessionFiles,
    cleanupTempRefs,

    saveNoteOnRecord,
    hasNote,
    addTurn,
    addRetell,
    removeAside,
    keepRetellOnRecord,
    modelsOf,
    deletePartOnRecord,
    replaceChapterOnRecord,
    setReviewOnRecord,
    reviewRecordOf,
  };
}
