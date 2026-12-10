//! Where the lesson library lives (lessons/ and folders.json), syncing it with git, and moving
//! lessons in and out as bundle files. Sessions, temp files and remote settings stay in the app
//! data folder: they belong to this machine.

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

use crate::{data_dir, emit_lesson, folders_lock, hidden, records, Jobs};

/// The chosen library folder; None means the app data folder.
static LIBRARY: Mutex<Option<PathBuf>> = Mutex::new(None);

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = data_dir(app)?;
  fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  Ok(dir.join("storage.json"))
}

/// Reads the saved library folder at startup.
pub fn boot(app: &AppHandle) {
  let Ok(path) = config_path(app) else { return };
  let Ok(raw) = fs::read_to_string(path) else { return };
  let Ok(v) = serde_json::from_str::<Value>(&raw) else { return };
  if let Some(dir) = v["library"].as_str().filter(|s| !s.is_empty()) {
    let dir = PathBuf::from(dir);
    if dir.is_dir() {
      *LIBRARY.lock().unwrap_or_else(|e| e.into_inner()) = Some(dir);
    } else {
      log::warn!("library folder {} is missing, using the app data folder", dir.display());
    }
  }
}

/// The folder that holds lessons/ and folders.json.
pub fn library_dir(app: &AppHandle) -> Result<PathBuf, String> {
  if let Some(d) = LIBRARY.lock().unwrap_or_else(|e| e.into_inner()).clone() {
    return Ok(d);
  }
  data_dir(app)
}

fn is_custom() -> bool {
  LIBRARY.lock().unwrap_or_else(|e| e.into_inner()).is_some()
}

fn busy(app: &AppHandle) -> bool {
  app.state::<Jobs>().running.lock().map(|m| !m.is_empty()).unwrap_or(false)
}

/// Copies lesson files the target lacks and merges folders by id, never overwriting.
fn merge_into(from: &Path, to: &Path) -> Result<usize, String> {
  let src = from.join("lessons");
  let dst = to.join("lessons");
  fs::create_dir_all(&dst).map_err(|e| format!("無法建立 lessons 資料夾：{e}"))?;
  let mut copied = 0;
  if src.is_dir() && src != dst {
    for entry in fs::read_dir(&src).map_err(|e| e.to_string())?.flatten() {
      let p = entry.path();
      if p.extension().and_then(|e| e.to_str()) != Some("json") {
        continue;
      }
      let Some(name) = p.file_name() else { continue };
      let target = dst.join(name);
      if !target.exists() {
        fs::copy(&p, &target).map_err(|e| format!("無法複製 {}：{e}", p.display()))?;
        copied += 1;
      }
    }
  }
  let read = |p: PathBuf| -> Vec<Value> {
    fs::read_to_string(p)
      .ok()
      .and_then(|r| serde_json::from_str::<Value>(&r).ok())
      .and_then(|v| v.as_array().cloned())
      .unwrap_or_default()
  };
  let mut list = read(to.join("folders.json"));
  let before = list.len();
  for f in read(from.join("folders.json")) {
    if !list.iter().any(|x| x["id"] == f["id"]) {
      list.push(f);
    }
  }
  if list.len() != before || !to.join("folders.json").exists() {
    write_json(&to.join("folders.json"), &json!(list))?;
  }
  let prefs = from.join(SETTINGS);
  if prefs.exists() && !to.join(SETTINGS).exists() {
    fs::copy(&prefs, to.join(SETTINGS)).map_err(|e| e.to_string())?;
  }
  Ok(copied)
}

