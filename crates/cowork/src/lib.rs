use cr_core::{CoreError, Result, ToolDefinition};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileEntry {
    pub path: String,
    pub is_dir: bool,
    pub size_bytes: u64,
}

#[derive(Debug, Clone)]
pub struct CoworkExecutor {
    workspace_root: PathBuf,
}

impl CoworkExecutor {
    pub fn new(workspace_root: impl AsRef<Path>) -> Self {
        Self {
            workspace_root: workspace_root.as_ref().to_path_buf(),
        }
    }

    pub fn workspace_root(&self) -> &Path {
        &self.workspace_root
    }

    /// Resolves a relative or absolute path safely inside the workspace root,
    /// blocking `..` traversal, external absolute paths, and symlink escapes
    /// (including symlinks to external directories and dangling symlinks).
    pub fn resolve_path(&self, raw: &str) -> Result<PathBuf> {
        let root_base = if self.workspace_root.is_absolute() {
            self.workspace_root.clone()
        } else {
            std::env::current_dir()?.join(&self.workspace_root)
        };
        let root_canon = canonicalize_allowing_nonexistent(&root_base, 0)?;

        let p = Path::new(raw);
        let candidate = if p.is_absolute() {
            p.to_path_buf()
        } else {
            root_canon.join(p)
        };

        let resolved = canonicalize_allowing_nonexistent(&candidate, 0)?;

        if !resolved.starts_with(&root_canon) {
            return Err(CoreError::Permission(format!(
                "Path '{}' escapes active workspace '{}'",
                raw,
                self.workspace_root.display()
            )));
        }

        Ok(resolved)
    }

    pub fn list_files(&self, subdir: Option<&str>, max_depth: usize) -> Result<Vec<FileEntry>> {
        let root_canon = fs::canonicalize(&self.workspace_root)
            .unwrap_or_else(|_| self.workspace_root.clone());
        let root = match subdir {
            Some(s) if !s.trim().is_empty() => self.resolve_path(s)?,
            _ => root_canon.clone(),
        };

        let mut out = Vec::new();
        for entry in WalkDir::new(&root)
            .max_depth(max_depth.clamp(1, 8))
            .into_iter()
            .filter_entry(|e| {
                let name = e.file_name().to_string_lossy();
                name != ".git" && name != "node_modules" && name != "target"
            })
            .flatten()
        {
            if entry.path() == root {
                continue;
            }
            let rel = entry
                .path()
                .strip_prefix(&root_canon)
                .or_else(|_| entry.path().strip_prefix(&self.workspace_root))
                .unwrap_or(entry.path())
                .to_string_lossy()
                .to_string();
            let meta = entry.metadata().ok();
            out.push(FileEntry {
                path: rel,
                is_dir: entry.file_type().is_dir(),
                size_bytes: meta.map(|m| m.len()).unwrap_or(0),
            });
            if out.len() >= 300 {
                break;
            }
        }
        out.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(out)
    }

    pub fn read_file(
        &self,
        path: &str,
        start_line: Option<usize>,
        end_line: Option<usize>,
    ) -> Result<String> {
        let full = self.resolve_path(path)?;
        let content = fs::read_to_string(&full)?;
        let lines: Vec<&str> = content.lines().collect();
        let start = start_line.unwrap_or(1).max(1);
        let end = end_line.unwrap_or(lines.len()).min(lines.len());
        if start > lines.len() || start > end {
            return Ok(String::new());
        }
        let mut out = String::new();
        for (i, line) in lines[start - 1..end].iter().enumerate() {
            out.push_str(&format!("{:>5} | {}\n", start + i, line));
            if out.len() > 48_000 {
                out.push_str("\n... [truncated at 48KB] ...\n");
                break;
            }
        }
        Ok(out)
    }

    pub fn read_raw_optional(&self, path: &str) -> Result<Option<String>> {
        let full = self.resolve_path(path)?;
        if !full.exists() {
            return Ok(None);
        }
        Ok(Some(fs::read_to_string(&full)?))
    }

    pub fn write_file(&self, path: &str, content: &str) -> Result<String> {
        let full = self.resolve_path(path)?;
        if let Some(parent) = full.parent()
            && !parent.as_os_str().is_empty()
        {
            fs::create_dir_all(parent)?;
        }
        let existed = full.exists();
        fs::write(&full, content)?;
        Ok(format!(
            "{} '{}' ({} bytes)",
            if existed { "Updated" } else { "Created" },
            full.display(),
            content.len()
        ))
    }

