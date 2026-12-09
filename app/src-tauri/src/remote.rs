//! Remote access: this app also serves Unfold over HTTP so a phone, a tablet or another computer can
//! use it in a browser (installable as a PWA). The server listens on 127.0.0.1 only; a tunnel such as
//! Cloudflare Tunnel brings the public address here. One password; a signed cookie carries the
//! login, and anything that changes state must come from this site.
//!
//! Remote devices call the same commands as this window (`crate::dispatch`), read files over HTTP
//! instead of opening them with the host's programs, browse the host's folders to attach them, and
//! upload files from the device into the app's temp folder. Every lesson event reaches every device
//! through `/ws`.

use crate::{dispatch, is_allowed_path, ref_kind, ref_path, temp_dir, KnownRefs};
use axum::body::{Body, Bytes};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path as UrlPath, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Sha256;
use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use tokio::sync::{broadcast, oneshot, watch};

const DEFAULT_PORT: u16 = 4317;
const COOKIE: &str = "unfold";
const MAX_AGE_S: u64 = 60 * 60 * 24 * 30;
/// Pasted images travel base64-encoded inside a command (up to ~25 MB of image).
const CALL_LIMIT: usize = 40 * 1024 * 1024;
const UPLOAD_LIMIT: usize = 50 * 1024 * 1024;
const MAX_ENTRIES: usize = 5000;

static UPLOAD_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize, Deserialize, Clone)]
struct Auth {
  salt: String,
  hash: String,
  /// Signs login cookies; a new one signs every device out.
  secret: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
struct Config {
  enabled: bool,
  port: u16,
  /// Public addresses (a tunnel's https://…) allowed besides the request's own host.
  origins: Vec<String>,
  auth: Option<Auth>,
}

impl Default for Config {
  fn default() -> Self {
    Self { enabled: false, port: DEFAULT_PORT, origins: vec![], auth: None }
  }
}

struct Running {
  port: u16,
  stop: oneshot::Sender<()>,
}

pub struct Remote {
  cfg: Mutex<Config>,
  events: broadcast::Sender<String>,
  /// Bumped to close every open socket: on sign-out-all, a new password, or when the server stops.
  epoch: watch::Sender<u64>,
  running: Mutex<Option<Running>>,
  error: Mutex<Option<String>>,
  failures: Mutex<VecDeque<Instant>>,
}

impl Default for Remote {
  fn default() -> Self {
    Self {
      cfg: Mutex::new(Config::default()),
      events: broadcast::channel(512).0,
      epoch: watch::channel(0).0,
      running: Mutex::new(None),
      error: Mutex::new(None),
      failures: Mutex::new(VecDeque::new()),
    }
  }
}

impl Remote {
  /// Hands a lesson event to every connected device. Nobody listening is fine.
  pub fn broadcast(&self, ev: &Value) {
    let _ = self.events.send(ev.to_string());
  }

  fn cfg(&self) -> Config {
    self.cfg.lock().unwrap_or_else(|e| e.into_inner()).clone()
  }

