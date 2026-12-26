use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

mod answers;
mod library;
mod remote;

#[cfg(not(windows))]
use std::os::unix::process::CommandExt;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static SEQ: AtomicU64 = AtomicU64::new(1);

/// Paths explicitly inspected or saved during this app run, authorised for open_path / reveal_path.
#[derive(Default)]
struct KnownRefs(Mutex<HashSet<PathBuf>>);

impl KnownRefs {
  fn remember(&self, p: &Path) {
    if let Ok(mut s) = self.0.lock() {
      s.insert(p.to_path_buf());
    }
  }
}

/// Sends a lesson event to this window and to every device connected through remote access.
fn emit_lesson(app: &AppHandle, ev: Value) {
  let _ = app.emit("lesson-event", ev.clone());
  app.state::<remote::Remote>().broadcast(&ev);
}

/// Commands that change what other windows and devices show.
const MUTATING: &[&str] = &[
  "create_folder",
  "rename_folder",
  "delete_folder",
  "update_lesson_meta",
  "rename_chapter",
  "delete_lesson",
  "delete_part",
  "dismiss_pending",
  "start_lesson",
  "retry_lesson",
  "answer_lesson",
  "continue_course",
  "continue_lesson",
  "regenerate_chapter",
  "save_note",
  "delete_note",
  "ask_note",
  "ask_retell",
  "keep_retell",
  "delete_retell",
];

/// After a command that changed something, tells every window and device to reload it: the lesson
/// it named, or just the list (`id` empty) for folders and new lessons.
fn after_call(app: &AppHandle, cmd: &str, args: &Value) {
  if !MUTATING.contains(&cmd) {
    return;
  }
  let id = if cmd.ends_with("_folder") { "" } else { args["id"].as_str().unwrap_or("") };
  emit_lesson(app, json!({ "id": id, "type": "changed" }));
}

/// The commands a signed-in remote device may call, with Tauri's camelCase argument names.
/// Opening paths with the host's programs is left out: remote devices read files over HTTP.
fn dispatch(app: &AppHandle, cmd: &str, a: &Value) -> Result<Value, String> {
  fn req<T: serde::de::DeserializeOwned>(a: &Value, k: &str) -> Result<T, String> {
    serde_json::from_value(a.get(k).cloned().unwrap_or(Value::Null)).map_err(|e| format!("{k}: {e}"))
  }
  fn opt<T: serde::de::DeserializeOwned>(a: &Value, k: &str) -> Result<Option<T>, String> {
    match a.get(k) {
      None | Some(Value::Null) => Ok(None),
      Some(v) => serde_json::from_value(v.clone()).map(Some).map_err(|e| format!("{k}: {e}")),
    }
  }
  let unit = |_: ()| Value::Null;
  let app2 = app.clone();
  let known = || app.state::<KnownRefs>();
  let jobs = || app.state::<Jobs>();
  let id = || req::<String>(a, "id");
  let model_effort = || -> Result<(Option<String>, Option<String>, Option<String>, Option<String>, Option<String>), String> {
    Ok((opt(a, "model")?, opt(a, "effort")?, opt(a, "backend")?, opt(a, "agyModel")?, opt(a, "codexModel")?))
  };
  let out = match cmd {
    "inspect_ref" => inspect_ref(req(a, "path")?, known())?,
    "save_clipboard_image" => save_clipboard_image(app2, known(), req(a, "dataBase64")?, opt(a, "ext")?, opt(a, "name")?)?,
    "list_folders" => json!(list_folders(app2)?),
    "create_folder" => create_folder(app2, req(a, "name")?)?,
    "rename_folder" => rename_folder(app2, id()?, req(a, "name")?).map(unit)?,
    "delete_folder" => delete_folder(app2, id()?).map(unit)?,
    "list_lessons" => json!(list_lessons(app2)?),
    "search_lessons" => json!(search_lessons(app2, req(a, "query")?)?),
    "get_lesson" => get_lesson(app2, id()?)?,
    "set_progress" => set_progress(app2, id()?, req(a, "step")?).map(unit)?,
    "save_quiz" => save_quiz(app2, id()?, req(a, "sceneKey")?, req(a, "state")?).map(unit)?,
    "review_lessons" => json!(review_lessons(app2)?),
    "save_review" => save_review(app2, id()?, req(a, "sceneKey")?, req(a, "questionId")?, req(a, "entry")?).map(unit)?,
    "update_lesson_meta" => update_lesson_meta(app2, id()?, opt(a, "pinned")?, opt(a, "folderId")?, opt(a, "title")?).map(unit)?,
    "rename_chapter" => rename_chapter(app2, id()?, req(a, "chapter")?, req(a, "name")?).map(unit)?,
    "delete_lesson" => delete_lesson(app2, id()?).map(unit)?,
    "delete_part" => delete_part(app2, jobs(), id()?, req(a, "part")?).map(unit)?,
    "dismiss_pending" => dismiss_pending(app2, jobs(), id()?).map(unit)?,
    "cancel_lesson" => cancel_lesson(app2, jobs(), id()?).map(unit)?,
    "claude_status" => json!(claude_version()?),
    "agy_status" => json!(agy_version()?),
    "codex_status" => json!(codex_version()?),
    "get_settings" => library::get_settings(app2)?,
    "set_settings" => library::set_settings(app2, req(a, "settings")?).map(unit)?,
    "start_lesson" => {
      let (model, effort, backend, agy_model, codex_model) = model_effort()?;
      json!(start_lesson(app2, known(), req(a, "question")?, model, effort, backend, agy_model, codex_model, opt(a, "askFirst")?, opt(a, "refs")?, opt(a, "profile")?)?)
    }
    "retry_lesson" => {
      let (model, effort, backend, agy_model, codex_model) = model_effort()?;
      retry_lesson(app2, jobs(), id()?, model, effort, backend, agy_model, codex_model).map(unit)?
    }
    "answer_lesson" => {
      let (model, effort, backend, agy_model, codex_model) = model_effort()?;
      answer_lesson(app2, jobs(), id()?, req(a, "answers")?, model, effort, backend, agy_model, codex_model).map(unit)?
    }
    "continue_course" => {
      let (model, effort, backend, agy_model, codex_model) = model_effort()?;
      continue_course(app2, jobs(), id()?, model, effort, backend, agy_model, codex_model).map(unit)?
    }
    "continue_lesson" => {
      let (model, effort, backend, agy_model, codex_model) = model_effort()?;
      continue_lesson(
        app2,
        jobs(),
        known(),
        id()?,
        req(a, "question")?,
        model,
        effort,
        backend,
        agy_model,
        codex_model,
        opt(a, "chapter")?,
        opt(a, "step")?,
        opt(a, "quote")?,
        opt(a, "refs")?,
      )
      .map(unit)?
    }
    "regenerate_chapter" => {
      let (model, effort, backend, agy_model, codex_model) = model_effort()?;
      regenerate_chapter(app2, jobs(), id()?, req(a, "chapter")?, opt(a, "instruction")?, model, effort, backend, agy_model, codex_model).map(unit)?
    }
    "save_note" => save_note(app2, id()?, req(a, "note")?).map(unit)?,
    "delete_note" => delete_note(app2, id()?, req(a, "note")?).map(unit)?,
    "ask_note" => {
      let (model, effort, backend, agy_model, codex_model) = model_effort()?;
      ask_note(app2, jobs(), id()?, req(a, "note")?, req(a, "question")?, model, effort, backend, agy_model, codex_model).map(unit)?
    }
    "ask_retell" => {
      let (model, effort, backend, agy_model, codex_model) = model_effort()?;
      ask_retell(app2, jobs(), id()?, req(a, "chapter")?, req(a, "part")?, req(a, "said")?, model, effort, backend, agy_model, codex_model).map(unit)?
    }
    "keep_retell" => keep_retell(app2, id()?, req(a, "retell")?, req(a, "kept")?).map(unit)?,
    "delete_retell" => delete_retell(app2, id()?, req(a, "retell")?).map(unit)?,
    "list_models" => json!(list_models(app2)?),
    _ => return Err(format!("unknown command: {cmd}")),
  };
  after_call(app, cmd, a);
  Ok(out)
}

/// Opens a GitHub page in the default browser; nothing else may be opened this way.
#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
  if !url.starts_with("https://github.com/") || url.chars().any(|c| !(c.is_ascii_alphanumeric() || "/:.-_".contains(c))) {
    return Err(format!("not an allowed link: {url}"));
  }
  #[cfg(windows)]
  let r = Command::new("rundll32").args(["url.dll,FileProtocolHandler", &url]).creation_flags(CREATE_NO_WINDOW).spawn();
  #[cfg(target_os = "macos")]
  let r = Command::new("open").arg(&url).spawn();
  #[cfg(all(unix, not(target_os = "macos")))]
  let r = Command::new("xdg-open").arg(&url).spawn();
  r.map(|_| ()).map_err(|e| format!("could not open the browser: {e}"))
}

fn strip_verbatim(path: PathBuf) -> PathBuf {
  let s = path.to_string_lossy();
  PathBuf::from(match s.strip_prefix(r"\\?\UNC\") {
    Some(rest) => format!(r"\\{rest}"),
    None => s.strip_prefix(r"\\?\").unwrap_or(&s).to_string(),
  })
}

/// A reference folder or file as the sidecar will see it: absolute, without Windows' verbatim prefix.
fn ref_path(p: &str) -> Result<PathBuf, String> {
  let path = fs::canonicalize(p.trim()).map_err(|e| format!("找不到路徑 {p}：{e}"))?;
  if !path.is_dir() && !path.is_file() {
    return Err(format!("{p} 不是有效的檔案或資料夾"));
  }
  Ok(strip_verbatim(path))
}

fn ref_kind(p: &Path) -> &'static str {
  if p.is_dir() {
    return "dir";
  }
  let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
  match ext.as_str() {
    "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "avif" | "ico" => "image",
    _ => "file",
  }
}

fn is_dangerous_exec(p: &Path) -> bool {
  if !p.is_file() {
    return false;
  }
  let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
  matches!(
    ext.as_str(),
    "exe" | "bat" | "cmd" | "com" | "msi" | "ps1" | "vbs" | "vbe" | "jse" | "wsf" | "wsh" | "scr" | "pif" | "reg" | "hta"
  )
}

fn path_within(target: &Path, root: &Path) -> bool {
  if cfg!(windows) {
    let t = target.to_string_lossy().to_ascii_lowercase();
    let r = root.to_string_lossy().to_ascii_lowercase();
    let r = r.trim_end_matches(['\\', '/']);
    t == r || t.starts_with(&format!("{r}\\")) || t.starts_with(&format!("{r}/"))
  } else {
    target == root || target.starts_with(root)
  }
}

