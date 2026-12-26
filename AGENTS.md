# AGENTS.md — Build Artifact & Disk Footprint Rules

- **Minimize local build artifacts (disk space over debuggability):** Do not enable `debug`, `incremental`, or `.pdb` generation in `app/src-tauri/Cargo.toml` or `.cargo/config.toml`. Rely on global Cargo/`mbx` settings (`debug = false`, `incremental = false`, `strip = "symbols"`, `build_script_execution = false`, `_LINK_=/DEBUG:NONE`).
- **No unmanaged `target/` bloat:** Keep `app/src-tauri/target` managed by `mbx` so stale hashed artifacts are auto-pruned, and avoid keeping duplicate `debug` + `release` trees after tasks finish.
- **No stale frontend build caches:** Clean temporary `dist/` / bundle outputs when no longer needed.