  fn bump_epoch(&self) {
    self.epoch.send_modify(|n| *n += 1);
  }
}

// ---- small helpers -----------------------------------------------------------------------------

fn now_s() -> u64 {
  SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn hex(bytes: &[u8]) -> String {
  bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Option<Vec<u8>> {
  if s.len() % 2 != 0 {
    return None;
  }
  (0..s.len()).step_by(2).map(|i| u8::from_str_radix(s.get(i..i + 2)?, 16).ok()).collect()
}

fn random_hex(n: usize) -> Result<String, String> {
  let mut buf = vec![0u8; n];
  getrandom::fill(&mut buf).map_err(|e| format!("no randomness: {e}"))?;
  Ok(hex(&buf))
}

fn same_bytes(a: &[u8], b: &[u8]) -> bool {
  a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn hash_password(password: &str, salt_hex: &str) -> Result<Vec<u8>, String> {
  let salt = unhex(salt_hex).ok_or("bad salt")?;
  let params = scrypt::Params::new(15, 8, 1, 32).map_err(|e| e.to_string())?;
  let mut out = vec![0u8; 32];
  scrypt::scrypt(password.as_bytes(), &salt, &params, &mut out).map_err(|e| e.to_string())?;
  Ok(out)
}

fn sign(secret: &str, value: &str) -> Vec<u8> {
  let mut m = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("hmac takes any key length");
  m.update(value.as_bytes());
  m.finalize().into_bytes().to_vec()
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = crate::data_dir(app)?;
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  Ok(dir.join("remote.json"))
}

fn load_config(app: &AppHandle) -> Config {
  let Ok(path) = config_path(app) else { return Config::default() };
  fs::read_to_string(path).ok().and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or_default()
}

fn save_config(app: &AppHandle, cfg: &Config) -> Result<(), String> {
  let path = config_path(app)?;
  let tmp = path.with_extension("json.tmp");
  fs::write(&tmp, serde_json::to_vec_pretty(cfg).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
  fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

fn home() -> Option<PathBuf> {
  std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from)
}

fn norm(p: &Path) -> String {
  p.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_lowercase()
}

/// Keys, credentials, browser profiles and this feature's own password file: never listed, read,
/// attached or uploaded over remote access, whatever path leads there.
fn is_sensitive(app: &AppHandle, p: &Path) -> bool {
  let n = norm(p);
  let under = |dir: &Path| {
    let d = norm(dir);
    !d.is_empty() && (n == d || n.starts_with(&format!("{d}/")))
  };
  if let Some(h) = home() {
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| h.join("AppData").join("Local"));
    let roaming = std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_else(|| h.join("AppData").join("Roaming"));
    let dirs = [
      h.join(".ssh"),
      h.join(".aws"),
      h.join(".gnupg"),
      h.join(".azure"),
      h.join(".kube"),
      h.join(".docker"),
      h.join(".config").join("gcloud"),
      local.join("Google").join("Chrome").join("User Data"),
      local.join("Microsoft").join("Edge").join("User Data"),
      local.join("BraveSoftware"),
      roaming.join("Mozilla").join("Firefox"),
      roaming.join("Opera Software"),
      local.join("Microsoft").join("Credentials"),
      roaming.join("Microsoft").join("Credentials"),
      roaming.join("Microsoft").join("Protect"),
      local.join("Microsoft").join("Vault"),
      roaming.join("Microsoft").join("Vault"),
    ];
    if dirs.iter().any(|d| under(d)) {
      return true;
    }
    let files = [
      h.join(".claude").join(".credentials.json"),
      h.join(".claude.json"),
      h.join(".npmrc"),
      h.join(".netrc"),
      h.join(".git-credentials"),
      h.join(".pypirc"),
    ];
    if files.iter().any(|f| norm(f) == n) {
      return true;
    }
  }
  if let Ok(cfg) = config_path(app) {
    if norm(&cfg) == n || norm(&cfg.with_extension("json.tmp")) == n {
      return true;
    }
  }
  secret_name(n.rsplit('/').next().unwrap_or(""))
}

/// A file name that holds keys or credentials wherever it lives (lowercase). Templates such as
/// `.env.example` are not secrets.
fn secret_name(name: &str) -> bool {
  if ["example", "sample", "template", "dist"].iter().any(|t| name == format!(".env.{t}")) {
    return false;
  }
  let secret_ext = [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks", ".ppk", ".kdbx"].iter().any(|e| name.ends_with(e));
  let ssh_key = ["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"].iter().any(|k| name == *k || name == format!("{k}.pub"));
  name == ".env"
    || name.starts_with(".env.")
    || secret_ext
    || ssh_key
    || matches!(name, ".credentials.json" | "credentials" | "credentials.json")
}

/// Refuses paths that lead to secrets, before a command attaches them to a lesson.
fn check_paths(app: &AppHandle, args: &Value) -> Result<(), String> {
  let mut paths: Vec<&str> = vec![];
  if let Some(p) = args["path"].as_str() {
    paths.push(p);
  }
  if let Some(arr) = args["refs"].as_array() {
    paths.extend(arr.iter().filter_map(|v| v.as_str()));
  }
  for p in paths {
    let real = fs::canonicalize(p).map(crate::strip_verbatim).unwrap_or_else(|_| PathBuf::from(p));
    if is_sensitive(app, Path::new(p)) || is_sensitive(app, &real) {
      return Err(format!("{p} 可能含有金鑰或密碼，不能從遠端附上"));
    }
  }
  Ok(())
}

// ---- lifecycle ---------------------------------------------------------------------------------

/// Starts the server at launch when it was left on.
pub fn boot(app: &AppHandle) {
  let cfg = load_config(app);
  let start = cfg.enabled && cfg.auth.is_some();
  *app.state::<Remote>().cfg.lock().unwrap_or_else(|e| e.into_inner()) = cfg;
  if start {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
      if let Err(e) = start_server(&app).await {
        log::error!("remote access did not start: {e}");
      }
    });
  }
}

fn stop_server(app: &AppHandle) {
  let r = app.state::<Remote>();
  if let Some(run) = r.running.lock().unwrap_or_else(|e| e.into_inner()).take() {
    let _ = run.stop.send(());
  }
  r.bump_epoch();
}

async fn start_server(app: &AppHandle) -> Result<(), String> {
  stop_server(app);
  let r = app.state::<Remote>();
  let port = r.cfg().port;
  // The last server may still hold the port for a moment after it was told to stop.
  let mut bound = None;
  let mut last_err = String::new();
  for _ in 0..30 {
    match std::net::TcpListener::bind(("127.0.0.1", port)) {
      Ok(l) => {
        bound = Some(l);
        break;
      }
      Err(e) => {
        last_err = e.to_string();
        tokio::time::sleep(Duration::from_millis(100)).await;
      }
    }
  }
  let Some(std_listener) = bound else {
    let msg = format!("連接埠 {port} 無法使用：{last_err}");
    *r.error.lock().unwrap_or_else(|e| e.into_inner()) = Some(msg.clone());
    return Err(msg);
  };
  std_listener.set_nonblocking(true).map_err(|e| e.to_string())?;
  let listener = tokio::net::TcpListener::from_std(std_listener).map_err(|e| e.to_string())?;
  let (tx, rx) = oneshot::channel::<()>();
  *r.running.lock().unwrap_or_else(|e| e.into_inner()) = Some(Running { port, stop: tx });
  *r.error.lock().unwrap_or_else(|e| e.into_inner()) = None;
  let router = router(app.clone());
  let app2 = app.clone();
  tauri::async_runtime::spawn(async move {
    let served = axum::serve(listener, router)
      .with_graceful_shutdown(async move {
        let _ = rx.await;
      })
      .await;
    if let Err(e) = served {
      log::error!("remote access stopped: {e}");
      *app2.state::<Remote>().error.lock().unwrap_or_else(|e| e.into_inner()) = Some(e.to_string());
    }
  });
  log::info!("remote access listening on http://127.0.0.1:{port}");
  Ok(())
}

// ---- commands for this window only (Tauri's IPC; never reachable over HTTP) ----------------------

fn status(app: &AppHandle) -> Value {
  let r = app.state::<Remote>();
  let cfg = r.cfg();
  let running = r.running.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|x| x.port);
  json!({
    "enabled": cfg.enabled,
    "port": cfg.port,
    "origins": cfg.origins,
    "hasPassword": cfg.auth.is_some(),
    "running": running.is_some(),
    "url": running.map(|p| format!("http://127.0.0.1:{p}")),
    "error": r.error.lock().unwrap_or_else(|e| e.into_inner()).clone(),
  })
}

fn update_config(app: &AppHandle, f: impl FnOnce(&mut Config) -> Result<(), String>) -> Result<Config, String> {
  let r = app.state::<Remote>();
  let mut guard = r.cfg.lock().unwrap_or_else(|e| e.into_inner());
  let mut next = guard.clone();
  f(&mut next)?;
  save_config(app, &next)?;
  *guard = next.clone();
  Ok(next)
}

#[tauri::command]
pub async fn remote_status(app: AppHandle) -> Result<Value, String> {
  Ok(status(&app))
}

#[tauri::command]
pub async fn remote_configure(app: AppHandle, enabled: bool, port: u16, origins: Vec<String>) -> Result<Value, String> {
  if port < 1024 {
    return Err("連接埠要在 1024 到 65535 之間".into());
  }
  let mut clean: Vec<String> = vec![];
  for o in origins {
    let o = o.trim().trim_end_matches('/').to_string();
    if o.is_empty() {
      continue;
    }
    if !(o.starts_with("https://") || o.starts_with("http://")) || o[o.find("//").unwrap_or(0) + 2..].contains('/') {
      return Err(format!("{o} 不是網址（例如 https://unfold.example.com）"));
    }
    if !clean.contains(&o) {
      clean.push(o);
    }
  }
  let cfg = update_config(&app, |c| {
    if enabled && c.auth.is_none() {
      return Err("先設定密碼再開啟遠端存取".into());
    }
    c.enabled = enabled;
    c.port = port;
    c.origins = clean;
    Ok(())
  })?;
  if cfg.enabled {
    start_server(&app).await?;
  } else {
    stop_server(&app);
  }
  Ok(status(&app))
}

#[tauri::command]
pub async fn remote_set_password(app: AppHandle, password: String) -> Result<Value, String> {
  if password.chars().count() < 8 {
    return Err("密碼至少 8 個字元".into());
  }
  let salt = random_hex(16)?;
  let hash = {
    let (p, s) = (password.clone(), salt.clone());
    tokio::task::spawn_blocking(move || hash_password(&p, &s)).await.map_err(|e| e.to_string())??
  };
  let secret = random_hex(32)?;
  update_config(&app, |c| {
    c.auth = Some(Auth { salt, hash: hex(&hash), secret });
    Ok(())
  })?;
  app.state::<Remote>().bump_epoch();
  Ok(status(&app))
}

#[tauri::command]
pub async fn remote_sign_out_all(app: AppHandle) -> Result<Value, String> {
  let secret = random_hex(32)?;
  update_config(&app, |c| match c.auth.as_mut() {
    Some(a) => {
      a.secret = secret;
      Ok(())
    }
    None => Err("還沒有設定密碼".into()),
  })?;
  app.state::<Remote>().bump_epoch();
  Ok(status(&app))
}

// ---- HTTP ----------------------------------------------------------------------------------------

#[derive(Clone)]
struct S {
  app: AppHandle,
}

impl S {
  fn remote(&self) -> tauri::State<'_, Remote> {
    self.app.state::<Remote>()
  }
}

fn router(app: AppHandle) -> Router {
  let s = S { app };
  Router::new()
    .route("/api/health", get(health))
    .route("/api/login", post(login))
    .route("/api/me", get(me))
    .route("/api/logout", post(logout))
    .route("/api/call/{cmd}", post(call))
    .route("/api/file", get(file))
    .route("/api/browse", get(browse))
    .route("/api/upload", post(upload).layer(DefaultBodyLimit::max(UPLOAD_LIMIT)))
    .route("/ws", get(socket))
    .fallback(get(asset))
    .layer(DefaultBodyLimit::max(CALL_LIMIT))
    .layer(middleware::from_fn_with_state(s.clone(), guard))
    .with_state(s)
}

fn err(status: StatusCode, msg: impl Into<String>) -> Response {
  (status, Json(json!({ "error": msg.into() }))).into_response()
}

fn authed(s: &S, headers: &HeaderMap) -> bool {
  let Some(auth) = s.remote().cfg().auth else { return false };
  let Some(raw) = headers
    .get_all(header::COOKIE)
    .iter()
    .filter_map(|v| v.to_str().ok())
    .flat_map(|v| v.split(';'))
    .map(str::trim)
    .find_map(|c| c.strip_prefix(&format!("{COOKIE}=")).map(String::from))
  else {
    return false;
  };
  let Some((exp, mac)) = raw.split_once('.') else { return false };
  let (Ok(exp_n), Some(mac)) = (exp.parse::<u64>(), unhex(mac)) else { return false };
  exp_n > now_s() && same_bytes(&sign(&auth.secret, exp), &mac)
}

/// Requests that change state, and every socket, must come from this site or a listed address.
fn same_origin(s: &S, headers: &HeaderMap, method: &Method) -> bool {
  let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) else {
    return method == Method::GET;
  };
  let origin = origin.trim_end_matches('/');
  if s.remote().cfg().origins.iter().any(|o| o.eq_ignore_ascii_case(origin)) {
    return true;
  }
  let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
  origin.split_once("://").map(|(_, h)| h.eq_ignore_ascii_case(host)).unwrap_or(false)
}

