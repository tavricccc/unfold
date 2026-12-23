//! What the learner adds to a lesson record: quiz answers, the review schedule, side notes and
//! retellings. Notes and retellings name the part they belong to (`part`), so they move with it.
//!
//! Both are filed by where their quiz sits: `quiz["<chapter>-<version>"][<question id>]`, and the
//! same for `review`. Deleting or rewriting a chapter moves those places, so whatever changes the
//! chapters has to move the answers along (`delete_part`, `replaced`).

use serde_json::{json, Map, Value};
use std::collections::HashMap;

/// Records filed by "<chapter>-<version>".
const FILED: [&str; 2] = ["quiz", "review"];

/// One chapter as src/chapters.ts reads it, reduced to who wrote what.
struct Chapter {
  /// the part that opened it (0 = the lesson, then each entry of `more`)
  part: usize,
  /// per version of its visuals: the part that wrote it
  versions: Vec<usize>,
  /// per version: the chapter step it starts at
  from: Vec<usize>,
  steps: usize,
}

impl Chapter {
  fn push(&mut self, part: usize, from: usize) {
    self.versions.push(part);
    self.from.push(from);
  }

  fn add_steps(&mut self, part: usize, steps: &Value) {
    for st in steps.as_array().into_iter().flatten() {
      let mut starts = self.from.clone();
      starts.sort_unstable();
      starts.dedup();
      let reuses = st["reuseScene"].as_u64().is_some_and(|k| (k as usize) < starts.len());
      if st["scene"].is_object() || reuses {
        self.push(part, self.steps);
      }
      self.steps += 1;
    }
  }
}

fn is_chapter(part: &Value) -> bool {
  part["mode"].as_str().unwrap_or("chapter") == "chapter"
}

/// Mirrors chaptersOf in src/chapters.ts: the same chapters and versions, in the same order.
fn layout(rec: &Value) -> Vec<Chapter> {
  let mut out: Vec<Chapter> = vec![];
  if !rec["lesson"].is_object() {
    return out;
  }
  let open = |part: usize, lesson: &Value| {
    let mut ch = Chapter { part, versions: vec![], from: vec![], steps: 0 };
    if lesson["widget"].is_object() && !lesson["steps"][0]["scene"].is_object() {
      ch.push(part, 0);
    }
    ch.add_steps(part, &lesson["steps"]);
    ch
  };
  out.push(open(0, &rec["lesson"]));
  for (i, p) in rec["more"].as_array().into_iter().flatten().enumerate() {
    let part = i + 1;
    if is_chapter(p) {
      if p["lesson"].is_object() {
        out.push(open(part, &p["lesson"]));
      }
      continue;
    }
    if p["mode"] != "extend" || p["steps"].as_array().is_none_or(|s| s.is_empty()) {
      continue;
    }
    let last = out.len() - 1;
    let ch = &mut out[p["at"].as_u64().map_or(last, |a| (a as usize).min(last))];
    if p["edited"].is_object() {
      let from = ch.from.last().copied().unwrap_or(0);
      ch.push(part, from);
    } else if p["widget"].is_object() {
      ch.push(part, 0);
    }
    ch.add_steps(part, &p["steps"]);
  }
  out
}

/// Each version's place, by the part that wrote it and its order among that part's versions.
fn places(chapters: &[Chapter]) -> HashMap<(usize, usize), String> {
  let mut out = HashMap::new();
  let mut seen: HashMap<usize, usize> = HashMap::new();
  for (c, ch) in chapters.iter().enumerate() {
    for (v, part) in ch.versions.iter().enumerate() {
      let nth = seen.entry(*part).or_default();
      out.insert((*part, *nth), format!("{c}-{v}"));
      *nth += 1;
    }
  }
  out
}