/// Checks whether a canonicalized path may be opened/revealed: inside app temp dir, known session refs,
/// or any saved lesson's refs.
fn is_allowed_path(app: &AppHandle, known: &KnownRefs, target: &Path) -> bool {
  if let Ok(td) = temp_dir(app) {
    if let Ok(ctd) = fs::canonicalize(&td).map(strip_verbatim) {
      if path_within(target, &ctd) {
        return true;
      }
    }
  }
  if let Ok(set) = known.0.lock() {
    if set.iter().any(|r| path_within(target, r)) {
      return true;
    }
  }
  if let Ok(dir) = lessons_dir(app) {
    if let Ok(entries) = fs::read_dir(dir) {
      for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("json") {
          continue;
        }
        let Ok(raw) = fs::read_to_string(&p) else { continue };
        let Ok(rec) = serde_json::from_str::<Value>(&raw) else { continue };
        if let Some(arr) = rec["refs"].as_array() {
          for item in arr {
            if let Some(s) = item.as_str() {
              if path_within(target, Path::new(s)) {
                return true;
              }
            }
          }
        }
      }
    }
  }
  false
}

/// Checks a folder or file the learner wants Claude to read from, and names it for the UI.
#[tauri::command]
fn inspect_ref(path: String, known: tauri::State<KnownRefs>) -> Result<Value, String> {
  let target = ref_path(&path)?;
  known.remember(&target);
  let name = target
    .file_name()
    .map(|n| n.to_string_lossy().to_string())
    .unwrap_or_else(|| target.to_string_lossy().to_string());
  let kind = ref_kind(&target);
  Ok(json!({ "path": target.to_string_lossy(), "name": name, "kind": kind }))
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
  let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
  if clean.len() % 4 != 0 {
    return Err("無效的圖片編碼".into());
  }
  let val = |c: u8| -> Result<u8, String> {
    match c {
      b'A'..=b'Z' => Ok(c - b'A'),
      b'a'..=b'z' => Ok(c - b'a' + 26),
      b'0'..=b'9' => Ok(c - b'0' + 52),
      b'+' => Ok(62),
      b'/' => Ok(63),
      _ => Err("無效的圖片編碼字元".into()),
    }
  };
  let mut out = Vec::with_capacity((clean.len() / 4) * 3);
  for chunk in clean.chunks_exact(4) {
    let a = val(chunk[0])?;
    let b = val(chunk[1])?;
    out.push((a << 2) | (b >> 4));
    if chunk[2] != b'=' {
      let c = val(chunk[2])?;
      out.push((b << 4) | (c >> 2));
      if chunk[3] != b'=' {
        let d = val(chunk[3])?;
        out.push((c << 6) | d);
      }
    }
  }
  Ok(out)
}

/// Saves a pasted clipboard image into `<app_data_dir>/temp/` and returns it as an inspectable Ref.
#[tauri::command]
fn save_clipboard_image(
  app: AppHandle,
  known: tauri::State<KnownRefs>,
  data_base64: String,
  ext: Option<String>,
  name: Option<String>,
) -> Result<Value, String> {
  if data_base64.len() > 35_000_000 {
    return Err("圖片過大（上限約 25 MB）".into());
  }
  let bytes = decode_base64(&data_base64)?;
  if bytes.is_empty() {
    return Err("剪貼簿圖片是空的".into());
  }
  let raw_ext = ext.unwrap_or_else(|| "png".into()).to_ascii_lowercase();
  let safe_ext = match raw_ext.trim_start_matches('.') {
    "jpg" | "jpeg" => "jpg",
    "gif" => "gif",
    "webp" => "webp",
    "bmp" => "bmp",
    _ => "png",
  };
  let seq = SEQ.fetch_add(1, Ordering::Relaxed);
  let ts = now_ms();
  let file_name = match name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()) {
    Some(raw) => {
      let stem: String = Path::new(&raw)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("clip")
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | ' '))
        .take(40)
        .collect();
      let stem = stem.trim();
      if stem.is_empty() {
        format!("截圖-{ts:x}-{seq}.{safe_ext}")
      } else {
        format!("{stem}-{seq}.{safe_ext}")
      }
    }
    None => format!("截圖-{ts:x}-{seq}.{safe_ext}"),
  };
  let dir = temp_dir(&app)?;
  let dest = dir.join(&file_name);
  fs::write(&dest, &bytes).map_err(|e| format!("無法儲存剪貼簿圖片：{e}"))?;
  let canon = ref_path(&dest.to_string_lossy())?;
  known.remember(&canon);
  Ok(json!({ "path": canon.to_string_lossy(), "name": file_name, "kind": "image" }))
}

/// Opens a reference file or folder with the OS default application.
#[tauri::command]
fn open_path(app: AppHandle, known: tauri::State<KnownRefs>, path: String) -> Result<(), String> {
  let target = ref_path(&path)?;
  if !is_allowed_path(&app, &known, &target) {
    return Err("這個路徑不在目前課程的參考範圍內".into());
  }
  if is_dangerous_exec(&target) {
    return Err("基於安全考量，無法直接執行此類型檔案，請改用「在檔案總管中顯示」".into());
  }
  #[cfg(windows)]
  let r = Command::new("explorer").arg(&target).spawn();
  #[cfg(target_os = "macos")]
  let r = Command::new("open").arg(&target).spawn();
  #[cfg(all(unix, not(target_os = "macos")))]
  let r = Command::new("xdg-open").arg(&target).spawn();
  r.map(|_| ()).map_err(|e| format!("無法開啟路徑：{e}"))
}

/// Reveals a reference file or folder in the system file manager.
#[tauri::command]
fn reveal_path(app: AppHandle, known: tauri::State<KnownRefs>, path: String) -> Result<(), String> {
  let target = ref_path(&path)?;
  if !is_allowed_path(&app, &known, &target) {
    return Err("這個路徑不在目前課程的參考範圍內".into());
  }
  #[cfg(windows)]
  let r = Command::new("explorer")
    .arg(format!("/select,{}", target.display()))
    .spawn();
  #[cfg(target_os = "macos")]
  let r = Command::new("open").args(["-R", &target.to_string_lossy()]).spawn();
  #[cfg(all(unix, not(target_os = "macos")))]
  let r = {
    let parent = target.parent().unwrap_or(&target);
    Command::new("xdg-open").arg(parent).spawn()
  };
  r.map(|_| ()).map_err(|e| format!("無法開啟檔案總管：{e}"))
}

fn now_ms() -> u128 {
  SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// Where Unfold keeps its records. A debug build may be pointed elsewhere with UNFOLD_DATA_DIR,
/// so trying it out never touches the installed app's lessons.
fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
  if cfg!(debug_assertions) {
    if let Some(d) = std::env::var_os("UNFOLD_DATA_DIR") {
      return Ok(PathBuf::from(d));
    }
  }
  app.path().app_data_dir().map_err(|e| e.to_string())
}

/// Where pasted clipboard attachments live.
fn temp_dir(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = crate::data_dir(app)?.join("temp");
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  Ok(dir)
}

/// Where the sidecar runs, so Claude Code files Unfold's session transcripts in one place.
fn sessions_dir(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = crate::data_dir(app)?.join("sessions");
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  Ok(dir)
}

fn lessons_dir(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = library::library_dir(app)?.join("lessons");
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  Ok(dir)
}

fn folders_path(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = library::library_dir(app)?;
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  Ok(dir.join("folders.json"))
}

fn lesson_path(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
  if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
    return Err(format!("bad lesson id: {id}"));
  }
  Ok(lessons_dir(app)?.join(format!("{id}.json")))
}

/// Serialises every read-modify-write of a lesson record.
static RECORDS: Mutex<()> = Mutex::new(());
static FOLDERS: Mutex<()> = Mutex::new(());

fn records() -> std::sync::MutexGuard<'static, ()> {
  RECORDS.lock().unwrap_or_else(|e| e.into_inner())
}

fn folders_lock() -> std::sync::MutexGuard<'static, ()> {
  FOLDERS.lock().unwrap_or_else(|e| e.into_inner())
}

fn read_record(app: &AppHandle, id: &str) -> Result<Value, String> {
  let raw = fs::read_to_string(lesson_path(app, id)?).map_err(|e| e.to_string())?;
  serde_json::from_str(&raw).map_err(|e| e.to_string())
}

fn write_record(app: &AppHandle, id: &str, rec: &Value) -> Result<(), String> {
  let path = lesson_path(app, id)?;
  let tmp = path.with_extension("json.tmp");
  fs::write(&tmp, serde_json::to_vec_pretty(rec).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
  fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

fn read_folders_unlocked(app: &AppHandle) -> Result<Vec<Value>, String> {
  let path = folders_path(app)?;
  if !path.exists() {
    return Ok(vec![]);
  }
  let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
  let v: Value = serde_json::from_str(&raw).unwrap_or_else(|_| json!([]));
  Ok(v.as_array().cloned().unwrap_or_default())
}

fn write_folders_unlocked(app: &AppHandle, list: &[Value]) -> Result<(), String> {
  let path = folders_path(app)?;
  let tmp = path.with_extension("json.tmp");
  fs::write(&tmp, serde_json::to_vec_pretty(list).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
  fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_folders(app: AppHandle) -> Result<Vec<Value>, String> {
  let _g = folders_lock();
  read_folders_unlocked(&app)
}

#[tauri::command]
fn create_folder(app: AppHandle, name: String) -> Result<Value, String> {
  let name = name.trim().to_string();
  if name.is_empty() {
    return Err("資料夾名稱不能是空的".into());
  }
  let _g = folders_lock();
  let mut list = read_folders_unlocked(&app)?;
  let id = format!("f-{:x}-{}", now_ms(), SEQ.fetch_add(1, Ordering::Relaxed));
  let folder = json!({ "id": id, "name": name, "createdAt": now_ms() as u64 });
  list.push(folder.clone());
  write_folders_unlocked(&app, &list)?;
  Ok(folder)
}

#[tauri::command]
fn rename_folder(app: AppHandle, id: String, name: String) -> Result<(), String> {
  let name = name.trim().to_string();
  if name.is_empty() {
    return Err("資料夾名稱不能是空的".into());
  }
  let _g = folders_lock();
  let mut list = read_folders_unlocked(&app)?;
  let mut found = false;
  for item in &mut list {
    if item["id"].as_str() == Some(&id) {
      item["name"] = json!(name);
      found = true;
      break;
    }
  }
  if !found {
    return Err("找不到這個資料夾".into());
  }
  write_folders_unlocked(&app, &list)
}

#[tauri::command]
fn delete_folder(app: AppHandle, id: String) -> Result<(), String> {
  {
    let _g = folders_lock();
    let mut list = read_folders_unlocked(&app)?;
    list.retain(|item| item["id"].as_str() != Some(&id));
    write_folders_unlocked(&app, &list)?;
  }
  // Unassign lessons from this folder without losing them.
  let _rg = records();
  if let Ok(dir) = lessons_dir(&app) {
    if let Ok(entries) = fs::read_dir(dir) {
      for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
          continue;
        }
        let Some(lid) = path.file_stem().and_then(|s| s.to_str()).map(String::from) else { continue };
        if let Ok(mut rec) = read_record(&app, &lid) {
          if rec["folderId"].as_str() == Some(&id) {
            if let Some(o) = rec.as_object_mut() {
              o.remove("folderId");
            }
            let _ = write_record(&app, &lid, &rec);
          }
        }
      }
    }
  }
  Ok(())
}

/// Running generations: lesson id -> sidecar pid, open stdin pipes for visual trials, plus the ids the learner stopped.
#[derive(Default)]
struct Jobs {
  running: Mutex<HashMap<String, u32>>,
  inputs: Mutex<HashMap<String, std::process::ChildStdin>>,
  stopped: Mutex<HashSet<String>>,
}

/// The sidecar command. Development runs the TypeScript source with bun; a packaged build runs
/// the compiled `unfold-agent` executable that Tauri installs next to the app.
fn sidecar_command() -> Command {
  if cfg!(debug_assertions) {
    let mut c = Command::new("bun");
    c.arg(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("sidecar").join("agent.ts"));
    c
  } else {
    let name = if cfg!(windows) { "unfold-agent.exe" } else { "unfold-agent" };
    let exe = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.join(name)));
    Command::new(exe.unwrap_or_else(|| PathBuf::from(name)))
  }
}

