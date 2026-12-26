import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, type StoreEvent } from '../electron/store';

function makeTemp(name: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `unfold-store-${name}-`));
}

function cleanup(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

const quiz = () => ({ kind: 'quiz', quiz: { questions: [{ id: 'q1', prompt: '?' }] } });
const html = () => ({ kind: 'html', html: '<p>big</p>' });
const sampleLesson = () => ({
  title: 't',
  subject: 'math',
  steps: [
    { text: 'a', scene: html() },
    { text: 'b', scene: quiz() },
  ],
});

function sampleRecord(id = 'L') {
  return {
    id,
    question: '?',
    status: 'ready',
    createdAt: 100,
    step: 0,
    lesson: sampleLesson(),
    session: 's',
    more: [
      { mode: 'extend', at: 0, steps: [{ text: 'c', scene: quiz() }] },
      { mode: 'chapter', lesson: sampleLesson() },
      { mode: 'text', at: 1, text: 'reply in chapter 2' },
      { mode: 'chapter', lesson: sampleLesson() },
      { mode: 'text', at: 2, text: 'reply in chapter 3' },
      { mode: 'extend', at: 0, steps: [{ text: 'd', reuseScene: 1 }] },
    ],
    names: { '1': 'two', '2': 'three' },
    quiz: { '0-1': 'first', '0-2': 'extended', '0-3': 'again', '1-1': 'second', '2-1': 'third' },
    review: { '2-1': 'third' },
  };
}

describe('answers helpers', () => {
  test('deleting a chapter moves later answers, names, and replies', () => {
    const dir = makeTemp('ans-del-ch');
    try {
      const store = createStore(dir);
      const r: any = sampleRecord();
      store.deletePartOnRecord(r, 2);
      expect(r.quiz).toEqual({ '0-1': 'first', '0-2': 'extended', '0-3': 'again', '1-1': 'third' });
      expect(r.review).toEqual({ '1-1': 'third' });
      expect(r.names).toEqual({ '1': 'three' });
      expect(r.more.length).toBe(4);
      expect(r.more[2].text).toBe('reply in chapter 3');
      expect(r.more[2].at).toBe(1);
    } finally {
      cleanup(dir);
    }
  });

  test('deleting an extension moves later scenes of its chapter', () => {
    const dir = makeTemp('ans-del-ext');
    try {
      const store = createStore(dir);
      const r: any = sampleRecord();
      store.deletePartOnRecord(r, 1);
      expect(r.quiz).toEqual({ '0-1': 'first', '0-2': 'again', '1-1': 'second', '2-1': 'third' });
      expect(r.names).toEqual({ '1': 'two', '2': 'three' });
    } finally {
      cleanup(dir);
    }
  });

  test('deleting a missing part fails without mutating', () => {
    const dir = makeTemp('ans-del-miss');
    try {
      const store = createStore(dir);
      const r: any = sampleRecord();
      const snap = JSON.stringify(r);
      expect(() => store.deletePartOnRecord(r, 0)).toThrow();
      expect(() => store.deletePartOnRecord(r, 9)).toThrow();
      expect(JSON.stringify(r)).toBe(snap);
    } finally {
      cleanup(dir);
    }
  });

  test('rewritten chapter drops only its own answers', () => {
    const dir = makeTemp('ans-replace');
    try {
      const store = createStore(dir);
      const oneScene = { title: 'new', suggestions: ['s'], steps: [{ text: 'a', scene: quiz() }] };

      const r1: any = sampleRecord();
      store.replaceChapterOnRecord(r1, 0, oneScene);
      expect(r1.quiz['0-1']).toBe('extended');
      expect(r1.quiz['0-0']).toBeUndefined();
      expect(r1.quiz['1-1']).toBe('second');

      const r2: any = sampleRecord();
      store.replaceChapterOnRecord(r2, 4, oneScene);
      expect(r2.more[3].suggestions).toEqual(['s']);
      expect(r2.quiz).toEqual({ '0-1': 'first', '0-2': 'extended', '0-3': 'again', '1-1': 'second' });
      expect(r2.review).toEqual({});
    } finally {
      cleanup(dir);
    }
  });

  test('review_record keeps quizzes and drops non-quiz payloads', () => {
    const dir = makeTemp('ans-review');
    try {
      const store = createStore(dir);
      const slim = store.reviewRecordOf(sampleRecord());
      expect(slim).not.toBeNull();
      expect(slim!.lesson.steps[0].scene).toEqual({ kind: 'html' });
      expect(slim!.lesson.steps[1].scene).toEqual(quiz());
      expect(slim!.more[1].lesson.steps[1].scene).toEqual(quiz());
      expect(slim!.session).toBeUndefined();

      const unanswered: any = sampleRecord();
      unanswered.quiz = {};
      expect(store.reviewRecordOf(unanswered)).toBeNull();
    } finally {
      cleanup(dir);
    }
  });

  test('notes and retellings follow their part', () => {
    const dir = makeTemp('ans-asides');
    try {
      const store = createStore(dir);
      const r: any = sampleRecord();
      r.notes = [
        { id: 'a', part: 0 },
        { id: 'b', part: 2 },
        { id: 'c', part: 3 },
        { id: 'd', part: 4 },
      ];
      r.retells = [
        { id: 'x', part: 2 },
        { id: 'y', part: 4 },
      ];
      store.deletePartOnRecord(r, 2);
      expect(r.notes).toEqual([{ id: 'a', part: 0 }, { id: 'd', part: 2 }]);
      expect(r.retells).toEqual([{ id: 'y', part: 2 }]);
      store.replaceChapterOnRecord(r, 2, sampleLesson());
      expect(r.notes).toEqual([{ id: 'a', part: 0 }]);
      expect(r.retells).toEqual([{ id: 'y', part: 2 }]);
    } finally {
      cleanup(dir);
    }
  });

  test('saving a note again keeps talk, and models only include kept retellings', () => {
    const dir = makeTemp('ans-note-model');
    try {
      const store = createStore(dir);
      const r: any = { id: 'L', lesson: { title: 't' } };
      const note = { id: 'n', part: 0, k: 1, quote: '光' };
      store.saveNoteOnRecord(r, note);
      expect(store.addTurn(r, 'n', { q: '?', a: '!' })).toBe(true);
      expect(store.addTurn(r, 'gone', {})).toBe(false);
      store.saveNoteOnRecord(r, note);
      expect(r.notes[0].talk[0].a).toBe('!');
      expect(() => store.saveNoteOnRecord(r, { id: 'm', part: 0, k: 0, quote: ' ' })).toThrow();
      store.removeAside(r, 'notes', 'n');
      expect(r.notes).toEqual([]);

      store.addRetell(r, { id: 'a', at: 1, sketches: [{ svg: 'mine' }, { svg: 'fixed', title: 'T' }] });
      store.addRetell(r, { id: 'b', at: 2, sketches: [{ svg: 'other' }] });
      expect(store.modelsOf(r)).toEqual([]);
      store.keepRetellOnRecord(r, 'a', true);
      expect(() => store.keepRetellOnRecord(r, 'z', true)).toThrow();
      expect(store.modelsOf(r)).toEqual([
        { lesson: 'L', retell: 'a', title: 'T', at: 1, sketch: { svg: 'fixed', title: 'T' } },
      ]);
    } finally {
      cleanup(dir);
    }
  });
});

describe('folders, lessons, search, notes, retells, and reviews', () => {
  test('folder CRUD unassigns lessons on delete and emits events', () => {
    const dir = makeTemp('folders');
    const events: StoreEvent[] = [];
    try {
      const store = createStore(dir, { emit: (e) => events.push(e) });
      const f = store.commands.create_folder({ name: '  Physics  ' });
      expect(f.name).toBe('Physics');
      expect(store.commands.list_folders()).toHaveLength(1);

      store.commands.rename_folder({ id: f.id, name: 'Optics' });
      expect(store.commands.list_folders()[0].name).toBe('Optics');

      store.writeRecord('L1', sampleRecord('L1'));
      store.commands.update_lesson_meta({ id: 'L1', pinned: true, folderId: f.id, title: 'Custom' });
      let l = store.commands.get_lesson({ id: 'L1' });
      expect(l.pinned).toBe(true);
      expect(l.folderId).toBe(f.id);
      expect(l.customTitle).toBe('Custom');

      store.commands.delete_folder({ id: f.id });
      expect(store.commands.list_folders()).toEqual([]);
      l = store.commands.get_lesson({ id: 'L1' });
      expect(l.folderId).toBeUndefined();
      expect(events.some((e) => e.type === 'changed' && e.id === '')).toBe(true);
      expect(events.some((e) => e.type === 'changed' && e.id === 'L1')).toBe(true);
    } finally {
      cleanup(dir);
    }
  });

  test('list_lessons, search_lessons, progress, quiz, review, rename_chapter, delete_part, dismiss_pending', () => {
    const dir = makeTemp('lessons');
    let busy = false;
    try {
      const store = createStore(dir, { isBusy: () => busy });
      const rec = sampleRecord('L1');
      (rec as any).question = 'How does diffraction work?';
      store.writeRecord('L1', rec);
      store.writeRecord('L2', {
        id: 'L2',
        question: 'Fourier transform',
        status: 'ready',
        createdAt: 200,
        step: 0,
        lesson: { title: 'Fourier', subject: 'math', steps: [{ text: 'decompose waves into sinusoids' }] },
      });

      const list = store.commands.list_lessons();
      expect(list.map((x: any) => x.id)).toEqual(['L2', 'L1']);

      const hits = store.commands.search_lessons({ query: 'sinusoids' });
      expect(hits).toHaveLength(1);
      expect(hits[0].id).toBe('L2');
      expect(hits[0].snippet).toContain('sinusoids');

      store.commands.set_progress({ id: 'L1', step: 5 });
      store.commands.save_quiz({ id: 'L1', sceneKey: '0-1', state: { q1: 'ok' } });
      store.commands.save_review({ id: 'L1', sceneKey: '0-1', questionId: 'q1', entry: { ease: 2 } });
      store.commands.rename_chapter({ id: 'L1', chapter: 0, name: 'Intro' });
      expect(store.commands.get_lesson({ id: 'L1' }).names['0']).toBe('Intro');
      store.commands.rename_chapter({ id: 'L1', chapter: 0, name: '   ' });
      expect(store.commands.get_lesson({ id: 'L1' }).names['0']).toBeUndefined();

      const reviews = store.commands.review_lessons();
      expect(reviews).toHaveLength(1);
      expect(reviews[0].review['0-1'].q1).toEqual({ ease: 2 });

      // Notes & retells via commands
      store.commands.save_note({ id: 'L1', note: { id: 'n1', part: 0, k: 0, quote: 'a' } });
      store.commands.delete_note({ id: 'L1', note: 'n1' });
      expect(store.commands.get_lesson({ id: 'L1' }).notes).toEqual([]);

      store.changeRecord('L1', (r) => {
        store.addRetell(r, { id: 'r1', at: 50, sketches: [{ svg: '<svg/>', title: 'Model' }] });
      });
      store.commands.keep_retell({ id: 'L1', retell: 'r1', kept: true });
      expect(store.commands.list_models()).toHaveLength(1);
      store.commands.delete_retell({ id: 'L1', retell: 'r1' });
      expect(store.commands.list_models()).toHaveLength(0);

      // delete_part busy guard + step clamping
      busy = true;
      expect(() => store.commands.delete_part({ id: 'L1', part: 1 })).toThrow();
      busy = false;
      store.commands.set_progress({ id: 'L1', step: 99 });
      store.commands.delete_part({ id: 'L1', part: 1 });
      const after = store.commands.get_lesson({ id: 'L1' });
      expect(after.step).toBeLessThan(99);

      // dismiss_pending
      store.changeRecord('L1', (r) => { r.pending = { status: 'error', error: 'fail' }; });
      store.commands.dismiss_pending({ id: 'L1' });
      expect(store.commands.get_lesson({ id: 'L1' }).pending).toBeUndefined();
    } finally {
      cleanup(dir);
    }
  });

  test('helpers: addCost, courseWritten, resetInterrupted, clipboard image, refs, delete_lesson cleanup', () => {
    const dir = makeTemp('helpers');
    try {
      const store = createStore(dir);
      const asked = { usd: 0.25, input: 1, output: 2, cacheRead: 0, cacheWrite: 0, session: 's', total: 0.25 };
      const taught = { usd: 0.5, input: 1, output: 2, cacheRead: 0, cacheWrite: 0, session: 's', total: 0.75 };
      const sum = store.addCost(asked, taught);
      expect(sum.usd).toBe(0.75);
      expect(sum.total).toBe(0.75);
      expect(sum.output).toBe(4);

      expect(store.courseWritten({ lesson: {}, more: [{ course: true }, { mode: 'text' }] })).toBe(2);
      expect(store.courseWritten({ status: 'generating' })).toBe(0);

      // resetInterrupted
      store.writeRecord('g1', { id: 'g1', question: 'q', status: 'generating' });
      store.writeRecord('g2', { id: 'g2', question: 'q', status: 'ready', pending: { status: 'generating' } });
      expect(store.resetInterrupted()).toBe(2);
      expect(store.readRecord('g1').status).toBe('error');
      expect(store.readRecord('g2').pending.status).toBe('error');

      // clipboard image & allowed path & cleanup on delete
      const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      const img = store.commands.save_clipboard_image({
        dataBase64: pngBytes.toString('base64'),
        ext: 'png',
        name: 'clip.png',
      });
      expect(img.kind).toBe('image');
      expect(fs.existsSync(img.path)).toBe(true);
      expect(store.isAllowedPath(img.path)).toBe(true);
      expect(store.commands.inspect_ref({ path: img.path }).kind).toBe('image');

      store.writeRecord('withref', { id: 'withref', question: 'q', status: 'ready', refs: [img.path] });
      store.commands.delete_lesson({ id: 'withref' });
      expect(fs.existsSync(img.path)).toBe(false);
    } finally {
      cleanup(dir);
    }
  });
});

describe('library, settings, export/import, and git sync', () => {
  test('settings get/set, validation, and library_set_dir merge without overwriting', () => {
    const a = makeTemp('lib-a');
    const b = makeTemp('lib-b');
    let busy = false;
    try {
      const storeA = createStore(a, { isBusy: () => busy });
      expect(storeA.commands.get_settings()).toBeNull();
      storeA.commands.set_settings({ settings: { model: 'sonnet', theme: 'dark' } });
      expect(storeA.commands.get_settings()).toEqual({ model: 'sonnet', theme: 'dark' });
      expect(() => storeA.commands.set_settings({ settings: 'bad' })).toThrow();

      storeA.writeRecord('one', { id: 'one', question: 'q', createdAt: 1, step: 1 });
      storeA.writeRecord('two', { id: 'two', question: 'q', createdAt: 1, step: 1 });
      storeA.writeFolders([{ id: 'f-1', name: 'A', createdAt: 1 }, { id: 'f-2', name: 'B', createdAt: 1 }]);

      fs.mkdirSync(path.join(b, 'lessons'), { recursive: true });
      fs.writeFileSync(
        path.join(b, 'lessons', 'two.json'),
        JSON.stringify({ id: 'two', question: 'q', createdAt: 1, step: 9 }),
      );
      fs.writeFileSync(path.join(b, 'folders.json'), JSON.stringify([{ id: 'f-2', name: 'B2', createdAt: 1 }]));

      busy = true;
      expect(() => storeA.commands.library_set_dir({ path: b })).toThrow();
      busy = false;

      const st = storeA.commands.library_set_dir({ path: b });
      expect(st.custom).toBe(true);
      expect(st.copied).toBe(1);
      expect(storeA.readRecord('two').step).toBe(9);
      const folders = storeA.readFolders();
      expect(folders).toHaveLength(2);
      expect(folders[0].name).toBe('B2');
      expect(storeA.commands.get_settings()).toEqual({ model: 'sonnet', theme: 'dark' });

      // Persists across restart via storage.json
      const storeA2 = createStore(a);
      expect(storeA2.libraryDir()).toBe(b);
      expect(storeA2.isCustomLibrary()).toBe(true);
    } finally {
      cleanup(a);
      cleanup(b);
    }
  });

  test('export_lessons, import_lessons, and import_samples', () => {
    const a = makeTemp('exp-a');
    const b = makeTemp('exp-b');
    const bundlePath = path.join(a, 'bundle.json');
    try {
      const storeA = createStore(a);
      const folder = storeA.commands.create_folder({ name: 'Math' });
      storeA.writeRecord('l1', { id: 'l1', question: 'q1', status: 'generating', createdAt: 10, folderId: folder.id });
      const count = storeA.commands.export_lessons({ path: bundlePath, ids: ['l1'] });
      expect(count).toBe(1);

      const storeB = createStore(b);
      const imp1 = storeB.commands.import_lessons({ path: bundlePath });
      expect(imp1).toEqual({ added: 1, skipped: 0 });
      expect(storeB.readRecord('l1').status).toBe('error');
      expect(storeB.readFolders()).toHaveLength(1);

      // Re-importing identical lesson skips it
      const imp2 = storeB.commands.import_lessons({ path: bundlePath });
      expect(imp2).toEqual({ added: 0, skipped: 1 });

      // Modifying existing lesson causes import to create a copy l1-2
      storeB.changeRecord('l1', (r) => { r.step = 42; });
      const imp3 = storeB.commands.import_lessons({ path: bundlePath });
      expect(imp3).toEqual({ added: 1, skipped: 0 });
      expect(storeB.readRecord('l1-2').id).toBe('l1-2');

      // import_samples keeps existing
      const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
      const samp = storeB.commands.import_samples({ bundle });
      expect(samp).toEqual({ added: 0, skipped: 1 });
    } finally {
      cleanup(a);
      cleanup(b);
    }
  });

  test('git sync between two repositories and conflict rollback', async () => {
    const root = makeTemp('git');
    try {
      const bare = path.join(root, 'remote.git');
      execFileSync('git', ['init', '--bare', '--quiet', bare], { cwd: root });

      const a = path.join(root, 'a');
      const storeA = createStore(a);
      storeA.writeRecord('x', { id: 'x', question: 'q', createdAt: 1, step: 0 });
      fs.writeFileSync(path.join(a, 'remote.json'), '{"auth":"private"}');
      fs.writeFileSync(path.join(a, 'other.txt'), 'unrelated');
      const initSt = await storeA.commands.library_git_init({ remote: bare });
      expect(initSt.repo).toBe(true);
      expect(initSt.remote).toBe(bare);

      const pushSt = await storeA.commands.library_git({ action: 'push' });
      expect(pushSt.upstream).toBeTruthy();

      const c = path.join(root, 'c');
      execFileSync('git', ['clone', '--quiet', bare, 'c'], { cwd: root });
      const storeC = createStore(c);
      expect(fs.existsSync(path.join(c, 'remote.json'))).toBe(false);
      expect(fs.existsSync(path.join(c, 'other.txt'))).toBe(false);
      expect(fs.existsSync(path.join(c, 'lessons', 'x.json'))).toBe(true);
      storeC.writeRecord('y', { id: 'y', question: 'q', createdAt: 2, step: 0 });
      await storeC.commands.library_git({ action: 'sync' });

      storeA.writeRecord('x', { id: 'x', question: 'q', createdAt: 1, step: 3 });
      const syncSt = await storeA.commands.library_git({ action: 'sync' });
      expect(fs.existsSync(path.join(a, 'lessons', 'y.json'))).toBe(true);
      expect(syncSt.ahead).toBe(0);
      expect(syncSt.behind).toBe(0);
      expect(syncSt.changes).toBe(0);

      storeA.commands.delete_lesson({ id: 'y' });
      await storeA.commands.library_git({ action: 'sync' });
      // Conflict: both modify x.json
      await storeC.commands.library_git({ action: 'pull' });
      expect(fs.existsSync(path.join(c, 'lessons', 'y.json'))).toBe(false);
      storeC.writeRecord('x', { id: 'x', question: 'q', createdAt: 1, step: 7 });
      await storeC.commands.library_git({ action: 'sync' });

      storeA.writeRecord('x', { id: 'x', question: 'q', createdAt: 1, step: 5 });
      await storeA.commands.library_git({ action: 'commit' });
      await expect(storeA.commands.library_git({ action: 'pull' })).rejects.toThrow('衝突');
      expect(storeA.readRecord('x').step).toBe(5);
      expect(fs.existsSync(path.join(a, '.git', 'rebase-merge'))).toBe(false);
    } finally {
      cleanup(root);
    }
  }, 20000);
});
