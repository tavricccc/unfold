// Remote access: serves Unfold over HTTP on 127.0.0.1 so a phone, tablet or another computer can
// use it in a browser (installable as a PWA) behind a tunnel such as Cloudflare Tunnel.
// Port of app/src-tauri/src/remote.rs for Electron's Node main process.

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Duplex } from 'node:stream';
import busboy from 'busboy';
import { WebSocket, WebSocketServer } from 'ws';

const DEFAULT_PORT = 4317;
const COOKIE = 'unfold';
const MAX_AGE_S = 60 * 60 * 24 * 30;
/** Pasted images travel base64-encoded inside a command (up to ~25 MB of image). */
const CALL_LIMIT = 40 * 1024 * 1024;
const UPLOAD_LIMIT = 50 * 1024 * 1024;
const MAX_ENTRIES = 5000;
const SCRYPT_N = 1 << 15;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 32;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const PING_INTERVAL_MS = 25_000;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_FAILURES = 5;

let uploadSeq = 1;

interface Auth {
  salt: string;
  hash: string;
  /** Signs login cookies; a new one signs every device out. */
  secret: string;
}

interface Config {
  enabled: boolean;
  port: number;
  /** Public addresses (a tunnel's https://…) allowed besides the request's own host. */
  origins: string[];
  auth: Auth | null;
}

export interface RemoteStatus {
  enabled: boolean;
  port: number;
  origins: string[];
  hasPassword: boolean;
  running: boolean;
  url: string | null;
  error: string | null;
}

export interface RemoteServer {
  commands: Record<string, (args: any) => any>;
  broadcast: (event: string, payload: any) => void;
  close: () => void;
  start: () => void;
}

const defaultConfig = (): Config => ({
  enabled: false,
  port: DEFAULT_PORT,
  origins: [],
  auth: null,
});

// ---- small helpers -----------------------------------------------------------------------------

const nowS = () => Math.floor(Date.now() / 1000);

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

function unhex(s: string): Buffer | null {
  if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) return null;
  return Buffer.from(s, 'hex');
}

const randomHex = (n: number) => crypto.randomBytes(n).toString('hex');

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function hashPassword(password: string, saltHex: string): Promise<Buffer> {
  const salt = unhex(saltHex);
  if (!salt) return Promise.reject(new Error('bad salt'));
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      Buffer.from(password, 'utf8'),
      salt,
      SCRYPT_KEYLEN,
      { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAXMEM },
      (err, key) => {
        if (err) reject(err);
        else resolve(key);
      },
    );
  });
}

function sign(secret: string, value: string): Buffer {
  return crypto.createHmac('sha256', secret).update(value, 'utf8').digest();
}

function stripVerbatim(p: string): string {
  if (p.startsWith('\\\\?\\UNC\\')) return '\\\\' + p.slice(8);
  if (p.startsWith('\\\\?\\')) return p.slice(4);
  return p;
}

function homeDir(): string | null {
  const h = process.env.USERPROFILE || process.env.HOME || os.homedir();
  return h ? h : null;
}

function norm(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function pathWithin(target: string, dir: string): boolean {
  if (process.platform === 'win32') {
    const t = target.toLowerCase();
    const r = dir.toLowerCase().replace(/[\\/]+$/, '');
    return t === r || t.startsWith(r + '\\') || t.startsWith(r + '/');
  }
  const r = dir === '/' ? '/' : dir.replace(/\/+$/, '');
  if (r === '/') return target.startsWith('/');
  return target === r || target.startsWith(r + '/');
}

function refPath(p: string): string {
  const trimmed = p.trim();
  let real: string;
  try {
    real = fs.realpathSync.native(trimmed);
  } catch (e) {
    throw new Error(`找不到路徑 ${p}：${e instanceof Error ? e.message : String(e)}`);
  }
  const st = fs.statSync(real);
  if (!st.isDirectory() && !st.isFile()) {
    throw new Error(`${p} 不是有效的檔案或資料夾`);
  }
  return stripVerbatim(real);
}

function refKind(p: string): 'dir' | 'image' | 'file' {
  try {
    if (fs.statSync(p).isDirectory()) return 'dir';
  } catch {
    return 'file';
  }
  const ext = path.extname(p).slice(1).toLowerCase();
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico'].includes(ext)) {
    return 'image';
  }
  return 'file';
}

/**
 * A file name that holds keys or credentials wherever it lives (lowercase).
 * Templates such as `.env.example` are not secrets.
 */
