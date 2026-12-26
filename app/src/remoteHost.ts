import { call } from './desktop';
// This window's control of remote access (Electron only: these commands are never served over HTTP).

export interface RemoteStatus {
  enabled: boolean;
  port: number;
  origins: string[];
  hasPassword: boolean;
  running: boolean;
  url: string | null;
  error: string | null;
}


export const remoteStatus = () => call<RemoteStatus>('remote_status');
export const remoteConfigure = (enabled: boolean, port: number, origins: string[]) =>
  call<RemoteStatus>('remote_configure', { enabled, port, origins });
export const remoteSetPassword = (password: string) => call<RemoteStatus>('remote_set_password', { password });
export const remoteSignOutAll = () => call<RemoteStatus>('remote_sign_out_all');