/// Finds the learner's own Claude Code so the Agent SDK drives it instead of a bundled copy.
fn claude_path() -> Option<PathBuf> {
  let finder = if cfg!(windows) { "where" } else { "which" };
  if let Ok(out) = hidden(Command::new(finder).arg("claude")).output() {
    if out.status.success() {
      if let Some(line) = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && (!cfg!(windows) || l.to_ascii_lowercase().ends_with(".exe")))
      {
        return Some(PathBuf::from(line));
      }
    }
  }
  let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
  let p = PathBuf::from(home)
    .join(".local")
    .join("bin")
    .join(if cfg!(windows) { "claude.exe" } else { "claude" });
  p.exists().then_some(p)
}

/// Finds the learner's `agy` CLI executable for Antigravity ACP.
fn agy_path() -> Option<PathBuf> {
  let finder = if cfg!(windows) { "where" } else { "which" };
  if let Ok(out) = hidden(Command::new(finder).arg("agy")).output() {
    if out.status.success() {
      if let Some(line) = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && (!cfg!(windows) || l.to_ascii_lowercase().ends_with(".exe")))
      {
        return Some(PathBuf::from(line));
      }
    }
  }
  if cfg!(windows) {
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
      let p = PathBuf::from(local).join("agy").join("bin").join("agy.exe");
      if p.exists() {
        return Some(p);
      }
    }
  }
  let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
  let p = PathBuf::from(home)
    .join(".local")
    .join("bin")
    .join(if cfg!(windows) { "agy.exe" } else { "agy" });
  p.exists().then_some(p)
}

/// Finds the learner's `codex-acp` executable (`@agentclientprotocol/codex-acp` / Zed's Codex ACP adapter).
fn codex_path() -> Option<PathBuf> {
  let finder = if cfg!(windows) { "where" } else { "which" };
  if let Ok(out) = hidden(Command::new(finder).arg("codex-acp")).output() {
    if out.status.success() {
      let lines: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(String::from)
        .collect();
      if cfg!(windows) {
        if let Some(p) = lines.iter().find(|l| l.to_ascii_lowercase().ends_with(".exe")) {
          return Some(PathBuf::from(p));
        }
        if let Some(p) = lines.iter().find(|l| {
          let lo = l.to_ascii_lowercase();
          lo.ends_with(".cmd") || lo.ends_with(".bat")
        }) {
          return Some(PathBuf::from(p));
        }
      } else if let Some(p) = lines.first() {
        return Some(PathBuf::from(p));
      }
    }
  }
  if cfg!(windows) {
    if let Some(appdata) = std::env::var_os("APPDATA") {
      let p = PathBuf::from(appdata).join("npm").join("codex-acp.cmd");
      if p.exists() {
        return Some(p);
      }
    }
  }
  let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
  let bin_name = if cfg!(windows) { "codex-acp.exe" } else { "codex-acp" };
  for rel in [[".local", "bin"], [".cargo", "bin"]] {
    let p = PathBuf::from(&home).join(rel[0]).join(rel[1]).join(bin_name);
    if p.exists() {
      return Some(p);
    }
  }
  None
}

/// Finds the `codex` CLI executable for `codex login`.
fn codex_cli_path() -> Option<PathBuf> {
  let finder = if cfg!(windows) { "where" } else { "which" };
  if let Ok(out) = hidden(Command::new(finder).arg("codex")).output() {
    if out.status.success() {
      let lines: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(String::from)
        .collect();
      if cfg!(windows) {
        if let Some(p) = lines.iter().find(|l| l.to_ascii_lowercase().ends_with(".exe")) {
          return Some(PathBuf::from(p));
        }
        if let Some(p) = lines.iter().find(|l| {
          let lo = l.to_ascii_lowercase();
          lo.ends_with(".cmd") || lo.ends_with(".bat")
        }) {
          return Some(PathBuf::from(p));
        }
      } else if let Some(p) = lines.first() {
        return Some(PathBuf::from(p));
      }
    }
  }
  if cfg!(windows) {
    if let Some(appdata) = std::env::var_os("APPDATA") {
      let p = PathBuf::from(appdata).join("npm").join("codex.cmd");
      if p.exists() {
        return Some(p);
      }
    }
  }
  None
}

fn kill_tree(pid: u32) {
  #[cfg(windows)]
  let r = hidden(&mut Command::new("taskkill")).args(["/T", "/F", "/PID", &pid.to_string()]).output();
  #[cfg(not(windows))]
  let r = Command::new("kill").args(["-TERM", &format!("-{pid}")]).output();
  if let Err(e) = r {
    log::error!("could not stop sidecar {pid}: {e}");
  }
}

fn hidden(cmd: &mut Command) -> &mut Command {
  #[cfg(windows)]
  cmd.creation_flags(CREATE_NO_WINDOW);
  cmd
}

fn lesson_display_title(rec: &Value) -> String {
  for cand in [
    rec["customTitle"].as_str(),
    rec["course"]["title"].as_str(),
    rec["lesson"]["title"].as_str(),
    rec["question"].as_str(),
  ] {
    if let Some(s) = cand.map(str::trim).filter(|s| !s.is_empty()) {
      return s.to_string();
    }
  }
  String::new()
}

#[tauri::command]
fn list_lessons(app: AppHandle) -> Result<Vec<Value>, String> {
  let mut out = vec![];
  for entry in fs::read_dir(lessons_dir(&app)?).map_err(|e| e.to_string())? {
    let path = entry.map_err(|e| e.to_string())?.path();
    if path.extension().and_then(|e| e.to_str()) != Some("json") {
      continue;
    }
    let raw = match fs::read_to_string(&path) {
      Ok(r) => r,
      Err(e) => {
        log::warn!("skip unreadable lesson {}: {e}", path.display());
        continue;
      }
    };
    let rec: Value = match serde_json::from_str(&raw) {
      Ok(v) => v,
      Err(e) => {
        log::warn!("skip malformed lesson {}: {e}", path.display());
        continue;
      }
    };
    let l = &rec["lesson"];
    let title = if rec["customTitle"].is_string() {
      &rec["customTitle"]
    } else if rec["course"]["title"].is_string() {
      &rec["course"]["title"]
    } else {
      &l["title"]
    };
    out.push(json!({
      "id": rec["id"], "question": rec["question"], "status": rec["status"],
      "createdAt": rec["createdAt"], "step": rec["step"],
      "title": title, "customTitle": rec["customTitle"], "subject": l["subject"],
      "total": l["steps"].as_array().map(|a| a.len() + more_steps(&rec)),
      "course": rec["course"]["outline"].as_array().map(|o| json!({ "written": course_written(&rec), "planned": o.len() })),
      "refs": rec["refs"].as_array().map(|a| a.len()),
      "folderId": rec["folderId"], "pinned": rec["pinned"],
    }));
  }
  out.sort_by_key(|v| std::cmp::Reverse(v["createdAt"].as_u64().unwrap_or(0)));
  Ok(out)
}

fn make_snippet(text: &str, query_lower: &str) -> String {
  let clean: String = text.replace(['\r', '\n'], " ");
  let lower = clean.to_lowercase();
  if let Some(byte_pos) = lower.find(query_lower) {
    let char_pos = clean[..byte_pos].chars().count();
    let chars: Vec<char> = clean.chars().collect();
    let start = char_pos.saturating_sub(24);
    let end = (char_pos + query_lower.chars().count() + 48).min(chars.len());
    let mut s: String = chars[start..end].iter().collect();
    if start > 0 {
      s = format!("…{s}");
    }
    if end < chars.len() {
      s.push('…');
    }
    return s;
  }
  let chars: Vec<char> = clean.chars().collect();
  if chars.len() > 72 {
    format!("{}…", chars[..72].iter().collect::<String>())
  } else {
    clean
  }
}