fn https(headers: &HeaderMap) -> bool {
  headers.get("x-forwarded-proto").and_then(|v| v.to_str().ok()) == Some("https")
}

async fn guard(State(s): State<S>, req: Request, next: Next) -> Response {
  let path = req.uri().path().to_string();
  let open = matches!(path.as_str(), "/api/health" | "/api/login" | "/api/me") || !path.starts_with("/api/");
  if !open {
    if !authed(&s, req.headers()) {
      return err(StatusCode::UNAUTHORIZED, "login");
    }
    if req.method() != Method::GET && !same_origin(&s, req.headers(), req.method()) {
      return err(StatusCode::FORBIDDEN, "origin");
    }
  }
  let mut res = next.run(req).await;
  let h = res.headers_mut();
  h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
  h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
  if path.starts_with("/api/") && !h.contains_key(header::CACHE_CONTROL) {
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
  }
  res
}

async fn health(State(s): State<S>) -> Json<Value> {
  Json(json!({ "unfold": true, "version": s.app.package_info().version.to_string() }))
}

async fn me(State(s): State<S>, headers: HeaderMap) -> Json<Value> {
  Json(json!({ "authed": authed(&s, &headers) }))
}

#[derive(Deserialize)]
struct Login {
  password: String,
}

async fn login(State(s): State<S>, headers: HeaderMap, Json(body): Json<Login>) -> Response {
  if !same_origin(&s, &headers, &Method::POST) {
    return err(StatusCode::FORBIDDEN, "origin");
  }
  let remote = s.remote();
  {
    let mut f = remote.failures.lock().unwrap_or_else(|e| e.into_inner());
    while f.front().is_some_and(|t| t.elapsed() > Duration::from_secs(60)) {
      f.pop_front();
    }
    if f.len() >= 5 {
      return err(StatusCode::TOO_MANY_REQUESTS, "嘗試太多次，請一分鐘後再試");
    }
  }
  let Some(auth) = s.remote().cfg().auth else { return err(StatusCode::UNAUTHORIZED, "主機還沒有設定密碼") };
  let (salt, want) = (auth.salt.clone(), unhex(&auth.hash).unwrap_or_default());
  let got = tokio::task::spawn_blocking(move || hash_password(&body.password, &salt)).await;
  let ok = matches!(got, Ok(Ok(ref h)) if same_bytes(h, &want));
  if !ok {
    s.remote().failures.lock().unwrap_or_else(|e| e.into_inner()).push_back(Instant::now());
    return err(StatusCode::UNAUTHORIZED, "密碼不對");
  }
  let exp = (now_s() + MAX_AGE_S).to_string();
  let mut cookie = format!("{COOKIE}={exp}.{}; Path=/; HttpOnly; SameSite=Strict; Max-Age={MAX_AGE_S}", hex(&sign(&auth.secret, &exp)));
  if https(&headers) {
    cookie.push_str("; Secure");
  }
  let mut res = Json(json!({ "ok": true })).into_response();
  if let Ok(v) = HeaderValue::from_str(&cookie) {
    res.headers_mut().insert(header::SET_COOKIE, v);
  }
  res
}

