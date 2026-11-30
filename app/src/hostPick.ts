// Remote devices pick references from the host's folders, and open attached folders, in a browser
// of the host's files (components/HostPicker.tsx). The API asks for one through this bus.

/** folders / files: choose references; view: look inside an attached folder (`focus` marks one entry). */
export type PickMode = 'folders' | 'files' | 'view';

export interface PickRequest {
  mode: PickMode;
  start?: string;
  focus?: string;
  resolve: (paths: string[]) => void;
}

let listener: ((r: PickRequest) => void) | null = null;

export function onPickRequest(cb: (r: PickRequest) => void): () => void {
  listener = cb;
  return () => { if (listener === cb) listener = null; };
}

/** Resolves with the chosen host paths; empty when the learner closes the browser. */
export function requestPick(mode: PickMode, start?: string, focus?: string): Promise<string[]> {
  return new Promise((resolve) => (listener ? listener({ mode, start, focus, resolve }) : resolve([])));
}