fn write_json(path: &Path, v: &Value) -> Result<(), String> {
  let tmp = path.with_extension("json.tmp");
  fs::write(&tmp, serde_json::to_vec_pretty(v).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
  fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn status_json(app: &AppHandle) -> Result<Value, String> {
  Ok(json!({
    "path": library_dir(app)?.to_string_lossy(),
    "custom": is_custom(),
    "defaultPath": data_dir(app)?.to_string_lossy(),
  }))
}

#[tauri::command]
pub fn library_status(app: AppHandle) -> Result<Value, String> {
  status_json(&app)
}

/// Points the library at `path` (or back at the app data folder when None), bringing every lesson
/// the new place does not have yet. The old copies stay where they were.
#[tauri::command]
pub fn library_set_dir(app: AppHandle, path: Option<String>) -> Result<Value, String> {
  if busy(&app) {
    return Err("還有課程在生成，等它寫完再換位置".into());
  }
  let target = match path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
    Some(p) => {
      let p = PathBuf::from(p);
      if !p.is_absolute() || !p.is_dir() {
        return Err("找不到這個資料夾".into());
      }
      Some(p)
    }
    None => None,
  };
  let to = match &target {
    Some(p) => p.clone(),
    None => data_dir(&app)?,
  };
  let from = library_dir(&app)?;
  let same = fs::canonicalize(&from).ok() == fs::canonicalize(&to).ok();
  let copied = {
    let _r = records();
    let _f = folders_lock();
    let n = if same { 0 } else { merge_into(&from, &to)? };
    let saved = target.as_ref().map(|p| p.to_string_lossy().to_string());
    write_json(&config_path(&app)?, &json!({ "library": saved }))?;
    *LIBRARY.lock().unwrap_or_else(|e| e.into_inner()) = target;
    n
  };
  emit_lesson(&app, json!({ "id": "", "type": "changed" }));
  emit_lesson(&app, json!({ "id": "", "type": "settings" }));
  let mut st = status_json(&app)?;
  st["copied"] = json!(copied);
  Ok(st)
}

// ---------- shared settings ----------

/// Preferences that follow the library (learner profile, model, look); layout stays per device.
const SETTINGS: &str = "settings.json";
static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Result<Value, String> {
  let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
  let path = library_dir(&app)?.join(SETTINGS);
  let Ok(raw) = fs::read_to_string(path) else { return Ok(Value::Null) };
  Ok(serde_json::from_str::<Value>(&raw).ok().filter(Value::is_object).unwrap_or(Value::Null))
}

#[tauri::command]
pub fn set_settings(app: AppHandle, settings: Value) -> Result<(), String> {
  if !settings.is_object() || settings.to_string().len() > 16 * 1024 {
    return Err("設定格式不對".into());
  }
  {
    let _g = SETTINGS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = library_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(SETTINGS);
    let same = fs::read_to_string(&path).ok().and_then(|r| serde_json::from_str::<Value>(&r).ok()) == Some(settings.clone());
    if same {
      return Ok(());
    }
    write_json(&path, &settings)?;
  }
  emit_lesson(&app, json!({ "id": "", "type": "settings" }));
  Ok(())
}

// ---------- git ----------

fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
  let out = hidden(Command::new("git").args(args).current_dir(dir))
    .env("GIT_TERMINAL_PROMPT", "0")
    .output()
    .map_err(|e| {
      if e.kind() == std::io::ErrorKind::NotFound {
        "找不到 git，先安裝 Git 再試".to_string()
      } else {
        format!("無法執行 git：{e}")
      }
    })?;
  if out.status.success() {
    Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
  } else {
    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let msg = if err.is_empty() { String::from_utf8_lossy(&out.stdout).trim().to_string() } else { err };
    Err(format!("git {}：{}", args.first().copied().unwrap_or(""), msg))
  }
}

fn git_available() -> bool {
  hidden(&mut Command::new("git")).arg("--version").output().map(|o| o.status.success()).unwrap_or(false)
}

fn in_repo(dir: &Path) -> bool {
  git(dir, &["rev-parse", "--is-inside-work-tree"]).map(|s| s == "true").unwrap_or(false)
}

fn upstream(dir: &Path) -> Option<String> {
  git(dir, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).ok().filter(|s| !s.is_empty())
}

fn origin(dir: &Path) -> Option<String> {
  git(dir, &["remote", "get-url", "origin"]).ok().filter(|s| !s.is_empty())
}