async fn logout() -> Response {
  let mut res = Json(json!({ "ok": true })).into_response();
  res.headers_mut().insert(
    header::SET_COOKIE,
    HeaderValue::from_static("unfold=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"),
  );
  res
}

async fn call(State(s): State<S>, UrlPath(cmd): UrlPath<String>, body: Bytes) -> Response {
  let args: Value = if body.is_empty() {
    json!({})
  } else {
    match serde_json::from_slice(&body) {
      Ok(v) => v,
      Err(e) => return err(StatusCode::BAD_REQUEST, format!("bad arguments: {e}")),
    }
  };
  let app = s.app.clone();
  let out = tokio::task::spawn_blocking(move || {
    check_paths(&app, &args)?;
    dispatch(&app, &cmd, &args)
  })
  .await;
  match out {
    Ok(Ok(v)) => Json(v).into_response(),
    Ok(Err(e)) => err(StatusCode::BAD_REQUEST, e),
    Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
  }
}

fn mime_of(p: &Path) -> &'static str {
  let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
  match ext.as_str() {
    "png" => "image/png",
    "jpg" | "jpeg" => "image/jpeg",
    "gif" => "image/gif",
    "webp" => "image/webp",
    "bmp" => "image/bmp",
    "svg" => "image/svg+xml",
    "avif" => "image/avif",
    "ico" => "image/x-icon",
    "pdf" => "application/pdf",
    "mp4" => "video/mp4",
    "webm" => "video/webm",
    "mp3" => "audio/mpeg",
    "wav" => "audio/wav",
    "html" | "htm" => "text/html; charset=utf-8",
    "json" => "application/json; charset=utf-8",
    "zip" | "exe" | "msi" | "dll" | "bin" | "7z" | "rar" | "gz" | "tar" | "docx" | "xlsx" | "pptx" => "application/octet-stream",
    _ => "text/plain; charset=utf-8",
  }
}

