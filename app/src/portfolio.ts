// Exporting the learning-portfolio report: gather the lessons, build the file (report.ts) and save it,
// through a save dialog in the desktop app or as a download in a browser (a remote device).
import { api, inTauri } from './api';
import { portfolioHtml, reportFileName } from './report';

export interface Exported {
  /** lessons in the report */
  count: number;
  /** opens the saved file; only in the desktop app */
  open?: () => Promise<void>;
}

/** Builds the report for these lessons and saves it; null when the learner cancels the dialog. */
export async function exportPortfolio(ids: string[], scope: string): Promise<Exported | null> {
  const records = (await Promise.all(ids.map((id) => api.getLesson(id).catch(() => null))))
    .filter((r) => r != null)
    .filter((r) => !!r.lesson);
  if (!records.length) throw new Error('還沒有寫好的課程可以匯出');
  const html = portfolioHtml(records, { scope });
  const name = reportFileName(scope);
  if (inTauri) {
    const lib = await import('./library');
    const path = await lib.saveReport(html, name);
    return path ? { count: records.length, open: lib.openReport } : null;
  }
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return { count: records.length };
}