/// Re-files answers after the chapters changed. `moved` says which part each old part is now;
/// None when it is gone or rewritten, and its answers go with it.
fn refile(rec: &mut Value, before: &[Chapter], moved: impl Fn(usize) -> Option<usize>) {
  let now = places(&layout(rec));
  let mut to: HashMap<String, String> = HashMap::new();
  for ((part, nth), old) in places(before) {
    if let Some(new) = moved(part).and_then(|p| now.get(&(p, nth))) {
      to.insert(old, new.clone());
    }
  }
  for field in FILED {
    if let Some(filed) = rec[field].as_object_mut() {
      *filed = std::mem::take(filed).into_iter().filter_map(|(k, v)| to.get(&k).map(|n| (n.clone(), v))).collect();
    }
  }
}

/// Moves notes and retellings with their parts; those whose part is gone (`moved` gives None) go too.
fn move_asides(rec: &mut Value, field: &str, moved: impl Fn(usize) -> Option<usize>) {
  let Some(list) = rec[field].as_array_mut() else { return };
  list.retain_mut(|n| match n["part"].as_u64().and_then(|p| moved(p as usize)) {
    Some(p) => {
      n["part"] = json!(p);
      true
    }
    None => false,
  });
}

fn find_aside<'a>(rec: &'a mut Value, field: &str, id: &str) -> Option<&'a mut Value> {
  rec[field].as_array_mut()?.iter_mut().find(|n| n["id"] == id)
}

fn push_to(rec: &mut Value, field: &str, item: Value) {
  match rec[field].as_array_mut() {
    Some(list) => list.push(item),
    None => rec[field] = json!([item]),
  }
}

/// Adds a mark or side note, or replaces the one with the same id without touching what was asked in it.
pub fn save_note(rec: &mut Value, mut note: Value) -> Result<(), String> {
  let id = note["id"].as_str().filter(|s| !s.is_empty()).ok_or("旁註沒有編號")?.to_string();
  if note["quote"].as_str().is_none_or(|q| q.trim().is_empty()) || !note["part"].is_u64() || !note["k"].is_u64() {
    return Err("旁註沒有對到課文".into());
  }
  if let Some(o) = note.as_object_mut() {
    o.remove("talk");
  }
  match find_aside(rec, "notes", &id) {
    Some(old) => {
      if old["talk"].is_array() {
        note["talk"] = old["talk"].clone();
      }
      *old = note;
    }
    None => push_to(rec, "notes", note),
  }
  Ok(())
}

pub fn has_note(rec: &Value, id: &str) -> bool {
  rec["notes"].as_array().is_some_and(|l| l.iter().any(|n| n["id"] == id))
}

/// Files an answer in its side note; false when the learner deleted the note meanwhile.
pub fn add_turn(rec: &mut Value, id: &str, turn: Value) -> bool {
  let Some(note) = find_aside(rec, "notes", id) else { return false };
  push_to(note, "talk", turn);
  true
}

pub fn add_retell(rec: &mut Value, retell: Value) {
  push_to(rec, "retells", retell);
}

pub fn remove_aside(rec: &mut Value, field: &str, id: &str) {
  if let Some(list) = rec[field].as_array_mut() {
    list.retain(|n| n["id"] != id);
  }
}

pub fn keep_retell(rec: &mut Value, id: &str, kept: bool) -> Result<(), String> {
  let r = find_aside(rec, "retells", id).ok_or("找不到這次的複述")?;
  r["kept"] = json!(kept);
  Ok(())
}

/// The kept retellings of a lesson as the home screen shows them: the latest sketch of each.
pub fn models(rec: &Value) -> Vec<Value> {
  let kept = rec["retells"].as_array().into_iter().flatten().filter(|r| r["kept"] == true);
  kept
    .filter_map(|r| {
      let sketch = r["sketches"].as_array()?.last()?;
      let title = sketch["title"].as_str().filter(|t| !t.trim().is_empty()).or(rec["lesson"]["title"].as_str()).unwrap_or("");
      Some(json!({ "lesson": rec["id"], "retell": r["id"], "title": title, "at": r["at"], "sketch": sketch }))
    })
    .collect()
}