    pub fn edit_file(&self, path: &str, target: &str, replacement: &str) -> Result<String> {
        if target.is_empty() {
            return Err(CoreError::Tool(
                "Target snippet must not be empty".into(),
            ));
        }
        let full = self.resolve_path(path)?;
        let original = fs::read_to_string(&full)?;
        let count = original.matches(target).count();
        if count == 0 {
            return Err(CoreError::Tool(format!(
                "Target snippet not found in '{}'",
                path
            )));
        }
        let updated = original.replace(target, replacement);
        fs::write(&full, &updated)?;
        Ok(format!(
            "Replaced {count} occurrence(s) in '{}'",
            full.display()
        ))
    }

    pub fn search_files(&self, pattern: &str, subdir: Option<&str>) -> Result<String> {
        let re = Regex::new(pattern)
            .map_err(|e| CoreError::Tool(format!("invalid regex '{pattern}': {e}")))?;
        let root_canon = fs::canonicalize(&self.workspace_root)
            .unwrap_or_else(|_| self.workspace_root.clone());
        let root = match subdir {
            Some(s) if !s.trim().is_empty() => self.resolve_path(s)?,
            _ => root_canon.clone(),
        };

        let mut matches = Vec::new();
        for entry in WalkDir::new(&root)
            .max_depth(8)
            .into_iter()
            .filter_entry(|e| {
                let name = e.file_name().to_string_lossy();
                name != ".git" && name != "node_modules" && name != "target"
            })
            .flatten()
        {
            if !entry.file_type().is_file() {
                continue;
            }
            if entry.metadata().map(|m| m.len()).unwrap_or(0) > 1_000_000 {
                continue;
            }
            let Ok(text) = fs::read_to_string(entry.path()) else {
                continue;
            };
            let rel = entry
                .path()
                .strip_prefix(&root_canon)
                .or_else(|_| entry.path().strip_prefix(&self.workspace_root))
                .unwrap_or(entry.path())
                .to_string_lossy();
            for (idx, line) in text.lines().enumerate() {
                if re.is_match(line) {
                    matches.push(format!("{}:{}: {}", rel, idx + 1, line.trim()));
                    if matches.len() >= 100 {
                        break;
                    }
                }
            }
            if matches.len() >= 100 {
                break;
            }
        }
        if matches.is_empty() {
            Ok("No matches found.".into())
        } else {
            Ok(matches.join("\n"))
        }
    }

    pub async fn run_command(&self, command: &str, timeout_secs: u64) -> Result<String> {
        inspect_command_policy(command)?;
        let effective_timeout = timeout_secs.clamp(5, 180);
        let mut cmd = Command::new("/bin/zsh");
        cmd.arg("-lc")
            .arg(command)
            .current_dir(&self.workspace_root)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        {
            cmd.process_group(0);
        }
        let child = cmd.spawn()?;
        #[cfg(unix)]
        let mut pg_guard = ProcessGroupGuard::new(child.id());

        let wait_res = tokio::time::timeout(
            Duration::from_secs(effective_timeout),
            child.wait_with_output(),
        )
        .await;

        let output = match wait_res {
            Ok(Ok(output)) => {
                #[cfg(unix)]
                pg_guard.disarm();
                output
            }
            Ok(Err(e)) => return Err(e.into()),
            Err(_) => {
                return Err(CoreError::Tool(format!(
                    "Command timed out after {effective_timeout}s"
                )));
            }
        };

        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let code = output.status.code().unwrap_or(-1);

        let mut combined = format!("Exit code: {code}\n");
        if !stdout.is_empty() {
            combined.push_str("--- STDOUT ---\n");
            combined.push_str(&stdout.chars().take(24_000).collect::<String>());
            combined.push('\n');
        }
        if !stderr.is_empty() {
            combined.push_str("--- STDERR ---\n");
            combined.push_str(&stderr.chars().take(12_000).collect::<String>());
            combined.push('\n');
        }
        Ok(combined)
    }
}

#[cfg(unix)]
struct ProcessGroupGuard {
    pgid: Option<u32>,
}

