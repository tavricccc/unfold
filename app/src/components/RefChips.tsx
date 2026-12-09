import { api, inferRefKind, type Ref } from '../api';
import { Icon } from '../icons';
import { useContextMenu } from './ContextMenu';

export const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

export function refIcon(kind: Ref['kind']) {
  if (kind === 'image') return <Icon.image />;
  if (kind === 'file') return <Icon.file />;
  return <Icon.folder />;
}

/** Converts an image Blob from the clipboard into raw base64 + extension. */
export async function blobToImageData(blob: Blob): Promise<{ base64: string; ext: string }> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const mime = blob.type.toLowerCase();
  const ext = mime.includes('jpeg') || mime.includes('jpg') ? 'jpg'
    : mime.includes('webp') ? 'webp'
    : mime.includes('gif') ? 'gif'
    : mime.includes('bmp') ? 'bmp'
    : 'png';
  return { base64: btoa(bin), ext };
}

/** Resolves a short source path (from `lesson.sources`) back to an absolute path in `refs`. */
export function resolveSourcePath(source: string, refs?: string[]): string | undefined {
  if (!refs?.length) return undefined;
  const norm = source.replace(/\\/g, '/');
  // Direct file match (e.g. "problem.png" attached directly)
  const exact = refs.find((r) => baseName(r).toLowerCase() === norm.toLowerCase());
  if (exact) return exact;
  // Multi-ref format: "<folderName>/<relPath>"
  if (refs.length > 1) {
    const slash = norm.indexOf('/');
    if (slash > 0) {
      const head = norm.slice(0, slash).toLowerCase();
      const tail = norm.slice(slash + 1);
      const match = refs.find((r) => baseName(r).toLowerCase() === head);
      if (match) {
        const sep = match.includes('\\') ? '\\' : '/';
        return `${match.replace(/[\\/]+$/, '')}${sep}${tail.replace(/\//g, sep)}`;
      }
    }
  }
  // Single folder ref: "<relPath>"
  const dir = refs.find((r) => inferRefKind(r) === 'dir') ?? refs[0];
  if (!dir) return undefined;
  const sep = dir.includes('\\') ? '\\' : '/';
  return `${dir.replace(/[\\/]+$/, '')}${sep}${norm.replace(/\//g, sep)}`;
}

/** Interactive attachment chip: icon + filename, click to open, right-click for actions, optional × to remove. */
export function RefChip({ item, onRemove, onError, compact }: {
  item: Ref;
  onRemove?: () => void;
  onError?: (msg: string) => void;
  compact?: boolean;
}) {
  const ctx = useContextMenu();
  const open = () => {
    api.openPath(item.path).catch((e) => onError?.(`無法開啟：${e}`));
  };
  const reveal = () => {
    api.revealPath(item.path).catch((e) => onError?.(`無法開啟檔案總管：${e}`));
  };
  return (
    <span
      className={`chip ref${compact ? ' sm' : ''}`}
      title={`${item.path}\n點擊直接開啟`}
      onContextMenu={(e) => {
        ctx.open(e, [
          { label: item.kind === 'dir' ? '開啟資料夾' : '開啟檔案', icon: refIcon(item.kind), onClick: open },
          { label: '在檔案總管中顯示', icon: <Icon.folderOpen />, onClick: reveal },
          { label: '複製路徑', icon: <Icon.copy />, onClick: () => { navigator.clipboard.writeText(item.path).catch(() => {}); } },
          ...(onRemove ? [{ type: 'sep' as const }, { label: '移除附件', icon: <Icon.x />, danger: true, onClick: onRemove }] : []),
        ]);
      }}
    >
      <button type="button" className="ref-open" onClick={open}>
        {refIcon(item.kind)}
        <span className="nm">{item.name}</span>
      </button>
      {onRemove && (
        <button type="button" className="ref-x" aria-label={`移除 ${item.name}`} onClick={onRemove}>
          <Icon.x />
        </button>
      )}
    </span>
  );
}