fn git_status_of(dir: &Path) -> Value {
  if !git_available() {
    return json!({ "git": false });
  }
  if !in_repo(dir) {
    return json!({ "git": true, "repo": false });
  }
  let mut branch = Value::Null;
  let mut ahead = 0i64;
  let mut behind = 0i64;
  let mut changes = 0usize;
  if let Ok(s) = git(dir, &["status", "--porcelain=v2", "--branch", "--", "."]) {
    for line in s.lines() {
      if let Some(b) = line.strip_prefix("# branch.head ") {
        branch = json!(b);
      } else if let Some(ab) = line.strip_prefix("# branch.ab ") {
        let mut it = ab.split_whitespace();
        ahead = it.next().and_then(|x| x.trim_start_matches('+').parse().ok()).unwrap_or(0);
        behind = it.next().and_then(|x| x.trim_start_matches('-').parse().ok()).unwrap_or(0);
      } else if !line.starts_with('#') && !line.is_empty() {
        changes += 1;
      }
    }
  }
  let last = git(dir, &["log", "-1", "--format=%ct%x09%s"]).ok().and_then(|s| {
    let (t, m) = s.split_once('\t')?;
    Some(json!({ "at": t.parse::<u64>().ok()? * 1000, "message": m }))
  });
  json!({
    "git": true, "repo": true, "branch": branch, "changes": changes,
    "ahead": ahead, "behind": behind,
    "upstream": upstream(dir), "remote": origin(dir), "last": last,
  })
}

fn commit_message() -> String {
  let host = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_default();
  if host.is_empty() { "Update lessons".into() } else { format!("Update lessons from {host}") }
}

/// Stages and commits everything in the library folder; false when there was nothing to commit.
fn commit(dir: &Path) -> Result<bool, String> {
  let _r = records();
  let _f = folders_lock();
  git(dir, &["add", "-A", "--", "."])?;
  if git(dir, &["diff", "--cached", "--quiet"]).is_ok() {
    return Ok(false);
  }
  git(dir, &["commit", "-m", &commit_message()])?;
  Ok(true)
}

/// Fetches, then rebases local commits on the upstream; on a conflict nothing changes.
fn pull(dir: &Path) -> Result<(), String> {
  let Some(up) = upstream(dir) else {
    return Err("這個分支還沒有追蹤遠端，先推送一次".into());
  };
  git(dir, &["fetch", "--quiet"])?;
  let _r = records();
  let _f = folders_lock();
  if let Err(e) = git(dir, &["rebase", "--autostash", &up]) {
    let _ = git(dir, &["rebase", "--abort"]);
    return Err(format!("合併時有衝突，已還原，沒有改動任何課程。{e}"));
  }
  Ok(())
}

fn push(dir: &Path) -> Result<(), String> {
  if upstream(dir).is_some() {
    git(dir, &["push", "--quiet"]).map(|_| ())
  } else if origin(dir).is_some() {
    git(dir, &["push", "--quiet", "-u", "origin", "HEAD"]).map(|_| ())
  } else {
    Err("還沒有設定遠端".into())
  }
}

/// Runs `f` in the library folder off the main thread and returns the git status after it.
/// `reload` tells every window to re-read lessons, for actions that can change them.
async fn on_library<F>(app: AppHandle, reload: bool, f: F) -> Result<Value, String>
where
  F: FnOnce(&Path) -> Result<Option<String>, String> + Send + 'static,
{
  let dir = library_dir(&app)?;
  let app2 = app.clone();
  tauri::async_runtime::spawn_blocking(move || {
    let res = f(&dir);
    if reload {
      emit_lesson(&app2, json!({ "id": "", "type": "changed" }));
      emit_lesson(&app2, json!({ "id": "", "type": "settings" }));
    }
    let mut st = git_status_of(&dir);
    match res {
      Ok(note) => {
        st["note"] = json!(note);
        Ok(st)
      }
      Err(e) => Err(e),
    }
  })
  .await
  .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn library_git_status(app: AppHandle) -> Result<Value, String> {
  on_library(app, false, |_| Ok(None)).await
}

#[tauri::command]
pub async fn library_git_init(app: AppHandle, remote: Option<String>) -> Result<Value, String> {
  on_library(app, false, move |dir| {
    if !in_repo(dir) {
      git(dir, &["init", "--quiet"])?;
    }
    let ignore = dir.join(".gitignore");
    if !ignore.exists() {
      fs::write(&ignore, "*.tmp\n").map_err(|e| e.to_string())?;
    }
    if let Some(url) = remote.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
      set_remote(dir, url)?;
    }
    commit(dir)?;
    Ok(Some("已建立 git 儲存庫".into()))
  })
  .await
}