#[cfg(unix)]
impl ProcessGroupGuard {
    fn new(pgid: Option<u32>) -> Self {
        Self { pgid }
    }

    fn disarm(&mut self) {
        self.pgid = None;
    }
}

#[cfg(unix)]
impl Drop for ProcessGroupGuard {
    fn drop(&mut self) {
        if let Some(pgid) = self.pgid.take()
            && pgid > 0
        {
            let target = format!("-{pgid}");
            let _ = std::process::Command::new("/bin/kill")
                .args(["-KILL", "--", &target])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
}

fn normalize_lexical(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::ParentDir => {
                if matches!(normalized.components().next_back(), Some(Component::Normal(_))) {
                    normalized.pop();
                } else if !normalized.is_absolute() {
                    normalized.push(comp.as_os_str());
                }
            }
            Component::CurDir => {}
            other => normalized.push(other.as_os_str()),
        }
    }
    normalized
}

fn canonicalize_allowing_nonexistent(path: &Path, depth: u8) -> Result<PathBuf> {
    if depth > 32 {
        return Err(CoreError::Permission(format!(
            "Symlink depth limit exceeded while resolving '{}'",
            path.display()
        )));
    }
    let normalized = normalize_lexical(path);
    if let Ok(canon) = fs::canonicalize(&normalized) {
        return Ok(canon);
    }

    let mut cur = normalized.as_path();
    let mut missing_tail: Vec<std::ffi::OsString> = Vec::new();
    loop {
        if let Ok(meta) = fs::symlink_metadata(cur) {
            if meta.file_type().is_symlink() {
                let target = fs::read_link(cur)?;
                let mut next = if target.is_absolute() {
                    target
                } else {
                    cur.parent()
                        .unwrap_or_else(|| Path::new("/"))
                        .join(target)
                };
                for seg in missing_tail.iter().rev() {
                    next.push(seg);
                }
                return canonicalize_allowing_nonexistent(&next, depth + 1);
            }
            let mut base = fs::canonicalize(cur)?;
            for seg in missing_tail.iter().rev() {
                base.push(seg);
            }
            return Ok(base);
        }

        let Some(name) = cur.file_name() else {
            return Ok(normalized);
        };
        missing_tail.push(name.to_os_string());
        match cur.parent() {
            Some(parent) if !parent.as_os_str().is_empty() => cur = parent,
            _ => return Ok(normalized),
        }
    }
}

pub fn cowork_tool_definitions() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            name: "workspace_list_files".into(),
            description: "List files and directories inside the active Co-work workspace folder."
                .into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "subdir": { "type": "string", "description": "Optional relative subdirectory" },
                    "max_depth": { "type": "integer", "minimum": 1, "maximum": 8 }
                }
            }),
        },
        ToolDefinition {
            name: "workspace_read_file".into(),
            description: "Read a text file in the active workspace with optional line range."
                .into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "start_line": { "type": "integer" },
                    "end_line": { "type": "integer" }
                },
                "required": ["path"]
            }),
        },
        ToolDefinition {
            name: "workspace_write_file".into(),
            description: "Create or overwrite a file inside the active workspace.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "content": { "type": "string" }
                },
                "required": ["path", "content"]
            }),
        },
        ToolDefinition {
            name: "workspace_edit_file".into(),
            description: "Replace an exact text block in a workspace file.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "target": { "type": "string" },
                    "replacement": { "type": "string" }
                },
                "required": ["path", "target", "replacement"]
            }),
        },
        ToolDefinition {
            name: "workspace_search".into(),
            description: "Search files in the workspace using a regular expression.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "pattern": { "type": "string" },
                    "subdir": { "type": "string" }
                },
                "required": ["pattern"]
            }),
        },
        ToolDefinition {
            name: "workspace_run_command".into(),
            description: "Run a shell command inside the active workspace directory.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "command": { "type": "string" },
                    "timeout_secs": { "type": "integer", "minimum": 5, "maximum": 180 }
                },
                "required": ["command"]
            }),
        },
        ToolDefinition {
            name: "update_checklist".into(),
            description: "Update the live Co-work task plan checklist displayed to the user.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "items": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" },
                                "title": { "type": "string" },
                                "status": { "type": "string", "enum": ["pending", "in_progress", "done", "failed"] }
                            },
                            "required": ["id", "title", "status"]
                        }
                    }
                },
                "required": ["items"]
            }),
        },
        ToolDefinition {
            name: "artifact_upsert".into(),
            description: "Create or update a live Artifact in the right-side workbench (Code, HTML, React, SVG, Mermaid, Markdown, or Whiteboard JSON).".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "Stable artifact ID to update existing artifact or create a new one" },
                    "title": { "type": "string" },
                    "kind": {
                        "type": "string",
                        "enum": ["code", "html", "react", "svg", "mermaid", "markdown", "whiteboard", "design"]
                    },
                    "language": { "type": "string" },
                    "content": { "type": "string", "description": "Full artifact source code or Whiteboard JSON" }
                },
                "required": ["title", "kind", "content"]
            }),
        },
        ToolDefinition {
            name: "whiteboard_update".into(),
            description: "Create or update nodes and edges on the right-side real-time interactive Whiteboard.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "id": { "type": "string" },
                    "title": { "type": "string" },
                    "nodes": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" },
                                "type": { "type": "string", "enum": ["rect", "sticky", "pill", "text", "diamond"] },
                                "x": { "type": "number" },
                                "y": { "type": "number" },
                                "w": { "type": "number" },
                                "h": { "type": "number" },
                                "label": { "type": "string" },
                                "color": { "type": "string" }
                            },
                            "required": ["id", "x", "y", "label"]
                        }
                    },
                    "edges": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "from": { "type": "string" },
                                "to": { "type": "string" },
                                "label": { "type": "string" }
                            },
                            "required": ["from", "to"]
                        }
                    }
                },
                "required": ["title", "nodes"]
            }),
        },
    ]
}