#[derive(Deserialize)]
struct FileQuery {
  path: String,
  download: Option<String>,
}

/// One attached or cited file, for viewing in the browser. Pages are sandboxed: a file served from
/// this origin never runs scripts here.
async fn file(State(s): State<S>, Query(q): Query<FileQuery>) -> Response {
  let target = match ref_path(&q.path) {
    Ok(t) => t,
    Err(e) => return err(StatusCode::NOT_FOUND, e),
  };
  if is_sensitive(&s.app, &target) || is_sensitive(&s.app, Path::new(&q.path)) {
    return err(StatusCode::FORBIDDEN, "這個檔案可能含有金鑰或密碼");
  }
  if !is_allowed_path(&s.app, &s.app.state::<KnownRefs>(), &target) {
    return err(StatusCode::FORBIDDEN, "這個路徑不在目前課程的參考範圍內");
  }
  if target.is_dir() {
    return err(StatusCode::BAD_REQUEST, "這是資料夾");
  }
  let f = match tokio::fs::File::open(&target).await {
    Ok(f) => f,
    Err(e) => return err(StatusCode::NOT_FOUND, e.to_string()),
  };
  let len = f.metadata().await.map(|m| m.len()).ok();
  let name = target.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".into());
  let encoded: String = name
    .bytes()
    .map(|b| if b.is_ascii_alphanumeric() || b"-_.".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
    .collect();
  let disposition = if q.download.is_some() { "attachment" } else { "inline" };
  let mut res = Response::new(Body::from_stream(tokio_util::io::ReaderStream::new(f)));
  let h = res.headers_mut();
  h.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime_of(&target)));
  if let Some(n) = len {
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(n));
  }
  if let Ok(v) = HeaderValue::from_str(&format!("{disposition}; filename*=UTF-8''{encoded}")) {
    h.insert(header::CONTENT_DISPOSITION, v);
  }
  h.insert(
    header::CONTENT_SECURITY_POLICY,
    HeaderValue::from_static("sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'"),
  );
  h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=60"));
  res
}

