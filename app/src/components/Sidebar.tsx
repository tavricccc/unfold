import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { api } from '../api';
import { Icon, Mark, subjectIcon } from '../icons';
import { stripRich } from '../rich';
import type { Folder, LessonMeta, SearchHit } from '../lesson';
import type { View } from '../App';
import { useContextMenu, type MenuItem } from './ContextMenu';

const DAY = 86400e3;
const COLLAPSED_KEY = 'unfold.collapsedFolders';
const DRAG_MIME = 'application/x-unfold-lesson';

function groups(lessons: LessonMeta[]) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  const out: [string, LessonMeta[]][] = [['今天', []], ['本週', []], ['更早', []]];
  for (const l of lessons) out[l.createdAt >= today ? 0 : l.createdAt >= today - 6 * DAY ? 1 : 2][1].push(l);
  return out.filter(([, ls]) => ls.length);
}

function loadCollapsed(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '{}'); } catch { return {}; }
}

export function Sidebar({
  lessons, folders = [], view, go, claude, onDelete, onSearch, collapsed,
  onCreateFolder, onRenameFolder, onDeleteFolder, onUpdateLesson, onExport, onExportReport,
}: {
  lessons: LessonMeta[];
  folders?: Folder[];
  view: View;
  go: (v: View) => void;
  claude: { ok: boolean; text: string };
  onDelete?: (id: string) => void;
  onSearch?: () => void;
  collapsed?: boolean;
  onCreateFolder?: (name: string) => Promise<Folder | undefined>;
  onRenameFolder?: (id: string, name: string) => Promise<void>;
  onDeleteFolder?: (id: string) => Promise<void>;
  onUpdateLesson?: (id: string, patch: { pinned?: boolean; folderId?: string; title?: string }) => Promise<void>;
  onExport?: (l: LessonMeta) => void;
  /** the learning-portfolio report for these lessons, `scope` naming them */
  onExportReport?: (ids: string[], scope: string) => void;
}) {
  const ctx = useContextMenu();
  const [filter, setFilter] = useState('');
  const [contentHits, setContentHits] = useState<SearchHit[]>([]);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renamingLessonId, setRenamingLessonId] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>(loadCollapsed);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const pendingMoveLesson = useRef<string | null>(null);
  const active = view.name === 'lesson' ? view.id : '';

  useEffect(() => {
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsedFolders)); } catch { /* ignore */ }
  }, [collapsedFolders]);

  // Debounced full-text content search when filtering in sidebar
  useEffect(() => {
    const q = filter.trim();
    if (!q) { setContentHits([]); return; }
    let dead = false;
    const t = window.setTimeout(() => {
      api.searchLessons(q).then((hits) => { if (!dead) setContentHits(hits); }, () => {});
    }, 140);
    return () => { dead = true; window.clearTimeout(t); };
  }, [filter]);

  const toggleFolder = (id: string) => setCollapsedFolders((prev) => ({ ...prev, [id]: !prev[id] }));

  const startNewFolder = (moveLessonId?: string) => {
    pendingMoveLesson.current = moveLessonId ?? null;
    setNewFolderName('');
    setCreatingFolder(true);
  };

  const commitNewFolder = async () => {
    const name = newFolderName.trim();
    const moveId = pendingMoveLesson.current;
    pendingMoveLesson.current = null;
    setCreatingFolder(false);
    setNewFolderName('');
    if (!name || !onCreateFolder) return;
    const created = await onCreateFolder(name);
    if (created && moveId) await onUpdateLesson?.(moveId, { folderId: created.id });
  };

  const commitRenameFolder = async (id: string) => {
    const val = renameVal.trim();
    setRenamingFolderId(null);
    if (val) await onRenameFolder?.(id, val);
  };

  const commitRenameLesson = async (id: string) => {
    const val = renameVal.trim();
    setRenamingLessonId(null);
    await onUpdateLesson?.(id, { title: val });
  };

  const q = filter.trim().toLowerCase();
  const hitById = useMemo(() => {
    const m = new Map<string, SearchHit>();
    for (const h of contentHits) m.set(h.id, h);
    return m;
  }, [contentHits]);

  const filteredLessons = useMemo(() => {
    if (!q) return lessons;
    return lessons.filter((l) =>
      (l.title ?? '').toLowerCase().includes(q)
      || l.question.toLowerCase().includes(q)
      || hitById.has(l.id),
    );
  }, [lessons, q, hitById]);

  const pinned = useMemo(() => lessons.filter((l) => l.pinned), [lessons]);
  const folderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);
  const byFolder = useMemo(() => {
    const m = new Map<string, LessonMeta[]>();
    for (const f of folders) m.set(f.id, []);
    for (const l of lessons) {
      if (l.folderId && m.has(l.folderId)) m.get(l.folderId)!.push(l);
    }
    return m;
  }, [folders, lessons]);
  const unfiled = useMemo(
    () => lessons.filter((l) => !l.pinned && (!l.folderId || !folderIds.has(l.folderId))),
    [lessons, folderIds],
  );
  const groupedUnfiled = useMemo(() => groups(unfiled), [unfiled]);

  const openLessonMenu = (e: ReactMouseEvent, l: LessonMeta) => {
    const moveChildren: MenuItem[] = [
      ...folders.map((f): MenuItem => ({
        label: f.name,
        icon: <Icon.folder />,
        checked: l.folderId === f.id,
        onClick: () => { void onUpdateLesson?.(l.id, { folderId: l.folderId === f.id ? '' : f.id }); },
      })),
      ...(l.folderId ? [{ type: 'sep' as const }, { label: '移出資料夾', onClick: () => { void onUpdateLesson?.(l.id, { folderId: '' }); } }] : []),
      ...(folders.length ? [{ type: 'sep' as const }] : []),
      ...(onCreateFolder ? [{ label: '新增資料夾…', icon: <Icon.folderPlus />, onClick: () => startNewFolder(l.id) }] : []),
    ];
    const items: MenuItem[] = [
      { label: '開啟課程', icon: <Icon.book />, onClick: () => go({ name: 'lesson', id: l.id }) },
      ...(onUpdateLesson ? [
        { label: l.pinned ? '取消置頂' : '置頂課程', icon: <Icon.pin />, onClick: () => { void onUpdateLesson(l.id, { pinned: !l.pinned }); } },
        {
          label: '重新命名', icon: <Icon.pencil />,
          onClick: () => { setRenamingLessonId(l.id); setRenameVal(l.title ?? l.question); },
        },
        ...(moveChildren.length ? [{ label: '移至資料夾', icon: <Icon.folder />, children: moveChildren }] : []),
      ] : []),
      ...(onExport ? [{ label: '匯出課程…', icon: <Icon.out />, onClick: () => onExport(l) }] : []),
      ...(onExportReport && l.status !== 'generating' ? [{
        label: '匯出學習歷程…', icon: <Icon.file />, onClick: () => onExportReport([l.id], l.customTitle ?? l.title ?? l.question),
      }] : []),
      ...(onDelete ? [
        { type: 'sep' as const },
        { label: '刪除課程', icon: <Icon.trash />, danger: true, onClick: () => setConfirmId(l.id) },
      ] : []),
    ];
    ctx.open(e, items);
  };

  const openFolderMenu = (e: ReactMouseEvent, f: Folder) => {
    const isCollapsed = !!collapsedFolders[f.id];
    ctx.open(e, [
      { label: isCollapsed ? '展開資料夾' : '收合資料夾', icon: isCollapsed ? <Icon.folderOpen /> : <Icon.folder />, onClick: () => toggleFolder(f.id) },
      ...(onRenameFolder ? [{
        label: '重新命名資料夾', icon: <Icon.pencil />,
        onClick: () => { setRenamingFolderId(f.id); setRenameVal(f.name); },
      }] : []),
      ...(onExportReport && byFolder.get(f.id)?.length ? [{
        label: '匯出這個資料夾的學習歷程…', icon: <Icon.file />,
        onClick: () => onExportReport(byFolder.get(f.id)!.map((l) => l.id), f.name),
      }] : []),
      ...(onDeleteFolder ? [
        { type: 'sep' as const },
        { label: '刪除資料夾', icon: <Icon.trash />, danger: true, onClick: () => { void onDeleteFolder(f.id); } },
      ] : []),
    ]);
  };

  const openBgMenu = (e: ReactMouseEvent) => {
    ctx.open(e, [
      { label: '問一問（新課）', icon: <Icon.plus />, kbd: 'Ctrl N', onClick: () => go({ name: 'home' }) },
      { label: '新增資料夾', icon: <Icon.folderPlus />, onClick: () => startNewFolder() },
      ...(onExportReport && lessons.length ? [{
        label: '匯出學習歷程…', icon: <Icon.file />, onClick: () => onExportReport(lessons.map((l) => l.id), '全部課程'),
      }] : []),
      { type: 'sep' },
      { label: '設定', icon: <Icon.gear />, kbd: 'Ctrl ,', onClick: () => go({ name: 'settings' }) },
    ]);
  };

  const onLessonDragStart = (e: DragEvent, id: string) => {
    e.dataTransfer.setData(DRAG_MIME, id);
    e.dataTransfer.effectAllowed = 'move';
  };

  const onFolderDragOver = (e: DragEvent, fid: string) => {
    if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropTarget(fid);
  };

  const onFolderDrop = (e: DragEvent, fid: string) => {
    const lid = e.dataTransfer.getData(DRAG_MIME);
    setDropTarget(null);
    if (!lid) return;
    e.preventDefault();
    void onUpdateLesson?.(lid, { folderId: fid });
    if (fid && collapsedFolders[fid]) toggleFolder(fid);
  };

  const renderLessonRow = (l: LessonMeta, keyPrefix = '', snippet?: string, hitStep?: number) => {
    const done = l.status === 'ready' && !!l.total && l.step >= l.total - 1;
    const pct = l.status === 'ready' && l.total && l.step > 0 && !done
      ? Math.round(((l.step + 1) / l.total) * 100) : 0;
    const confirming = confirmId === l.id;
    const renaming = renamingLessonId === l.id;
    return (
      <div
        key={`${keyPrefix}${l.id}`}
        className={`item-w${confirming ? ' confirming' : ''}`}
        onMouseLeave={() => { if (confirming) setConfirmId(null); }}
      >
        {confirming ? (
          <div className="item-cfm">
            <span>刪除這堂課？</span>
            <button type="button" className="cfm-y" onClick={() => { setConfirmId(null); onDelete?.(l.id); }}>刪除</button>
            <button type="button" className="cfm-n" onClick={() => setConfirmId(null)}>取消</button>
          </div>
        ) : renaming ? (
          <div className="item-ren">
            <input
              value={renameVal} autoFocus aria-label="重新命名課程" placeholder={l.question}
              onChange={(e) => setRenameVal(e.target.value)}
              onBlur={() => { void commitRenameLesson(l.id); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void commitRenameLesson(l.id);
                if (e.key === 'Escape') setRenamingLessonId(null);
              }}
            />
          </div>
        ) : (
          <>
            <button
              type="button"
              draggable
              onDragStart={(e) => onLessonDragStart(e, l.id)}
              onDragEnd={() => setDropTarget(null)}
              onContextMenu={(e) => openLessonMenu(e, l)}
              className={`item${active === l.id ? ' on' : ''}${l.status === 'error' ? ' err' : ''}${snippet ? ' has-snip' : ''}`}
              onClick={(e) => { e.currentTarget.blur(); go({ name: 'lesson', id: l.id, ...(hitStep != null ? { step: hitStep } : {}) }); }}
              title={l.question}
            >
              {subjectIcon(l.subject)}
              <span className="it-col">
                <span className="it-lbl">{l.title ?? l.question}</span>
                {snippet && <span className="it-snip">{stripRich(snippet)}</span>}
              </span>
              {l.status === 'generating' && <i className="livedot" title="生成中" />}
              {l.status === 'asking' && <i className="askdot" title="等你回答" />}
              {l.status === 'error' && <i className="errdot" title="沒有生成成功" />}
              {done && <span className="donedot" title="已學完"><Icon.check /></span>}
              {pct > 0 && <span className="it-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span>}
            </button>
            {onDelete && (
              <button
                type="button" className="it-del"
                onClick={(e) => { e.stopPropagation(); setConfirmId(l.id); }}
                aria-label={`刪除「${l.title ?? l.question}」`} title="刪除這堂課"
              >
                <Icon.trash />
              </button>
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <aside className={`side${collapsed ? ' collapsed' : ''}`} aria-hidden={collapsed || undefined}>
      <div className="ws">
        <Mark /><b>Unfold</b>
        {onSearch && (
          <button type="button" className="ws-k" onClick={onSearch} title="搜尋與指令（Ctrl K）" aria-label="搜尋與指令">
            <Icon.search /><span className="kbd">Ctrl K</span>
          </button>
        )}
      </div>
      <div className="side-act">
        <button type="button" className={`newb${view.name === 'home' ? ' on' : ''}`} onClick={() => go({ name: 'home' })}>
          <Icon.plus />問一問<span className="kbd">Ctrl N</span>
        </button>
        <button type="button" className="newf" onClick={() => startNewFolder()} title="新增資料夾" aria-label="新增資料夾">
          <Icon.folderPlus />
        </button>
      </div>
      {(lessons.length > 3 || folders.length > 0) && (
        <div className="side-find">
          <Icon.search />
          <input
            value={filter} placeholder="搜尋標題或課文…" aria-label="搜尋課程與內容"
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { setFilter(''); e.currentTarget.blur(); } }}
          />
          {filter && <button type="button" className="sf-x" onClick={() => setFilter('')} aria-label="清除篩選"><Icon.x /></button>}
        </div>
      )}
      <nav className="side-list" aria-label="課程列表" onContextMenu={openBgMenu}>
        {q ? (
          filteredLessons.length === 0 ? (
            <div className="side-empty">找不到符合的課程或內容</div>
          ) : (
            <div>
              <div className="grp">搜尋結果（{filteredLessons.length}）</div>
              {filteredLessons.map((l) => {
                const hit = hitById.get(l.id);
                const titleHit = (l.title ?? '').toLowerCase().includes(q) || l.question.toLowerCase().includes(q);
                return renderLessonRow(l, 's-', !titleHit && hit ? hit.snippet : undefined, !titleHit && hit ? hit.step : undefined);
              })}
            </div>
          )
        ) : (
          <>
            {pinned.length > 0 && (
              <div>
                <div className="grp grp-ic"><Icon.pin />置頂</div>
                {pinned.map((l) => renderLessonRow(l, 'p-'))}
              </div>
            )}

            {(folders.length > 0 || creatingFolder) && (
              <div>
                <div className="grp grp-row">
                  <span>資料夾</span>
                  <button type="button" className="grp-add" onClick={() => startNewFolder()} title="新增資料夾" aria-label="新增資料夾">
                    <Icon.plus />
                  </button>
                </div>
                {creatingFolder && (
                  <div className="f-new">
                    <Icon.folder />
                    <input
                      value={newFolderName} autoFocus placeholder="資料夾名稱…" aria-label="新資料夾名稱"
                      onChange={(e) => setNewFolderName(e.target.value)}
                      onBlur={() => { void commitNewFolder(); }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) void commitNewFolder();
                        if (e.key === 'Escape') { pendingMoveLesson.current = null; setCreatingFolder(false); setNewFolderName(''); }
                      }}
                    />
                  </div>
                )}
                {folders.map((f) => {
                  const list = byFolder.get(f.id) ?? [];
                  const isCollapsed = !!collapsedFolders[f.id];
                  const isRenaming = renamingFolderId === f.id;
                  return (
                    <div
                      key={f.id}
                      className={`f-grp${dropTarget === f.id ? ' drop-over' : ''}`}
                      onDragOver={(e) => onFolderDragOver(e, f.id)}
                      onDragLeave={() => { if (dropTarget === f.id) setDropTarget(null); }}
                      onDrop={(e) => onFolderDrop(e, f.id)}
                    >
                      {isRenaming ? (
                        <div className="f-new">
                          <Icon.folder />
                          <input
                            value={renameVal} autoFocus aria-label="重新命名資料夾"
                            onChange={(e) => setRenameVal(e.target.value)}
                            onBlur={() => { void commitRenameFolder(f.id); }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void commitRenameFolder(f.id);
                              if (e.key === 'Escape') setRenamingFolderId(null);
                            }}
                          />
                        </div>
                      ) : (
                        <button
                          type="button"
                          className={`f-row${isCollapsed ? '' : ' open'}`}
                          onClick={() => toggleFolder(f.id)}
                          onDoubleClick={(e) => { e.stopPropagation(); setRenamingFolderId(f.id); setRenameVal(f.name); }}
                          onContextMenu={(e) => openFolderMenu(e, f)}
                        >
                          <span className="f-chv"><Icon.chevron /></span>
                          {isCollapsed ? <Icon.folder /> : <Icon.folderOpen />}
                          <span className="f-nm">{f.name}</span>
                          <span className="f-cnt tnum">{list.length}</span>
                        </button>
                      )}
                      {!isCollapsed && (
                        <div className="f-items">
                          {list.length === 0
                            ? <div className="f-empty">拖曳課程或右鍵移到這裡</div>
                            : list.map((l) => renderLessonRow(l, `f-${f.id}-`))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div
              className={`unfiled-zone${dropTarget === '' ? ' drop-over' : ''}`}
              onDragOver={(e) => onFolderDragOver(e, '')}
              onDragLeave={() => { if (dropTarget === '') setDropTarget(null); }}
              onDrop={(e) => onFolderDrop(e, '')}
            >
              {lessons.length === 0 ? (
                <div className="side-empty">問一個問題就會出現在這裡</div>
              ) : (
                groupedUnfiled.map(([label, ls]) => (
                  <div key={label}>
                    <div className="grp">{label}</div>
                    {ls.map((l) => renderLessonRow(l))}
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </nav>
      <button type="button" className={`me${view.name === 'settings' ? ' on' : ''}`} onClick={() => go({ name: 'settings' })}>
        <span className="av"><Icon.gear /></span>
        <span className="me-t"><span>設定</span><span className={`st${claude.ok ? '' : ' bad'}`}><i />{claude.text}</span></span>
      </button>
    </aside>
  );
}