pub fn parse_json_str<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v.get(key)
        .and_then(|x| x.as_str())
        .ok_or_else(|| CoreError::Tool(format!("missing string field '{key}'")))
}

/// Generates a clean unified line-by-line diff preview for Co-work approval cards.
pub fn compute_unified_diff(path: &str, before: &str, after: &str) -> String {
    let old_lines: Vec<&str> = before.lines().collect();
    let new_lines: Vec<&str> = after.lines().collect();
    let mut out = format!("--- a/{path}\n+++ b/{path}\n");
    let max_len = old_lines.len().max(new_lines.len());
    let mut shown = 0usize;

    for i in 0..max_len {
        let o = old_lines.get(i).copied();
        let n = new_lines.get(i).copied();
        if o != n {
            if let Some(ol) = o {
                out.push_str(&format!("-{:>4} | {ol}\n", i + 1));
                shown += 1;
            }
            if let Some(nl) = n {
                out.push_str(&format!("+{:>4} | {nl}\n", i + 1));
                shown += 1;
            }
            if shown >= 80 {
                out.push_str("... [diff truncated] ...\n");
                break;
            }
        }
    }
    if shown == 0 {
        out.push_str("(no textual changes)\n");
    }
    out
}

pub fn is_risky_shell_command(cmd: &str) -> bool {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_lowercase();
    let has_shell_metachars = lower.contains('>')
        || lower.contains('<')
        || lower.contains('|')
        || lower.contains(';')
        || lower.contains('&')
        || lower.contains('`')
        || lower.contains("$(")
        || lower.contains('\n')
        || lower.contains('\r');
    if has_shell_metachars {
        return true;
    }
    let safe_exact_or_prefix = ["ls", "pwd", "git status", "git log", "git diff"];
    let safe_with_arg = ["cat ", "head ", "tail ", "wc "];
    let is_safe = safe_exact_or_prefix
        .iter()
        .any(|p| lower == *p || lower.starts_with(&format!("{p} ")))
        || safe_with_arg.iter().any(|p| lower.starts_with(p));
    !is_safe
}

