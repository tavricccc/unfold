export interface Desktop {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  listen<T>(event: 'lesson-event' | 'visual-trial' | 'window-state', cb: (value: T) => void): () => void;
  onDrop(cb: (value: { phase: 'drop' | 'over' | 'leave'; paths: string[] }) => void): () => void;
}
declare global {
  interface Window { unfold: Desktop }
}

export const call: Desktop['invoke'] = (cmd, args) => window.unfold.invoke(cmd, args);
export const open = (options: Record<string, unknown>) => call<string | string[] | null>('dialog_open', options);
export const save = (options: Record<string, unknown>) => call<string | null>('dialog_save', options);
