// A lesson's reference folders and files: what Claude may read, and how a file is named to the learner.
import { statSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';

/** What Claude may use on a lesson's reference folders/files: reading only. */
export const REF_TOOLS = ['Read', 'Glob', 'Grep'];

export const inside = (p: string, root: string) => {
  const r = relative(root, p);
  return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r));
};

export function isDirPath(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Directories to pass to Claude Code's additionalDirectories (files map to their parent dir). */
export function additionalDirs(refs: string[]): string[] {
  const dirs: string[] = [];
  for (const r of refs) {
    const d = isDirPath(r) ? r : dirname(r);
    if (!dirs.some((x) => x.toLowerCase() === d.toLowerCase())) dirs.push(d);
  }
  return dirs;
}

/**
 * Where a file tool call looks, or why it may not: every call must stay inside the attached
 * reference folders or exact attached files, and Glob and Grep must say where they search.
 */
export function refTarget(name: string, input: Record<string, unknown>, refs: string[]): { path: string } | { deny: string } {
  const raw = name === 'Read' ? input.file_path : input.path;
  if (typeof raw !== 'string' || !raw.trim()) {
    return { deny: `${name} needs an absolute "${name === 'Read' ? 'file_path' : 'path'}" inside the attached references: ${refs.join(', ')}` };
  }
  const p = resolve(raw);
  if (!refs.some((r) => inside(p, r))) {
    return { deny: `${raw} is outside the attached references; only these may be read: ${refs.join(', ')}` };
  }
  // Glob's pattern and Grep's file filter are paths below "path"; Grep's own pattern is a regex
  for (const k of name === 'Glob' ? ['pattern'] : name === 'Grep' ? ['glob'] : []) {
    const g = input[k];
    if (typeof g === 'string' && (isAbsolute(g) || /(^|[\\/])\.\.([\\/]|$)/.test(g))) {
      return { deny: `the ${name} "${k}" must be relative and stay inside "path" (no absolute paths, no ..)` };
    }
  }
  return { path: p };
}

/** A file as the learner knows it: relative to its folder, or its filename when attached directly. */
export function shortPath(p: string, refs: string[]) {
  const root = refs.find((r) => inside(p, r));
  if (!root) return basename(p);
  const rel = relative(root, p).replace(/\\/g, '/');
  if (!rel) return basename(root);
  return refs.length > 1 ? `${basename(root)}/${rel}` : rel;
}