/// Full-text search across every saved lesson's titles, questions, chapter steps, and follow-up text.
#[tauri::command]
fn search_lessons(app: AppHandle, query: String) -> Result<Vec<Value>, String> {
  let q = query.trim().to_lowercase();
  if q.is_empty() {
    return Ok(vec![]);
  }
  let terms: Vec<&str> = q.split_whitespace().collect();
  let matches_all = |s: &str| {
    let low = s.to_lowercase();
    terms.iter().all(|t| low.contains(t))
  };

  let mut hits: Vec<(u64, Value)> = vec![];
  for entry in fs::read_dir(lessons_dir(&app)?).map_err(|e| e.to_string())? {
    let path = entry.map_err(|e| e.to_string())?.path();
    if path.extension().and_then(|e| e.to_str()) != Some("json") {
      continue;
    }
    let Ok(raw) = fs::read_to_string(&path) else { continue };
    let Ok(rec) = serde_json::from_str::<Value>(&raw) else { continue };
    let Some(id) = rec["id"].as_str() else { continue };
    let created = rec["createdAt"].as_u64().unwrap_or(0);
    let title = lesson_display_title(&rec);

    let mut found: Option<(usize, String)> = None;
    if matches_all(&title) {
      found = Some((rec["step"].as_u64().unwrap_or(0) as usize, rec["question"].as_str().unwrap_or("").to_string()));
    } else if let Some(question) = rec["question"].as_str() {
      if matches_all(question) {
        found = Some((0, make_snippet(question, terms[0])));
      }
    }

    if found.is_none() {
      // Walk chapters/items in the exact reading order chaptersOf produces.
      let mut chapters: Vec<Vec<String>> = vec![];
      if let Some(steps) = rec["lesson"]["steps"].as_array() {
        let mut list = vec![];
        for st in steps {
          list.push(st["text"].as_str().unwrap_or("").to_string());
        }
        chapters.push(list);
      }
      if let Some(more) = rec["more"].as_array() {
        for p in more {
          let mode = p["mode"].as_str().unwrap_or("chapter");
          if mode == "chapter" {
            if let Some(steps) = p["lesson"]["steps"].as_array() {
              let mut list = vec![];
              for st in steps {
                list.push(st["text"].as_str().unwrap_or("").to_string());
              }
              chapters.push(list);
            }
          } else if !chapters.is_empty() {
            let c = p["at"]
              .as_u64()
              .map(|v| (v as usize).min(chapters.len() - 1))
              .unwrap_or(chapters.len() - 1);
            if mode == "extend" {
              if let Some(steps) = p["steps"].as_array() {
                for st in steps {
                  chapters[c].push(st["text"].as_str().unwrap_or("").to_string());
                }
              }
            } else if mode == "text" {
              if let Some(txt) = p["text"].as_str() {
                chapters[c].push(txt.to_string());
              }
            }
          }
        }
      }
      let mut idx = 0usize;
      'outer: for ch_items in &chapters {
        for txt in ch_items {
          if matches_all(txt) {
            found = Some((idx, make_snippet(txt, terms[0])));
            break 'outer;
          }
          idx += 1;
        }
      }
    }

    if let Some((step, snippet)) = found {
      hits.push((created, json!({ "id": id, "title": title, "snippet": snippet, "step": step })));
    }
  }
  hits.sort_by_key(|(ts, _)| std::cmp::Reverse(*ts));
  Ok(hits.into_iter().take(30).map(|(_, v)| v).collect())
}

#[tauri::command]
fn get_lesson(app: AppHandle, id: String) -> Result<Value, String> {
  read_record(&app, &id)
}

#[tauri::command]
fn set_progress(app: AppHandle, id: String, step: u32) -> Result<(), String> {
  let _g = records();
  let mut rec = read_record(&app, &id)?;
  rec["step"] = json!(step);
  write_record(&app, &id, &rec)
}

#[tauri::command]
fn save_quiz(app: AppHandle, id: String, scene_key: String, state: Value) -> Result<(), String> {
  let _g = records();
  let mut rec = read_record(&app, &id)?;
  if !rec["quiz"].is_object() {
    rec["quiz"] = json!({});
  }
  if let Some(q) = rec["quiz"].as_object_mut() {
    q.insert(scene_key, state);
  }
  write_record(&app, &id, &rec)
}

/// Reads a lesson, lets `f` change it, and saves it.
fn change_record(app: &AppHandle, id: &str, f: impl FnOnce(&mut Value) -> Result<(), String>) -> Result<(), String> {
  let _g = records();
  let mut rec = read_record(app, id)?;
  f(&mut rec)?;
  write_record(app, id, &rec)
}

/// Marks words in a lesson: a mark, or the side note a question is then asked in.
#[tauri::command]
fn save_note(app: AppHandle, id: String, note: Value) -> Result<(), String> {
  change_record(&app, &id, |r| answers::save_note(r, note))
}

#[tauri::command]
fn delete_note(app: AppHandle, id: String, note: String) -> Result<(), String> {
  change_record(&app, &id, |r| {
    if r["pending"]["note"] == note.as_str() {
      if r["pending"]["status"] == "generating" {
        return Err("這則旁註還在回答".into());
      }
      r.as_object_mut().map(|o| o.remove("pending"));
    }
    answers::remove_aside(r, "notes", &note);
    Ok(())
  })
}

#[tauri::command]
fn keep_retell(app: AppHandle, id: String, retell: String, kept: bool) -> Result<(), String> {
  change_record(&app, &id, |r| answers::keep_retell(r, &retell, kept))
}

#[tauri::command]
fn delete_retell(app: AppHandle, id: String, retell: String) -> Result<(), String> {
  change_record(&app, &id, |r| {
    answers::remove_aside(r, "retells", &retell);
    Ok(())
  })
}

/// Every retelling the learner kept, newest first.
#[tauri::command]
fn list_models(app: AppHandle) -> Result<Vec<Value>, String> {
  let mut out = vec![];
  for entry in fs::read_dir(lessons_dir(&app)?).map_err(|e| e.to_string())? {
    let path = entry.map_err(|e| e.to_string())?.path();
    if path.extension().and_then(|e| e.to_str()) != Some("json") {
      continue;
    }
    // list_lessons already logs the files it cannot read
    let Ok(raw) = fs::read_to_string(&path) else { continue };
    let Ok(rec) = serde_json::from_str::<Value>(&raw) else { continue };
    out.extend(answers::models(&rec));
  }
  out.sort_by_key(|m| std::cmp::Reverse(m["at"].as_u64().unwrap_or(0)));
  Ok(out)
}

/// Every lesson with answered questions, slimmed to what a review needs; src/review.ts picks the due ones.
#[tauri::command]
fn review_lessons(app: AppHandle) -> Result<Vec<Value>, String> {
  let mut out = vec![];
  for entry in fs::read_dir(lessons_dir(&app)?).map_err(|e| e.to_string())? {
    let path = entry.map_err(|e| e.to_string())?.path();
    if path.extension().and_then(|e| e.to_str()) != Some("json") {
      continue;
    }
    // list_lessons already logs the files it cannot read
    let Ok(raw) = fs::read_to_string(&path) else { continue };
    let Ok(rec) = serde_json::from_str::<Value>(&raw) else { continue };
    out.extend(answers::review_record(&rec));
  }
  Ok(out)
}

#[tauri::command]
fn save_review(app: AppHandle, id: String, scene_key: String, question_id: String, entry: Value) -> Result<(), String> {
  let _g = records();
  let mut rec = read_record(&app, &id)?;
  answers::set_review(&mut rec, &scene_key, &question_id, entry);
  write_record(&app, &id, &rec)
}

/// Updates organizational metadata on a lesson: pinned flag, folderId ("" to unfile), customTitle ("" to reset).
#[tauri::command]
fn update_lesson_meta(
  app: AppHandle,
  id: String,
  pinned: Option<bool>,
  folder_id: Option<String>,
  title: Option<String>,
) -> Result<(), String> {
  let _g = records();
  let mut rec = read_record(&app, &id)?;
  let Some(obj) = rec.as_object_mut() else {
    return Err("課程格式不正確".into());
  };
  if let Some(p) = pinned {
    if p {
      obj.insert("pinned".into(), json!(true));
    } else {
      obj.remove("pinned");
    }
  }
  if let Some(fid) = folder_id {
    let fid = fid.trim();
    if fid.is_empty() {
      obj.remove("folderId");
    } else {
      obj.insert("folderId".into(), json!(fid));
    }
  }
  if let Some(t) = title {
    let t = t.trim();
    if t.is_empty() {
      obj.remove("customTitle");
    } else {
      obj.insert("customTitle".into(), json!(t));
    }
  }
  write_record(&app, &id, &rec)
}

/// Renames a chapter (0-based); an empty name goes back to the one Claude wrote.
#[tauri::command]
fn rename_chapter(app: AppHandle, id: String, chapter: usize, name: String) -> Result<(), String> {
  let _g = records();
  let mut rec = read_record(&app, &id)?;
  let name = name.trim();
  if !rec["names"].is_object() {
    rec["names"] = json!({});
  }
  let names = rec["names"].as_object_mut().ok_or("names")?;
  if name.is_empty() {
    names.remove(&chapter.to_string());
  } else {
    names.insert(chapter.to_string(), json!(name));
  }
  write_record(&app, &id, &rec)
}

/// Deletes Claude Code session transcript files matching `sid` under `<sessions_dir>` and `~/.claude/projects/*/`.
fn cleanup_session_files(app: &AppHandle, sid: &str) {
  if sid.is_empty() || !sid.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
    return;
  }
  let jsonl_name = format!("{sid}.jsonl");
  let remove_in = |dir: &Path| {
    let f = dir.join(&jsonl_name);
    if f.is_file() {
      let _ = fs::remove_file(&f);
    }
    let sub = dir.join(sid);
    if sub.is_dir() {
      let _ = fs::remove_dir_all(&sub);
    }
  };
  if let Ok(sdir) = sessions_dir(app) {
    remove_in(&sdir);
  }
  if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
    let projects = PathBuf::from(home).join(".claude").join("projects");
    if let Ok(entries) = fs::read_dir(&projects) {
      for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
          remove_in(&p);
        }
      }
    }
  }
}

/// Deletes temp attachment files owned only by the deleted lesson.
fn cleanup_temp_refs(app: &AppHandle, candidate_refs: &[String]) {
  let Ok(td) = temp_dir(app).and_then(|d| fs::canonicalize(d).map(strip_verbatim).map_err(|e| e.to_string())) else {
    return;
  };
  let temp_candidates: Vec<PathBuf> = candidate_refs
    .iter()
    .filter_map(|r| fs::canonicalize(r).ok().map(strip_verbatim))
    .filter(|p| p.is_file() && path_within(p, &td))
    .collect();
  if temp_candidates.is_empty() {
    return;
  }
  // Keep any temp file still referenced by another lesson.
  let mut in_use: Vec<PathBuf> = vec![];
  if let Ok(dir) = lessons_dir(app) {
    if let Ok(entries) = fs::read_dir(dir) {
      for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("json") {
          continue;
        }
        let Ok(raw) = fs::read_to_string(&p) else { continue };
        let Ok(rec) = serde_json::from_str::<Value>(&raw) else { continue };
        if let Some(arr) = rec["refs"].as_array() {
          for item in arr {
            if let Some(s) = item.as_str() {
              if let Ok(cp) = fs::canonicalize(s).map(strip_verbatim) {
                in_use.push(cp);
              }
            }
          }
        }
      }
    }
  }
  for cand in temp_candidates {
    if !in_use.iter().any(|u| path_within(&cand, u) && path_within(u, &cand)) {
      let _ = fs::remove_file(&cand);
    }
  }
}