fn set_remote(dir: &Path, url: &str) -> Result<(), String> {
  if url.starts_with('-') || url.chars().any(char::is_whitespace) {
    return Err("遠端網址格式不對".into());
  }
  if origin(dir).is_some() {
    git(dir, &["remote", "set-url", "origin", url])?;
  } else {
    git(dir, &["remote", "add", "origin", url])?;
  }
  Ok(())
}

#[tauri::command]
pub async fn library_git_remote(app: AppHandle, url: String) -> Result<Value, String> {
  on_library(app, false, move |dir| {
    set_remote(dir, url.trim())?;
    Ok(Some("已設定遠端".into()))
  })
  .await
}

#[tauri::command]
pub async fn library_git(app: AppHandle, action: String) -> Result<Value, String> {
  let reload = action == "pull" || action == "sync";
  on_library(app, reload, move |dir| {
    if !in_repo(dir) {
      return Err("課程資料夾還不是 git 儲存庫".into());
    }
    let note = match action.as_str() {
      "commit" => if commit(dir)? { "已提交" } else { "沒有新的變更" },
      "pull" => {
        commit(dir)?;
        pull(dir)?;
        "已拉取"
      }
      "push" => {
        commit(dir)?;
        push(dir)?;
        "已推送"
      }
      "sync" => {
        commit(dir)?;
        if upstream(dir).is_some() {
          pull(dir)?;
        }
        push(dir)?;
        "已同步"
      }
      _ => return Err(format!("unknown git action: {action}")),
    };
    Ok(Some(note.into()))
  })
  .await
}

// ---------- export / import ----------

const BUNDLE: &str = "unfold-lessons";

/// Writes the chosen lessons (all when `ids` is None) and their folders to one JSON file.
#[tauri::command]
pub fn export_lessons(app: AppHandle, path: String, ids: Option<Vec<String>>) -> Result<usize, String> {
  let lessons_dir = crate::lessons_dir(&app)?;
  let mut lessons = vec![];
  {
    let _r = records();
    for entry in fs::read_dir(&lessons_dir).map_err(|e| e.to_string())?.flatten() {
      let p = entry.path();
      if p.extension().and_then(|e| e.to_str()) != Some("json") {
        continue;
      }
      let Ok(raw) = fs::read_to_string(&p) else { continue };
      let Ok(rec) = serde_json::from_str::<Value>(&raw) else { continue };
      let id = rec["id"].as_str().unwrap_or_default().to_string();
      if ids.as_ref().is_none_or(|w| w.contains(&id)) {
        lessons.push(rec);
      }
    }
  }
  if lessons.is_empty() {
    return Err("沒有可以匯出的課程".into());
  }
  lessons.sort_by_key(|r| r["createdAt"].as_u64().unwrap_or(0));
  let used: Vec<&str> = lessons.iter().filter_map(|r| r["folderId"].as_str()).collect();
  let folders: Vec<Value> = crate::list_folders(app.clone())?
    .into_iter()
    .filter(|f| f["id"].as_str().is_some_and(|id| used.contains(&id)))
    .collect();
  let n = lessons.len();
  let bundle = json!({
    "format": BUNDLE, "version": 1, "exportedAt": crate::now_ms() as u64,
    "folders": folders, "lessons": lessons,
  });
  fs::write(&path, serde_json::to_vec_pretty(&bundle).map_err(|e| e.to_string())?)
    .map_err(|e| format!("無法寫入檔案：{e}"))?;
  Ok(n)
}

