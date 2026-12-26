import { exportLessons } from './library';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, inDesktop, isMacApp } from './api';
import type { Folder, LessonMeta } from './lesson';
import { CommandPalette } from './components/CommandPalette';
import { ContextMenuProvider, type MenuItem } from './components/ContextMenu';
import { ShortcutsModal } from './components/ShortcutsModal';
import { Sidebar } from './components/Sidebar';
import { TitleBar } from './components/TitleBar';
import { ToastStack, type ToastItem } from './components/Toast';
import { Icon } from './icons';
import { genOf, profileOf, useSettings } from './settings';
import { runTrial } from './trial';
import { Home } from './views/Home';
import { LessonView } from './views/LessonView';
import { ReviewView } from './views/ReviewView';
import { SettingsView } from './views/SettingsView';

export type View = { name: 'home' } | { name: 'lesson'; id: string; step?: number; retell?: string } | { name: 'review'; missedOnly?: boolean } | { name: 'settings' };

/** Set in localStorage once the contest build has put its samples in. */
const SEEDED = 'unfold.seeded';

/** A phone-sized screen: the sidebar becomes a drawer over the page. */
const COMPACT = '(max-width: 760px)';
function useCompact() {
  const [on, setOn] = useState(() => matchMedia(COMPACT).matches);
  useEffect(() => {
    const mq = matchMedia(COMPACT);
    const f = () => setOn(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, []);
  return on;
}

export default function App() {
  const [settings, update] = useSettings();
  const compact = useCompact();
  const [drawer, setDrawer] = useState(false);
  const [view, setViewRaw] = useState<View>({ name: 'home' });
  // Going anywhere closes the drawer on a phone.
  const setView = useCallback((v: View) => { setViewRaw(v); setDrawer(false); }, []);
  const sideOpen = compact ? drawer : settings.sidebarOpen;
  const toggleSide = useCallback(() => {
    if (compact) setDrawer((d) => !d);
    else update({ sidebarOpen: !settings.sidebarOpen });
  }, [compact, settings.sidebarOpen, update]);
  const [lessons, setLessons] = useState<LessonMeta[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [claudeState, setClaudeState] = useState({ ok: true, text: '檢查 Claude Code…' });
  const [agyState, setAgyState] = useState({ ok: true, text: '檢查 agy…' });
  const [codexState, setCodexState] = useState({ ok: true, text: '檢查 codex-acp…' });
  const claude = settings.backend === 'agy' ? agyState : settings.backend === 'codex' ? codexState : claudeState;
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const toastSeq = useRef(1);

  const notify = useCallback((text: string, tone: ToastItem['tone'] = 'info', action?: ToastItem['action'], sticky?: boolean) => {
    const id = toastSeq.current++;
    // an error put into a sentence brings its own "Error: " along
    setToasts((list) => [...list.slice(-2), { id, text: text.replace(/：Error: /, '：'), tone, action, sticky }]);
  }, []);
  const dismissToast = useCallback((id: number) => {
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  const refresh = useCallback(() => {
    api.listLessons().then(setLessons, (e) => notify(`讀不到課程：${e}`, 'err'));
    api.listFolders().then(setFolders, () => {});
  }, [notify]);

  const exportLesson = useCallback((l: LessonMeta) => {
    exportLessons([l.id], l.title ?? l.question)
      .then((n) => { if (n != null) notify('已匯出課程', 'ok'); }, (e) => notify(`沒辦法匯出：${e}`, 'err'));
  }, [notify]);

  const addSampleLessons = useCallback(async () => {
    try {
      const { addSamples, FIRST_SAMPLE } = await import('./samples');
      const r = await addSamples();
      refresh();
      setView({ name: 'lesson', id: FIRST_SAMPLE });
      notify(r.added ? `已加入 ${r.added} 堂範例課程，在側欄的「範例課程」` : '範例課程已經在側欄的「範例課程」裡', 'ok');
    } catch (e) {
      notify(`沒辦法加入範例課程：${e}`, 'err');
    }
  }, [refresh, notify, setView]);

  // the contest build opens with the samples already in an empty library; once, so deleted ones stay deleted
  const seedSamples = useCallback(async () => {
    if (!inDesktop || import.meta.env.VITE_UNFOLD_SEED !== '1' || localStorage.getItem(SEEDED)) return;
    try {
      if ((await api.listLessons()).length === 0) {
        await (await import('./samples')).addSamples();
        refresh();
      }
      localStorage.setItem(SEEDED, '1');
    } catch (e) {
      notify(`沒辦法加入範例課程：${e}`, 'err');
    }
  }, [refresh, notify]);

  const checkClaude = useCallback(async () => {
    const labelOf = (v: string, okText: string) => (v === 'demo' ? '示範版' : v === 'preview' ? '瀏覽器預覽' : okText);
    const [cRes, aRes, xRes] = await Promise.allSettled([api.claudeStatus(), api.agyStatus(), api.codexStatus()]);
    if (cRes.status === 'fulfilled') setClaudeState({ ok: true, text: labelOf(cRes.value, 'Claude Code 已連線') });
    else setClaudeState({ ok: false, text: '找不到 Claude Code' });
    if (aRes.status === 'fulfilled') setAgyState({ ok: true, text: labelOf(aRes.value, `Antigravity 已連線 (${aRes.value})`) });
    else setAgyState({ ok: false, text: '找不到 agy' });
    if (xRes.status === 'fulfilled') setCodexState({ ok: true, text: labelOf(xRes.value, `Codex ACP 已連線 (${xRes.value})`) });
    else setCodexState({ ok: false, text: '找不到 codex-acp' });
  }, []);

  useEffect(() => {
    refresh();
    seedSamples();
    checkClaude();
    return api.onLessonEvent((e) => { if (e.type !== 'status' && e.type !== 'settings') refresh(); });
  }, [refresh, seedSamples, checkClaude]);

  useEffect(() => {
    if (!inDesktop) return;
    return api.onVisualTrial((req) => {
      void runTrial(req.widget, req.count).then(
        (problems) => api.trialResult(req.id, req.trial, problems),
        () => api.trialResult(req.id, req.trial, []),
      ).catch(() => {});
    });
  }, []);

  useEffect(() => {
    api.checkUpdate().then((u) => {
      if (!u) return;
      notify(`有新版本 ${u.version}`, 'info', {
        label: '更新並重新啟動',
        onClick: () => {
          notify(`正在下載 ${u.version}…`, 'info', undefined, true);
          u.install().catch((e) => notify(`更新失敗：${e}`, 'err'));
        },
      }, true);
    }, (e) => console.warn('update check failed', e));
  }, [notify]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'n') { e.preventDefault(); setCmdOpen(false); setKeysOpen(false); setView({ name: 'home' }); return; }
      if (mod && k === 'k') { e.preventDefault(); setKeysOpen(false); setCmdOpen((v) => !v); return; }
      if (mod && k === 'b') { e.preventDefault(); toggleSide(); return; }
      if (mod && e.key === ',') { e.preventDefault(); setCmdOpen(false); setKeysOpen(false); setView({ name: 'settings' }); return; }
      if (mod && e.key === '/') { e.preventDefault(); setCmdOpen(false); setKeysOpen((v) => !v); return; }
      if (!mod && !e.altKey && e.key === '?') {
        const t = e.target as HTMLElement;
        if (!t.closest('textarea, input, select, [contenteditable]')) {
          e.preventDefault();
          setCmdOpen(false);
          setKeysOpen((v) => !v);
        }
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [toggleSide, setView]);

  const ask = async (question: string, refs?: string[]) => {
    try {
      const id = await api.startLesson(question, genOf(settings), settings.askFirst, refs, profileOf(settings));
      refresh();
      setView({ name: 'lesson', id });
    } catch (e) {
      notify(`沒辦法開始這一課：${e}`, 'err');
    }
  };

  const deleteLesson = async (id: string) => {
    try {
      await api.cancelLesson(id).catch(() => {});
      await api.deleteLesson(id);
      if (view.name === 'lesson' && view.id === id) setView({ name: 'home' });
      refresh();
      notify('已刪除課程', 'ok');
    } catch (e) {
      notify(`沒辦法刪除課程：${e}`, 'err');
    }
  };

  const createFolder = async (name: string) => {
    try {
      const f = await api.createFolder(name);
      refresh();
      return f;
    } catch (e) {
      notify(`沒辦法建立資料夾：${e}`, 'err');
      return undefined;
    }
  };

  const renameFolder = async (id: string, name: string) => {
    try {
      await api.renameFolder(id, name);
      refresh();
    } catch (e) {
      notify(`沒辦法改名：${e}`, 'err');
    }
  };

  const deleteFolder = async (id: string) => {
    try {
      await api.deleteFolder(id);
      refresh();
      notify('已刪除資料夾（課程已移回列表）', 'ok');
    } catch (e) {
      notify(`沒辦法刪除資料夾：${e}`, 'err');
    }
  };

  const updateLessonMeta = async (id: string, patch: { pinned?: boolean; folderId?: string; title?: string }) => {
    try {
      await api.updateLessonMeta(id, patch);
      refresh();
    } catch (e) {
      notify(`沒辦法更新課程：${e}`, 'err');
    }
  };

  const fallbackMenu = useCallback((): MenuItem[] => [
    { label: '問一問（新課）', icon: <Icon.plus />, kbd: 'Ctrl N', onClick: () => setView({ name: 'home' }) },
    { label: '快速搜尋與指令', icon: <Icon.search />, kbd: 'Ctrl K', onClick: () => setCmdOpen(true) },
    { label: sideOpen ? '收合側邊欄' : '展開側邊欄', icon: <Icon.sidebar />, kbd: 'Ctrl B', onClick: toggleSide },
    { type: 'sep' },
    { label: '鍵盤快捷鍵', icon: <Icon.keyboard />, kbd: '?', onClick: () => setKeysOpen(true) },
    { label: '設定', icon: <Icon.gear />, kbd: 'Ctrl ,', onClick: () => setView({ name: 'settings' }) },
  ], [sideOpen, toggleSide, setView]);

  return (
    <ContextMenuProvider fallbackItems={fallbackMenu}>
      <div className={`app${isMacApp ? ' mac' : ''}${sideOpen ? '' : ' side-off'}${compact ? ' compact' : ''}`}>
        <TitleBar sidebarOpen={sideOpen} onToggleSidebar={toggleSide} />
        {compact && drawer && <div className="scrim" onClick={() => setDrawer(false)} aria-hidden="true" />}
        <Sidebar
          lessons={lessons} folders={folders} view={view} go={setView} claude={claude}
          onDelete={deleteLesson} onSearch={() => { setDrawer(false); setCmdOpen(true); }} collapsed={!sideOpen}
          onCreateFolder={createFolder} onRenameFolder={renameFolder} onDeleteFolder={deleteFolder}
          onUpdateLesson={updateLessonMeta}
          onExport={inDesktop ? exportLesson : undefined}
        />
        {view.name === 'home' && (
          <Home lessons={lessons} settings={settings} update={update} onAsk={ask} open={(id, retell) => setView({ name: 'lesson', id, retell })} onReview={() => setView({ name: 'review' })} onError={(m) => notify(m, 'err')} onNotify={notify} claude={claude} onRecheck={checkClaude} onSamples={inDesktop ? addSampleLessons : undefined} />
        )}
        {view.name === 'lesson' && (
          <LessonView
            key={`${view.id}${view.retell ?? ''}`} id={view.id} initialStep={view.step} initialRetell={view.retell} gen={genOf(settings)} settings={settings} update={update}
            onAsk={ask} onProgress={refresh} onDelete={deleteLesson} onHome={() => setView({ name: 'home' })}
            onNotify={notify}
          />
        )}
        {view.name === 'review' && (
          <ReviewView key={String(!!view.missedOnly)} missedOnly={view.missedOnly} onOpen={(id, step) => setView({ name: 'lesson', id, step })} onHome={() => setView({ name: 'home' })} onNotify={notify} />
        )}
        {view.name === 'settings' && (
          <SettingsView
            settings={settings} update={update} claude={claude}
            onRecheck={checkClaude} onShowShortcuts={() => setKeysOpen(true)} onNotify={notify}
          />
        )}
        <CommandPalette
          open={cmdOpen} onClose={() => setCmdOpen(false)} lessons={lessons} folders={folders}
          settings={settings} update={update} go={setView} onShowShortcuts={() => setKeysOpen(true)}
        />
        <ShortcutsModal open={keysOpen} onClose={() => setKeysOpen(false)} />
        <ToastStack items={toasts} dismiss={dismissToast} />
      </div>
    </ContextMenuProvider>
  );
}