#[tauri::command]
fn delete_lesson(app: AppHandle, id: String) -> Result<(), String> {
  let _g = records();
  let old = read_record(&app, &id).ok();
  fs::remove_file(lesson_path(&app, &id)?).map_err(|e| e.to_string())?;
  if let Some(rec) = old {
    if let Some(sid) = rec["session"].as_str() {
      cleanup_session_files(&app, sid);
    }
    if let Some(arr) = rec["refs"].as_array() {
      let refs: Vec<String> = arr.iter().filter_map(|v| v.as_str().map(String::from)).collect();
      cleanup_temp_refs(&app, &refs);
    }
  }
  Ok(())
}

#[tauri::command]
fn cancel_lesson(app: AppHandle, jobs: tauri::State<Jobs>, id: String) -> Result<(), String> {
  let pid = jobs.running.lock().map_err(|e| e.to_string())?.remove(&id);
  let _ = jobs.inputs.lock().map(|mut m| m.remove(&id));
  let Some(pid) = pid else { return Err("這一課已經不在生成了".into()) };
  jobs.stopped.lock().map_err(|e| e.to_string())?.insert(id.clone());
  kill_tree(pid);
  let _g = records();
  let mut r = read_record(&app, &id)?;
  if r["pending"].is_object() {
    r["pending"]["status"] = json!("error");
    r["pending"]["error"] = json!("你停止了這次生成");
  } else {
    r["status"] = json!("error");
    r["error"] = json!("你停止了這次生成");
  }
  write_record(&app, &id, &r)?;
  emit_lesson(&app, json!({ "id": id, "type": "error", "message": "你停止了這次生成" }));
  Ok(())
}

#[tauri::command]
fn dismiss_pending(app: AppHandle, jobs: tauri::State<Jobs>, id: String) -> Result<(), String> {
  if jobs.running.lock().map_err(|e| e.to_string())?.contains_key(&id) {
    return Err("這一課還在生成".into());
  }
  let _g = records();
  let mut rec = read_record(&app, &id)?;
  if rec["pending"].is_object() && rec["pending"]["status"] != "generating" {
    if let Some(o) = rec.as_object_mut() {
      o.remove("pending");
    }
    write_record(&app, &id, &rec)?;
  }
  Ok(())
}

/// Removes a follow-up part (1-based: `part` = 1 removes `more[0]`).
#[tauri::command]
fn delete_part(app: AppHandle, jobs: tauri::State<Jobs>, id: String, part: usize) -> Result<(), String> {
  if part == 0 {
    return Err("不能刪除第一章".into());
  }
  if jobs.running.lock().map_err(|e| e.to_string())?.contains_key(&id) {
    return Err("這一課還在生成".into());
  }
  let _g = records();
  let mut rec = read_record(&app, &id)?;
  answers::delete_part(&mut rec, part)?;
  let total = rec["lesson"]["steps"].as_array().map_or(0, |a| a.len()) + more_steps(&rec);
  let cur_step = rec["step"].as_u64().unwrap_or(0) as usize;
  if total > 0 && cur_step >= total {
    rec["step"] = json!(total - 1);
  }
  write_record(&app, &id, &rec)
}

/// `claude --version`, blocking; remote `dispatch` calls this directly.
fn claude_version() -> Result<String, String> {
  let bin = claude_path().ok_or("找不到 claude")?;
  let out = hidden(&mut Command::new(&bin)).arg("--version").output().map_err(|e| format!("找不到 claude：{e}"))?;
  if !out.status.success() {
    return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
  }
  Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Runs the check off the main thread so the window stays responsive while `claude` starts.
#[tauri::command]
async fn claude_status() -> Result<String, String> {
  tauri::async_runtime::spawn_blocking(claude_version)
    .await
    .map_err(|e| format!("檢查 claude 失敗：{e}"))?
}

/// `agy --version`, blocking; remote `dispatch` calls this directly.
fn agy_version() -> Result<String, String> {
  let bin = agy_path().ok_or("找不到 agy")?;
  let out = hidden(&mut Command::new(&bin)).arg("--version").output().map_err(|e| format!("找不到 agy：{e}"))?;
  if !out.status.success() {
    return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
  }
  Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Runs the check off the main thread so the window stays responsive while `agy` starts.
#[tauri::command]
async fn agy_status() -> Result<String, String> {
  tauri::async_runtime::spawn_blocking(agy_version)
    .await
    .map_err(|e| format!("檢查 agy 失敗：{e}"))?
}

/// `codex-acp --version`, blocking; remote `dispatch` calls this directly.
fn codex_version() -> Result<String, String> {
  let bin = codex_path().ok_or("找不到 codex-acp")?;
  let mut cmd = if cfg!(windows)
    && bin
      .extension()
      .and_then(|e| e.to_str())
      .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
  {
    let mut c = Command::new("cmd");
    c.args(["/C", &bin.to_string_lossy(), "--version"]);
    c
  } else {
    let mut c = Command::new(&bin);
    c.arg("--version");
    c
  };
  let out = hidden(&mut cmd).output().map_err(|e| format!("找不到 codex-acp：{e}"))?;
  if out.status.success() {
    let v = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !v.is_empty() {
      return Ok(v);
    }
  }
  Ok("codex-acp".into())
}

/// Runs the check off the main thread so the window stays responsive while `codex-acp` starts.
#[tauri::command]
async fn codex_status() -> Result<String, String> {
  tauri::async_runtime::spawn_blocking(codex_version)
    .await
    .map_err(|e| format!("檢查 codex-acp 失敗：{e}"))?
}

fn trim_cmd_error(out: &std::process::Output) -> String {
  let stderr = String::from_utf8_lossy(&out.stderr);
  let stdout = String::from_utf8_lossy(&out.stdout);
  let pick = |s: &str| {
    s.lines()
      .map(str::trim)
      .filter(|l| !l.is_empty())
      .last()
      .unwrap_or("")
      .to_string()
  };
  let msg = pick(&stderr);
  let msg = if msg.is_empty() { pick(&stdout) } else { msg };
  if msg.is_empty() {
    format!("exit code {:?}", out.status.code())
  } else {
    msg.chars().take(240).collect()
  }
}

fn install_backend_blocking(backend: &str) -> Result<String, String> {
  let out = match backend {
    "claude" => {
      #[cfg(windows)]
      let res = hidden(&mut Command::new("powershell"))
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "irm https://claude.ai/install.ps1 | iex"])
        .output();
      #[cfg(not(windows))]
      let res = hidden(&mut Command::new("sh"))
        .args(["-c", "curl -fsSL https://claude.ai/install.sh | bash"])
        .output();
      res.map_err(|e| format!("無法執行安裝程式：{e}"))?
    }
    "agy" => {
      #[cfg(windows)]
      let res = hidden(&mut Command::new("powershell"))
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "irm https://antigravity.google/cli/install.ps1 | iex"])
        .output();
      #[cfg(not(windows))]
      let res = hidden(&mut Command::new("sh"))
        .args(["-c", "curl -fsSL https://antigravity.google/cli/install.sh | bash"])
        .output();
      res.map_err(|e| format!("無法執行安裝程式：{e}"))?
    }
    "codex" => {
      #[cfg(windows)]
      let res = hidden(&mut Command::new("cmd"))
        .args(["/C", "npm", "install", "-g", "@agentclientprotocol/codex-acp"])
        .output();
      #[cfg(not(windows))]
      let res = hidden(&mut Command::new("npm"))
        .args(["install", "-g", "@agentclientprotocol/codex-acp"])
        .output();
      res.map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
          "找不到 npm：請先安裝 Node.js 後再試一次".into()
        } else {
          format!("無法執行 npm：{e}")
        }
      })?
    }
    _ => return Err(format!("不支援的引擎：{backend}")),
  };

  if !out.status.success() {
    return Err(format!("安裝失敗：{}", trim_cmd_error(&out)));
  }
  Ok("安裝完成".into())
}

/// Installs the selected CLI / ACP backend in the background.
#[tauri::command]
async fn install_backend(backend: String) -> Result<String, String> {
  tauri::async_runtime::spawn_blocking(move || install_backend_blocking(&backend))
    .await
    .map_err(|e| format!("安裝失敗：{e}"))?
}

/// Opens a visible terminal window to run the interactive login flow for the selected backend.
#[tauri::command]
fn login_backend(backend: String) -> Result<(), String> {
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
    let ps_quote = |s: &str| format!("'{}'", s.replace('\'', "''"));
    let body = match backend.as_str() {
      "claude" => {
        let bin = claude_path().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| "claude".into());
        format!("& {} auth login", ps_quote(&bin))
      }
      "agy" => {
        let bin = agy_path().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| "agy".into());
        format!("& {} acp --login", ps_quote(&bin))
      }
      "codex" => {
        if let Some(p) = codex_cli_path() {
          format!("& {} login", ps_quote(&p.to_string_lossy()))
        } else {
          "npx -y @openai/codex login".into()
        }
      }
      _ => return Err(format!("不支援的引擎：{backend}")),
    };
    let script = format!("{body}; Write-Host ''; Read-Host '登入完成後按 Enter 關閉視窗'");
    Command::new("powershell")
      .creation_flags(CREATE_NEW_CONSOLE)
      .args(["-NoProfile", "-Command", &script])
      .spawn()
      .map_err(|e| format!("無法開啟登入終端機：{e}"))?;
    Ok(())
  }

  #[cfg(target_os = "macos")]
  {
    let sh_quote = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
    let body = match backend.as_str() {
      "claude" => {
        let bin = claude_path().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| "claude".into());
        format!("{} auth login", sh_quote(&bin))
      }
      "agy" => {
        let bin = agy_path().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| "agy".into());
        format!("{} acp --login", sh_quote(&bin))
      }
      "codex" => {
        if let Some(p) = codex_cli_path() {
          format!("{} login", sh_quote(&p.to_string_lossy()))
        } else {
          "npx -y @openai/codex login".into()
        }
      }
      _ => return Err(format!("不支援的引擎：{backend}")),
    };
    let escaped = body.replace('\\', "\\\\").replace('"', "\\\"");
    Command::new("osascript")
      .args([
        "-e",
        &format!("tell application \"Terminal\" to do script \"{escaped}\""),
        "-e",
        "tell application \"Terminal\" to activate",
      ])
      .spawn()
      .map_err(|e| format!("無法開啟登入終端機：{e}"))?;
    Ok(())
  }

  #[cfg(all(unix, not(target_os = "macos")))]
  {
    let sh_quote = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
    let body = match backend.as_str() {
      "claude" => {
        let bin = claude_path().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| "claude".into());
        format!("{} auth login", sh_quote(&bin))
      }
      "agy" => {
        let bin = agy_path().map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| "agy".into());
        format!("{} acp --login", sh_quote(&bin))
      }
      "codex" => {
        if let Some(p) = codex_cli_path() {
          format!("{} login", sh_quote(&p.to_string_lossy()))
        } else {
          "npx -y @openai/codex login".into()
        }
      }
      _ => return Err(format!("不支援的引擎：{backend}")),
    };
    let cmd_str = format!("{body}; echo ''; read -p '登入完成後按 Enter 關閉...' _");
    for (term, flag) in [
      ("x-terminal-emulator", "-e"),
      ("gnome-terminal", "--"),
      ("konsole", "-e"),
      ("xterm", "-e"),
    ] {
      if Command::new(term).args([flag, "sh", "-c", &cmd_str]).spawn().is_ok() {
        return Ok(());
      }
    }
    Err("找不到可用的終端機程式".into())
  }
}