/// Removes a follow-up (1-based). Removing a chapter also removes the replies given inside it, and
/// moves the later chapters' names, replies and answers down with them.
pub fn delete_part(rec: &mut Value, part: usize) -> Result<(), String> {
  let before = layout(rec);
  let more = rec["more"].as_array().cloned().ok_or("沒有可以撤銷的追問")?;
  if part == 0 || part > more.len() {
    return Err("找不到這個追問".into());
  }
  let chapter = before.iter().position(|ch| ch.part == part);
  let mut new_part: HashMap<usize, usize> = HashMap::from([(0, 0)]);
  let mut kept: Vec<Value> = vec![];
  for (i, mut p) in more.into_iter().enumerate() {
    let mut gone = i + 1 == part;
    if let (Some(c), false, Some(at)) = (chapter, is_chapter(&p), p["at"].as_u64()) {
      gone |= at as usize == c;
      if at as usize > c {
        p["at"] = json!(at - 1);
      }
    }
    if !gone {
      kept.push(p);
      new_part.insert(i + 1, kept.len());
    }
  }
  rec["more"] = json!(kept);
  if let Some(c) = chapter {
    if let Some(names) = rec["names"].as_object_mut() {
      *names = std::mem::take(names)
        .into_iter()
        .filter_map(|(k, v)| match k.parse::<usize>() {
          Ok(n) if n == c => None,
          Ok(n) if n > c => Some(((n - 1).to_string(), v)),
          _ => Some((k, v)),
        })
        .collect();
    }
    match rec["pending"]["at"].as_u64() {
      Some(at) if at as usize == c => {
        rec.as_object_mut().map(|o| o.remove("pending"));
      }
      Some(at) if at as usize > c => rec["pending"]["at"] = json!(at - 1),
      _ => {}
    }
  }
  refile(rec, &before, |p| new_part.get(&p).copied());
  // an answer that failed beside the lesson may belong to what was just removed
  if !rec["pending"]["note"].is_null() || !rec["pending"]["retell"].is_null() {
    rec.as_object_mut().map(|o| o.remove("pending"));
  }
  for field in ["notes", "retells"] {
    move_asides(rec, field, |p| new_part.get(&p).copied());
  }
  Ok(())
}

/// Puts a rewritten chapter in its place (0 = the lesson). Its questions are new, so answers to the
/// old ones are dropped; answers in the rest of the lesson stay with their questions.
pub fn replace_chapter(rec: &mut Value, part: usize, lesson: &Value) {
  let before = layout(rec);
  if part == 0 {
    rec["lesson"] = lesson.clone();
  } else if let Some(slot) = rec["more"].as_array_mut().and_then(|m| m.get_mut(part - 1)) {
    slot["lesson"] = lesson.clone();
    slot["suggestions"] = lesson["suggestions"].clone();
  }
  refile(rec, &before, |p| (p != part).then_some(p));
  // the marked words are gone, but what the learner told back is still theirs
  move_asides(rec, "notes", |p| (p != part).then_some(p));
}

/// Files how a review of one question went.
pub fn set_review(rec: &mut Value, scene_key: &str, question: &str, entry: Value) {
  if !rec["review"].is_object() {
    rec["review"] = json!({});
  }
  if !rec["review"][scene_key].is_object() {
    rec["review"][scene_key] = json!({});
  }
  rec["review"][scene_key][question] = entry;
}

/// What the review needs of a lesson, or None when no quiz was answered in it: the same record
/// without what only playing it needs, so a whole library can be read at once.
pub fn review_record(rec: &Value) -> Option<Value> {
  if !rec["lesson"].is_object() || rec["quiz"].as_object().is_none_or(|q| q.is_empty()) {
    return None;
  }
  let mut out = Map::new();
  let keep = ["id", "question", "status", "createdAt", "step", "customTitle", "course", "names", "lesson", "more", "quiz", "review"];
  for k in keep {
    if !rec[k].is_null() {
      out.insert(k.into(), rec[k].clone());
    }
  }
  let mut out = Value::Object(out);
  slim_lesson(&mut out["lesson"]);
  for p in out["more"].as_array_mut().into_iter().flatten() {
    if p["lesson"].is_object() {
      slim_lesson(&mut p["lesson"]);
    }
    slim_part(p, "edited");
  }
  Some(out)
}