/// The learning-portfolio report saved last, so the app can open it (and nothing else) afterwards.
static LAST_REPORT: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Writes the learning-portfolio report the app built (an .html file the learner picked in the save dialog).
#[tauri::command]
pub fn save_report(path: String, html: String) -> Result<(), String> {
  let p = PathBuf::from(&path);
  let ext = p.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase());
  if !matches!(ext.as_deref(), Some("html" | "htm")) {
    return Err("學習歷程只能存成 .html 檔".into());
  }
  fs::write(&p, html).map_err(|e| format!("無法寫入檔案：{e}"))?;
  *LAST_REPORT.lock().unwrap_or_else(|e| e.into_inner()) = Some(p);
  Ok(())
}

/// Opens the report saved last in the default browser, where it can be filled in and printed to PDF.
#[tauri::command]
pub fn open_report() -> Result<(), String> {
  let p = LAST_REPORT.lock().unwrap_or_else(|e| e.into_inner()).clone().ok_or("還沒有匯出學習歷程")?;
  if !p.is_file() {
    return Err("找不到剛才匯出的檔案".into());
  }
  #[cfg(windows)]
  let r = Command::new("explorer").arg(&p).spawn();
  #[cfg(target_os = "macos")]
  let r = Command::new("open").arg(&p).spawn();
  #[cfg(all(unix, not(target_os = "macos")))]
  let r = Command::new("xdg-open").arg(&p).spawn();
  r.map(|_| ()).map_err(|e| format!("無法開啟檔案：{e}"))
}