fn course_written(rec: &Value) -> usize {
  usize::from(rec["lesson"].is_object()) + rec["more"].as_array().map_or(0, |m| m.iter().filter(|p| p["course"] == true).count())
}

fn more_steps(rec: &Value) -> usize {
  rec["more"].as_array().map_or(0, |m| {
    m.iter()
      .map(|p| match p["mode"].as_str() {
        Some("text") => 1,
        Some("extend") => p["steps"].as_array().map_or(0, |a| a.len()),
        _ => p["lesson"]["steps"].as_array().map_or(0, |a| a.len()),
      })
      .sum()
  })
}

/// Adds one run's cost to the lesson's own (the first chapter, and the questions or plan before it).
fn add_cost(total: &Value, c: &Value) -> Value {
  if !total.is_object() {
    return c.clone();
  }
  let mut out = total.clone();
  for k in ["usd", "input", "output", "cacheRead", "cacheWrite"] {
    let v = total[k].as_f64().unwrap_or(0.0) + c[k].as_f64().unwrap_or(0.0);
    out[k] = if k == "usd" { json!(v) } else { json!(v as u64) };
  }
  // the session's running total is already a sum: the newest one stands
  for k in ["session", "total"] {
    if !c[k].is_null() {
      out[k] = c[k].clone();
    }
  }
  out
}

fn normalize_refs(refs: Option<Vec<String>>, known: &KnownRefs, max: usize) -> Result<Vec<String>, String> {
  let mut out: Vec<String> = vec![];
  for p in refs.unwrap_or_default() {
    let target = ref_path(&p)?;
    known.remember(&target);
    let s = target.to_string_lossy().to_string();
    if !out.iter().any(|x| x.eq_ignore_ascii_case(&s)) {
      out.push(s);
    }
  }
  if out.len() > max {
    return Err(format!("最多附 {max} 個檔案或資料夾"));
  }
  Ok(out)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn start_lesson(
  app: AppHandle,
  known: tauri::State<KnownRefs>,
  question: String,
  model: Option<String>,
  effort: Option<String>,
  backend: Option<String>,
  agy_model: Option<String>,
  codex_model: Option<String>,
  ask_first: Option<bool>,
  refs: Option<Vec<String>>,
  profile: Option<Value>,
) -> Result<String, String> {
  let question = question.trim().to_string();
  if question.is_empty() {
    return Err("問題是空的".into());
  }
  let paths = normalize_refs(refs, &known, 16)?;
  let id = format!("{:x}", now_ms());
  let mut rec = json!({
    "id": id,
    "question": question,
    "status": "generating",
    "createdAt": now_ms() as u64,
    "step": 0
  });
  if let Some(b @ ("agy" | "codex")) = backend.as_deref() {
    rec["backend"] = json!(b);
  }
  if ask_first == Some(true) {
    rec["askFirst"] = json!(true);
  }
  if !paths.is_empty() {
    rec["refs"] = json!(paths);
  }
  if let Some(ref prof) = profile {
    if prof.is_object() {
      rec["profile"] = prof.clone();
    }
  }
  write_record(&app, &id, &rec)?;
  spawn_job(
    app.clone(),
    id.clone(),
    json!({
      "question": question,
      "backend": backend,
      "model": model,
      "agyModel": agy_model,
      "codexModel": codex_model,
      "effort": effort,
      "askFirst": ask_first.unwrap_or(false),
      "refs": paths,
      "profile": profile,
    }),
  );
  Ok(id)
}

/// Retries a failed first chapter in place, keeping its original refs, answers, askFirst and profile.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn retry_lesson(
  app: AppHandle,
  jobs: tauri::State<Jobs>,
  id: String,
  model: Option<String>,
  effort: Option<String>,
  backend: Option<String>,
  agy_model: Option<String>,
  codex_model: Option<String>,
) -> Result<(), String> {
  if jobs.running.lock().map_err(|e| e.to_string())?.contains_key(&id) {
    return Err("這一課還在生成".into());
  }
  let _g = records();
  let mut rec = read_record(&app, &id)?;
  if rec["status"] != "error" || rec["lesson"].is_object() {
    return Err("這一課目前不需要重試".into());
  }
  rec["status"] = json!("generating");
  if let Some(o) = rec.as_object_mut() {
    o.remove("error");
    o.remove("draft");
  }
  write_record(&app, &id, &rec)?;

  let req = if rec["answers"].is_array() {
    json!({
      "question": rec["question"],
      "backend": backend,
      "model": model,
      "agyModel": agy_model,
      "codexModel": codex_model,
      "effort": effort,
      "record": rec.clone(),
      "answers": rec["answers"],
      "profile": rec["profile"],
    })
  } else {
    json!({
      "question": rec["question"],
      "backend": backend,
      "model": model,
      "agyModel": agy_model,
      "codexModel": codex_model,
      "effort": effort,
      "askFirst": rec["askFirst"].as_bool().unwrap_or(false),
      "refs": rec["refs"].as_array().cloned().unwrap_or_default(),
      "profile": rec["profile"],
    })
  };
  spawn_job(app.clone(), id, req);
  Ok(())
}

/// Sends the learner's answers to the questions Claude asked (none: they skipped), and starts teaching.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn answer_lesson(
  app: AppHandle,
  jobs: tauri::State<Jobs>,
  id: String,
  answers: Value,
  model: Option<String>,
  effort: Option<String>,
  backend: Option<String>,
  agy_model: Option<String>,
  codex_model: Option<String>,
) -> Result<(), String> {
  if jobs.running.lock().map_err(|e| e.to_string())?.contains_key(&id) {
    return Err("這一課還在生成".into());
  }
  let _g = records();
  let mut rec = read_record(&app, &id)?;
  if rec["status"] != "asking" {
    return Err("這一課沒有在等你回答".into());
  }
  let req = json!({
    "question": rec["question"],
    "backend": backend,
    "model": model,
    "agyModel": agy_model,
    "codexModel": codex_model,
    "effort": effort,
    "record": rec.clone(),
    "answers": answers,
    "profile": rec["profile"],
  });
  rec["answers"] = answers;
  rec["status"] = json!("generating");
  write_record(&app, &id, &rec)?;
  spawn_job(app.clone(), id, req);
  Ok(())
}

/// Writes the rest of a course whose next chapter failed.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn continue_course(
  app: AppHandle,
  jobs: tauri::State<Jobs>,
  id: String,
  model: Option<String>,
  effort: Option<String>,
  backend: Option<String>,
  agy_model: Option<String>,
  codex_model: Option<String>,
) -> Result<(), String> {
  if jobs.running.lock().map_err(|e| e.to_string())?.contains_key(&id) {
    return Err("這一課還在生成".into());
  }
  let _g = records();
  let mut rec = read_record(&app, &id)?;
  let outline = rec["course"]["outline"].as_array().cloned().unwrap_or_default();
  let written = 1 + rec["more"].as_array().map_or(0, |m| m.iter().filter(|p| p["course"] == true).count());
  if rec["status"] != "ready" || written >= outline.len() || rec["pending"]["status"] == "generating" {
    return Err("這一課沒有要接著寫的章節".into());
  }
  let req = json!({
    "question": rec["question"],
    "backend": backend,
    "model": model,
    "agyModel": agy_model,
    "codexModel": codex_model,
    "effort": effort,
    "record": rec.clone(),
    "course": true,
    "profile": rec["profile"],
  });
  rec["pending"] = json!({ "question": outline[written]["goal"], "status": "generating", "course": true });
  write_record(&app, &id, &rec)?;
  spawn_job(app.clone(), id, req);
  Ok(())
}

/// Asks a follow-up inside an existing lesson, while the learner reads `chapter` / `step`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn continue_lesson(
  app: AppHandle,
  jobs: tauri::State<Jobs>,
  known: tauri::State<KnownRefs>,
  id: String,
  question: String,
  model: Option<String>,
  effort: Option<String>,
  backend: Option<String>,
  agy_model: Option<String>,
  codex_model: Option<String>,
  chapter: Option<usize>,
  step: Option<usize>,
  quote: Option<String>,
  refs: Option<Vec<String>>,
) -> Result<(), String> {
  let question = question.trim().to_string();
  if question.is_empty() {
    return Err("問題是空的".into());
  }
  if jobs.running.lock().map_err(|e| e.to_string())?.contains_key(&id) {
    return Err("這一課還在生成".into());
  }
  let new_refs = normalize_refs(refs, &known, 8)?;
  let clean_quote = quote.map(|q| q.trim().to_string()).filter(|q| !q.is_empty());

  let _g = records();
  let mut rec = read_record(&app, &id)?;
  if rec["pending"]["status"] == "generating" {
    return Err("上一個追問還在生成".into());
  }
  if rec["status"] != "ready" {
    return Err("這一課還沒準備好".into());
  }
  // Merge any newly attached files/images into the lesson's refs list so the sidecar allows reading them.
  if !new_refs.is_empty() {
    let mut merged: Vec<String> = rec["refs"]
      .as_array()
      .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
      .unwrap_or_default();
    for p in &new_refs {
      if !merged.iter().any(|x| x.eq_ignore_ascii_case(p)) {
        merged.push(p.clone());
      }
    }
    if merged.len() > 24 {
      return Err("這堂課最多可累計附 24 個檔案或資料夾".into());
    }
    rec["refs"] = json!(merged);
  }

  let req = json!({
    "question": question,
    "backend": backend,
    "model": model,
    "agyModel": agy_model,
    "codexModel": codex_model,
    "effort": effort,
    "record": rec.clone(),
    "at": chapter,
    "step": step,
    "quote": clean_quote,
    "newRefs": new_refs,
    "profile": rec["profile"],
  });
  let mut pending = json!({ "question": question, "status": "generating", "at": chapter });
  if let Some(st) = step {
    pending["atStep"] = json!(st);
  }
  if let Some(ref q) = clean_quote {
    pending["quote"] = json!(q);
  }
  if !new_refs.is_empty() {
    pending["refs"] = json!(new_refs);
  }
  rec["pending"] = pending;
  write_record(&app, &id, &rec)?;
  spawn_job(app.clone(), id, req);
  Ok(())
}