#[derive(Deserialize)]
struct BrowseQuery {
  path: Option<String>,
}

/// A folder on the host, folders first, for picking references from another device. With no path:
/// the home folder and the drives.
async fn browse(State(s): State<S>, Query(q): Query<BrowseQuery>) -> Response {
  let app = s.app.clone();
  let out = tokio::task::spawn_blocking(move || list_dir(&app, q.path.as_deref().unwrap_or("").trim())).await;
  match out {
    Ok(Ok(v)) => Json(v).into_response(),
    Ok(Err(e)) => err(StatusCode::BAD_REQUEST, e),
    Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
  }
}

fn list_dir(app: &AppHandle, raw: &str) -> Result<Value, String> {
  if raw.is_empty() {
    let mut entries = vec![];
    if let Some(h) = home().and_then(|h| fs::canonicalize(h).ok()).map(crate::strip_verbatim) {
      entries.push(json!({ "name": "家目錄", "path": h.to_string_lossy(), "kind": "dir" }));
    }
    if cfg!(windows) {
      for letter in 'A'..='Z' {
        let d = format!("{letter}:\\");
        if Path::new(&d).is_dir() {
          entries.push(json!({ "name": format!("{letter}:"), "path": d, "kind": "dir" }));
        }
      }
    } else {
      entries.push(json!({ "name": "/", "path": "/", "kind": "dir" }));
    }
    return Ok(json!({ "path": null, "parent": null, "entries": entries }));
  }
  let dir = ref_path(raw)?;
  if !dir.is_dir() {
    return Err("找不到這個資料夾".into());
  }
  if is_sensitive(app, &dir) {
    return Err("這個資料夾可能含有金鑰或密碼，不能從這裡開啟".into());
  }
  let mut entries: Vec<(bool, String, Value)> = vec![];
  let mut truncated = false;
  for entry in fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
    if entries.len() >= MAX_ENTRIES {
      truncated = true;
      break;
    }
    let p = entry.path();
    if is_sensitive(app, &p) {
      continue;
    }
    if entry.file_type().map(|t| t.is_symlink()).unwrap_or(false) {
      if let Ok(real) = fs::canonicalize(&p) {
        if is_sensitive(app, &real) {
          continue;
        }
      }
    }
    let Ok(meta) = fs::metadata(&p) else { continue };
    let name = entry.file_name().to_string_lossy().to_string();
    let is_dir = meta.is_dir();
    let kind = if is_dir { "dir" } else { ref_kind(&p) };
    let size = if is_dir { Value::Null } else { json!(meta.len()) };
    entries.push((is_dir, name.to_lowercase(), json!({ "name": name, "path": p.to_string_lossy(), "kind": kind, "size": size })));
  }
  entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
  // A drive's root has no parent folder: going up leads back to the list of drives.
  let parent = dir.parent().map(|p| p.to_string_lossy().to_string()).filter(|p| !p.is_empty());
  Ok(json!({
    "path": dir.to_string_lossy(),
    "parent": parent,
    "entries": entries.into_iter().map(|e| e.2).collect::<Vec<_>>(),
    "truncated": truncated,
  }))
}