fn valid_id(id: &str) -> bool {
  !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// Adds the lessons from a bundle (or a single lesson file). A lesson already here unchanged is
/// skipped; one that differs is kept as a copy under a new id.
#[tauri::command]
pub fn import_lessons(app: AppHandle, path: String) -> Result<Value, String> {
  let raw = fs::read_to_string(&path).map_err(|e| format!("無法讀取檔案：{e}"))?;
  let v: Value = serde_json::from_str(&raw).map_err(|_| "這不是 Unfold 的課程檔".to_string())?;
  let (lessons, folders) = if v["format"] == BUNDLE {
    (v["lessons"].as_array().cloned().unwrap_or_default(), v["folders"].as_array().cloned().unwrap_or_default())
  } else if v["id"].is_string() && v["question"].is_string() {
    (vec![v.clone()], vec![])
  } else {
    return Err("這不是 Unfold 的課程檔".into());
  };

  {
    let _f = folders_lock();
    let mut list = crate::read_folders_unlocked(&app)?;
    let before = list.len();
    for f in folders {
      if f["id"].as_str().is_some_and(valid_id) && f["name"].is_string() && !list.iter().any(|x| x["id"] == f["id"]) {
        list.push(f);
      }
    }
    if list.len() != before {
      crate::write_folders_unlocked(&app, &list)?;
    }
  }

  let (mut added, mut skipped) = (0usize, 0usize);
  let _r = records();
  for mut rec in lessons {
    let Some(id) = rec["id"].as_str().filter(|s| valid_id(s)).map(String::from) else {
      skipped += 1;
      continue;
    };
    if !rec["question"].is_string() {
      skipped += 1;
      continue;
    }
    // A generation that was running where this came from is not running here.
    if rec["status"] == "generating" {
      rec["status"] = json!("error");
      rec["error"] = json!("匯出時還在生成");
    }
    if rec["pending"]["status"] == "generating" {
      rec["pending"]["status"] = json!("error");
      rec["pending"]["error"] = json!("匯出時還在生成");
    }
    let mut new_id = id.clone();
    if let Ok(existing) = crate::read_record(&app, &id) {
      if existing == rec {
        skipped += 1;
        continue;
      }
      let mut n = 2;
      loop {
        new_id = format!("{id}-{n}");
        if !crate::lessons_dir(&app)?.join(format!("{new_id}.json")).exists() {
          break;
        }
        n += 1;
      }
      rec["id"] = json!(new_id);
    }
    crate::write_record(&app, &new_id, &rec)?;
    added += 1;
  }
  drop(_r);
  emit_lesson(&app, json!({ "id": "", "type": "changed" }));
  Ok(json!({ "added": added, "skipped": skipped }))
}

#[cfg(test)]
mod tests {
  use super::*;

  fn scratch(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("unfold-lib-{name}-{}", crate::now_ms()));
    fs::create_dir_all(&d).unwrap();
    d
  }

  fn lesson(dir: &Path, id: &str, step: u32) {
    fs::create_dir_all(dir.join("lessons")).unwrap();
    let v = json!({ "id": id, "question": "q", "createdAt": 1, "step": step });
    fs::write(dir.join("lessons").join(format!("{id}.json")), serde_json::to_vec_pretty(&v).unwrap()).unwrap();
  }

  #[test]
  fn merge_never_overwrites() {
    let a = scratch("ma");
    let b = scratch("mb");
    lesson(&a, "one", 1);
    lesson(&a, "two", 1);
    lesson(&b, "two", 9);
    fs::write(a.join("folders.json"), r#"[{"id":"f-1","name":"A"},{"id":"f-2","name":"B"}]"#).unwrap();
    fs::write(b.join("folders.json"), r#"[{"id":"f-2","name":"B2"}]"#).unwrap();
    assert_eq!(merge_into(&a, &b).unwrap(), 1);
    let two: Value = serde_json::from_str(&fs::read_to_string(b.join("lessons/two.json")).unwrap()).unwrap();
    assert_eq!(two["step"], 9);
    let f: Value = serde_json::from_str(&fs::read_to_string(b.join("folders.json")).unwrap()).unwrap();
    assert_eq!(f.as_array().unwrap().len(), 2);
    assert_eq!(f[0]["name"], "B2");
    let _ = fs::remove_dir_all(a);
    let _ = fs::remove_dir_all(b);
  }

  #[test]
  fn sync_between_two_machines() {
    let root = scratch("git");
    let bare = root.join("remote.git");
    git(&root, &["init", "--bare", "--quiet", bare.to_str().unwrap()]).unwrap();

    let a = root.join("a");
    fs::create_dir_all(&a).unwrap();
    git(&a, &["init", "--quiet"]).unwrap();
    lesson(&a, "x", 0);
    set_remote(&a, bare.to_str().unwrap()).unwrap();
    assert!(commit(&a).unwrap());
    assert!(!commit(&a).unwrap());
    push(&a).unwrap();
    assert!(upstream(&a).is_some());

    git(&root, &["clone", "--quiet", bare.to_str().unwrap(), "c"]).unwrap();
    let c = root.join("c");
    assert!(c.join("lessons/x.json").exists());
    lesson(&c, "y", 0);
    commit(&c).unwrap();
    push(&c).unwrap();

    lesson(&a, "x", 3);
    commit(&a).unwrap();
    pull(&a).unwrap();
    assert!(a.join("lessons/y.json").exists());
    push(&a).unwrap();
    let st = git_status_of(&a);
    assert_eq!((st["ahead"].as_i64(), st["behind"].as_i64(), st["changes"].as_u64()), (Some(0), Some(0), Some(0)));

    // Both edit the same lesson: the pull gives up and leaves A as it was.
    pull(&c).unwrap();
    lesson(&c, "x", 7);
    commit(&c).unwrap();
    push(&c).unwrap();
    lesson(&a, "x", 5);
    commit(&a).unwrap();
    let err = pull(&a).unwrap_err();
    assert!(err.contains("衝突"), "{err}");
    let x: Value = serde_json::from_str(&fs::read_to_string(a.join("lessons/x.json")).unwrap()).unwrap();
    assert_eq!(x["step"], 5);
    assert!(!a.join(".git/rebase-merge").exists() && !a.join(".git/rebase-apply").exists());
    assert_eq!(git_status_of(&a)["changes"], 0);
    let _ = fs::remove_dir_all(root);
  }
}