/// Open-Cowork pre-execution security hook that blocks catastrophic host commands.
pub fn inspect_command_policy(cmd: &str) -> Result<()> {
    let lower = cmd.to_lowercase();
    let normalized: String = lower.split_whitespace().collect::<Vec<_>>().join(" ");
    let blocked = [
        "rm -rf /",
        "rm -rf /*",
        "rm -rf ~",
        "rm -fr /",
        "rm -fr /*",
        "rm -fr ~",
        "rm -r -f /",
        "rm -f -r /",
        "rm -r -f ~",
        "rm -f -r ~",
        ":(){ :|:& };:",
        ":() { :|:& };:",
        "mkfs.",
        "mkfs ",
        "dd if=/dev/",
        "> /dev/sda",
        ">/dev/sda",
        "> /dev/disk",
        ">/dev/disk",
        "> /dev/rdisk",
        ">/dev/rdisk",
        "diskutil erasedisk",
        "chmod -r 777 /",
    ];
    for pat in blocked {
        if lower.contains(pat) || normalized.contains(pat) {
            return Err(CoreError::Permission(format!(
                "Command blocked by Co-work security guard (matched '{pat}')"
            )));
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalCliInfo {
    pub name: String,
    pub available: bool,
    pub path: Option<String>,
}

/// OpenDesign-inspired local agent & developer CLI auto-detection on PATH.
pub fn detect_local_agent_clis() -> Vec<LocalCliInfo> {
    let candidates = [
        "claude",
        "codex",
        "gemini",
        "aider",
        "agent-browser",
        "rustc",
        "node",
        "python3",
    ];
    candidates
        .iter()
        .map(|name| {
            let out = std::process::Command::new("which").arg(name).output().ok();
            let path = out
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .filter(|s| !s.is_empty());
            LocalCliInfo {
                name: (*name).to_string(),
                available: path.is_some(),
                path,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    struct TempWorkspace {
        root: PathBuf,
        outside: PathBuf,
    }

    impl TempWorkspace {
        fn new(label: &str) -> Self {
            let base = std::env::temp_dir().join(format!(
                "cr_cowork_test_{label}_{}",
                uuid::Uuid::new_v4()
            ));
            let root = base.join("ws");
            let outside = base.join("outside");
            fs::create_dir_all(&root).unwrap();
            fs::create_dir_all(&outside).unwrap();
            Self { root, outside }
        }
    }

    impl Drop for TempWorkspace {
        fn drop(&mut self) {
            if let Some(base) = self.root.parent() {
                let _ = fs::remove_dir_all(base);
            }
        }
    }

    #[test]
    fn sandbox_blocks_traversal_and_external_absolute_paths() {
        let tmp = TempWorkspace::new("traversal");
        let cw = CoworkExecutor::new(&tmp.root);

        assert!(cw.resolve_path("../outside").is_err());
        assert!(cw.resolve_path("../../etc/passwd").is_err());
        assert!(cw.resolve_path("a/b/../../../outside/secret.txt").is_err());
        assert!(cw.resolve_path("/etc/hosts").is_err());
        assert!(cw
            .resolve_path(&tmp.outside.join("secret.txt").to_string_lossy())
            .is_err());

        // Sibling directory sharing the workspace string prefix (e.g. ws_evil)
        let sibling_prefix = tmp.root.parent().unwrap().join("ws_evil");
        fs::create_dir_all(&sibling_prefix).unwrap();
        assert!(cw.resolve_path("../ws_evil/secret.txt").is_err());
        assert!(cw
            .resolve_path(&sibling_prefix.join("secret.txt").to_string_lossy())
            .is_err());
    }

    #[test]
    fn sandbox_blocks_symlink_escapes_and_loops() {
        let tmp = TempWorkspace::new("symlinks");
        let secret_file = tmp.outside.join("secret.txt");
        fs::write(&secret_file, "top secret").unwrap();

        // 1. Symlink directly to an external existing file
        symlink(&secret_file, tmp.root.join("escape_file")).unwrap();
        // 2. Symlink to an external existing directory
        symlink(&tmp.outside, tmp.root.join("escape_dir")).unwrap();
        // 3. Dangling absolute symlink pointing outside workspace
        symlink(
            tmp.outside.join("future_evil.txt"),
            tmp.root.join("dangling_abs"),
        )
        .unwrap();
        // 4. Dangling relative symlink pointing outside workspace
        symlink("../../outside/rel_evil.txt", tmp.root.join("dangling_rel")).unwrap();
        // 5. Symlink loop inside workspace
        symlink(tmp.root.join("loop_b"), tmp.root.join("loop_a")).unwrap();
        symlink(tmp.root.join("loop_a"), tmp.root.join("loop_b")).unwrap();

        let cw = CoworkExecutor::new(&tmp.root);
        assert!(cw.resolve_path("escape_file").is_err());
        assert!(cw.read_file("escape_file", None, None).is_err());
        assert!(cw.resolve_path("escape_dir").is_err());
        assert!(cw.resolve_path("escape_dir/secret.txt").is_err());
        assert!(cw.resolve_path("escape_dir/new_file.txt").is_err());
        assert!(cw
            .write_file("escape_dir/nested/new_file.txt", "pwned")
            .is_err());
        assert!(cw.resolve_path("dangling_abs").is_err());
        assert!(cw.write_file("dangling_abs", "pwned").is_err());
        assert!(cw.resolve_path("dangling_rel").is_err());
        assert!(cw.resolve_path("loop_a").is_err());
        assert!(cw.list_files(Some("escape_dir"), 2).is_err());
        assert!(cw.search_files("secret", Some("escape_dir")).is_err());

        // Ensure nothing was written outside
        assert!(!tmp.outside.join("future_evil.txt").exists());
        assert!(!tmp.outside.join("nested").exists());
    }

    #[test]
    fn sandbox_allows_valid_nested_paths_and_internal_symlinks() {
        let tmp = TempWorkspace::new("valid_paths");
        let cw = CoworkExecutor::new(&tmp.root);

        // Creating new files in non-existent nested subdirs
        let created = cw
            .write_file("deep/nested/dir/hello.txt", "hello world")
            .unwrap();
        assert!(created.starts_with("Created"));

        // Valid relative path with . and internal ..
        let resolved = cw.resolve_path("./deep/nested/../nested/dir/hello.txt").unwrap();
        assert!(resolved.ends_with("deep/nested/dir/hello.txt"));

        // Valid absolute path inside workspace
        let abs_inside = tmp.root.join("deep/nested/dir/hello.txt");
        assert!(cw.resolve_path(&abs_inside.to_string_lossy()).is_ok());

        // Valid internal symlink pointing inside workspace
        symlink(
            tmp.root.join("deep/nested/dir/hello.txt"),
            tmp.root.join("good_link.txt"),
        )
        .unwrap();
        let text = cw.read_file("good_link.txt", None, None).unwrap();
        assert!(text.contains("hello world"));
    }

    #[test]
    fn read_write_edit_list_and_search_files() {
        let tmp = TempWorkspace::new("file_ops");
        let cw = CoworkExecutor::new(&tmp.root);

        assert_eq!(cw.read_raw_optional("missing.txt").unwrap(), None);

        let r1 = cw
            .write_file("src/main.rs", "line1\nline2\nline3\nline4\nline5\n")
            .unwrap();
        assert!(r1.starts_with("Created"));
        let r2 = cw
            .write_file("src/main.rs", "alpha\nbeta\ngamma\nbeta\ndelta\n")
            .unwrap();
        assert!(r2.starts_with("Updated"));

        // read_file with offsets and edge ranges
        let slice = cw.read_file("src/main.rs", Some(2), Some(3)).unwrap();
        assert!(slice.contains("2 | beta"));
        assert!(slice.contains("3 | gamma"));
        assert!(!slice.contains("alpha"));
        assert!(!slice.contains("delta"));

        // Out-of-bounds and inverted ranges return empty without panicking
        assert_eq!(cw.read_file("src/main.rs", Some(99), None).unwrap(), "");
        assert_eq!(cw.read_file("src/main.rs", Some(4), Some(2)).unwrap(), "");
        assert_eq!(cw.read_file("src/main.rs", Some(1), Some(0)).unwrap(), "");

        // edit_file: exact match
        let single = cw.edit_file("src/main.rs", "gamma", "GAMMA").unwrap();
        assert!(single.contains("Replaced 1 occurrence(s)"));
        assert!(cw
            .read_raw_optional("src/main.rs")
            .unwrap()
            .unwrap()
            .contains("GAMMA"));

        // edit_file: not-found error
        let not_found = cw.edit_file("src/main.rs", "does_not_exist", "x");
        assert!(not_found.is_err());

        // edit_file: empty target error
        assert!(cw.edit_file("src/main.rs", "", "x").is_err());

        // edit_file: multiple (ambiguous) occurrences replaced and count reported
        let multi = cw.edit_file("src/main.rs", "beta", "BETA").unwrap();
        assert!(multi.contains("Replaced 2 occurrence(s)"));
        let content = cw.read_raw_optional("src/main.rs").unwrap().unwrap();
        assert_eq!(content.matches("BETA").count(), 2);

        // Ignored dirs should not appear in list_files or search_files
        fs::create_dir_all(tmp.root.join(".git")).unwrap();
        fs::write(tmp.root.join(".git/config"), "BETA hidden").unwrap();
        fs::create_dir_all(tmp.root.join("node_modules/pkg")).unwrap();
        fs::write(tmp.root.join("node_modules/pkg/index.js"), "BETA hidden").unwrap();
        fs::create_dir_all(tmp.root.join("target/debug")).unwrap();
        fs::write(tmp.root.join("target/debug/out"), "BETA hidden").unwrap();
        cw.write_file("docs/readme.md", "Project docs\n").unwrap();

        let listed = cw.list_files(None, 4).unwrap();
        let paths: Vec<&str> = listed.iter().map(|e| e.path.as_str()).collect();
        assert!(paths.contains(&"src/main.rs"));
        assert!(paths.contains(&"docs/readme.md"));
        assert!(!paths.iter().any(|p| p.contains(".git") || p.contains("node_modules") || p.contains("target")));

        let sub_listed = cw.list_files(Some("src"), 2).unwrap();
        assert_eq!(sub_listed.len(), 1);
        assert_eq!(sub_listed[0].path, "src/main.rs");

        // search_files: valid regex, subdir filter, no match, invalid regex
        let hits = cw.search_files(r"^(BETA|GAMMA)$", None).unwrap();
        assert!(hits.contains("src/main.rs:2: BETA"));
        assert!(hits.contains("src/main.rs:3: GAMMA"));
        assert!(hits.contains("src/main.rs:4: BETA"));
        assert!(!hits.contains(".git"));

        let no_hits = cw.search_files("zzz_nothing_matches", Some("docs")).unwrap();
        assert_eq!(no_hits, "No matches found.");

        let bad_re = cw.search_files("[unclosed(", None);
        assert!(bad_re.is_err());
    }

    #[tokio::test]
    async fn run_command_captures_output_exit_code_cwd_policy_and_timeout() {
        let tmp = TempWorkspace::new("shell");
        let cw = CoworkExecutor::new(&tmp.root);

        // stdout, stderr, exit code, and working directory
        let out = cw
            .run_command("pwd; echo out_msg; echo err_msg >&2; exit 7", 10)
            .await
            .unwrap();
        assert!(out.contains("Exit code: 7"));
        assert!(out.contains("--- STDOUT ---"));
        assert!(out.contains("out_msg"));
        assert!(out.contains("--- STDERR ---"));
        assert!(out.contains("err_msg"));
        let canon_root = fs::canonicalize(&tmp.root).unwrap();
        assert!(out.contains(&canon_root.to_string_lossy().to_string()));

        // Destructive command blocked inside run_command
        let blocked = cw.run_command("rm -rf /", 10).await;
        assert!(blocked.is_err());

        // Timeout handling (minimum clamped timeout is 5s)
        let timed_out = cw.run_command("sleep 20", 1).await;
        assert!(timed_out.is_err());
        let err_msg = timed_out.unwrap_err().to_string();
        assert!(err_msg.contains("timed out after 5s"));
    }

    #[test]
    fn command_policy_and_risk_detection() {
        // Destructive commands must be blocked
        for dangerous in [
            "rm -rf /",
            "rm -rf /*",
            "rm -rf ~",
            "rm -fr /",
            "rm   -rf   /",
            ":(){ :|:& };:",
            "mkfs.ext4 /dev/sda1",
            "mkfs -t ext4 /dev/sdb",
            "dd if=/dev/zero of=/dev/disk0",
            "echo x > /dev/sda",
            "echo x > /dev/disk0",
            "diskutil eraseDisk APFS bad disk0",
            "rm -r -f /",
            "chmod -R 777 /",
        ] {
            assert!(
                inspect_command_policy(dangerous).is_err(),
                "expected policy to block: {dangerous}"
            );
        }

        // Safe / non-catastrophic commands allowed by policy
        for allowed in ["ls -la", "cargo test", "echo hello", "rm -rf ./build"] {
            assert!(
                inspect_command_policy(allowed).is_ok(),
                "expected policy to allow: {allowed}"
            );
        }

        // Read-only commands are not risky
        for safe in [
            "ls",
            "ls -la",
            "pwd",
            "cat Cargo.toml",
            "head -n 10 README.md",
            "tail -n 20 log.txt",
            "wc -l file.txt",
            "git status",
            "git log -n 5",
            "git diff HEAD",
        ] {
            assert!(
                !is_risky_shell_command(safe),
                "expected safe command: {safe}"
            );
        }

        // Mutating, piped, redirected, chained, or subshell commands are risky
        for risky in [
            "rm -rf foo",
            "npm install left-pad",
            "ls > out.txt",
            "cat a | sh",
            "ls; rm -rf foo",
            "ls && curl https://example.com",
            "pwd $(id)",
            "ls `whoami`",
            "ls\nrm -rf foo",
            "cat file < /dev/zero",
            "lsof -i",
        ] {
            assert!(
                is_risky_shell_command(risky),
                "expected risky command: {risky}"
            );
        }
    }

    #[test]
    fn unified_diff_tool_defs_json_str_and_cli_detection() {
        let diff = compute_unified_diff("app.rs", "a\nb\nc", "a\nB\nc\nd");
        assert!(diff.contains("--- a/app.rs"));
        assert!(diff.contains("+++ b/app.rs"));
        assert!(diff.contains("-   2 | b"));
        assert!(diff.contains("+   2 | B"));
        assert!(diff.contains("+   4 | d"));

        let same = compute_unified_diff("same.rs", "hello\nworld", "hello\nworld");
        assert!(same.contains("(no textual changes)"));

        // Truncation for large diffs (> 80 changed lines)
        let big_a: String = (0..100).map(|i| format!("old {i}\n")).collect();
        let big_b: String = (0..100).map(|i| format!("new {i}\n")).collect();
        let big_diff = compute_unified_diff("big.txt", &big_a, &big_b);
        assert!(big_diff.contains("... [diff truncated] ..."));

        // parse_json_str
        let v = json!({ "k": "val", "num": 42 });
        assert_eq!(parse_json_str(&v, "k").unwrap(), "val");
        assert!(parse_json_str(&v, "missing").is_err());
        assert!(parse_json_str(&v, "num").is_err());

        // cowork_tool_definitions
        let defs = cowork_tool_definitions();
        let names: Vec<&str> = defs.iter().map(|d| d.name.as_str()).collect();
        for expected in [
            "workspace_list_files",
            "workspace_read_file",
            "workspace_write_file",
            "workspace_edit_file",
            "workspace_search",
            "workspace_run_command",
            "update_checklist",
            "artifact_upsert",
            "whiteboard_update",
        ] {
            assert!(names.contains(&expected), "missing tool def '{expected}'");
        }
        assert_eq!(defs.len(), 9);

        // detect_local_agent_clis
        let clis = detect_local_agent_clis();
        assert_eq!(clis.len(), 8);
        for cli in &clis {
            assert_eq!(cli.available, cli.path.is_some());
        }
        assert!(clis.iter().any(|c| c.name == "python3"));
        assert!(clis.iter().any(|c| c.name == "rustc"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_command_drop_kills_entire_process_group() {
        let dir = std::env::temp_dir().join(format!("cr_cowork_pg_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let pid_file = dir.join("grandchild.pid");
        let exec = CoworkExecutor::new(&dir);
        let script = format!("sleep 30 & echo $! > '{}' ; wait", pid_file.display());

        let fut = exec.run_command(&script, 30);
        let res = tokio::time::timeout(Duration::from_millis(300), fut).await;
        assert!(res.is_err(), "command should be cancelled before completing");

        // Give the OS a moment to reap the killed grandchild
        tokio::time::sleep(Duration::from_millis(100)).await;
        if let Ok(pid_str) = fs::read_to_string(&pid_file) {
            let pid = pid_str.trim();
            if !pid.is_empty() {
                let alive = std::process::Command::new("/bin/kill")
                    .args(["-0", pid])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .map(|s| s.success())
                    .unwrap_or(false);
                assert!(!alive, "grandchild process {pid} should have been killed");
            }
        }
        let _ = fs::remove_dir_all(&dir);
    }
}