#[derive(Deserialize)]
struct UploadQuery {
  name: Option<String>,
}

/// A file from the device (picked, dropped or pasted), saved into the app's temp folder so a lesson
/// can read it, named as it was.
async fn upload(State(s): State<S>, Query(q): Query<UploadQuery>, body: Bytes) -> Response {
  if body.is_empty() {
    return err(StatusCode::BAD_REQUEST, "檔案是空的");
  }
  let app = s.app.clone();
  let out = tokio::task::spawn_blocking(move || -> Result<Value, String> {
    let raw = q.name.unwrap_or_default();
    let raw = Path::new(raw.trim()).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let p = Path::new(&raw);
    let stem: String = p
      .file_stem()
      .and_then(|s| s.to_str())
      .unwrap_or("")
      .chars()
      .filter(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | ' ' | '.' | '(' | ')'))
      .take(60)
      .collect();
    let stem = stem.trim().trim_matches('.');
    let stem = if stem.is_empty() { "上傳" } else { stem };
    let ext: String = p
      .extension()
      .and_then(|e| e.to_str())
      .unwrap_or("")
      .chars()
      .filter(|c| c.is_ascii_alphanumeric())
      .take(10)
      .collect::<String>()
      .to_ascii_lowercase();
    let seq = UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = if ext.is_empty() { format!("{stem}-{seq}") } else { format!("{stem}-{seq}.{ext}") };
    let dest = temp_dir(&app)?.join(&file_name);
    if is_sensitive(&app, &dest) {
      return Err(format!("{raw} 可能含有金鑰或密碼，不能上傳"));
    }
    fs::write(&dest, &body).map_err(|e| format!("無法儲存上傳的檔案：{e}"))?;
    let canon = ref_path(&dest.to_string_lossy())?;
    app.state::<KnownRefs>().remember(&canon);
    Ok(json!({ "path": canon.to_string_lossy(), "name": raw, "kind": ref_kind(&canon) }))
  })
  .await;
  match out {
    Ok(Ok(v)) => Json(v).into_response(),
    Ok(Err(e)) => err(StatusCode::BAD_REQUEST, e),
    Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()),
  }
}

async fn socket(State(s): State<S>, headers: HeaderMap, ws: WebSocketUpgrade) -> Response {
  if !authed(&s, &headers) || headers.get(header::ORIGIN).is_none() || !same_origin(&s, &headers, &Method::GET) {
    return err(StatusCode::UNAUTHORIZED, "login");
  }
  let events = s.remote().events.subscribe();
  let epoch = s.remote().epoch.subscribe();
  ws.on_upgrade(move |sock| pump(sock, events, epoch))
}

/// Forwards lesson events to one device until it leaves, the login is revoked or the server stops.
async fn pump(mut sock: WebSocket, mut events: broadcast::Receiver<String>, mut epoch: watch::Receiver<u64>) {
  let mut ping = tokio::time::interval(Duration::from_secs(25));
  loop {
    tokio::select! {
      ev = events.recv() => match ev {
        Ok(text) => {
          if sock.send(Message::Text(text.into())).await.is_err() {
            break;
          }
        }
        // Fell behind: tell the device to reload everything rather than miss an event.
        Err(broadcast::error::RecvError::Lagged(_)) => {
          let resync = json!({ "id": "", "type": "resync" }).to_string();
          if sock.send(Message::Text(resync.into())).await.is_err() {
            break;
          }
        }
        Err(broadcast::error::RecvError::Closed) => break,
      },
      _ = epoch.changed() => break,
      _ = ping.tick() => {
        if sock.send(Message::Ping(Bytes::new())).await.is_err() {
          break;
        }
      }
      msg = sock.recv() => match msg {
        Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
        _ => {}
      },
    }
  }
  let _ = sock.send(Message::Close(None)).await;
}

// ---- the app itself ------------------------------------------------------------------------------