/// Starts an answer that lands beside the lesson (a side note, a retelling) in its pending slot.
/// `extra` is what the sidecar needs to know about it, `pending` what the app shows meanwhile.
fn ask_aside(
  app: AppHandle,
  jobs: tauri::State<Jobs>,
  id: String,
  question: String,
  model_opts: (Option<String>, Option<String>, Option<String>, Option<String>, Option<String>),
  extra: Value,
  pending: Value,
) -> Result<(), String> {
  let question = question.trim().to_string();
  if question.is_empty() {
    return Err("內容是空的".into());
  }
  if jobs.running.lock().map_err(|e| e.to_string())?.contains_key(&id) {
    return Err("這一課還在生成".into());
  }
  let _g = records();
  let mut rec = read_record(&app, &id)?;
  if rec["status"] != "ready" {
    return Err("這一課還沒準備好".into());
  }
  if rec["pending"]["status"] == "generating" {
    return Err("上一個追問還在生成".into());
  }
  if let Some(note) = extra["note"].as_str() {
    if !answers::has_note(&rec, note) {
      return Err("找不到這則旁註".into());
    }
  }
  let mut req = json!({
    "question": question,
    "model": model_opts.0,
    "effort": model_opts.1,
    "backend": model_opts.2,
    "agyModel": model_opts.3,
    "codexModel": model_opts.4,
    "record": rec.clone(),
    "profile": rec["profile"],
  });
  let mut slot = json!({ "question": question, "status": "generating" });
  for (to, from) in [(&mut req, extra), (&mut slot, pending)] {
    for (k, v) in from.as_object().into_iter().flatten() {
      to[k] = v.clone();
    }
  }
  rec["pending"] = slot;
  write_record(&app, &id, &rec)?;
  spawn_job(app.clone(), id, req);
  Ok(())
}

/// Asks about the words of a side note; the answer is added to the note.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn ask_note(
  app: AppHandle,
  jobs: tauri::State<Jobs>,
  id: String,
  note: String,
  question: String,
  model: Option<String>,
  effort: Option<String>,
  backend: Option<String>,
  agy_model: Option<String>,
  codex_model: Option<String>,
) -> Result<(), String> {
  ask_aside(app, jobs, id, question, (model, effort, backend, agy_model, codex_model), json!({ "note": note }), json!({ "note": note }))
}

/// Sends a chapter told back in the learner's words; `part` is the part that opened the chapter.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn ask_retell(
  app: AppHandle,
  jobs: tauri::State<Jobs>,
  id: String,
  chapter: usize,
  part: usize,
  said: String,
  model: Option<String>,
  effort: Option<String>,
  backend: Option<String>,
  agy_model: Option<String>,
  codex_model: Option<String>,
) -> Result<(), String> {
  let extra = json!({ "retell": true, "at": chapter });
  ask_aside(app, jobs, id, said, (model, effort, backend, agy_model, codex_model), extra, json!({ "retell": part, "at": chapter }))
}

/// Regenerates an existing chapter (0-based) in place with a fresh visual/explanation.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn regenerate_chapter(
  app: AppHandle,
  jobs: tauri::State<Jobs>,
  id: String,
  chapter: usize,
  instruction: Option<String>,
  model: Option<String>,
  effort: Option<String>,
  backend: Option<String>,
  agy_model: Option<String>,
  codex_model: Option<String>,
) -> Result<(), String> {
  if jobs.running.lock().map_err(|e| e.to_string())?.contains_key(&id) {
    return Err("這一課還在生成".into());
  }
  let _g = records();
  let mut rec = read_record(&app, &id)?;
  if rec["status"] != "ready" {
    return Err("這一課還沒準備好".into());
  }
  if rec["pending"]["status"] == "generating" {
    return Err("上一個生成還在進行中".into());
  }

  // Locate which part (0 = lesson, >= 1 = more[part - 1]) opened `chapter`.
  let (replace_part, orig_question) = if chapter == 0 {
    (0usize, rec["question"].as_str().unwrap_or("").to_string())
  } else {
    let mut found: Option<(usize, String)> = None;
    let mut chap_idx = 0usize;
    if let Some(more) = rec["more"].as_array() {
      for (mi, p) in more.iter().enumerate() {
        let mode = p["mode"].as_str().unwrap_or("chapter");
        if mode == "chapter" && p["lesson"].is_object() {
          chap_idx += 1;
          if chap_idx == chapter {
            found = Some((mi + 1, p["question"].as_str().unwrap_or("").to_string()));
            break;
          }
        }
      }
    }
    found.ok_or_else(|| format!("找不到第 {} 章", chapter + 1))?
  };

  let note = instruction.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
  let req = json!({
    "question": orig_question,
    "backend": backend,
    "model": model,
    "agyModel": agy_model,
    "codexModel": codex_model,
    "effort": effort,
    "record": rec.clone(),
    "at": chapter,
    "regenerate": { "chapter": chapter, "replacePart": replace_part, "instruction": note },
    "profile": rec["profile"],
  });
  rec["pending"] = json!({
    "question": orig_question,
    "status": "generating",
    "at": chapter,
    "replacePart": replace_part
  });
  write_record(&app, &id, &rec)?;
  spawn_job(app.clone(), id, req);
  Ok(())
}

/// Delivers a visual trial result back to the running sidecar. Local window only (not in remote dispatch).
/// Finishing or cancelling while a trial is in flight is not an error.
#[tauri::command]
fn trial_result(jobs: tauri::State<Jobs>, id: String, trial: u64, problems: Vec<String>) -> Result<(), String> {
  let mut line = serde_json::to_string(&json!({ "type": "trial-result", "trial": trial, "problems": problems }))
    .map_err(|e| e.to_string())?;
  line.push('\n');
  let mut inputs = match jobs.inputs.lock() {
    Ok(m) => m,
    Err(e) => e.into_inner(),
  };
  let Some(stdin) = inputs.get_mut(&id) else {
    return Ok(());
  };
  if let Err(e) = stdin.write_all(line.as_bytes()).and_then(|_| stdin.flush()) {
    log::debug!("trial result for {id} not sent (job likely ended): {e}");
    inputs.remove(&id);
  }
  Ok(())
}