export function secretName(name: string): boolean {
  const lower = name.toLowerCase();
  if (['example', 'sample', 'template', 'dist'].some((t) => lower === `.env.${t}`)) {
    return false;
  }
  const secretExt = ['.pem', '.key', '.p12', '.pfx', '.keystore', '.jks', '.ppk', '.kdbx'].some((e) =>
    lower.endsWith(e),
  );
  const sshKey = ['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519'].some(
    (k) => lower === k || lower === `${k}.pub`,
  );
  return (
    lower === '.env' ||
    lower.startsWith('.env.') ||
    secretExt ||
    sshKey ||
    lower === '.credentials.json' ||
    lower === 'credentials' ||
    lower === 'credentials.json'
  );
}

function mimeOf(p: string): string {
  const ext = path.extname(p).slice(1).toLowerCase();
  switch (ext) {
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'gif': return 'image/gif';
    case 'webp': return 'image/webp';
    case 'bmp': return 'image/bmp';
    case 'svg': return 'image/svg+xml';
    case 'avif': return 'image/avif';
    case 'ico': return 'image/x-icon';
    case 'pdf': return 'application/pdf';
    case 'mp4': return 'video/mp4';
    case 'webm': return 'video/webm';
    case 'mp3': return 'audio/mpeg';
    case 'wav': return 'audio/wav';
    case 'html':
    case 'htm': return 'text/html; charset=utf-8';
    case 'json': return 'application/json; charset=utf-8';
    case 'zip':
    case 'exe':
    case 'msi':
    case 'dll':
    case 'bin':
    case '7z':
    case 'rar':
    case 'gz':
    case 'tar':
    case 'docx':
    case 'xlsx':
    case 'pptx': return 'application/octet-stream';
    default: return 'text/plain; charset=utf-8';
  }
}

function assetMime(p: string): string {
  const ext = path.extname(p).slice(1).toLowerCase();
  switch (ext) {
    case 'html': return 'text/html; charset=utf-8';
    case 'js':
    case 'mjs': return 'text/javascript; charset=utf-8';
    case 'css': return 'text/css; charset=utf-8';
    case 'json':
    case 'webmanifest': return 'application/manifest+json; charset=utf-8';
    case 'svg': return 'image/svg+xml';
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'webp': return 'image/webp';
    case 'ico': return 'image/x-icon';
    case 'woff2': return 'font/woff2';
    case 'woff': return 'font/woff';
    case 'ttf': return 'font/ttf';
    default: return 'application/octet-stream';
  }
}

function csp(host: string): string {
  return (
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
    'img-src \'self\' data: blob:; font-src \'self\' data:; ' +
    `connect-src 'self' ws://${host} wss://${host}; ` +
    "frame-src 'self' about: data: blob:; worker-src 'self'; manifest-src 'self'; " +
    "object-src 'none'; base-uri 'none'; form-action 'none'"
  );
}

function encodeRfc5987(name: string): string {
  const buf = Buffer.from(name, 'utf8');
  let out = '';
  for (const b of buf) {
    const ch = String.fromCharCode(b);
    if (/^[A-Za-z0-9\-_.]$/.test(ch)) {
      out += ch;
    } else {
      out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
    }
  }
  return out;
}

function readJsonPkgVersion(dist: string): string {
  const candidates = [
    path.resolve(dist, '..', 'package.json'),
    path.resolve(dist, 'package.json'),
  ];
  for (const p of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as { version?: unknown };
      if (typeof parsed.version === 'string' && parsed.version) return parsed.version;
    } catch {
      // try next
    }
  }
  return '0.0.0';
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  const data = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': data.length,
  });
  res.end(data);
}

function sendErr(res: http.ServerResponse, status: number, msg: string): void {
  sendJson(res, status, { error: msg });
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('檔案或內容太大');
  }
}