fn csp(host: &str) -> String {
  format!(
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; \
     font-src 'self' data:; connect-src 'self' ws://{host} wss://{host}; frame-src 'self' about: data: blob:; \
     worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'"
  )
}

/// The built front end, from the assets compiled into the app (or `dist/` in a debug build). Any
/// path without a file extension is a page of the app and gets index.html, marked for remote use.
async fn asset(State(s): State<S>, headers: HeaderMap, req: Request) -> Response {
  let path = req.uri().path().trim_start_matches('/').to_string();
  let page = path.is_empty() || !path.rsplit('/').next().unwrap_or("").contains('.');
  let name = if page { "index.html".to_string() } else { path.clone() };
  if name.contains("..") {
    return err(StatusCode::NOT_FOUND, "not found");
  }
  let Some((bytes, mime)) = load_asset(&s.app, &name) else {
    return err(StatusCode::NOT_FOUND, "not found");
  };
  let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("127.0.0.1");
  let mut res = if name == "index.html" {
    let html = String::from_utf8_lossy(&bytes).replacen(
      "<head>",
      "<head><script>window.__UNFOLD_REMOTE__=1</script>",
      1,
    );
    let mut r = Response::new(Body::from(html));
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    if let Ok(v) = HeaderValue::from_str(&csp(host)) {
      h.insert(header::CONTENT_SECURITY_POLICY, v);
    }
    r
  } else {
    let mut r = Response::new(Body::from(bytes));
    let h = r.headers_mut();
    if let Ok(v) = HeaderValue::from_str(&mime) {
      h.insert(header::CONTENT_TYPE, v);
    }
    let cache = if name.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    r
  };
  res.headers_mut().insert("x-frame-options", HeaderValue::from_static("DENY"));
  res
}

fn load_asset(app: &AppHandle, name: &str) -> Option<(Vec<u8>, String)> {
  if let Some(a) = app.asset_resolver().get(name.to_string()) {
    return Some((a.bytes().to_vec(), a.mime_type().to_string()));
  }
  if cfg!(debug_assertions) {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("dist").join(name);
    let bytes = fs::read(&p).ok()?;
    let mime = match p.extension().and_then(|e| e.to_str()).unwrap_or("") {
      "html" => "text/html",
      "js" => "text/javascript",
      "css" => "text/css",
      "json" | "webmanifest" => "application/manifest+json",
      "svg" => "image/svg+xml",
      "png" => "image/png",
      "woff2" => "font/woff2",
      "woff" => "font/woff",
      "ttf" => "font/ttf",
      _ => "application/octet-stream",
    };
    return Some((bytes, mime.to_string()));
  }
  None
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn hex_round_trips() {
    let bytes = [0u8, 1, 127, 128, 255];
    assert_eq!(unhex(&hex(&bytes)).unwrap(), bytes);
    assert!(unhex("abc").is_none());
    assert!(unhex("zz").is_none());
  }

  #[test]
  fn password_hash_is_salted_and_stable() {
    let a = hash_password("correct horse", "00112233445566778899aabbccddeeff").unwrap();
    let b = hash_password("correct horse", "00112233445566778899aabbccddeeff").unwrap();
    let c = hash_password("correct horse", "ffeeddccbbaa99887766554433221100").unwrap();
    let d = hash_password("wrong horse", "00112233445566778899aabbccddeeff").unwrap();
    assert!(same_bytes(&a, &b));
    assert!(!same_bytes(&a, &c));
    assert!(!same_bytes(&a, &d));
  }

  #[test]
  fn cookies_need_the_secret_that_signed_them() {
    let mac = sign("secret-one", "1999999999");
    assert!(same_bytes(&mac, &sign("secret-one", "1999999999")));
    assert!(!same_bytes(&mac, &sign("secret-two", "1999999999")));
    assert!(!same_bytes(&mac, &sign("secret-one", "1999999998")));
    assert!(!same_bytes(&mac, &mac[..mac.len() - 1]));
  }

  #[test]
  fn secret_file_names() {
    for n in [".env", ".env.local", "server.pem", "tls.key", "id_ed25519", "id_rsa.pub", "credentials", ".credentials.json", "vault.kdbx"] {
      assert!(secret_name(n), "{n} should be refused");
    }
    for n in [".env.example", "readme.md", "keyboard.ts", "notes.txt", "id_rsa_notes.md", "credentials.md"] {
      assert!(!secret_name(n), "{n} should be allowed");
    }
  }
}