fn slim_lesson(v: &mut Value) {
  slim_part(v, "widget");
}

/// Slims the visual under `key`, the one under `widget`, and each step's scene.
fn slim_part(v: &mut Value, key: &str) {
  for k in [key, "widget"] {
    if let Some(w) = v.get_mut(k) {
      slim_widget(w);
    }
  }
  for st in v.get_mut("steps").and_then(Value::as_array_mut).into_iter().flatten() {
    if let Some(w) = st.get_mut("scene") {
      slim_widget(w);
    }
  }
}

/// Quizzes stay whole, and so do passages (shown beside their quiz); others keep only their kind.
fn slim_widget(w: &mut Value) {
  if w.is_object() && w["kind"] != "quiz" && w["kind"] != "passage" {
    *w = json!({ "kind": w["kind"] });
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn quiz() -> Value {
    json!({ "kind": "quiz", "quiz": { "questions": [{ "id": "q1", "prompt": "?" }] } })
  }
  fn html() -> Value {
    json!({ "kind": "html", "html": "<p>big</p>" })
  }
  /// a chapter with a picture, then a quiz (version 1)
  fn lesson() -> Value {
    json!({ "title": "t", "steps": [{ "text": "a", "scene": html() }, { "text": "b", "scene": quiz() }] })
  }
  fn record() -> Value {
    json!({
      "id": "L", "question": "?", "status": "ready", "step": 0, "lesson": lesson(), "session": "s",
      "more": [
        { "mode": "extend", "at": 0, "steps": [{ "text": "c", "scene": quiz() }] },
        { "mode": "chapter", "lesson": lesson() },
        { "mode": "text", "at": 1, "text": "reply in chapter 2" },
        { "mode": "chapter", "lesson": lesson() },
        { "mode": "text", "at": 2, "text": "reply in chapter 3" },
        { "mode": "extend", "at": 0, "steps": [{ "text": "d", "reuseScene": 1 }] },
      ],
      "names": { "1": "two", "2": "three" },
      "quiz": { "0-1": "first", "0-2": "extended", "0-3": "again", "1-1": "second", "2-1": "third" },
      "review": { "2-1": "third" },
    })
  }

  #[test]
  fn deleting_a_chapter_moves_later_answers_names_and_replies() {
    let mut r = record();
    delete_part(&mut r, 2).unwrap();
    assert_eq!(r["quiz"], json!({ "0-1": "first", "0-2": "extended", "0-3": "again", "1-1": "third" }));
    assert_eq!(r["review"], json!({ "1-1": "third" }));
    assert_eq!(r["names"], json!({ "1": "three" }));
    assert_eq!(r["more"].as_array().unwrap().len(), 4);
    assert_eq!(r["more"][2]["text"], "reply in chapter 3");
    assert_eq!(r["more"][2]["at"], 1);
  }

  #[test]
  fn deleting_an_extension_moves_later_scenes_of_its_chapter() {
    let mut r = record();
    delete_part(&mut r, 1).unwrap();
    assert_eq!(r["quiz"], json!({ "0-1": "first", "0-2": "again", "1-1": "second", "2-1": "third" }));
    assert_eq!(r["names"], json!({ "1": "two", "2": "three" }));
  }

  #[test]
  fn deleting_a_missing_part_fails() {
    let mut r = record();
    assert!(delete_part(&mut r, 0).is_err());
    assert!(delete_part(&mut r, 9).is_err());
    assert_eq!(r, record());
  }

  #[test]
  fn a_rewritten_chapter_drops_only_its_own_answers() {
    let mut r = record();
    let one_scene = json!({ "title": "new", "suggestions": ["s"], "steps": [{ "text": "a", "scene": quiz() }] });
    replace_chapter(&mut r, 0, &one_scene);
    // the extension's quiz was version 2 and is now version 1
    assert_eq!(r["quiz"]["0-1"], "extended");
    assert!(r["quiz"].get("0-0").is_none());
    assert_eq!(r["quiz"]["1-1"], "second");
    let mut r = record();
    replace_chapter(&mut r, 4, &one_scene);
    assert_eq!(r["more"][3]["suggestions"], json!(["s"]));
    assert_eq!(r["quiz"], json!({ "0-1": "first", "0-2": "extended", "0-3": "again", "1-1": "second" }));
    assert_eq!(r["review"], json!({}));
  }

  #[test]
  fn review_records_keep_quizzes_and_drop_the_rest() {
    let r = review_record(&record()).unwrap();
    assert_eq!(r["lesson"]["steps"][0]["scene"], json!({ "kind": "html" }));
    assert_eq!(r["lesson"]["steps"][1]["scene"], quiz());
    assert_eq!(r["more"][1]["lesson"]["steps"][1]["scene"], quiz());
    assert!(r.get("session").is_none());
    let mut unanswered = record();
    unanswered["quiz"] = json!({});
    assert!(review_record(&unanswered).is_none());
  }

  #[test]
  fn notes_and_retellings_follow_their_part() {
    let mut r = record();
    r["notes"] = json!([{ "id": "a", "part": 0 }, { "id": "b", "part": 2 }, { "id": "c", "part": 3 }, { "id": "d", "part": 4 }]);
    r["retells"] = json!([{ "id": "x", "part": 2 }, { "id": "y", "part": 4 }]);
    // chapter 2 (part 2) goes, and the reply inside it (part 3) with it
    delete_part(&mut r, 2).unwrap();
    assert_eq!(r["notes"], json!([{ "id": "a", "part": 0 }, { "id": "d", "part": 2 }]));
    assert_eq!(r["retells"], json!([{ "id": "y", "part": 2 }]));
    replace_chapter(&mut r, 2, &lesson());
    assert_eq!(r["notes"], json!([{ "id": "a", "part": 0 }]));
    assert_eq!(r["retells"], json!([{ "id": "y", "part": 2 }]));
  }

  #[test]
  fn saving_a_note_again_keeps_what_was_asked() {
    let mut r = json!({});
    let note = json!({ "id": "n", "part": 0, "k": 1, "quote": "光" });
    save_note(&mut r, note.clone()).unwrap();
    assert!(add_turn(&mut r, "n", json!({ "q": "?", "a": "!" })));
    assert!(!add_turn(&mut r, "gone", json!({})));
    save_note(&mut r, note).unwrap();
    assert_eq!(r["notes"][0]["talk"][0]["a"], "!");
    assert!(save_note(&mut r, json!({ "id": "m", "part": 0, "k": 0, "quote": " " })).is_err());
    remove_aside(&mut r, "notes", "n");
    assert_eq!(r["notes"], json!([]));
  }

  #[test]
  fn only_kept_retellings_are_mental_models() {
    let mut r = json!({ "id": "L", "lesson": { "title": "t" } });
    add_retell(&mut r, json!({ "id": "a", "at": 1, "sketches": [{ "svg": "mine" }, { "svg": "fixed", "title": "T" }] }));
    add_retell(&mut r, json!({ "id": "b", "at": 2, "sketches": [{ "svg": "other" }] }));
    assert!(models(&r).is_empty());
    keep_retell(&mut r, "a", true).unwrap();
    assert!(keep_retell(&mut r, "z", true).is_err());
    assert_eq!(models(&r), vec![json!({ "lesson": "L", "retell": "a", "title": "T", "at": 1, "sketch": { "svg": "fixed", "title": "T" } })]);
  }

  #[test]
  fn reviews_are_filed_beside_each_other() {
    let mut r = json!({});
    set_review(&mut r, "0-1", "q1", json!(1));
    set_review(&mut r, "0-1", "q2", json!(2));
    assert_eq!(r["review"], json!({ "0-1": { "q1": 1, "q2": 2 } }));
  }
}