/// Runs the sidecar for one lesson. While the lesson has a pending follow-up (or a course chapter
/// being written), drafts and errors belong to it instead of the lesson itself.
fn spawn_job(app2: AppHandle, id2: String, req: Value) {
  std::thread::spawn(move || {
    let fail = |msg: String| {
      log::error!("lesson {id2} failed: {msg}");
      let _g = records();
      if let Ok(mut r) = read_record(&app2, &id2) {
        let t = if r["pending"].is_object() { &mut r["pending"] } else { &mut r };
        t["status"] = json!("error");
        t["error"] = json!(msg);
        if let Err(e) = write_record(&app2, &id2, &r) {
          log::error!("could not save error state: {e}");
        }
      }
      emit_lesson(&app2, json!({ "id": id2, "type": "error", "message": msg }));
    };
    let mut cmd = sidecar_command();
    match sessions_dir(&app2) {
      Ok(d) => {
        cmd.current_dir(d);
      }
      Err(e) => log::warn!("no sessions folder, using the default: {e}"),
    }
    if let Some(p) = claude_path() {
      cmd.env("UNFOLD_CLAUDE_PATH", p);
    }
    if let Some(p) = agy_path() {
      cmd.env("UNFOLD_AGY_PATH", p);
    }
    if let Some(p) = codex_path() {
      cmd.env("UNFOLD_CODEX_ACP_PATH", p);
    }
    // get_progress reads the learner's other lessons from here (read only)
    match lessons_dir(&app2) {
      Ok(d) => {
        cmd.env("UNFOLD_LESSONS_DIR", d);
      }
      Err(e) => log::warn!("no lessons folder for the sidecar: {e}"),
    }
    cmd.env("UNFOLD_TRIAL", "1");
    #[cfg(not(windows))]
    cmd.process_group(0);
    let mut child = match hidden(&mut cmd)
      .stdin(Stdio::piped())
      .stdout(Stdio::piped())
      .stderr(Stdio::piped())
      .spawn()
    {
      Ok(c) => c,
      Err(e) => return fail(format!("無法啟動 sidecar：{e}")),
    };
    let jobs = app2.state::<Jobs>();
    if let Ok(mut m) = jobs.running.lock() {
      m.insert(id2.clone(), child.id());
    }
    let was_stopped = || jobs.stopped.lock().map(|mut s| s.remove(&id2)).unwrap_or(false);
    if let Some(mut stdin) = child.stdin.take() {
      let mut line = req.to_string();
      line.push('\n');
      if let Err(e) = stdin.write_all(line.as_bytes()).and_then(|_| stdin.flush()) {
        if let Ok(mut m) = jobs.running.lock() {
          m.remove(&id2);
        }
        return fail(format!("無法傳送問題：{e}"));
      }
      if let Ok(mut m) = jobs.inputs.lock() {
        m.insert(id2.clone(), stdin);
      }
    }
    let cleanup = |jobs: &Jobs, id: &str| {
      if let Ok(mut m) = jobs.inputs.lock() {
        m.remove(id);
      }
      if let Ok(mut m) = jobs.running.lock() {
        m.remove(id);
      }
    };
    let stdout = child.stdout.take().expect("stdout is piped");
    let mut got_result = false;
    for line in BufReader::new(stdout).lines() {
      let line = match line {
        Ok(l) => l,
        Err(e) => {
          cleanup(&jobs, &id2);
          return fail(format!("讀取 sidecar 輸出失敗：{e}"));
        }
      };
      let ev: Value = match serde_json::from_str(&line) {
        Ok(v) => v,
        Err(_) => {
          log::info!("sidecar: {line}");
          continue;
        }
      };
      match ev["type"].as_str() {
        Some("partial") => {
          let mut more = false;
          let _g = records();
          if let Ok(mut r) = read_record(&app2, &id2) {
            more = r["pending"].is_object();
            let t = if more { &mut r["pending"] } else { &mut r };
            t["draft"] = ev["lesson"].clone();
            if let Err(e) = write_record(&app2, &id2, &r) {
              log::warn!("could not save draft: {e}");
            }
          }
          emit_lesson(&app2, json!({ "id": id2, "type": "partial", "lesson": ev["lesson"], "more": more }));
        }
        Some("ask") | Some("outline") => {
          let kind = ev["type"].as_str().unwrap_or_default();
          let saved = {
            let _g = records();
            match read_record(&app2, &id2) {
              Ok(mut r) => {
                match kind {
                  "ask" => {
                    got_result = true;
                    r["status"] = json!("asking");
                    r["ask"] = ev["ask"].clone();
                  }
                  _ => r["course"] = ev["course"].clone(),
                }
                if let Some(o) = r.as_object_mut() {
                  o.remove("draft");
                }
                r["model"] = ev["model"].clone();
                r["cost"] = add_cost(&r["cost"], &ev["cost"]);
                write_record(&app2, &id2, &r).map_err(|e| format!("無法儲存課程：{e}"))
              }
              Err(e) => Err(format!("課程紀錄不見了：{e}")),
            }
          };
          match saved {
            Ok(()) => {
              emit_lesson(&app2, json!({ "id": id2, "type": "ready" }));
            }
            Err(m) => {
              cleanup(&jobs, &id2);
              return fail(m);
            }
          }
        }
        Some("session") => {
          let _g = records();
          if let Ok(mut r) = read_record(&app2, &id2) {
            r["session"] = ev["id"].clone();
            if let Some(b) = ev["backend"].as_str() {
              r["backend"] = json!(b);
            }
            if let Err(e) = write_record(&app2, &id2, &r) {
              log::warn!("could not save session: {e}");
            }
          }
        }
        Some("replace") => {
          got_result = true;
          let saved = {
            let _g = records();
            match read_record(&app2, &id2) {
              Ok(mut r) => {
                let rp = ev["replacePart"].as_u64().unwrap_or(0) as usize;
                answers::replace_chapter(&mut r, rp, &ev["lesson"]);
                if rp == 0 {
                  r["model"] = ev["model"].clone();
                  r["cost"] = add_cost(&r["cost"], &ev["cost"]);
                } else if let Some(more) = r["more"].as_array_mut() {
                  if let Some(slot) = more.get_mut(rp - 1) {
                    slot["model"] = ev["model"].clone();
                    slot["cost"] = add_cost(&slot["cost"], &ev["cost"]);
                  }
                }
                if let Some(o) = r.as_object_mut() {
                  o.remove("pending");
                }
                // Clamp step in case the rewritten chapter has fewer steps.
                let total = r["lesson"]["steps"].as_array().map_or(0, |a| a.len()) + more_steps(&r);
                let cur_step = r["step"].as_u64().unwrap_or(0) as usize;
                if total > 0 && cur_step >= total {
                  r["step"] = json!(total - 1);
                }
                write_record(&app2, &id2, &r).map_err(|e| format!("無法儲存課程：{e}"))
              }
              Err(e) => Err(format!("課程紀錄不見了：{e}")),
            }
          };
          match saved {
            Ok(()) => {
              emit_lesson(&app2, json!({ "id": id2, "type": "ready" }));
            }
            Err(m) => {
              cleanup(&jobs, &id2);
              return fail(m);
            }
          }
        }
        Some("note") | Some("retell") => {
          got_result = true;
          let saved = change_record(&app2, &id2, |r| {
            let kind = if ev["type"] == "note" { "turn" } else { "retell" };
            let mut item = ev[kind].clone();
            item["model"] = ev["model"].clone();
            item["cost"] = ev["cost"].clone();
            item["at"] = json!(now_ms() as u64);
            if kind == "turn" {
              answers::add_turn(r, ev["note"].as_str().unwrap_or_default(), item);
            } else {
              item["id"] = json!(format!("r{:x}", now_ms()));
              answers::add_retell(r, item);
            }
            r.as_object_mut().map(|o| o.remove("pending"));
            Ok(())
          });
          match saved {
            Ok(()) => emit_lesson(&app2, json!({ "id": id2, "type": "ready" })),
            Err(m) => {
              cleanup(&jobs, &id2);
              return fail(format!("無法儲存課程：{m}"));
            }
          }
        }
        Some("lesson") | Some("part") => {
          got_result = true;
          let saved = {
            let _g = records();
            match read_record(&app2, &id2) {
              Ok(mut r) => {
                if ev["type"] == "part" {
                  let mut part = ev["part"].clone();
                  part["model"] = ev["model"].clone();
                  part["cost"] = ev["cost"].clone();
                  // Carry over pending quote / attachments / atStep metadata onto the saved part.
                  if r["pending"]["quote"].is_string() && !part["quote"].is_string() {
                    part["quote"] = r["pending"]["quote"].clone();
                  }
                  if r["pending"]["refs"].is_array() && !part["refs"].is_array() {
                    part["refs"] = r["pending"]["refs"].clone();
                  }
                  if r["pending"]["atStep"].is_number() && !part["atStep"].is_number() {
                    part["atStep"] = r["pending"]["atStep"].clone();
                  }
                  match r["more"].as_array_mut() {
                    Some(m) => m.push(part),
                    None => r["more"] = json!([part]),
                  }
                  if let Some(o) = r.as_object_mut() {
                    o.remove("pending");
                  }
                } else {
                  r["status"] = json!("ready");
                  r["lesson"] = ev["lesson"].clone();
                  if let Some(o) = r.as_object_mut() {
                    o.remove("draft");
                  }
                  r["model"] = ev["model"].clone();
                  r["cost"] = add_cost(&r["cost"], &ev["cost"]);
                }
                if ev["next"].is_object() {
                  r["pending"] = json!({
                    "question": ev["next"]["question"],
                    "status": "generating",
                    "at": ev["next"]["at"],
                    "course": true
                  });
                }
                write_record(&app2, &id2, &r).map_err(|e| format!("無法儲存課程：{e}"))
              }
              Err(e) => Err(format!("課程紀錄不見了：{e}")),
            }
          };
          match saved {
            Ok(()) => {
              emit_lesson(&app2, json!({ "id": id2, "type": "ready" }));
            }
            Err(m) => {
              cleanup(&jobs, &id2);
              return fail(m);
            }
          }
        }
        Some("trial") => {
          let payload = json!({
            "id": id2,
            "trial": ev["trial"],
            "widget": ev["widget"],
            "count": ev["count"],
          });
          // Main window only: do not store in the record and do not broadcast to remote clients.
          if let Some(w) = app2.get_webview_window("main") {
            let _ = w.emit("visual-trial", payload);
          } else {
            let _ = app2.emit("visual-trial", payload);
          }
        }
        Some("error") => {
          got_result = true;
          fail(ev["message"].as_str().unwrap_or("未知錯誤").to_string());
        }
        _ => {
          let mut e = ev.clone();
          e["id"] = json!(id2);
          emit_lesson(&app2, e);
        }
      }
    }
    let status = child.wait();
    cleanup(&jobs, &id2);
    if was_stopped() {
      return;
    }
    if !got_result {
      let mut err = String::new();
      if let Some(mut s) = child.stderr.take() {
        let _ = std::io::Read::read_to_string(&mut s, &mut err);
      }
      fail(format!("sidecar 結束但沒有結果（{status:?}）{}", err.trim()));
    }
  });
}

/// Runs this window's commands, then tells the other windows and devices about what changed.
/// Synchronous commands have finished by the time the handler returns.
fn with_notify<F>(handler: F) -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static
where
  F: Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static,
{
  move |invoke| {
    let cmd = invoke.message.command().to_string();
    let app = invoke.message.webview().app_handle().clone();
    let args = match invoke.message.payload() {
      tauri::ipc::InvokeBody::Json(v) => v.clone(),
      _ => Value::Null,
    };
    let handled = handler(invoke);
    after_call(&app, &cmd, &args);
    handled
  }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .manage(Jobs::default())
    .manage(KnownRefs::default())
    .manage(remote::Remote::default())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .plugin(tauri_plugin_process::init())
    .plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build())
    .setup(|app| {
      let handle = app.handle().clone();
      library::boot(&handle);
      if let Ok(dir) = lessons_dir(&handle) {
        if let Ok(entries) = fs::read_dir(dir) {
          for entry in entries.flatten() {
            let Some(id) = entry.path().file_stem().and_then(|s| s.to_str()).map(String::from) else { continue };
            if let Ok(mut r) = read_record(&handle, &id) {
              let t = if r["pending"].is_object() { &mut r["pending"] } else { &mut r };
              if t["status"] == "generating" {
                t["status"] = json!("error");
                t["error"] = json!("上次生成到一半被中斷了");
                if let Err(e) = write_record(&handle, &id, &r) {
                  log::warn!("could not reset {id}: {e}");
                }
              }
            }
          }
        }
      }
      remote::boot(&handle);
      Ok(())
    })
    .invoke_handler(with_notify(tauri::generate_handler![
      open_link,
      inspect_ref,
      save_clipboard_image,
      open_path,
      reveal_path,
      list_folders,
      create_folder,
      rename_folder,
      delete_folder,
      list_lessons,
      search_lessons,
      get_lesson,
      set_progress,
      save_quiz,
      review_lessons,
      save_review,
      save_note,
      delete_note,
      ask_note,
      ask_retell,
      keep_retell,
      delete_retell,
      list_models,
      update_lesson_meta,
      rename_chapter,
      delete_lesson,
      delete_part,
      dismiss_pending,
      claude_status,
      agy_status,
      codex_status,
      install_backend,
      login_backend,
      start_lesson,
      retry_lesson,
      answer_lesson,
      continue_lesson,
      continue_course,
      regenerate_chapter,
      cancel_lesson,
      trial_result,
      remote::remote_status,
      remote::remote_configure,
      remote::remote_set_password,
      remote::remote_sign_out_all,
      library::get_settings,
      library::set_settings,
      library::library_status,
      library::library_set_dir,
      library::library_git_status,
      library::library_git_init,
      library::library_git_remote,
      library::library_git,
      library::export_lessons,
      library::import_lessons,
      library::import_samples
    ]))
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn adding_costs_keeps_the_newest_session_total() {
    let asked = json!({ "usd": 0.25, "input": 1, "output": 2, "cacheRead": 0, "cacheWrite": 0, "session": "s", "total": 0.25 });
    let taught = json!({ "usd": 0.5, "input": 1, "output": 2, "cacheRead": 0, "cacheWrite": 0, "session": "s", "total": 0.75 });
    let sum = add_cost(&asked, &taught);
    assert_eq!((sum["usd"].as_f64(), sum["total"].as_f64(), sum["output"].as_u64()), (Some(0.75), Some(0.75), Some(4)));
  }

  #[test]
  fn a_course_counts_its_planned_chapters_only() {
    assert_eq!(course_written(&json!({ "lesson": {}, "more": [{ "course": true }, { "mode": "text" }] })), 2);
    assert_eq!(course_written(&json!({ "status": "generating" })), 0);
  }
}
