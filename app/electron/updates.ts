import { app } from 'electron';
import { autoUpdater } from 'electron-updater';

autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = false;
autoUpdater.on('error', error => console.error('更新失敗', error));
let available = false;
export const updates = {
  async check_update() {
    if (process.env.UNFOLD_CONTEST === '1' || !app.isPackaged || process.platform !== 'win32') return null;
    const result = await autoUpdater.checkForUpdates();
    available = !!result?.isUpdateAvailable;
    return available ? result!.updateInfo.version : null;
  },
  async install_update() {
    if (!available) throw new Error('請先檢查更新');
    await autoUpdater.downloadUpdate();
    autoUpdater.quitAndInstall(false, true);
  },
};
