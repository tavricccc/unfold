import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Desktop } from '../src/desktop';

const desktop: Desktop = {
  async invoke(cmd, args) {
    const result = await ipcRenderer.invoke('unfold', cmd, args);
    if ('error' in result) throw new Error(result.error);
    return result.value;
  },
  listen(event, cb) {
    if (!['lesson-event', 'visual-trial', 'window-state'].includes(event)) throw new Error('Unknown event');
    const listener = (_: Electron.IpcRendererEvent, value: any) => cb(value);
    ipcRenderer.on(event, listener);
    return () => { ipcRenderer.removeListener(event, listener); };
  },
  onDrop(cb) {
    const controller = new AbortController();
    let depth = 0;
    const handle = (e: DragEvent) => {
      const data = e.dataTransfer;
      if (!data?.types.includes('Files') && !(depth && e.type === 'dragleave')) return;
      e.preventDefault();
      if (e.type === 'dragenter') depth++;
      if (e.type === 'dragleave' && --depth > 0) return;
      const phase = e.type === 'drop' ? 'drop' : e.type === 'dragleave' ? 'leave' : 'over';
      if (phase !== 'over') depth = 0;
      cb({ phase, paths: phase === 'drop' ? Array.from(data!.files, file => webUtils.getPathForFile(file)).filter(Boolean) : [] });
    };
    for (const name of ['dragenter', 'dragover', 'dragleave', 'drop']) {
      window.addEventListener(name, handle as EventListener, { signal: controller.signal, capture: true });
    }
    return () => controller.abort();
  },
};
contextBridge.exposeInMainWorld('unfold', desktop);
