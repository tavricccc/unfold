import { app, BrowserWindow, dialog, ipcMain, net, protocol, session, shell } from 'electron';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { createAgent } from './agent';
import { createStore } from './store';
import { createRemote } from './remote';
import { updates } from './updates';

const smoke = !app.isPackaged && process.argv.includes('--unfold-smoke');
const temp = smoke ? process.env.UNFOLD_DATA_DIR : undefined;
if (smoke && !temp) throw new Error('Use the smoke script with an isolated profile');
if (temp) app.setPath('userData', temp);
const root = temp ?? (!app.isPackaged && process.env.UNFOLD_DATA_DIR || join(app.getPath('appData'), 'app.unfold.desktop'));
const dist = join(app.getAppPath(), 'dist');
const url = 'unfold://desktop/index.html';
const mac = process.platform === 'darwin';

protocol.registerSchemesAsPrivileged([{ scheme: 'unfold', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// Only assets under dist are reachable. Keep the main frame on this origin even
// when a lesson tries to navigate, open a popup, or request an OS permission.
function registerAssets() {
  protocol.handle('unfold', async request => {
    const u = new URL(request.url);
    const file = resolve(dist, '.' + decodeURIComponent(u.pathname));
    if (u.host !== 'desktop' || !file.startsWith(dist + sep)) return new Response(null, { status: 403 });
    const response = await net.fetch(pathToFileURL(file).href);
    if (request.url !== url) return response;
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' about: data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'");
    return new Response(response.body, { headers, status: response.status });
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

async function start() {
  registerAssets();
  const win = new BrowserWindow({
    title: 'Unfold', width: 1440, height: 900, minWidth: 1100, minHeight: 700,
    show: false, frame: mac, autoHideMenuBar: true,
    ...(mac ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 20, y: 24 } } as const : {}),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true,
    },
  });
  win.removeMenu();
  const web = win.webContents;
  web.setWindowOpenHandler(() => ({ action: 'deny' }));
  web.on('will-navigate', e => e.preventDefault());
  const state = () => ({ max: win.isMaximized(), fs: win.isFullScreen() });
  const sync = () => web.send('window-state', state());
  win.on('maximize', sync).on('unmaximize', sync).on('enter-full-screen', sync).on('leave-full-screen', sync);
  app.on('second-instance', () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); });
  function emit(ev: { type: string }) {
    if (web.isDestroyed()) return;
    if (ev.type === 'visual-trial') return web.send('visual-trial', ev);
    web.send('lesson-event', ev);
    remote.broadcast('lesson-event', ev);
  }
  const store = createStore(root, { emit, isBusy: id => agent.isBusy(id) });
  store.resetInterrupted();
  const script = join(app.getAppPath().endsWith('.asar') ? dirname(app.getAppPath()) : __dirname, 'agent.cjs');
  const agent = createAgent(script, store, emit);
  const shared = { ...store.commands, ...agent.commands };
  const remote = createRemote(root, dist, async (cmd, args) => {
    if (!remoteCommands.has(cmd) || !Object.hasOwn(shared, cmd)) throw new Error('此操作僅限桌面版');
    return shared[cmd](args);
  });
  function allowed(path: string) {
    const target = realpathSync.native(path);
    if (!store.isAllowedPath(target)) throw new Error('這個路徑不在目前課程的參考範圍內');
    return target;
  }
  const commands: Record<string, (args: any) => unknown> = {
    ...shared, ...remote.commands, ...updates,
    app_version: () => app.getVersion(),
    window_state: state,
    window_action({ action }) {
      switch (action) {
        case 'close': return win.close();
        case 'minimize': return win.minimize();
        case 'toggleMaximize': return win.isMaximized() ? win.unmaximize() : win.maximize();
      }
    },
    async dialog_open({ directory, multiple, title, filters }) {
      const { canceled, filePaths } = await dialog.showOpenDialog(win, {
        title, filters, properties: [directory ? 'openDirectory' : 'openFile', ...(multiple ? ['multiSelections' as const] : [])],
      });
      return canceled ? null : multiple ? filePaths : filePaths[0];
    },
    async dialog_save({ title, defaultPath, filters }) {
      const { filePath } = await dialog.showSaveDialog(win, { title, defaultPath, filters });
      return filePath ?? null;
    },
    async open_path({ path }) {
      const target = allowed(path);
      if (store.isDangerousExec(target)) throw new Error('無法直接執行此類型檔案，請改用「在檔案總管中顯示」');
      const error = await shell.openPath(target);
      if (error) throw new Error(error);
    },
    reveal_path: ({ path }) => shell.showItemInFolder(allowed(path)),
    open_link({ url }) {
      if (!/^https:\/\/github\.com\/[a-zA-Z0-9/.:_-]+$/.test(url)) throw new Error('不支援的連結');
      return shell.openExternal(url);
    },
  };
  ipcMain.handle('unfold', (event, cmd, args) => {
    if (event.sender !== web || event.senderFrame !== web.mainFrame || event.senderFrame.url !== url ||
        typeof cmd !== 'string' || !Object.hasOwn(commands, cmd)) throw new Error('無效的桌面指令');
    return Promise.resolve().then(() => commands[cmd](args)).then(
      value => ({ value }), error => ({ error: error instanceof Error ? error.message : String(error) }),
    );
  });
  app.once('before-quit', () => { remote.close(); agent.close(); });
  win.on('closed', () => app.quit());
  if (!smoke) remote.start();
  await win.loadURL(url);
  if (!smoke) return win.show();
  await require(resolve('out/smoke.cjs')).run(win, script);
  console.log('Electron smoke passed');
  app.quit();
}

const remoteCommands = new Set([
  'inspect_ref', 'save_clipboard_image', 'list_folders', 'create_folder', 'rename_folder', 'delete_folder',
  'list_lessons', 'search_lessons', 'get_lesson', 'set_progress', 'save_quiz', 'review_lessons', 'save_review',
  'update_lesson_meta', 'rename_chapter', 'delete_lesson', 'delete_part', 'dismiss_pending', 'cancel_lesson',
  'claude_status', 'agy_status', 'codex_status', 'get_settings', 'set_settings', 'start_lesson', 'retry_lesson',
  'answer_lesson', 'continue_course', 'continue_lesson', 'regenerate_chapter', 'save_note', 'delete_note',
  'ask_note', 'ask_retell', 'keep_retell', 'delete_retell', 'list_models',
]);
if (!smoke && !app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start).catch(error => { console.error(error); app.exit(1); });