function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > limit) {
        done = true;
        req.destroy();
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

function readMultipartFile(
  req: http.IncomingMessage,
  limit: number,
): Promise<{ name: string; data: Buffer }> {
  return new Promise((resolve, reject) => {
    let bb: busboy.Busboy;
    try {
      bb = busboy({ headers: req.headers, limits: { fileSize: limit, files: 1 } });
    } catch (e) {
      reject(e);
      return;
    }
    let found = false;
    let truncated = false;
    let fileName = '';
    const chunks: Buffer[] = [];

    bb.on('file', (_field: string, stream: NodeJS.ReadableStream, info: busboy.FileInfo) => {
      found = true;
      fileName = info.filename || '';
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('limit', () => {
        truncated = true;
        stream.resume();
      });
    });

    bb.on('error', (err: Error) => reject(err));
    bb.on('finish', () => {
      if (truncated) {
        reject(new PayloadTooLargeError());
        return;
      }
      if (!found) {
        reject(new Error('檔案是空的'));
        return;
      }
      resolve({ name: fileName, data: Buffer.concat(chunks) });
    });

    req.pipe(bb);
  });
}

function sanitizeUploadName(rawName: string): { raw: string; fileName: string } {
  const trimmed = rawName.trim();
  const base = trimmed ? path.win32.basename(path.posix.basename(trimmed)) : '';
  const extRaw = path.extname(base);
  const stemRaw = extRaw ? base.slice(0, -extRaw.length) : base;

  const stemClean = Array.from(stemRaw)
    .filter((c) => /[\p{L}\p{N}\-_ .()]/u.test(c))
    .slice(0, 60)
    .join('')
    .trim()
    .replace(/^\.+|\.+$/g, '');
  const stem = stemClean || '上傳';

  const ext = Array.from(extRaw.startsWith('.') ? extRaw.slice(1) : extRaw)
    .filter((c) => /[A-Za-z0-9]/.test(c))
    .slice(0, 10)
    .join('')
    .toLowerCase();

  const seq = uploadSeq++;
  const fileName = ext ? `${stem}-${seq}.${ext}` : `${stem}-${seq}`;
  return { raw: base, fileName };
}

function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

// ---- main factory ------------------------------------------------------------------------------

export function createRemote(
  root: string,
  dist: string,
  dispatch: (cmd: string, args: any) => Promise<any>,
): RemoteServer {
  const resolvedRoot = path.resolve(root);
  const resolvedDist = path.resolve(dist);
  const appVersion = readJsonPkgVersion(resolvedDist);
  const knownRefs = new Set<string>();
  const sockets = new Set<WebSocket>();
  const failures: number[] = [];

  let cfg: Config = defaultConfig();
  let server: http.Server | null = null;
  let wss: WebSocketServer | null = null;
  let pingTimer: NodeJS.Timeout | null = null;
  let runningPort: number | null = null;
  let lastError: string | null = null;

  const configPath = () => {
    fs.mkdirSync(resolvedRoot, { recursive: true });
    return path.join(resolvedRoot, 'remote.json');
  };

  const tempDir = () => {
    const dir = path.join(resolvedRoot, 'temp');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };

  function libraryDir(): string {
    try {
      const storagePath = path.join(resolvedRoot, 'storage.json');
      const raw = JSON.parse(fs.readFileSync(storagePath, 'utf8')) as { library?: unknown };
      if (typeof raw.library === 'string' && raw.library && fs.existsSync(raw.library)) {
        if (fs.statSync(raw.library).isDirectory()) return raw.library;
      }
    } catch {
      // fall back to root
    }
    return resolvedRoot;
  }

  function loadConfig(): Config {
    try {
      const raw = JSON.parse(fs.readFileSync(configPath(), 'utf8')) as Partial<Config>;
      const auth =
        raw.auth &&
        typeof raw.auth.salt === 'string' &&
        typeof raw.auth.hash === 'string' &&
        typeof raw.auth.secret === 'string'
          ? raw.auth
          : null;
      return {
        enabled: Boolean(raw.enabled),
        port: typeof raw.port === 'number' && Number.isInteger(raw.port) ? raw.port : DEFAULT_PORT,
        origins: Array.isArray(raw.origins) ? raw.origins.filter((o): o is string => typeof o === 'string') : [],
        auth,
      };
    } catch {
      return defaultConfig();
    }
  }

  function saveConfig(next: Config): void {
    const p = configPath();
    const tmp = p + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, p);
  }

  function isSensitive(p: string): boolean {
    const n = norm(p);
    const under = (dir: string) => {
      const d = norm(dir);
      return d.length > 0 && (n === d || n.startsWith(d + '/'));
    };

    const h = homeDir();
    if (h) {
      const local = process.env.LOCALAPPDATA || path.join(h, 'AppData', 'Local');
      const roaming = process.env.APPDATA || path.join(h, 'AppData', 'Roaming');
      const dirs = [
        path.join(h, '.ssh'),
        path.join(h, '.aws'),
        path.join(h, '.gnupg'),
        path.join(h, '.azure'),
        path.join(h, '.kube'),
        path.join(h, '.docker'),
        path.join(h, '.config', 'gcloud'),
        path.join(local, 'Google', 'Chrome', 'User Data'),
        path.join(local, 'Microsoft', 'Edge', 'User Data'),
        path.join(local, 'BraveSoftware'),
        path.join(roaming, 'Mozilla', 'Firefox'),
        path.join(roaming, 'Opera Software'),
        path.join(local, 'Microsoft', 'Credentials'),
        path.join(roaming, 'Microsoft', 'Credentials'),
        path.join(roaming, 'Microsoft', 'Protect'),
        path.join(local, 'Microsoft', 'Vault'),
        path.join(roaming, 'Microsoft', 'Vault'),
      ];
      if (dirs.some(under)) return true;

      const files = [
        path.join(h, '.claude', '.credentials.json'),
        path.join(h, '.claude.json'),
        path.join(h, '.npmrc'),
        path.join(h, '.netrc'),
        path.join(h, '.git-credentials'),
        path.join(h, '.pypirc'),
      ];
      if (files.some((f) => norm(f) === n)) return true;
    }

    const cp = path.join(resolvedRoot, 'remote.json');
    if (norm(cp) === n || norm(cp + '.tmp') === n) return true;

    const base = n.slice(n.lastIndexOf('/') + 1);
    return secretName(base);
  }

  function checkPaths(args: any): void {
    if (!args || typeof args !== 'object') return;
    const paths: string[] = [];
    if (typeof args.path === 'string') paths.push(args.path);
    if (Array.isArray(args.refs)) {
      for (const item of args.refs) {
        if (typeof item === 'string') paths.push(item);
      }
    }
    for (const p of paths) {
      let real = p;
      try {
        real = stripVerbatim(fs.realpathSync.native(p));
      } catch {
        // use original path
      }
      if (isSensitive(p) || isSensitive(real)) {
        throw new Error(`${p} 可能含有金鑰或密碼，不能從遠端附上`);
      }
    }
  }

  function isAllowedPath(target: string): boolean {
    try {
      const ctd = stripVerbatim(fs.realpathSync.native(tempDir()));
      if (pathWithin(target, ctd)) return true;
    } catch {
      // ignore
    }
    for (const r of knownRefs) {
      if (pathWithin(target, r)) return true;
    }
    const lessonsDir = path.join(libraryDir(), 'lessons');
    try {
      for (const entry of fs.readdirSync(lessonsDir)) {
        if (!entry.endsWith('.json')) continue;
        try {
          const rec = JSON.parse(fs.readFileSync(path.join(lessonsDir, entry), 'utf8')) as { refs?: unknown };
          if (Array.isArray(rec.refs)) {
            for (const item of rec.refs) {
              if (typeof item === 'string' && pathWithin(target, item)) return true;
            }
          }
        } catch {
          // ignore malformed lesson
        }
      }
    } catch {
      // lessons dir may not exist yet
    }
    return false;
  }

  function status(): RemoteStatus {
    return {
      enabled: cfg.enabled,
      port: cfg.port,
      origins: [...cfg.origins],
      hasPassword: cfg.auth !== null,
      running: runningPort !== null,
      url: runningPort !== null ? `http://127.0.0.1:${runningPort}` : null,
      error: lastError,
    };
  }

  function updateConfig(fn: (next: Config) => void): Config {
    const next: Config = {
      enabled: cfg.enabled,
      port: cfg.port,
      origins: [...cfg.origins],
      auth: cfg.auth ? { ...cfg.auth } : null,
    };
    fn(next);
    saveConfig(next);
    cfg = next;
    return next;
  }

  function closeAllSockets(): void {
    for (const sock of sockets) {
      try {
        sock.close();
      } catch {
        // ignore
      }
    }
    sockets.clear();
  }

  function stopServer(): void {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    closeAllSockets();
    if (wss) {
      try {
        wss.close();
      } catch {
        // ignore
      }
      wss = null;
    }
    if (server) {
      const s = server;
      server = null;
      runningPort = null;
      try {
        s.closeAllConnections?.();
      } catch {
        // ignore
      }
      try {
        s.close();
      } catch {
        // ignore
      }
    } else {
      runningPort = null;
    }
  }

  function authed(req: http.IncomingMessage): boolean {
    const auth = cfg.auth;
    if (!auth) return false;
    const cookieHeader = req.headers.cookie;
    if (!cookieHeader) return false;
    let raw: string | null = null;
    for (const part of cookieHeader.split(';')) {
      const trimmed = part.trim();
      if (trimmed.startsWith(`${COOKIE}=`)) {
        raw = trimmed.slice(COOKIE.length + 1);
        break;
      }
    }
    if (!raw) return false;
    const dot = raw.indexOf('.');
    if (dot <= 0) return false;
    const expStr = raw.slice(0, dot);
    const macHex = raw.slice(dot + 1);
    if (!/^\d+$/.test(expStr)) return false;
    const expN = Number(expStr);
    const mac = unhex(macHex);
    if (!mac || !Number.isFinite(expN) || expN <= nowS()) return false;
    return sameBytes(sign(auth.secret, expStr), mac);
  }

  function sameOrigin(req: http.IncomingMessage, method: string): boolean {
    const originHeader = req.headers.origin;
    if (!originHeader) return method === 'GET';
    const origin = originHeader.replace(/\/+$/, '');
    const lower = origin.toLowerCase();
    if (cfg.origins.some((o) => o.toLowerCase() === lower)) return true;
    const host = (req.headers.host || '').toLowerCase();
    const sep = origin.indexOf('://');
    if (sep === -1) return false;
    return origin.slice(sep + 3).toLowerCase() === host;
  }

  function isHttps(req: http.IncomingMessage): boolean {
    return req.headers['x-forwarded-proto'] === 'https';
  }

  function listDir(raw: string): Record<string, unknown> {
    if (!raw) {
      const entries: Array<Record<string, unknown>> = [];
      const h = homeDir();
      if (h) {
        try {
          const canon = stripVerbatim(fs.realpathSync.native(h));
          entries.push({ name: '家目錄', path: canon, kind: 'dir' });
        } catch {
          // ignore
        }
      }
      if (process.platform === 'win32') {
        for (let code = 65; code <= 90; code++) {
          const letter = String.fromCharCode(code);
          const d = `${letter}:\\`;
          try {
            if (fs.statSync(d).isDirectory()) {
              entries.push({ name: `${letter}:`, path: d, kind: 'dir' });
            }
          } catch {
            // drive not present
          }
        }
      } else {
        entries.push({ name: '/', path: '/', kind: 'dir' });
      }
      return { path: null, parent: null, entries };
    }

    const dir = refPath(raw);
    if (!fs.statSync(dir).isDirectory()) {
      throw new Error('找不到這個資料夾');
    }
    if (isSensitive(dir)) {
      throw new Error('這個資料夾可能含有金鑰或密碼，不能從這裡開啟');
    }

    const items: Array<{ isDir: boolean; key: string; value: Record<string, unknown> }> = [];
    let truncated = false;
    const names = fs.readdirSync(dir);
    for (const name of names) {
      if (items.length >= MAX_ENTRIES) {
        truncated = true;
        break;
      }
      const p = path.join(dir, name);
      if (isSensitive(p)) continue;
      let lst: fs.Stats;
      try {
        lst = fs.lstatSync(p);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) {
        try {
          const real = fs.realpathSync.native(p);
          if (isSensitive(real)) continue;
        } catch {
          // broken symlink
        }
      }
      let meta: fs.Stats;
      try {
        meta = fs.statSync(p);
      } catch {
        continue;
      }
      const isDir = meta.isDirectory();
      const kind = isDir ? 'dir' : refKind(p);
      const size = isDir ? null : meta.size;
      items.push({
        isDir,
        key: name.toLowerCase(),
        value: { name, path: p, kind, size },
      });
    }

    items.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });

    const pDir = path.dirname(dir);
    const parent = pDir && pDir !== dir ? pDir : null;
    return {
      path: dir,
      parent,
      entries: items.map((i) => i.value),
      truncated,
    };
  }

  async function handleLogin(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!sameOrigin(req, 'POST')) {
      sendErr(res, 403, 'origin');
      return;
    }
    const now = Date.now();
    while (failures.length > 0 && now - failures[0] > RATE_WINDOW_MS) {
      failures.shift();
    }
    if (failures.length >= RATE_MAX_FAILURES) {
      sendErr(res, 429, '嘗試太多次，請一分鐘後再試');
      return;
    }
    const auth = cfg.auth;
    if (!auth) {
      sendErr(res, 401, '主機還沒有設定密碼');
      return;
    }
    let body: { password?: unknown };
    try {
      const buf = await readBody(req, CALL_LIMIT);
      body = JSON.parse(buf.toString('utf8')) as { password?: unknown };
    } catch (e) {
      if (e instanceof PayloadTooLargeError) sendErr(res, 413, e.message);
      else sendErr(res, 400, 'bad arguments');
      return;
    }
    const password = typeof body?.password === 'string' ? body.password : null;
    if (password === null) {
      sendErr(res, 400, 'bad arguments');
      return;
    }
    const want = unhex(auth.hash) ?? Buffer.alloc(0);
    let ok = false;
    try {
      const got = await hashPassword(password, auth.salt);
      ok = sameBytes(got, want);
    } catch {
      ok = false;
    }
    if (!ok) {
      failures.push(Date.now());
      sendErr(res, 401, '密碼不對');
      return;
    }
    const exp = String(nowS() + MAX_AGE_S);
    let cookie = `${COOKIE}=${exp}.${hex(sign(auth.secret, exp))}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${MAX_AGE_S}`;
    if (isHttps(req)) cookie += '; Secure';
    const data = Buffer.from(JSON.stringify({ ok: true }), 'utf8');
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': data.length,
      'set-cookie': cookie,
    });
    res.end(data);
  }

  function handleLogout(res: http.ServerResponse): void {
    const data = Buffer.from(JSON.stringify({ ok: true }), 'utf8');
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': data.length,
      'set-cookie': 'unfold=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0',
    });
    res.end(data);
  }

  async function handleCall(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rawCmd: string,
  ): Promise<void> {
    let cmd: string;
    try {
      cmd = decodeURIComponent(rawCmd);
    } catch {
      sendErr(res, 400, 'bad command');
      return;
    }
    if (!cmd || cmd.startsWith('remote_')) {
      sendErr(res, 403, 'forbidden command');
      return;
    }
    let args: any = {};
    try {
      const buf = await readBody(req, CALL_LIMIT);
      if (buf.length > 0) {
        args = JSON.parse(buf.toString('utf8'));
      }
    } catch (e) {
      if (e instanceof PayloadTooLargeError) sendErr(res, 413, e.message);
      else sendErr(res, 400, `bad arguments: ${errMsg(e)}`);
      return;
    }
    try {
      checkPaths(args);
      const out = await dispatch(cmd, args);
      if (
        (cmd === 'inspect_ref' || cmd === 'save_clipboard_image') &&
        out &&
        typeof out === 'object' &&
        typeof out.path === 'string'
      ) {
        try {
          knownRefs.add(refPath(out.path));
        } catch {
          // ignore
        }
      }
      sendJson(res, 200, out === undefined ? null : out);
    } catch (e) {
      sendErr(res, 400, errMsg(e));
    }
  }

  function handleFile(res: http.ServerResponse, url: URL): void {
    const rawPath = url.searchParams.get('path');
    if (rawPath === null) {
      sendErr(res, 400, 'missing path');
      return;
    }
    let target: string;
    try {
      target = refPath(rawPath);
    } catch (e) {
      sendErr(res, 404, errMsg(e));
      return;
    }
    if (isSensitive(target) || isSensitive(rawPath)) {
      sendErr(res, 403, '這個檔案可能含有金鑰或密碼');
      return;
    }
    if (!isAllowedPath(target)) {
      sendErr(res, 403, '這個路徑不在目前課程的參考範圍內');
      return;
    }
    let st: fs.Stats;
    try {
      st = fs.statSync(target);
    } catch (e) {
      sendErr(res, 404, errMsg(e));
      return;
    }
    if (st.isDirectory()) {
      sendErr(res, 400, '這是資料夾');
      return;
    }
    const name = path.basename(target) || 'file';
    const encoded = encodeRfc5987(name);
    const disposition = url.searchParams.has('download') ? 'attachment' : 'inline';
    res.writeHead(200, {
      'content-type': mimeOf(target),
      'content-length': st.size,
      'content-disposition': `${disposition}; filename*=UTF-8''${encoded}`,
      'content-security-policy':
        "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'",
      'cache-control': 'private, max-age=60',
    });
    const stream = fs.createReadStream(target);
    stream.on('error', () => {
      if (!res.headersSent) sendErr(res, 404, 'file error');
      else res.destroy();
    });
    stream.pipe(res);
  }

  function handleBrowse(res: http.ServerResponse, url: URL): void {
    try {
      const p = (url.searchParams.get('path') ?? '').trim();
      sendJson(res, 200, listDir(p));
    } catch (e) {
      sendErr(res, 400, errMsg(e));
    }
  }

  async function handleUpload(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ): Promise<void> {
    let rawName = url.searchParams.get('name') ?? '';
    let data: Buffer;
    const ct = (req.headers['content-type'] || '').toLowerCase();
    try {
      if (ct.startsWith('multipart/form-data')) {
        const part = await readMultipartFile(req, UPLOAD_LIMIT);
        rawName = part.name || rawName;
        data = part.data;
      } else {
        data = await readBody(req, UPLOAD_LIMIT);
      }
    } catch (e) {
      if (e instanceof PayloadTooLargeError) sendErr(res, 413, e.message);
      else sendErr(res, 400, errMsg(e));
      return;
    }
    if (data.length === 0) {
      sendErr(res, 400, '檔案是空的');
      return;
    }
    try {
      const { raw, fileName } = sanitizeUploadName(rawName);
      const dest = path.join(tempDir(), fileName);
      if ((raw && isSensitive(raw)) || isSensitive(dest)) {
        sendErr(res, 400, `${raw} 可能含有金鑰或密碼，不能上傳`);
        return;
      }
      fs.writeFileSync(dest, data);
      const canon = refPath(dest);
      knownRefs.add(canon);
      sendJson(res, 200, { path: canon, name: raw, kind: refKind(canon) });
    } catch (e) {
      sendErr(res, 400, `無法儲存上傳的檔案：${errMsg(e)}`);
    }
  }

  function handleAsset(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
    const rel = pathname.replace(/^\/+/, '');
    const lastSeg = rel.slice(rel.lastIndexOf('/') + 1);
    const isPage = rel === '' || !lastSeg.includes('.');
    const name = isPage ? 'index.html' : rel;
    if (name.includes('..') || name.includes('\0')) {
      sendErr(res, 404, 'not found');
      return;
    }
    const target = path.resolve(resolvedDist, name);
    if (!pathWithin(target, resolvedDist)) {
      sendErr(res, 404, 'not found');
      return;
    }
    let bytes: Buffer;
    try {
      const st = fs.statSync(target);
      if (!st.isFile()) {
        sendErr(res, 404, 'not found');
        return;
      }
      bytes = fs.readFileSync(target);
    } catch {
      sendErr(res, 404, 'not found');
      return;
    }
    const host = req.headers.host || '127.0.0.1';
    if (name === 'index.html') {
      const html = bytes
        .toString('utf8')
        .replace('<head>', '<head><script>window.__UNFOLD_REMOTE__=1</script>');
      const out = Buffer.from(html, 'utf8');
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': out.length,
        'cache-control': 'no-cache',
        'content-security-policy': csp(host),
        'x-frame-options': 'DENY',
      });
      res.end(out);
      return;
    }
    const cache = name.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    res.writeHead(200, {
      'content-type': assetMime(target),
      'content-length': bytes.length,
      'cache-control': cache,
      'x-frame-options': 'DENY',
    });
    res.end(bytes);
  }

  async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = (req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;

    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    if (pathname.startsWith('/api/')) {
      res.setHeader('cache-control', 'no-store');
    }

    const open =
      pathname === '/api/health' ||
      pathname === '/api/login' ||
      pathname === '/api/me' ||
      !pathname.startsWith('/api/');

    if (!open) {
      if (!authed(req)) {
        sendErr(res, 401, 'login');
        return;
      }
      if (method !== 'GET' && !sameOrigin(req, method)) {
        sendErr(res, 403, 'origin');
        return;
      }
    }

    if (pathname === '/api/health' && method === 'GET') {
      sendJson(res, 200, { unfold: true, version: appVersion });
      return;
    }
    if (pathname === '/api/me' && method === 'GET') {
      sendJson(res, 200, { authed: authed(req) });
      return;
    }
    if (pathname === '/api/login' && method === 'POST') {
      await handleLogin(req, res);
      return;
    }
    if (pathname === '/api/logout' && method === 'POST') {
      handleLogout(res);
      return;
    }
    if (pathname.startsWith('/api/call/') && method === 'POST') {
      await handleCall(req, res, pathname.slice('/api/call/'.length));
      return;
    }
    if (pathname === '/api/file' && method === 'GET') {
      handleFile(res, url);
      return;
    }
    if (pathname === '/api/browse' && method === 'GET') {
      handleBrowse(res, url);
      return;
    }
    if (pathname === '/api/upload' && method === 'POST') {
      await handleUpload(req, res, url);
      return;
    }
    if (pathname.startsWith('/api/')) {
      sendErr(res, 404, 'not found');
      return;
    }
    if (method === 'GET' || method === 'HEAD') {
      handleAsset(req, res, pathname);
      return;
    }
    sendErr(res, 405, 'method not allowed');
  }

  function handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    if (!authed(req) || !req.headers.origin || !sameOrigin(req, 'GET')) {
      const body = JSON.stringify({ error: 'login' });
      socket.write(
        `HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
      );
      socket.destroy();
      return;
    }
    if (!wss) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      sockets.add(ws);
      ws.on('close', () => sockets.delete(ws));
      ws.on('error', () => {
        sockets.delete(ws);
        try {
          ws.close();
        } catch {
          // ignore
        }
      });
    });
  }

  function listenOnce(srv: http.Server, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        srv.removeListener('listening', onListen);
        reject(err);
      };
      const onListen = () => {
        srv.removeListener('error', onError);
        resolve();
      };
      srv.once('error', onError);
      srv.once('listening', onListen);
      srv.listen(port, '127.0.0.1');
    });
  }

  async function startServer(): Promise<void> {
    stopServer();
    const port = cfg.port;
    const srv = http.createServer((req, res) => {
      void handleRequest(req, res).catch((e) => {
        sendErr(res, 500, errMsg(e));
      });
    });
    const wsServer = new WebSocketServer({ noServer: true });
    srv.on('upgrade', handleUpgrade);

    let lastErr = '';
    let bound = false;
    for (let i = 0; i < 30; i++) {
      try {
        await listenOnce(srv, port);
        bound = true;
        break;
      } catch (e) {
        lastErr = errMsg(e);
        await new Promise((r) => setTimeout(r, 100));
      }
    }

    if (!bound) {
      wsServer.close();
      srv.close();
      const msg = `連接埠 ${port} 無法使用：${lastErr}`;
      lastError = msg;
      throw new Error(msg);
    }

    server = srv;
    wss = wsServer;
    runningPort = port;
    lastError = null;

    pingTimer = setInterval(() => {
      for (const sock of sockets) {
        if (sock.readyState === WebSocket.OPEN) {
          sock.ping();
        }
      }
    }, PING_INTERVAL_MS);
    pingTimer.unref?.();

    srv.on('error', (err) => {
      lastError = err.message;
    });
  }

  const commands: Record<string, (args: any) => any> = {
    remote_status: async () => status(),

    remote_configure: async (args: any) => {
      const enabled = Boolean(args?.enabled);
      const port = Number(args?.port);
      const originsRaw: unknown[] = Array.isArray(args?.origins) ? args.origins : [];
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        throw new Error('連接埠要在 1024 到 65535 之間');
      }
      const clean: string[] = [];
      for (const item of originsRaw) {
        if (typeof item !== 'string') continue;
        const o = item.trim().replace(/\/+$/, '');
        if (!o) continue;
        const sep = o.indexOf('//');
        if (
          !(o.startsWith('https://') || o.startsWith('http://')) ||
          sep === -1 ||
          o.slice(sep + 2).includes('/')
        ) {
          throw new Error(`${o} 不是網址（例如 https://unfold.example.com）`);
        }
        if (!clean.includes(o)) clean.push(o);
      }
      const next = updateConfig((c) => {
        if (enabled && !c.auth) {
          throw new Error('先設定密碼再開啟遠端存取');
        }
        c.enabled = enabled;
        c.port = port;
        c.origins = clean;
      });
      if (next.enabled) {
        await startServer();
      } else {
        stopServer();
      }
      return status();
    },

    remote_set_password: async (args: any) => {
      const password = typeof args?.password === 'string' ? args.password : '';
      if (Array.from(password).length < 8) {
        throw new Error('密碼至少 8 個字元');
      }
      const salt = randomHex(16);
      const hash = hex(await hashPassword(password, salt));
      const secret = randomHex(32);
      updateConfig((c) => {
        c.auth = { salt, hash, secret };
      });
      closeAllSockets();
      return status();
    },

    remote_sign_out_all: async () => {
      const secret = randomHex(32);
      updateConfig((c) => {
        if (!c.auth) throw new Error('還沒有設定密碼');
        c.auth.secret = secret;
      });
      closeAllSockets();
      return status();
    },
  };

  function broadcast(event: string, payload: any): void {
    if (event !== 'lesson-event' || sockets.size === 0) return;
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    for (const sock of sockets) {
      if (sock.readyState === WebSocket.OPEN) {
        try {
          sock.send(text);
        } catch {
          sockets.delete(sock);
        }
      }
    }
  }

  function start(): void {
    cfg = loadConfig();
    if (cfg.enabled && cfg.auth) {
      void startServer().catch((e) => {
        lastError = errMsg(e);
      });
    }
  }

  function close(): void {
    stopServer();
  }

  return { commands, broadcast, close, start };
}
