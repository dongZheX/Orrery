use chrono::{DateTime, Utc};
use cr_core::{AppSettings, CoreError, PetState, Project, Result, ScheduledTask, WebDavSyncConfig};
use cr_memory::{MemoryBackupSnapshot, MemoryStore};
use cr_storage::{AttachmentMeta, SessionSnapshot, Storage, StoredClientUiState};
use quick_xml::events::Event;
use quick_xml::Reader;
use reqwest::{Client, Method, StatusCode};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime};
use tracing::{info, warn};
use url::Url;
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const MAX_SYNC_FILE_BYTES: u64 = 50 * 1024 * 1024; // 50 MiB per file (supports large custom VRM/GLB avatars)
const MAX_SYNC_ARCHIVE_BYTES: u64 = 100 * 1024 * 1024; // 100 MiB raw payload per workspace/avatar pack
const MAX_SKILL_FILE_BYTES: u64 = 1024 * 1024; // 1 MiB per skill text file
const MAX_SKILL_WALK_DEPTH: usize = 6;
const IGNORED_WORKSPACE_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".next",
    ".nuxt",
    ".svelte-kit",
    "dist",
    "build",
    "__pycache__",
    ".venv",
    "venv",
    ".cache",
    ".parcel-cache",
    ".turbo",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncReport {
    pub uploaded: usize,
    pub downloaded: usize,
    pub merged: usize,
    pub skipped: usize,
    pub synced_at: DateTime<Utc>,
    pub message: String,
    #[serde(default)]
    pub memories_synced: usize,
    #[serde(default)]
    pub diary_synced: usize,
    #[serde(default)]
    pub companion_synced: bool,
    #[serde(default)]
    pub projects_synced: usize,
    #[serde(default)]
    pub tasks_synced: usize,
    #[serde(default)]
    pub skills_synced: usize,
    #[serde(default)]
    pub workspaces_synced: usize,
    #[serde(default)]
    pub workspaces_uploaded: usize,
    #[serde(default)]
    pub workspaces_downloaded: usize,
    #[serde(default)]
    pub avatars_synced: usize,
    #[serde(default)]
    pub attachments_synced: usize,
    #[serde(default)]
    pub settings_synced: bool,
    #[serde(default)]
    pub skipped_oversize_files: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct AttachmentsBackupSnapshot {
    #[serde(default)]
    attachments: Vec<AttachmentMeta>,
    #[serde(default)]
    uploaded_blobs: BTreeSet<String>,
    #[serde(default = "Utc::now")]
    updated_at: DateTime<Utc>,
}

fn default_portable_settings_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PortableSettingsSnapshot {
    #[serde(default = "default_portable_settings_version")]
    version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    app_settings: Option<AppSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    app_settings_updated_at: Option<DateTime<Utc>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    client_ui_state: Option<StoredClientUiState>,
    #[serde(default = "Utc::now")]
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct DirPackManifest {
    #[serde(default)]
    entries: BTreeMap<String, DirPackEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DirPackEntry {
    sha256: String,
    updated_at: DateTime<Utc>,
    file_count: usize,
    total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct SkillsBackupSnapshot {
    #[serde(default)]
    disabled_skills: Vec<String>,
    #[serde(default)]
    skills: BTreeMap<String, SkillPackSnapshot>,
    #[serde(default = "Utc::now")]
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SkillPackSnapshot {
    updated_at: DateTime<Utc>,
    files: BTreeMap<String, String>,
}

#[derive(Debug, Clone)]
struct RemoteEntry {
    href: String,
    etag: Option<String>,
    last_modified: Option<String>,
}

/// Incremental WebDAV session synchronization engine designed for Nutstore (坚果云)
/// and any standard RFC 4918 WebDAV server.
pub struct WebDavSyncEngine {
    client: Client,
    config: WebDavSyncConfig,
}

impl WebDavSyncEngine {
    pub fn new(config: WebDavSyncConfig) -> Result<Self> {
        let client = Client::builder()
            .timeout(Duration::from_secs(30))
            .user_agent("claude-rust/0.1")
            .build()
            .map_err(|e| CoreError::Sync(format!("build http client: {e}")))?;
        Ok(Self { client, config })
    }

    fn append_segments(base: &str, segments: &[&str]) -> String {
        let trimmed = base.trim().trim_end_matches('/');
        if let Ok(mut parsed) = Url::parse(trimmed) {
            if let Ok(mut segs) = parsed.path_segments_mut() {
                segs.pop_if_empty();
                for s in segments {
                    if !s.is_empty() {
                        segs.push(s);
                    }
                }
            }
            return parsed.as_str().trim_end_matches('/').to_string();
        }
        let mut out = trimmed.to_string();
        for s in segments {
            if !s.is_empty() {
                out.push('/');
                out.push_str(s);
            }
        }
        out
    }

    fn base_url(&self) -> String {
        let ep = self.config.endpoint.trim().trim_end_matches('/');
        let segments: Vec<&str> = self
            .config
            .remote_dir
            .trim()
            .trim_matches('/')
            .split('/')
            .filter(|s| !s.is_empty())
            .collect();
        if segments.is_empty() {
            ep.to_string()
        } else {
            Self::append_segments(ep, &segments)
        }
    }

    fn sessions_url(&self) -> String {
        Self::append_segments(&self.base_url(), &["sessions"])
    }

    fn memory_url(&self) -> String {
        Self::append_segments(&self.base_url(), &["memory"])
    }

    fn companion_url(&self) -> String {
        Self::append_segments(&self.base_url(), &["companion"])
    }

    fn inbox_url(&self) -> String {
        Self::append_segments(&self.base_url(), &["inbox"])
    }

    fn meta_url(&self) -> String {
        Self::append_segments(&self.base_url(), &["meta"])
    }

    fn workspaces_url(&self) -> String {
        Self::append_segments(&self.base_url(), &["workspaces"])
    }

    fn avatars_url(&self) -> String {
        Self::append_segments(&self.base_url(), &["avatars"])
    }

    fn blobs_url(&self) -> String {
        Self::append_segments(&self.base_url(), &["blobs"])
    }

    fn blob_file_url(&self, sha256: &str) -> String {
        Self::append_segments(&self.blobs_url(), &[sha256])
    }

    fn attachments_meta_url(&self) -> String {
        Self::append_segments(&self.meta_url(), &["attachments.json"])
    }

    fn portable_settings_url(&self) -> String {
        Self::append_segments(&self.meta_url(), &["settings_portable.json"])
    }

    fn memory_vault_url(&self) -> String {
        Self::append_segments(&self.memory_url(), &["memory_vault.json"])
    }

    fn companion_state_url(&self) -> String {
        Self::append_segments(&self.companion_url(), &["pet_state.json"])
    }

    fn mobile_inbox_url(&self) -> String {
        Self::append_segments(&self.inbox_url(), &["mobile_commands.json"])
    }

    fn projects_url(&self) -> String {
        Self::append_segments(&self.meta_url(), &["projects.json"])
    }

    fn scheduled_tasks_url(&self) -> String {
        Self::append_segments(&self.meta_url(), &["scheduled_tasks.json"])
    }

    fn skills_url(&self) -> String {
        Self::append_segments(&self.meta_url(), &["skills.json"])
    }

    fn workspaces_manifest_url(&self) -> String {
        Self::append_segments(&self.workspaces_url(), &["manifest.json"])
    }

    fn workspace_zip_url(&self, slug: &str) -> String {
        let file = format!("{slug}.zip");
        Self::append_segments(&self.workspaces_url(), &[&file])
    }

    fn avatars_manifest_url(&self) -> String {
        Self::append_segments(&self.avatars_url(), &["manifest.json"])
    }

    fn avatar_zip_url(&self, slug: &str) -> String {
        let file = format!("{slug}.zip");
        Self::append_segments(&self.avatars_url(), &[&file])
    }

    fn session_file_url(&self, session_id: &str) -> String {
        let file = format!("{session_id}.json");
        Self::append_segments(&self.sessions_url(), &[&file])
    }

    async fn send_with_retry(&self, build: impl Fn() -> reqwest::RequestBuilder) -> Result<reqwest::Response> {
        let mut backoff = Duration::from_millis(400);
        for attempt in 0..4 {
            let resp = build()
                .basic_auth(&self.config.username, Some(&self.config.password))
                .send()
                .await
                .map_err(|e| CoreError::Sync(format!("webdav request failed: {e}")))?;

            if resp.status() == StatusCode::TOO_MANY_REQUESTS
                || resp.status() == StatusCode::SERVICE_UNAVAILABLE
            {
                warn!(
                    "WebDAV rate-limited (status {}), retrying attempt {}",
                    resp.status(),
                    attempt + 1
                );
                tokio::time::sleep(backoff).await;
                backoff *= 2;
                continue;
            }
            return Ok(resp);
        }
        Err(CoreError::Sync(
            "WebDAV server rate limit persisted after retries".into(),
        ))
    }

    async fn mkcol(&self, url: &str) -> Result<()> {
        let method = Method::from_bytes(b"MKCOL").unwrap();
        let resp = self
            .send_with_retry(|| self.client.request(method.clone(), url))
            .await?;
        let status = resp.status();
        // 201 Created, 405 Method Not Allowed / 301 / 409 when dir already exists
        if status.is_success()
            || status == StatusCode::METHOD_NOT_ALLOWED
            || status == StatusCode::CONFLICT
            || status == StatusCode::MOVED_PERMANENTLY
        {
            Ok(())
        } else {
            Err(CoreError::Sync(format!(
                "MKCOL {url} failed with HTTP {status}"
            )))
        }
    }

    async fn ensure_remote_dirs(&self) -> Result<()> {
        let ep = self.config.endpoint.trim().trim_end_matches('/');
        let dir = self.config.remote_dir.trim().trim_matches('/');
        if !dir.is_empty() {
            let mut acc = ep.to_string();
            for segment in dir.split('/').filter(|s| !s.is_empty()) {
                acc = Self::append_segments(&acc, &[segment]);
                self.mkcol(&acc).await?;
            }
        }
        self.mkcol(&self.sessions_url()).await?;
        self.mkcol(&self.memory_url()).await?;
        self.mkcol(&self.companion_url()).await?;
        self.mkcol(&self.inbox_url()).await?;
        self.mkcol(&self.meta_url()).await?;
        self.mkcol(&self.workspaces_url()).await?;
        self.mkcol(&self.avatars_url()).await?;
        self.mkcol(&self.blobs_url()).await?;
        Ok(())
    }

    pub async fn test_connection(&self) -> Result<String> {
        if self.config.endpoint.trim().is_empty() || self.config.username.trim().is_empty() {
            return Err(CoreError::Config(
                "Please provide WebDAV endpoint, username, and app password".into(),
            ));
        }
        let method = Method::from_bytes(b"PROPFIND").unwrap();
        let ep = format!("{}/", self.config.endpoint.trim().trim_end_matches('/'));
        let resp = self
            .send_with_retry(|| {
                self.client
                    .request(method.clone(), &ep)
                    .header("Depth", "0")
            })
            .await?;

        if resp.status().is_success() || resp.status().as_u16() == 207 {
            self.ensure_remote_dirs().await?;
            Ok(format!("Connected to WebDAV ({})", self.base_url()))
        } else if resp.status() == StatusCode::UNAUTHORIZED {
            Err(CoreError::Permission(
                "WebDAV authentication failed. For 坚果云 (Nutstore), use your email + generated App Password."
                    .into(),
            ))
        } else {
            Err(CoreError::Sync(format!(
                "WebDAV PROPFIND failed with HTTP {}",
                resp.status()
            )))
        }
    }

    async fn list_remote_sessions(&self) -> Result<HashMap<String, RemoteEntry>> {
        let method = Method::from_bytes(b"PROPFIND").unwrap();
        let url = format!("{}/", self.sessions_url());
        let body = r#"<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:getetag/>
    <d:getlastmodified/>
  </d:prop>
</d:propfind>"#;

        let resp = self
            .send_with_retry(|| {
                self.client
                    .request(method.clone(), &url)
                    .header("Depth", "1")
                    .header("Content-Type", "application/xml; charset=utf-8")
                    .body(body)
            })
            .await?;

        if !resp.status().is_success() && resp.status().as_u16() != 207 {
            return Err(CoreError::Sync(format!(
                "PROPFIND sessions failed with HTTP {}",
                resp.status()
            )));
        }

        let xml = resp
            .text()
            .await
            .map_err(|e| CoreError::Sync(format!("read PROPFIND body: {e}")))?;

        let entries = parse_propfind_xml(&xml);
        let mut map = HashMap::new();
        for entry in entries {
            if let Some(session_id) = extract_session_id_from_href(&entry.href) {
                map.insert(session_id, entry);
            }
        }
        Ok(map)
    }

    async fn download_snapshot(&self, session_id: &str) -> Result<SessionSnapshot> {
        let url = self.session_file_url(session_id);
        let resp = self
            .send_with_retry(|| self.client.get(&url))
            .await?;
        if !resp.status().is_success() {
            return Err(CoreError::Sync(format!(
                "GET {url} failed with HTTP {}",
                resp.status()
            )));
        }
        let text = resp
            .text()
            .await
            .map_err(|e| CoreError::Sync(format!("read snapshot: {e}")))?;
        Ok(serde_json::from_str(&text)?)
    }

    async fn upload_snapshot(&self, snapshot: &SessionSnapshot) -> Result<Option<String>> {
        let url = self.session_file_url(&snapshot.session.id);
        let payload = serde_json::to_string(snapshot)?;
        let resp = self
            .send_with_retry(|| {
                self.client
                    .put(&url)
                    .header("Content-Type", "application/json; charset=utf-8")
                    .body(payload.clone())
            })
            .await?;
        if !resp.status().is_success() {
            return Err(CoreError::Sync(format!(
                "PUT {url} failed with HTTP {}",
                resp.status()
            )));
        }
        let etag = resp
            .headers()
            .get("etag")
            .and_then(|v| v.to_str().ok())
            .map(normalize_etag)
            .filter(|s| !s.is_empty());
        Ok(etag)
    }

    async fn delete_remote_snapshot(&self, session_id: &str) -> Result<()> {
        let url = self.session_file_url(session_id);
        let resp = self
            .send_with_retry(|| self.client.delete(&url))
            .await?;
        let status = resp.status();
        if status.is_success() || status == StatusCode::NOT_FOUND {
            Ok(())
        } else {
            Err(CoreError::Sync(format!(
                "DELETE {url} failed with HTTP {status}"
            )))
        }
    }

    /// Performs bidirectional incremental sync between local SQLite storage and WebDAV remote.
    pub async fn sync_all(&self, storage: &Storage) -> Result<SyncReport> {
        self.sync_all_with_workspaces(storage, None).await
    }

    async fn sync_all_with_workspaces(
        &self,
        storage: &Storage,
        workspaces_root: Option<&Path>,
    ) -> Result<SyncReport> {
        self.ensure_remote_dirs().await?;
        let mut remote_map = self.list_remote_sessions().await?;
        let local_sessions = storage.list_sessions(true)?;
        let local_map: HashMap<String, _> = local_sessions
            .into_iter()
            .map(|s| (s.id.clone(), s))
            .collect();

        let mut uploaded = 0usize;
        let mut downloaded = 0usize;
        let mut merged = 0usize;
        let mut skipped = 0usize;
        let mut corrupt_skipped = 0usize;

        // 0. Propagate local deletions (tombstones) to WebDAV so deleted sessions are not resurrected
        let deleted_ids: HashSet<String> = storage
            .list_deleted_session_ids()?
            .into_iter()
            .filter(|id| !local_map.contains_key(id))
            .collect();
        for id in &deleted_ids {
            if remote_map.contains_key(id) {
                match self.delete_remote_snapshot(id).await {
                    Ok(()) => {
                        remote_map.remove(id);
                        storage.clear_sync_journal_entry(id)?;
                    }
                    Err(e) => {
                        warn!("Failed to DELETE remote session '{id}': {e}");
                    }
                }
            } else {
                storage.clear_sync_journal_entry(id)?;
            }
        }

        // 1. Upload new or updated local sessions; merge if remote also diverged
        for (id, local_session) in &local_map {
            let journal = storage.get_sync_journal(id)?;
            let last_synced = journal.as_ref().map(|j| j.last_synced_version).unwrap_or(0);
            let stored_etag = journal
                .as_ref()
                .and_then(|j| j.remote_etag.as_deref())
                .map(normalize_etag)
                .filter(|s| !s.is_empty());
            let local_dirty = local_session.sync_version > last_synced;
            let remote_entry = remote_map.get(id);

            if remote_entry.is_none() {
                let snap = storage.export_session_snapshot(id)?;
                let etag = self.upload_snapshot(&snap).await?;
                storage.mark_session_synced(id, local_session.sync_version, etag.as_deref())?;
                uploaded += 1;
            } else if local_dirty {
                let local_snap = storage.export_session_snapshot(id)?;
                let mut remote_snap = match self.download_snapshot(id).await {
                    Ok(snap) => snap,
                    Err(CoreError::Serde(e)) => {
                        warn!("Remote snapshot '{id}' is corrupted JSON ({e}); overwriting with clean local snapshot");
                        let etag = self.upload_snapshot(&local_snap).await?;
                        storage.mark_session_synced(
                            id,
                            local_session.sync_version,
                            etag.as_deref(),
                        )?;
                        uploaded += 1;
                        continue;
                    }
                    Err(e) => return Err(e),
                };
                if let Some(ws_root) = workspaces_root {
                    remap_snapshot_workspace_paths(&mut remote_snap, ws_root);
                }

                let remote_has_unseen_items = snapshot_has_unseen_items(&remote_snap, &local_snap);
                let remote_diverged = remote_snap.session.updated_at > local_session.updated_at
                    || remote_snap.session.sync_version > last_synced
                    || remote_has_unseen_items;

                if remote_diverged {
                    storage.import_session_snapshot(&remote_snap)?;
                    let mut merged_snap = storage.export_session_snapshot(id)?;
                    // Always advance sync_version and updated_at past both sides so peers pull the merge
                    merged_snap.session.sync_version = local_session
                        .sync_version
                        .max(remote_snap.session.sync_version)
                        + 1;
                    merged_snap.session.updated_at = local_session
                        .updated_at
                        .max(remote_snap.session.updated_at)
                        .max(Utc::now());
                    storage.upsert_session(&merged_snap.session)?;
                    let etag = self.upload_snapshot(&merged_snap).await?;
                    storage.mark_session_synced(
                        id,
                        merged_snap.session.sync_version,
                        etag.as_deref(),
                    )?;
                    merged += 1;
                } else {
                    let etag = self.upload_snapshot(&local_snap).await?;
                    storage.mark_session_synced(id, local_session.sync_version, etag.as_deref())?;
                    uploaded += 1;
                }
            } else {
                // Fast-path: if ETag matches our last synced ETag, skip downloading entirely
                let remote_etag = remote_entry
                    .and_then(|e| e.etag.as_deref())
                    .map(normalize_etag)
                    .filter(|s| !s.is_empty());
                if stored_etag.is_some() && stored_etag == remote_etag {
                    skipped += 1;
                    continue;
                }

                // Remote ETag changed or unavailable: download and check if remote has newer data
                let mut remote_snap = match self.download_snapshot(id).await {
                    Ok(snap) => snap,
                    Err(CoreError::Serde(e)) => {
                        warn!("Skipping corrupted remote snapshot '{id}': {e}");
                        skipped += 1;
                        corrupt_skipped += 1;
                        continue;
                    }
                    Err(e) => return Err(e),
                };
                if let Some(ws_root) = workspaces_root {
                    remap_snapshot_workspace_paths(&mut remote_snap, ws_root);
                }
                let local_snap = storage.export_session_snapshot(id)?;
                if remote_snap.session.updated_at > local_session.updated_at
                    || remote_snap.session.sync_version > local_session.sync_version
                    || snapshot_has_unseen_items(&remote_snap, &local_snap)
                {
                    storage.import_session_snapshot(&remote_snap)?;
                    let effective_ver = storage
                        .get_session(id)?
                        .map(|s| s.sync_version)
                        .unwrap_or(remote_snap.session.sync_version);
                    storage.mark_session_synced(id, effective_ver, remote_etag.as_deref())?;
                    downloaded += 1;
                } else {
                    if remote_etag.is_some() {
                        storage.mark_session_synced(
                            id,
                            local_session.sync_version,
                            remote_etag.as_deref(),
                        )?;
                    }
                    skipped += 1;
                }
            }
        }

        // 2. Download remote-only sessions (skipping locally deleted tombstones & corrupted JSON)
        for (id, entry) in &remote_map {
            if !local_map.contains_key(id) && !deleted_ids.contains(id) {
                let mut remote_snap = match self.download_snapshot(id).await {
                    Ok(snap) => snap,
                    Err(CoreError::Serde(e)) => {
                        warn!("Skipping corrupted remote-only snapshot '{id}': {e}");
                        skipped += 1;
                        corrupt_skipped += 1;
                        continue;
                    }
                    Err(e) => return Err(e),
                };
                if let Some(ws_root) = workspaces_root {
                    remap_snapshot_workspace_paths(&mut remote_snap, ws_root);
                }
                storage.import_session_snapshot(&remote_snap)?;
                let effective_ver = storage
                    .get_session(id)?
                    .map(|s| s.sync_version)
                    .unwrap_or(remote_snap.session.sync_version);
                storage.mark_session_synced(id, effective_ver, entry.etag.as_deref())?;
                downloaded += 1;
            }
        }

        info!(
            "WebDAV sync completed: uploaded={}, downloaded={}, merged={}, skipped={}, corrupt_skipped={}",
            uploaded, downloaded, merged, skipped, corrupt_skipped
        );

        let message = if corrupt_skipped > 0 {
            format!(
                "Synced: ↑{uploaded} uploaded, ↓{downloaded} downloaded, ⇄{merged} merged ({corrupt_skipped} corrupted remote file(s) skipped)"
            )
        } else {
            format!("Synced: ↑{uploaded} uploaded, ↓{downloaded} downloaded, ⇄{merged} merged")
        };

        Ok(SyncReport {
            uploaded,
            downloaded,
            merged,
            skipped,
            synced_at: Utc::now(),
            message,
            memories_synced: 0,
            diary_synced: 0,
            companion_synced: false,
            projects_synced: 0,
            tasks_synced: 0,
            skills_synced: 0,
            workspaces_synced: 0,
            workspaces_uploaded: 0,
            workspaces_downloaded: 0,
            avatars_synced: 0,
            attachments_synced: 0,
            settings_synced: false,
            skipped_oversize_files: 0,
        })
    }

    async fn download_optional_bytes(&self, url: &str) -> Result<Option<Vec<u8>>> {
        let resp = self.send_with_retry(|| self.client.get(url)).await?;
        let status = resp.status();
        if status == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !status.is_success() {
            return Err(CoreError::Sync(format!(
                "GET {url} failed with HTTP {status}"
            )));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| CoreError::Sync(format!("read {url} bytes: {e}")))?;
        Ok(Some(bytes.to_vec()))
    }

    async fn upload_binary(&self, url: &str, content_type: &str, payload: Vec<u8>) -> Result<()> {
        let resp = self
            .send_with_retry(|| {
                self.client
                    .put(url)
                    .header("Content-Type", content_type)
                    .body(payload.clone())
            })
            .await?;
        if !resp.status().is_success() {
            return Err(CoreError::Sync(format!(
                "PUT {url} failed with HTTP {}",
                resp.status()
            )));
        }
        Ok(())
    }

    async fn download_optional_text(&self, url: &str) -> Result<Option<String>> {
        let resp = self.send_with_retry(|| self.client.get(url)).await?;
        let status = resp.status();
        if status == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !status.is_success() {
            return Err(CoreError::Sync(format!(
                "GET {url} failed with HTTP {status}"
            )));
        }
        let text = resp
            .text()
            .await
            .map_err(|e| CoreError::Sync(format!("read {url} body: {e}")))?;
        Ok(Some(text))
    }

    async fn upload_json_text(&self, url: &str, payload: String) -> Result<()> {
        let resp = self
            .send_with_retry(|| {
                self.client
                    .put(url)
                    .header("Content-Type", "application/json; charset=utf-8")
                    .body(payload.clone())
            })
            .await?;
        if !resp.status().is_success() {
            return Err(CoreError::Sync(format!(
                "PUT {url} failed with HTTP {}",
                resp.status()
            )));
        }
        Ok(())
    }

    /// Performs full bidirectional sync across sessions, long-term Memory Vault + Dream Diary,
    /// Companion `PetState`, Projects, Scheduled Tasks, Custom Skills, and Custom Avatars.
    pub async fn sync_everything(
        &self,
        storage: &Storage,
        memory: &MemoryStore,
    ) -> Result<SyncReport> {
        self.sync_everything_with_workspaces(storage, memory, None)
            .await
    }

    /// Performs full bidirectional sync including managed workspace artifact directories
    /// (both Personal Agent `companion/` and per-session `s-*` workspaces under `workspaces_root`).
    pub async fn sync_everything_with_workspaces(
        &self,
        storage: &Storage,
        memory: &MemoryStore,
        workspaces_root: Option<&Path>,
    ) -> Result<SyncReport> {
        // 1. Incremental session sync (also ensures sessions/, memory/, companion/, inbox/, meta/, workspaces/, avatars/)
        let mut report = self.sync_all_with_workspaces(storage, workspaces_root).await?;

        // 2. Memory Vault bidirectional sync (memory/memory_vault.json)
        let vault_url = self.memory_vault_url();
        let mut diary_merged = 0usize;
        if let Some(remote_text) = self.download_optional_text(&vault_url).await? {
            match serde_json::from_str::<MemoryBackupSnapshot>(&remote_text) {
                Ok(remote_snap) => {
                    let (m_merged, d_merged) = memory.merge_backup_snapshot(&remote_snap)?;
                    diary_merged = d_merged;
                    info!(
                        "Merged remote memory vault: memories_merged={}, diary_merged={}",
                        m_merged, d_merged
                    );
                }
                Err(e) => {
                    warn!("Remote memory vault JSON invalid ({e}); overwriting with local vault");
                }
            }
        }
        if diary_merged > 0 || !storage.data_dir().join("DREAMS.md").exists() {
            if let Err(e) = memory.sync_dreams_markdown(storage.data_dir()) {
                warn!("Failed to reconcile DREAMS.md after memory sync: {e}");
            }
        }
        let merged_snap = memory.export_backup_snapshot()?;
        let vault_payload = serde_json::to_string_pretty(&merged_snap)?;
        self.upload_json_text(&vault_url, vault_payload).await?;
        report.memories_synced = merged_snap.memories.len();
        report.diary_synced = merged_snap.dream_diary.len();

        // 3. Companion PetState bidirectional sync (companion/pet_state.json)
        // Strip local paid TTS/STT API keys before uploading; preserve local keys during merge.
        let pet_url = self.companion_state_url();
        let remote_text_opt = self.download_optional_text(&pet_url).await?;
        let final_pet = if let Some(remote_text) = remote_text_opt {
            match serde_json::from_str::<PetState>(&remote_text) {
                Ok(remote_pet) => storage.update_pet_state(|local_pet| {
                    let merged_pet = merge_pet_states(local_pet, &remote_pet);
                    *local_pet = merged_pet.clone();
                    Ok(merged_pet)
                })?,
                Err(e) => {
                    warn!("Remote companion pet_state JSON invalid ({e}); overwriting with local state");
                    storage.load_pet_state()?
                }
            }
        } else {
            storage.load_pet_state()?
        };
        let mut cloud_pet = final_pet;
        cloud_pet.care.voice.tts_api_key.clear();
        cloud_pet.care.voice.stt_api_key.clear();
        let pet_payload = serde_json::to_string_pretty(&cloud_pet)?;
        self.upload_json_text(&pet_url, pet_payload).await?;
        report.companion_synced = true;

        // 4. Projects / Conversation Groups bidirectional sync (meta/projects.json)
        report.projects_synced = self.sync_projects(storage, workspaces_root).await?;

        // 5. Scheduled Tasks bidirectional sync (meta/scheduled_tasks.json)
        report.tasks_synced = self.sync_scheduled_tasks(storage, workspaces_root).await?;

        // 6. Custom Skills & Disabled Toggles bidirectional sync (meta/skills.json)
        let (skills_synced, skills_skipped) = self.sync_skills(storage.data_dir()).await?;
        report.skills_synced = skills_synced;
        report.skipped_oversize_files += skills_skipped;

        // 7. Managed Session & Companion Workspace Artifact Files (workspaces/{slug}.zip)
        if let Some(ws_root) = workspaces_root {
            let (ws_total, ws_up, ws_down, ws_skipped) = self
                .sync_dir_packs(
                    ws_root,
                    &self.workspaces_manifest_url(),
                    |slug| self.workspace_zip_url(slug),
                    |_| true,
                )
                .await?;
            report.workspaces_synced = ws_total;
            report.workspaces_uploaded = ws_up;
            report.workspaces_downloaded = ws_down;
            report.skipped_oversize_files += ws_skipped;
        }

        // 8. User-Imported Custom Avatars (avatars/{slug}.zip, skipping bundled vroid-* models)
        let avatars_root = storage.data_dir().join("avatars");
        if avatars_root.is_dir() || self.download_optional_text(&self.avatars_manifest_url()).await?.is_some() {
            let (av_total, _, _, av_skipped) = self
                .sync_dir_packs(
                    &avatars_root,
                    &self.avatars_manifest_url(),
                    |slug| self.avatar_zip_url(slug),
                    |slug| !slug.starts_with("vroid-"),
                )
                .await?;
            report.avatars_synced = av_total;
            report.skipped_oversize_files += av_skipped;
        }

        // 9. Content-Addressed Attachments & Binary Blobs (meta/attachments.json + blobs/{sha256})
        let (att_synced, att_skipped) = self.sync_attachments_and_blobs(storage).await?;
        report.attachments_synced = att_synced;
        report.skipped_oversize_files += att_skipped;

        // 10. Non-Secret Portable AppSettings & Client UI State (meta/settings_portable.json)
        report.settings_synced = self.sync_portable_settings(storage, workspaces_root).await?;

        // 11. Unified human-readable summary
        report.synced_at = Utc::now();
        let oversize_note = if report.skipped_oversize_files > 0 {
            format!(" | {} oversize file(s) skipped", report.skipped_oversize_files)
        } else {
            String::new()
        };
        report.message = format!(
            "{} | Memory Vault: {} memories, {} diary entries | Projects: {}, Tasks: {}, Skills: {}, Workspaces: {} (↑{} ↓{}), Avatars: {}, Attachments: {} | Portable settings & Companion synced{}",
            report.message,
            report.memories_synced,
            report.diary_synced,
            report.projects_synced,
            report.tasks_synced,
            report.skills_synced,
            report.workspaces_synced,
            report.workspaces_uploaded,
            report.workspaces_downloaded,
            report.avatars_synced,
            report.attachments_synced,
            oversize_note,
        );

        Ok(report)
    }

    async fn sync_projects(
        &self,
        storage: &Storage,
        workspaces_root: Option<&Path>,
    ) -> Result<usize> {
        let url = self.projects_url();
        let local_list = storage.list_projects()?;
        let mut merged: BTreeMap<String, Project> = local_list
            .into_iter()
            .map(|p| (p.id.clone(), p))
            .collect();

        if let Some(raw) = self.download_optional_text(&url).await? {
            match serde_json::from_str::<Vec<Project>>(&raw) {
                Ok(remote_list) => {
                    for mut rp in remote_list {
                        if let Some(ws_root) = workspaces_root {
                            remap_opt_workspace_path(&mut rp.workspace_dir, ws_root);
                        }
                        let take_remote = merged
                            .get(&rp.id)
                            .is_none_or(|lp| rp.updated_at > lp.updated_at);
                        if take_remote {
                            storage.upsert_project(&rp)?;
                            merged.insert(rp.id.clone(), rp);
                        }
                    }
                }
                Err(e) => {
                    warn!("Remote projects.json invalid ({e}); overwriting with local projects");
                }
            }
        }

        let final_list: Vec<Project> = merged.into_values().collect();
        if !final_list.is_empty() {
            let payload = serde_json::to_string_pretty(&final_list)?;
            self.upload_json_text(&url, payload).await?;
        }
        Ok(final_list.len())
    }

    async fn sync_scheduled_tasks(
        &self,
        storage: &Storage,
        workspaces_root: Option<&Path>,
    ) -> Result<usize> {
        let url = self.scheduled_tasks_url();
        let local_list = storage.list_scheduled_tasks()?;
        let mut merged: BTreeMap<String, ScheduledTask> = local_list
            .into_iter()
            .map(|t| (t.id.clone(), t))
            .collect();

        if let Some(raw) = self.download_optional_text(&url).await? {
            match serde_json::from_str::<Vec<ScheduledTask>>(&raw) {
                Ok(remote_list) => {
                    for mut rt in remote_list {
                        if let Some(ws_root) = workspaces_root {
                            remap_opt_workspace_path(&mut rt.workspace_dir, ws_root);
                        }
                        let take_remote = merged.get(&rt.id).is_none_or(|lt| {
                            let r_ts = rt.last_run_at.unwrap_or(rt.created_at);
                            let l_ts = lt.last_run_at.unwrap_or(lt.created_at);
                            r_ts > l_ts
                        });
                        if take_remote {
                            storage.upsert_scheduled_task(&rt)?;
                            merged.insert(rt.id.clone(), rt);
                        }
                    }
                }
                Err(e) => {
                    warn!("Remote scheduled_tasks.json invalid ({e}); overwriting with local tasks");
                }
            }
        }

        let final_list: Vec<ScheduledTask> = merged.into_values().collect();
        if !final_list.is_empty() {
            let payload = serde_json::to_string_pretty(&final_list)?;
            self.upload_json_text(&url, payload).await?;
        }
        Ok(final_list.len())
    }

    async fn sync_skills(&self, data_dir: &Path) -> Result<(usize, usize)> {
        let url = self.skills_url();
        let (mut local_snap, skipped_oversize) = collect_local_skills_snapshot(data_dir);

        if let Some(raw) = self.download_optional_text(&url).await? {
            match serde_json::from_str::<SkillsBackupSnapshot>(&raw) {
                Ok(remote_snap) => {
                    // Merge disabled_skills: newer snapshot wins if timestamps differ cleanly,
                    // otherwise keep union when local is empty.
                    if remote_snap.updated_at > local_snap.updated_at
                        || (local_snap.disabled_skills.is_empty()
                            && !remote_snap.disabled_skills.is_empty())
                    {
                        local_snap.disabled_skills = remote_snap.disabled_skills.clone();
                        let _ = write_disabled_skills(data_dir, &local_snap.disabled_skills);
                    }

                    for (slug, remote_pack) in remote_snap.skills {
                        if !is_safe_pack_slug(&slug) {
                            continue;
                        }
                        let take_remote = local_snap
                            .skills
                            .get(&slug)
                            .is_none_or(|lp| remote_pack.updated_at > lp.updated_at);
                        if take_remote {
                            if let Err(e) = write_skill_pack(data_dir, &slug, &remote_pack) {
                                warn!("Failed to restore synced skill '{slug}': {e}");
                            } else {
                                local_snap.skills.insert(slug, remote_pack);
                            }
                        }
                    }
                }
                Err(e) => {
                    warn!("Remote skills.json invalid ({e}); overwriting with local skills");
                }
            }
        }

        let count = local_snap.skills.len();
        if count > 0 || !local_snap.disabled_skills.is_empty() {
            let payload = serde_json::to_string_pretty(&local_snap)?;
            self.upload_json_text(&url, payload).await?;
        }
        Ok((count, skipped_oversize))
    }

    async fn sync_dir_packs(
        &self,
        local_root: &Path,
        manifest_url: &str,
        zip_url_for: impl Fn(&str) -> String,
        include_slug: impl Fn(&str) -> bool,
    ) -> Result<(usize, usize, usize, usize)> {
        let mut remote_manifest: DirPackManifest =
            match self.download_optional_text(manifest_url).await? {
                Some(raw) => serde_json::from_str(&raw).unwrap_or_default(),
                None => DirPackManifest::default(),
            };

        let mut local_packs: BTreeMap<String, (DirPackEntry, PathBuf)> = BTreeMap::new();
        let mut skipped_oversize = 0usize;
        if local_root.is_dir()
            && let Ok(entries) = fs::read_dir(local_root)
        {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let Some(slug) = path.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                if !is_safe_pack_slug(slug) || !include_slug(slug) {
                    continue;
                }
                let (digest_opt, skipped) = compute_dir_pack_digest(&path);
                skipped_oversize += skipped;
                if let Some(digest) = digest_opt {
                    local_packs.insert(slug.to_string(), (digest, path));
                }
            }
        }

        let mut all_slugs: HashSet<String> = local_packs.keys().cloned().collect();
        for slug in remote_manifest.entries.keys() {
            if is_safe_pack_slug(slug) && include_slug(slug) {
                all_slugs.insert(slug.clone());
            }
        }

        let mut sorted_slugs: Vec<String> = all_slugs.into_iter().collect();
        sorted_slugs.sort();

        let mut uploaded = 0usize;
        let mut downloaded = 0usize;
        let mut manifest_dirty = false;

        for slug in sorted_slugs {
            let local_opt = local_packs.get(&slug);
            let remote_opt = remote_manifest.entries.get(&slug).cloned();

            match (local_opt, remote_opt) {
                (Some((local_entry, _)), Some(remote_entry))
                    if local_entry.sha256 == remote_entry.sha256 =>
                {
                    // Identical content hash -> skip transferring archive!
                }
                (None, Some(remote_entry)) => {
                    // Remote-only workspace/avatar -> download and extract locally
                    let zurl = zip_url_for(&slug);
                    if let Some(zip_bytes) = self.download_optional_bytes(&zurl).await? {
                        let target_dir = local_root.join(&slug);
                        if let Err(e) =
                            extract_dir_pack_merge(&zip_bytes, &target_dir, remote_entry.updated_at)
                        {
                            warn!("Failed to extract synced pack '{slug}': {e}");
                        } else {
                            downloaded += 1;
                        }
                    }
                }
                (Some((local_entry, local_dir)), None) => {
                    // Local-only non-empty workspace/avatar -> pack & upload
                    match build_dir_pack_zip(local_dir) {
                        Ok(zip_bytes) => {
                            let zurl = zip_url_for(&slug);
                            self.upload_binary(&zurl, "application/zip", zip_bytes)
                                .await?;
                            remote_manifest
                                .entries
                                .insert(slug.clone(), local_entry.clone());
                            uploaded += 1;
                            manifest_dirty = true;
                        }
                        Err(e) => {
                            warn!("Skipping pack upload for '{slug}': {e}");
                        }
                    }
                }
                (Some((_, local_dir)), Some(remote_entry)) => {
                    // Both exist with different hashes -> non-destructive merge by per-file mtime
                    let zurl = zip_url_for(&slug);
                    if let Some(zip_bytes) = self.download_optional_bytes(&zurl).await?
                        && let Err(e) =
                            extract_dir_pack_merge(&zip_bytes, local_dir, remote_entry.updated_at)
                    {
                        warn!("Failed to merge remote pack '{slug}': {e}");
                    }
                    let (merged_opt, _) = compute_dir_pack_digest(local_dir);
                    if let Some(merged_digest) = merged_opt {
                        if merged_digest.sha256 != remote_entry.sha256 {
                            match build_dir_pack_zip(local_dir) {
                                Ok(zip_bytes) => {
                                    self.upload_binary(&zurl, "application/zip", zip_bytes)
                                        .await?;
                                    remote_manifest.entries.insert(slug.clone(), merged_digest);
                                    uploaded += 1;
                                    manifest_dirty = true;
                                }
                                Err(e) => {
                                    warn!("Skipping merged pack upload for '{slug}': {e}");
                                }
                            }
                        } else {
                            downloaded += 1;
                        }
                    }
                }
                (None, None) => {}
            }
        }

        if manifest_dirty {
            let payload = serde_json::to_string_pretty(&remote_manifest)?;
            self.upload_json_text(manifest_url, payload).await?;
        }

        Ok((remote_manifest.entries.len(), uploaded, downloaded, skipped_oversize))
    }

    async fn sync_attachments_and_blobs(&self, storage: &Storage) -> Result<(usize, usize)> {
        let meta_url = self.attachments_meta_url();
        let local_list = storage.list_attachments()?;
        let mut merged_meta: BTreeMap<String, AttachmentMeta> = local_list
            .into_iter()
            .map(|a| (a.id.clone(), a))
            .collect();
        let mut remote_uploaded_blobs: BTreeSet<String> = BTreeSet::new();
        let mut manifest_dirty = false;

        if let Some(raw) = self.download_optional_text(&meta_url).await? {
            match serde_json::from_str::<AttachmentsBackupSnapshot>(&raw) {
                Ok(remote_snap) => {
                    remote_uploaded_blobs = remote_snap.uploaded_blobs;
                    for meta in remote_snap.attachments {
                        if !merged_meta.contains_key(&meta.id) {
                            storage.upsert_attachment_meta(&meta)?;
                            merged_meta.insert(meta.id.clone(), meta);
                        }
                    }
                }
                Err(e) => {
                    warn!("Remote attachments.json invalid ({e}); rebuilding from local attachments");
                    manifest_dirty = true;
                }
            }
        }

        let mut unique_shas: BTreeSet<String> = BTreeSet::new();
        for meta in merged_meta.values() {
            if !meta.sha256.is_empty() && meta.sha256.chars().all(|c| c.is_ascii_hexdigit()) {
                unique_shas.insert(meta.sha256.clone());
            }
        }
        // Also discover any local blobs on disk not yet listed in remote manifest
        if let Ok(entries) = fs::read_dir(storage.blobs_dir()) {
            for entry in entries.flatten() {
                if !entry.file_type().is_ok_and(|t| t.is_file()) {
                    continue;
                }
                if let Some(name) = entry.file_name().to_str()
                    && name.len() == 64
                    && name.chars().all(|c| c.is_ascii_hexdigit())
                {
                    unique_shas.insert(name.to_string());
                }
            }
        }

        let mut skipped_oversize = 0usize;
        for sha in &unique_shas {
            let local_has = storage.has_blob(sha);
            let remote_has = remote_uploaded_blobs.contains(sha);
            if local_has && !remote_has {
                match storage.read_blob(sha) {
                    Ok(bytes) => {
                        if bytes.len() as u64 > MAX_SYNC_FILE_BYTES {
                            warn!(
                                "Skipping oversize attachment blob '{sha}' ({} bytes > {} limit)",
                                bytes.len(),
                                MAX_SYNC_FILE_BYTES
                            );
                            skipped_oversize += 1;
                            continue;
                        }
                        let burl = self.blob_file_url(sha);
                        self.upload_binary(&burl, "application/octet-stream", bytes)
                            .await?;
                        remote_uploaded_blobs.insert(sha.clone());
                        manifest_dirty = true;
                    }
                    Err(e) => {
                        warn!("Failed reading local blob '{sha}' for upload: {e}");
                    }
                }
            } else if !local_has {
                let burl = self.blob_file_url(sha);
                if let Some(bytes) = self.download_optional_bytes(&burl).await? {
                    if let Err(e) = storage.write_blob_verified(sha, &bytes) {
                        warn!("Failed verifying/writing synced blob '{sha}': {e}");
                    } else if remote_uploaded_blobs.insert(sha.clone()) {
                        manifest_dirty = true;
                    }
                }
            }
        }

        let total = merged_meta.len().max(remote_uploaded_blobs.len());
        if manifest_dirty || (!merged_meta.is_empty() && !remote_uploaded_blobs.is_empty()) {
            let snap = AttachmentsBackupSnapshot {
                attachments: merged_meta.into_values().collect(),
                uploaded_blobs: remote_uploaded_blobs,
                updated_at: Utc::now(),
            };
            let payload = serde_json::to_string_pretty(&snap)?;
            self.upload_json_text(&meta_url, payload).await?;
        }
        Ok((total, skipped_oversize))
    }

    async fn sync_portable_settings(
        &self,
        storage: &Storage,
        workspaces_root: Option<&Path>,
    ) -> Result<bool> {
        let url = self.portable_settings_url();
        let local_has_saved = storage.has_saved_settings()?;
        let mut local_settings = storage.load_settings()?;
        let mut local_settings_ts = storage.app_settings_updated_at()?;
        let mut local_ui_state = storage.load_client_ui_state()?;

        if let Some(raw) = self.download_optional_text(&url).await? {
            match serde_json::from_str::<PortableSettingsSnapshot>(&raw) {
                Ok(remote_snap) => {
                    if let Some(remote_app) = remote_snap.app_settings.as_ref() {
                        let remote_ts = remote_snap
                            .app_settings_updated_at
                            .unwrap_or(remote_snap.updated_at);
                        let take_remote = !local_has_saved
                            || local_settings_ts.is_none_or(|lt| remote_ts > lt);
                        if take_remote {
                            let merged = merge_portable_app_settings(
                                &local_settings,
                                remote_app,
                                workspaces_root,
                            );
                            storage.save_settings_with_timestamp(&merged, remote_ts)?;
                            local_settings = merged;
                            local_settings_ts = Some(remote_ts);
                        }
                    }

                    if let Some(remote_ui) = remote_snap.client_ui_state.as_ref() {
                        let take_remote_ui = local_ui_state
                            .as_ref()
                            .is_none_or(|lu| remote_ui.updated_at > lu.updated_at);
                        if take_remote_ui {
                            storage.save_client_ui_state_with_timestamp(remote_ui)?;
                            local_ui_state = Some(remote_ui.clone());
                        }
                    }
                }
                Err(e) => {
                    warn!("Remote settings_portable.json invalid ({e}); overwriting with local portable settings");
                }
            }
        }

        let effective_settings_ts = local_settings_ts.unwrap_or_else(Utc::now);
        let cloud_snap = PortableSettingsSnapshot {
            version: default_portable_settings_version(),
            app_settings: if local_has_saved || local_settings_ts.is_some() {
                Some(redact_app_settings_for_cloud(&local_settings))
            } else {
                None
            },
            app_settings_updated_at: if local_has_saved || local_settings_ts.is_some() {
                Some(effective_settings_ts)
            } else {
                None
            },
            client_ui_state: local_ui_state,
            updated_at: Utc::now(),
        };
        if cloud_snap.app_settings.is_some() || cloud_snap.client_ui_state.is_some() {
            let payload = serde_json::to_string_pretty(&cloud_snap)?;
            self.upload_json_text(&url, payload).await?;
            return Ok(true);
        }
        Ok(false)
    }

    /// Pulls pending remote mobile commands from `inbox/mobile_commands.json` and clears
    /// the inbox file once non-empty commands have been retrieved.
    pub async fn pull_and_clear_remote_inbox(&self) -> Result<Vec<String>> {
        let inbox_url = self.mobile_inbox_url();
        let Some(raw) = self.download_optional_text(&inbox_url).await? else {
            return Ok(Vec::new());
        };
        let commands = parse_remote_inbox_commands(&raw);
        if !commands.is_empty() {
            self.upload_json_text(&inbox_url, "[]".to_string()).await?;
        }
        Ok(commands)
    }
}

fn is_pristine_pet(pet: &PetState) -> bool {
    pet.xp == 0
        && pet.total_tasks_completed == 0
        && pet.total_pets == 0
        && pet.personal_session_id.is_none()
        && pet.custom_persona_prompt.trim().is_empty()
        && pet.daily_schedule.is_empty()
}

fn has_real_pet_history(pet: &PetState) -> bool {
    pet.xp > 0
        || pet.total_tasks_completed > 0
        || pet.total_pets > 0
        || pet.personal_session_id.is_some()
        || !pet.custom_persona_prompt.trim().is_empty()
        || !pet.daily_schedule.is_empty()
        || pet.name != "星灵 · Lumi"
        || pet.species != "anime_girl"
        || pet.personality != "warm"
        || pet.skin != "terracotta"
}

fn max_opt_datetime(a: Option<DateTime<Utc>>, b: Option<DateTime<Utc>>) -> Option<DateTime<Utc>> {
    match (a, b) {
        (Some(x), Some(y)) => Some(x.max(y)),
        (Some(x), None) | (None, Some(x)) => Some(x),
        (None, None) => None,
    }
}

fn merge_pet_states(local: &PetState, remote: &PetState) -> PetState {
    let local_pristine = is_pristine_pet(local);
    let remote_pristine = is_pristine_pet(remote);

    let (primary, secondary) = if local_pristine && has_real_pet_history(remote) {
        (remote, local)
    } else if remote_pristine && has_real_pet_history(local) {
        (local, remote)
    } else if remote.last_interaction_at > local.last_interaction_at {
        (remote, local)
    } else {
        (local, remote)
    };

    let mut merged = primary.clone();

    // Preserve monotonic progression counters and unlocks across devices
    merged.xp = local.xp.max(remote.xp);
    let max_level = local.level.max(remote.level);
    merged.affection = local.affection.max(remote.affection).min(1000);
    merged.total_tokens_fed = local.total_tokens_fed.max(remote.total_tokens_fed);
    merged.total_tools_watched = local.total_tools_watched.max(remote.total_tools_watched);
    merged.total_tasks_completed = local.total_tasks_completed.max(remote.total_tasks_completed);
    merged.total_pets = local.total_pets.max(remote.total_pets);
    merged.coding_xp = local.coding_xp.max(remote.coding_xp);
    merged.design_xp = local.design_xp.max(remote.design_xp);
    merged.research_xp = local.research_xp.max(remote.research_xp);
    merged.automation_xp = local.automation_xp.max(remote.automation_xp);

    // Union of unlocked_accessories preserving primary order
    for acc in &secondary.unlocked_accessories {
        if !merged.unlocked_accessories.iter().any(|a| a == acc) {
            merged.unlocked_accessories.push(acc.clone());
        }
    }

    // Preserve non-empty personal_session_id and custom_persona_prompt
    if merged
        .personal_session_id
        .as_deref()
        .is_none_or(|s| s.trim().is_empty())
        && secondary
            .personal_session_id
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
    {
        merged.personal_session_id = secondary.personal_session_id.clone();
    }
    if merged.custom_persona_prompt.trim().is_empty()
        && !secondary.custom_persona_prompt.trim().is_empty()
    {
        merged.custom_persona_prompt = secondary.custom_persona_prompt.clone();
    }
    if merged
        .custom_avatar_id
        .as_deref()
        .is_none_or(|s| s.trim().is_empty())
        && secondary
            .custom_avatar_id
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
    {
        merged.custom_avatar_id = secondary.custom_avatar_id.clone();
    }

    // Preserve monotonic care telemetry
    merged.care.total_compactions = local
        .care
        .total_compactions
        .max(remote.care.total_compactions);
    merged.care.total_archived_messages = local
        .care
        .total_archived_messages
        .max(remote.care.total_archived_messages);
    merged.care.last_compacted_at =
        max_opt_datetime(local.care.last_compacted_at, remote.care.last_compacted_at);
    merged.care.last_dreamed_at =
        max_opt_datetime(local.care.last_dreamed_at, remote.care.last_dreamed_at);
    merged.care.last_cloud_backup_at = max_opt_datetime(
        local.care.last_cloud_backup_at,
        remote.care.last_cloud_backup_at,
    );
    merged.care.last_daily_plan_asked_date = match (
        local.care.last_daily_plan_asked_date.as_deref(),
        remote.care.last_daily_plan_asked_date.as_deref(),
    ) {
        (Some(a), Some(b)) => Some(a.max(b).to_string()),
        (Some(a), None) | (None, Some(a)) => Some(a.to_string()),
        (None, None) => None,
    };

    // Merge daily_schedule items across devices by id, keeping monotonic completion & reminder flags
    for sec_item in &secondary.daily_schedule {
        if let Some(existing) = merged
            .daily_schedule
            .iter_mut()
            .find(|item| item.id == sec_item.id)
        {
            existing.completed |= sec_item.completed;
            existing.reminded_before |= sec_item.reminded_before;
            existing.reminded_at_start |= sec_item.reminded_at_start;
        } else {
            merged.daily_schedule.push(sec_item.clone());
        }
    }

    merged.created_at = local.created_at.min(remote.created_at);
    merged.last_tick_at = local.last_tick_at.max(remote.last_tick_at);

    // Always preserve local machine's paid TTS/STT API keys (never overwritten by redacted cloud state)
    if !local.care.voice.tts_api_key.trim().is_empty() {
        merged.care.voice.tts_api_key = local.care.voice.tts_api_key.clone();
    }
    if !local.care.voice.stt_api_key.trim().is_empty() {
        merged.care.voice.stt_api_key = local.care.voice.stt_api_key.clone();
    }

    merged.sync_level_and_unlocks();
    merged.level = merged.level.max(max_level);
    merged
}

fn is_safe_pack_slug(slug: &str) -> bool {
    !slug.is_empty()
        && !slug.starts_with('.')
        && slug != "."
        && slug != ".."
        && !slug.contains('/')
        && !slug.contains('\\')
        && !slug.contains("..")
}

fn is_safe_rel_path(rel: &str) -> Option<PathBuf> {
    let p = Path::new(rel);
    if p.is_absolute() {
        return None;
    }
    let mut clean = PathBuf::new();
    for comp in p.components() {
        match comp {
            Component::Normal(seg) => clean.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if clean.as_os_str().is_empty() {
        None
    } else {
        Some(clean)
    }
}

fn remap_opt_workspace_path(opt: &mut Option<String>, local_workspaces_root: &Path) {
    let Some(raw) = opt.as_deref() else {
        return;
    };
    if Path::new(raw).exists() {
        return;
    }
    if let Some(remapped) = remap_managed_workspace_path(raw, local_workspaces_root) {
        *opt = Some(remapped);
    }
}

fn remap_managed_workspace_path(raw: &str, local_workspaces_root: &Path) -> Option<String> {
    let normalized = raw.replace('\\', "/");
    let marker = "/Orrery-Workspaces/";
    let idx = normalized.find(marker)?;
    let tail = &normalized[idx + marker.len()..];
    let safe_tail = is_safe_rel_path(tail)?;
    Some(local_workspaces_root.join(safe_tail).to_string_lossy().to_string())
}

fn is_sensitive_env_key(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    [
        "KEY",
        "TOKEN",
        "SECRET",
        "PASSWORD",
        "PASSWD",
        "AUTH",
        "CREDENTIAL",
        "COOKIE",
        "PRIVATE",
        "BEARER",
    ]
    .iter()
    .any(|needle| upper.contains(needle))
}

fn redact_app_settings_for_cloud(settings: &AppSettings) -> AppSettings {
    let mut cloud = settings.clone();
    cloud.anthropic.api_key.clear();
    cloud.openai.api_key.clear();
    cloud.gemini.api_key.clear();
    cloud.webdav = WebDavSyncConfig::default();
    cloud.search.serper_api_key.clear();
    cloud.search.tavily_api_key.clear();
    cloud.search.brave_api_key.clear();

    // Only keep default_workspace in cloud if it points inside managed Orrery-Workspaces
    if let Some(ws) = cloud.default_workspace.as_deref() {
        if !ws.replace('\\', "/").contains("/Orrery-Workspaces/") {
            cloud.default_workspace = None;
        }
    }

    for srv in &mut cloud.mcp_servers {
        srv.env.retain(|k, _| !is_sensitive_env_key(k));
    }
    for harness in &mut cloud.acp_harnesses {
        harness.env.retain(|k, _| !is_sensitive_env_key(k));
    }
    cloud
}

fn merge_portable_app_settings(
    local: &AppSettings,
    remote_redacted: &AppSettings,
    local_workspaces_root: Option<&Path>,
) -> AppSettings {
    let mut merged = remote_redacted.clone();

    // Always preserve local machine's secret credentials & WebDAV configuration
    merged.anthropic.api_key = local.anthropic.api_key.clone();
    merged.openai.api_key = local.openai.api_key.clone();
    merged.gemini.api_key = local.gemini.api_key.clone();
    merged.webdav = local.webdav.clone();
    merged.search.serper_api_key = local.search.serper_api_key.clone();
    merged.search.tavily_api_key = local.search.tavily_api_key.clone();
    merged.search.brave_api_key = local.search.brave_api_key.clone();

    if merged.default_workspace.is_some() {
        if let Some(ws_root) = local_workspaces_root {
            remap_opt_workspace_path(&mut merged.default_workspace, ws_root);
        }
    } else {
        merged.default_workspace = local.default_workspace.clone();
    }

    // Re-attach local machine's sensitive env vars on matching MCP servers / ACP harnesses
    for srv in &mut merged.mcp_servers {
        if let Some(local_srv) = local.mcp_servers.iter().find(|s| s.id == srv.id) {
            for (k, v) in &local_srv.env {
                if is_sensitive_env_key(k) && !v.is_empty() {
                    srv.env.insert(k.clone(), v.clone());
                }
            }
        }
    }
    for harness in &mut merged.acp_harnesses {
        if let Some(local_h) = local.acp_harnesses.iter().find(|h| h.id == harness.id) {
            for (k, v) in &local_h.env {
                if is_sensitive_env_key(k) && !v.is_empty() {
                    harness.env.insert(k.clone(), v.clone());
                }
            }
        }
    }

    merged
}

fn remap_snapshot_workspace_paths(snap: &mut SessionSnapshot, local_workspaces_root: &Path) {
    remap_opt_workspace_path(&mut snap.session.workspace_dir, local_workspaces_root);
    for art in &mut snap.artifacts {
        remap_opt_workspace_path(&mut art.file_path, local_workspaces_root);
    }
    for cp in &mut snap.file_checkpoints {
        if !Path::new(&cp.file_path).exists()
            && let Some(remapped) =
                remap_managed_workspace_path(&cp.file_path, local_workspaces_root)
        {
            cp.file_path = remapped;
        }
    }
}

fn should_skip_workspace_entry(entry: &walkdir::DirEntry) -> bool {
    let name = entry.file_name().to_string_lossy();
    if name == ".DS_Store" || name.ends_with(".tmp") || name.ends_with(".swp") {
        return true;
    }
    if entry.file_type().is_dir() && IGNORED_WORKSPACE_DIRS.contains(&name.as_ref()) {
        return true;
    }
    false
}

fn collect_pack_files(dir: &Path) -> (Vec<(String, PathBuf, u64, DateTime<Utc>)>, usize) {
    let mut files = Vec::new();
    let mut total_bytes = 0u64;
    let mut skipped_oversize = 0usize;

    let walker = WalkDir::new(dir)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| e.depth() == 0 || !should_skip_workspace_entry(e));

    for entry in walker.flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let len = meta.len();
        if len > MAX_SYNC_FILE_BYTES || total_bytes.saturating_add(len) > MAX_SYNC_ARCHIVE_BYTES {
            warn!(
                "Skipping oversize sync file '{}' ({len} bytes; limits {} / {} bytes)",
                path.display(),
                MAX_SYNC_FILE_BYTES,
                MAX_SYNC_ARCHIVE_BYTES
            );
            skipped_oversize += 1;
            continue;
        }
        let Ok(rel) = path.strip_prefix(dir) else {
            continue;
        };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if is_safe_rel_path(&rel_str).is_none() {
            continue;
        }
        let mtime = meta
            .modified()
            .ok()
            .map(DateTime::<Utc>::from)
            .unwrap_or_else(Utc::now);
        total_bytes = total_bytes.saturating_add(len);
        files.push((rel_str, path.to_path_buf(), len, mtime));
    }

    files.sort_by(|a, b| a.0.cmp(&b.0));
    (files, skipped_oversize)
}

fn compute_dir_pack_digest(dir: &Path) -> (Option<DirPackEntry>, usize) {
    let (files, skipped_oversize) = collect_pack_files(dir);
    if files.is_empty() {
        return (None, skipped_oversize);
    }
    let mut hasher = Sha256::new();
    let mut total_bytes = 0u64;
    let mut latest_mtime: Option<DateTime<Utc>> = None;

    for (rel, path, len, mtime) in &files {
        let Ok(bytes) = fs::read(path) else {
            continue;
        };
        hasher.update(rel.as_bytes());
        hasher.update(b"\0");
        hasher.update((bytes.len() as u64).to_le_bytes());
        hasher.update(&bytes);
        hasher.update(b"\n");
        total_bytes = total_bytes.saturating_add(*len);
        latest_mtime = Some(match latest_mtime {
            Some(prev) => prev.max(*mtime),
            None => *mtime,
        });
    }

    (
        Some(DirPackEntry {
            sha256: hex::encode(hasher.finalize()),
            updated_at: latest_mtime.unwrap_or_else(Utc::now),
            file_count: files.len(),
            total_bytes,
        }),
        skipped_oversize,
    )
}

fn build_dir_pack_zip(dir: &Path) -> Result<Vec<u8>> {
    let (files, _) = collect_pack_files(dir);
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (rel, path, _, _) in files {
            let bytes = fs::read(&path)?;
            zip.start_file(&rel, opts)
                .map_err(|e| CoreError::Sync(format!("zip start_file '{rel}': {e}")))?;
            zip.write_all(&bytes)?;
        }
        zip.finish()
            .map_err(|e| CoreError::Sync(format!("zip finish: {e}")))?;
    }
    Ok(cursor.into_inner())
}

fn extract_dir_pack_merge(
    zip_bytes: &[u8],
    target_dir: &Path,
    remote_updated_at: DateTime<Utc>,
) -> Result<()> {
    fs::create_dir_all(target_dir)?;
    let mut archive = ZipArchive::new(Cursor::new(zip_bytes))
        .map_err(|e| CoreError::Sync(format!("open zip archive: {e}")))?;

    let mut total_written = 0u64;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| CoreError::Sync(format!("zip entry {i}: {e}")))?;
        if entry.is_dir() {
            continue;
        }
        let Some(safe_rel) = is_safe_rel_path(entry.name()) else {
            continue;
        };
        if entry.size() > MAX_SYNC_FILE_BYTES
            || total_written.saturating_add(entry.size()) > MAX_SYNC_ARCHIVE_BYTES
        {
            continue;
        }
        let mut content = Vec::with_capacity(entry.size().min(MAX_SYNC_FILE_BYTES) as usize);
        entry.read_to_end(&mut content)?;
        total_written = total_written.saturating_add(content.len() as u64);

        let dst = target_dir.join(&safe_rel);
        if dst.exists() {
            // Non-destructive merge: only overwrite if content differs AND remote pack is strictly newer
            if let Ok(existing_bytes) = fs::read(&dst)
                && existing_bytes == content
            {
                continue;
            }
            let local_mtime = fs::metadata(&dst)
                .and_then(|m| m.modified())
                .ok()
                .map(DateTime::<Utc>::from);
            if local_mtime.is_some_and(|lm| lm >= remote_updated_at) {
                continue;
            }
        }
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&dst, &content)?;
    }
    Ok(())
}

fn collect_local_skills_snapshot(data_dir: &Path) -> (SkillsBackupSnapshot, usize) {
    let disabled_path = data_dir.join("disabled_skills.json");
    let disabled_skills: Vec<String> = fs::read_to_string(&disabled_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
        .unwrap_or_default();

    let mut latest = fs::metadata(&disabled_path)
        .and_then(|m| m.modified())
        .ok()
        .map(DateTime::<Utc>::from)
        .unwrap_or_else(|| DateTime::<Utc>::from(SystemTime::UNIX_EPOCH));

    let mut skills = BTreeMap::new();
    let mut skipped_oversize = 0usize;
    let skills_root = data_dir.join("skills");
    if let Ok(entries) = fs::read_dir(&skills_root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let Some(slug) = dir.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if !is_safe_pack_slug(slug) {
                continue;
            }
            let mut files = BTreeMap::new();
            let mut pack_mtime = DateTime::<Utc>::from(SystemTime::UNIX_EPOCH);
            for sub in WalkDir::new(&dir)
                .max_depth(MAX_SKILL_WALK_DEPTH)
                .follow_links(false)
                .into_iter()
                .flatten()
            {
                if !sub.file_type().is_file() {
                    continue;
                }
                let Ok(meta) = sub.metadata() else {
                    continue;
                };
                if meta.len() > MAX_SKILL_FILE_BYTES {
                    warn!(
                        "Skipping oversize skill file '{}' ({} bytes > {} limit)",
                        sub.path().display(),
                        meta.len(),
                        MAX_SKILL_FILE_BYTES
                    );
                    skipped_oversize += 1;
                    continue;
                }
                let Ok(rel) = sub.path().strip_prefix(&dir) else {
                    continue;
                };
                let rel_str = rel.to_string_lossy().replace('\\', "/");
                if is_safe_rel_path(&rel_str).is_none() {
                    continue;
                }
                if let Ok(text) = fs::read_to_string(sub.path()) {
                    let mtime = meta
                        .modified()
                        .ok()
                        .map(DateTime::<Utc>::from)
                        .unwrap_or_else(Utc::now);
                    pack_mtime = pack_mtime.max(mtime);
                    files.insert(rel_str, text);
                }
            }
            if !files.is_empty() {
                latest = latest.max(pack_mtime);
                skills.insert(
                    slug.to_string(),
                    SkillPackSnapshot {
                        updated_at: pack_mtime,
                        files,
                    },
                );
            }
        }
    }

    (
        SkillsBackupSnapshot {
            disabled_skills,
            skills,
            updated_at: latest,
        },
        skipped_oversize,
    )
}

fn write_disabled_skills(data_dir: &Path, disabled: &[String]) -> Result<()> {
    let path = data_dir.join("disabled_skills.json");
    let raw = serde_json::to_string_pretty(disabled)?;
    fs::write(path, raw)?;
    Ok(())
}

fn write_skill_pack(data_dir: &Path, slug: &str, pack: &SkillPackSnapshot) -> Result<()> {
    if !is_safe_pack_slug(slug) {
        return Ok(());
    }
    let dir = data_dir.join("skills").join(slug);
    fs::create_dir_all(&dir)?;
    for (rel, content) in &pack.files {
        let Some(safe_rel) = is_safe_rel_path(rel) else {
            continue;
        };
        let dst = dir.join(safe_rel);
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(dst, content)?;
    }
    Ok(())
}

fn extract_commands_from_json_array(items: &[serde_json::Value]) -> Vec<String> {
    let mut out = Vec::new();
    for item in items {
        let candidate = match item {
            serde_json::Value::String(s) => Some(s.as_str()),
            serde_json::Value::Object(map) => map
                .get("command")
                .or_else(|| map.get("text"))
                .or_else(|| map.get("prompt"))
                .and_then(|v| v.as_str()),
            _ => None,
        };
        if let Some(raw) = candidate {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                out.push(trimmed.to_string());
            }
        }
    }
    out
}

fn parse_remote_inbox_commands(raw: &str) -> Vec<String> {
    let cleaned = raw.trim_start_matches('\u{feff}').trim();
    if cleaned.is_empty() {
        return Vec::new();
    }

    if let Ok(val) = serde_json::from_str::<serde_json::Value>(cleaned) {
        return match val {
            serde_json::Value::Array(arr) => extract_commands_from_json_array(&arr),
            serde_json::Value::Object(map) => map
                .get("commands")
                .and_then(|v| v.as_array())
                .map(|arr| extract_commands_from_json_array(arr))
                .unwrap_or_default(),
            serde_json::Value::String(s) => s
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(ToString::to_string)
                .collect(),
            _ => Vec::new(),
        };
    }

    cleaned
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(ToString::to_string)
        .collect()
}

fn snapshot_has_unseen_items(remote_snap: &SessionSnapshot, local_snap: &SessionSnapshot) -> bool {
    let local_deleted: HashSet<&str> = local_snap
        .deleted_message_ids
        .iter()
        .map(String::as_str)
        .collect();
    let unseen_messages = remote_snap.messages.iter().any(|rm| {
        !local_deleted.contains(rm.id.as_str())
            && !local_snap.messages.iter().any(|lm| lm.id == rm.id)
    });
    let unseen_deletions = remote_snap
        .deleted_message_ids
        .iter()
        .any(|id| !local_deleted.contains(id.as_str()));
    let unseen_artifacts = remote_snap.artifacts.iter().any(|ra| {
        !local_snap
            .artifacts
            .iter()
            .any(|la| la.id == ra.id && la.content == ra.content && la.title == ra.title)
    });
    let unseen_artifact_versions = remote_snap.artifact_versions.iter().any(|rav| {
        !local_snap.artifact_versions.iter().any(|lav| {
            lav.artifact_id == rav.artifact_id
                && lav.title == rav.title
                && lav.content == rav.content
        })
    });
    let unseen_checkpoints = remote_snap
        .file_checkpoints
        .iter()
        .any(|rcp| !local_snap.file_checkpoints.iter().any(|lcp| lcp.id == rcp.id));
    let unseen_trajectory = remote_snap.trajectory_events.iter().any(|rev| {
        !local_snap.trajectory_events.iter().any(|lev| {
            lev.turn == rev.turn
                && lev.step == rev.step
                && lev.kind == rev.kind
                && lev.summary == rev.summary
                && lev.timestamp == rev.timestamp
        })
    });
    let newer_checklist = match (remote_snap.checklist_updated_at, local_snap.checklist_updated_at) {
        (Some(rt), Some(lt)) => rt > lt,
        (Some(_), None) => true,
        (None, None) => !remote_snap.checklist.is_empty() && local_snap.checklist.is_empty(),
        (None, Some(_)) => false,
    };

    unseen_messages
        || unseen_deletions
        || unseen_artifacts
        || unseen_artifact_versions
        || unseen_checkpoints
        || unseen_trajectory
        || newer_checklist
}

fn percent_decode_segment(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex_nibble(bytes[i + 1]), hex_nibble(bytes[i + 2]))
        {
            out.push((hi << 4) | lo);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn extract_session_id_from_href(href: &str) -> Option<String> {
    let path_only = if let Ok(parsed) = Url::parse(href) {
        parsed.path().to_string()
    } else {
        href.split(['?', '#']).next().unwrap_or(href).to_string()
    };
    let trimmed = path_only.trim_end_matches('/');
    let raw_filename = trimmed.rsplit('/').next()?;
    let decoded_filename = percent_decode_segment(raw_filename);
    let session_id = decoded_filename.strip_suffix(".json")?;
    if session_id.is_empty()
        || session_id == "."
        || session_id == ".."
        || session_id.contains('/')
        || session_id.contains('\\')
        || session_id.contains("..")
    {
        return None;
    }
    Some(session_id.to_string())
}

fn normalize_etag(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_weak = trimmed
        .strip_prefix("W/")
        .or_else(|| trimmed.strip_prefix("w/"))
        .unwrap_or(trimmed);
    without_weak.trim_matches('"').to_string()
}

fn propstat_status_is_ok(status_text: &str) -> bool {
    let trimmed = status_text.trim();
    if trimmed.is_empty() {
        return true;
    }
    // RFC 4918: "HTTP/1.1 200 OK"
    trimmed
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .is_none_or(|code| (200..300).contains(&code))
}

fn parse_propfind_xml(xml: &str) -> Vec<RemoteEntry> {
    let mut reader = Reader::from_str(xml);
    let mut entries = Vec::new();
    let mut current: Option<RemoteEntry> = None;
    let mut stack: Vec<String> = Vec::new();
    let mut text_buf = String::new();

    // Per-propstat temporary values so 404 propstat blocks never overwrite 200 props
    let mut ps_etag: Option<String> = None;
    let mut ps_last_modified: Option<String> = None;
    let mut ps_status = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let local = String::from_utf8_lossy(e.local_name().as_ref()).to_lowercase();
                if local == "response" && current.is_none() {
                    current = Some(RemoteEntry {
                        href: String::new(),
                        etag: None,
                        last_modified: None,
                    });
                } else if local == "propstat" {
                    ps_etag = None;
                    ps_last_modified = None;
                    ps_status.clear();
                }
                stack.push(local);
                text_buf.clear();
            }
            Ok(Event::Empty(_)) => {
                text_buf.clear();
            }
            Ok(Event::Text(t)) => {
                if current.is_some()
                    && let Ok(unescaped) = t.unescape()
                {
                    text_buf.push_str(&unescaped);
                }
            }
            Ok(Event::CData(c)) => {
                if current.is_some() {
                    text_buf.push_str(&String::from_utf8_lossy(c.as_ref()));
                }
            }
            Ok(Event::End(e)) => {
                let local = String::from_utf8_lossy(e.local_name().as_ref()).to_lowercase();
                let parent = if stack.len() >= 2 {
                    stack.get(stack.len() - 2).map(String::as_str)
                } else {
                    None
                };

                if let Some(ref mut entry) = current {
                    let val = text_buf.trim();
                    if !val.is_empty() {
                        match (parent, local.as_str()) {
                            (Some("response"), "href") => {
                                if entry.href.is_empty() {
                                    entry.href = val.to_string();
                                }
                            }
                            (Some("prop"), "getetag") => {
                                let norm = normalize_etag(val);
                                if !norm.is_empty() {
                                    ps_etag = Some(norm);
                                }
                            }
                            (Some("prop"), "getlastmodified") => {
                                ps_last_modified = Some(val.to_string());
                            }
                            (Some("propstat"), "status") => {
                                ps_status = val.to_string();
                            }
                            _ => {}
                        }
                    }

                    if local == "propstat" && propstat_status_is_ok(&ps_status) {
                        if ps_etag.is_some() {
                            entry.etag = ps_etag.take();
                        }
                        if ps_last_modified.is_some() {
                            entry.last_modified = ps_last_modified.take();
                        }
                    }
                }

                stack.pop();
                text_buf.clear();

                if local == "response"
                    && !stack.iter().any(|t| t == "response")
                    && let Some(entry) = current.take()
                    && !entry.href.is_empty()
                {
                    entries.push(entry);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    entries
}

#[cfg(test)]
mod tests {
    use super::*;
    use cr_core::{ContentBlock, Message, ProviderKind, Role, Session, SessionMode};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    static DIR_COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn temp_storage(label: &str) -> (PathBuf, Storage) {
        let n = DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "cr_sync_{label}_{}_{n}",
            std::process::id()
        ));
        let store = Storage::open(&dir).expect("open storage");
        (dir, store)
    }

    #[derive(Default)]
    struct MockDavState {
        files: HashMap<String, (Vec<u8>, String)>, // path -> (raw bytes, etag)
        mkcol_paths: Vec<String>,
        deleted_paths: Vec<String>,
        get_count: usize,
        put_count: usize,
        force_status: Option<u16>,
        fail_429_remaining: usize,
        etag_seq: usize,
    }

    async fn spawn_mock_webdav(state: Arc<Mutex<MockDavState>>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let st = state.clone();
                tokio::spawn(async move {
                    let mut raw = Vec::new();
                    let mut buf = [0u8; 4096];
                    let mut header_end = None;
                    let mut content_length = 0usize;

                    loop {
                        let Ok(n) = socket.read(&mut buf).await else {
                            return;
                        };
                        if n == 0 {
                            break;
                        }
                        raw.extend_from_slice(&buf[..n]);
                        if header_end.is_none()
                            && let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n")
                        {
                            header_end = Some(pos + 4);
                            let hdr = String::from_utf8_lossy(&raw[..pos]);
                            for line in hdr.lines() {
                                if let Some((k, v)) = line.split_once(':')
                                    && k.trim().eq_ignore_ascii_case("content-length")
                                {
                                    content_length = v.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                        if let Some(end) = header_end
                            && raw.len() >= end + content_length
                        {
                            break;
                        }
                    }

                    let end = header_end.unwrap_or(raw.len());
                    let head = String::from_utf8_lossy(&raw[..end]);
                    let first_line = head.lines().next().unwrap_or("");
                    let mut parts = first_line.split_whitespace();
                    let method = parts.next().unwrap_or("GET");
                    let path = parts.next().unwrap_or("/");
                    let body = raw[end..].to_vec();

                    let (status_line, extra_hdrs, resp_body): (&str, String, Vec<u8>) = {
                        let mut guard = st.lock().unwrap();
                        if guard.fail_429_remaining > 0 {
                            guard.fail_429_remaining -= 1;
                            ("429 Too Many Requests", String::new(), b"rate limited".to_vec())
                        } else if let Some(code) = guard.force_status {
                            match code {
                                401 => ("401 Unauthorized", String::new(), b"unauthorized".to_vec()),
                                500 => ("500 Internal Server Error", String::new(), b"boom".to_vec()),
                                _ => ("400 Bad Request", String::new(), b"err".to_vec()),
                            }
                        } else {
                            match method {
                                "MKCOL" => {
                                    guard.mkcol_paths.push(path.to_string());
                                    ("201 Created", String::new(), Vec::new())
                                }
                                "PROPFIND" => {
                                    let mut xml = String::from(
                                        r#"<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">"#,
                                    );
                                    xml.push_str(&format!("<D:response><D:href>{path}</D:href></D:response>"));
                                    if path.ends_with("/sessions/") || path.ends_with("/sessions") {
                                        let prefix = format!("{}/", path.trim_end_matches('/'));
                                        for (fpath, (_, etag)) in &guard.files {
                                            if fpath.starts_with(&prefix) {
                                                xml.push_str(&format!(
                                                    "<D:response><D:href>{fpath}</D:href><D:propstat><D:prop><D:getetag>\"{etag}\"</D:getetag></D:prop></D:propstat></D:response>"
                                                ));
                                            }
                                        }
                                    }
                                    xml.push_str("</D:multistatus>");
                                    (
                                        "207 Multi-Status",
                                        "Content-Type: application/xml; charset=utf-8\r\n".to_string(),
                                        xml.into_bytes(),
                                    )
                                }
                                "PUT" => {
                                    guard.put_count += 1;
                                    guard.etag_seq += 1;
                                    let etag = format!("etag-{}", guard.etag_seq);
                                    guard.files.insert(path.to_string(), (body, etag.clone()));
                                    (
                                        "201 Created",
                                        format!("ETag: \"{etag}\"\r\n"),
                                        Vec::new(),
                                    )
                                }
                                "GET" => {
                                    guard.get_count += 1;
                                    if let Some((content, etag)) = guard.files.get(path).cloned() {
                                        let ct = if path.ends_with(".zip") {
                                            "application/zip"
                                        } else {
                                            "application/json"
                                        };
                                        (
                                            "200 OK",
                                            format!(
                                                "Content-Type: {ct}\r\nETag: \"{etag}\"\r\n"
                                            ),
                                            content,
                                        )
                                    } else {
                                        ("404 Not Found", String::new(), b"not found".to_vec())
                                    }
                                }
                                "DELETE" => {
                                    guard.deleted_paths.push(path.to_string());
                                    if guard.files.remove(path).is_some() {
                                        ("204 No Content", String::new(), Vec::new())
                                    } else {
                                        ("404 Not Found", String::new(), Vec::new())
                                    }
                                }
                                _ => ("405 Method Not Allowed", String::new(), Vec::new()),
                            }
                        }
                    };

                    let header = format!(
                        "HTTP/1.1 {status_line}\r\n{extra_hdrs}Content-Length: {}\r\nConnection: close\r\n\r\n",
                        resp_body.len()
                    );
                    let _ = socket.write_all(header.as_bytes()).await;
                    let _ = socket.write_all(&resp_body).await;
                    let _ = socket.flush().await;
                });
            }
        });
        format!("http://127.0.0.1:{}/dav/", addr.port())
    }

    #[test]
    fn webdav_url_joining_handles_slashes_whitespace_and_nested_dirs() {
        let cfg = WebDavSyncConfig {
            endpoint: "  https://dav.jianguoyun.com/dav///  ".into(),
            remote_dir: " /team/claude-rust/ ".into(),
            ..WebDavSyncConfig::default()
        };
        let eng = WebDavSyncEngine::new(cfg).unwrap();
        assert_eq!(
            eng.base_url(),
            "https://dav.jianguoyun.com/dav/team/claude-rust"
        );
        assert_eq!(
            eng.sessions_url(),
            "https://dav.jianguoyun.com/dav/team/claude-rust/sessions"
        );

        let cfg_empty = WebDavSyncConfig {
            endpoint: "https://dav.example.com/root/".into(),
            remote_dir: "///".into(),
            ..WebDavSyncConfig::default()
        };
        let eng2 = WebDavSyncEngine::new(cfg_empty).unwrap();
        assert_eq!(eng2.base_url(), "https://dav.example.com/root");
        assert_eq!(eng2.sessions_url(), "https://dav.example.com/root/sessions");

        // Spaces and CJK in Nutstore remote_dir must be percent-encoded cleanly
        let cfg_zh = WebDavSyncConfig {
            endpoint: "https://dav.jianguoyun.com/dav/".into(),
            remote_dir: "我的会话/Claude Rust".into(),
            ..WebDavSyncConfig::default()
        };
        let eng3 = WebDavSyncEngine::new(cfg_zh).unwrap();
        assert_eq!(
            eng3.base_url(),
            "https://dav.jianguoyun.com/dav/%E6%88%91%E7%9A%84%E4%BC%9A%E8%AF%9D/Claude%20Rust"
        );
        assert_eq!(
            extract_session_id_from_href("/dav/sessions/my%20session.json").as_deref(),
            Some("my session")
        );
        assert_eq!(
            extract_session_id_from_href("https://dav.jianguoyun.com/dav/sessions/s-1.json")
                .as_deref(),
            Some("s-1")
        );
        assert!(extract_session_id_from_href("/dav/sessions/..%2Fevil.json").is_none());
        assert!(extract_session_id_from_href("/dav/sessions/").is_none());
    }

    #[test]
    fn parses_nutstore_propfind_xml() {
        let sample = r#"<?xml version="1.0" encoding="utf-8"?>
        <D:multistatus xmlns:D="DAV:">
          <D:response>
            <D:href>/dav/claude-rust-sessions/sessions/</D:href>
          </D:response>
          <D:response>
            <D:href>/dav/claude-rust-sessions/sessions/abc-123.json</D:href>
            <D:propstat>
              <D:prop>
                <D:getetag>"etag-42"</D:getetag>
              </D:prop>
            </D:propstat>
          </D:response>
        </D:multistatus>"#;

        let parsed = parse_propfind_xml(sample);
        assert_eq!(parsed.len(), 2);
        assert_eq!(
            parsed[1].href,
            "/dav/claude-rust-sessions/sessions/abc-123.json"
        );
        assert_eq!(parsed[1].etag.as_deref(), Some("etag-42"));
    }

    #[test]
    fn parses_propfind_entities_weak_etags_empty_tags_and_default_namespace() {
        let sample = r#"<?xml version="1.0" encoding="utf-8"?>
        <multistatus xmlns="DAV:">
          <response>
            <href>/dav/sessions/s-1.json</href>
            <propstat>
              <prop>
                <resourcetype/>
                <getetag>W/&quot;weak-99&quot;</getetag>
                <getlastmodified>Thu, 10 Dec 2026 06:00:00 GMT</getlastmodified>
              </prop>
            </propstat>
          </response>
        </multistatus>"#;

        let parsed = parse_propfind_xml(sample);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].href, "/dav/sessions/s-1.json");
        assert_eq!(parsed[0].etag.as_deref(), Some("weak-99"));
        assert_eq!(
            parsed[0].last_modified.as_deref(),
            Some("Thu, 10 Dec 2026 06:00:00 GMT")
        );

        assert!(parse_propfind_xml("").is_empty());

        // Lowercase <d:response>, nested <d:owner><d:href> must not corrupt resource href,
        // and 404 <d:propstat> must not overwrite 200 <d:propstat> ETag!
        let nutstore_complex = r#"<?xml version="1.0" encoding="utf-8"?>
        <d:multistatus xmlns:d="DAV:">
          <d:response>
            <d:href>/dav/sessions/ns-1.json</d:href>
            <d:propstat>
              <d:prop>
                <d:getetag><![CDATA["cdata-etag-7"]]></d:getetag>
                <d:lockdiscovery>
                  <d:activelock><d:owner><d:href>mailto:owner@example.com</d:href></d:owner></d:activelock>
                </d:lockdiscovery>
              </d:prop>
              <d:status>HTTP/1.1 200 OK</d:status>
            </d:propstat>
            <d:propstat>
              <d:prop>
                <d:getetag>"should-ignore-404"</d:getetag>
              </d:prop>
              <d:status>HTTP/1.1 404 Not Found</d:status>
            </d:propstat>
          </d:response>
        </d:multistatus>"#;
        let parsed2 = parse_propfind_xml(nutstore_complex);
        assert_eq!(parsed2.len(), 1);
        assert_eq!(parsed2[0].href, "/dav/sessions/ns-1.json");
        assert_eq!(parsed2[0].etag.as_deref(), Some("cdata-etag-7"));
    }

    #[tokio::test]
    async fn test_connection_validation_auth_error_and_nested_mkcol() {
        // Missing credentials -> Config error
        let bad_eng = WebDavSyncEngine::new(WebDavSyncConfig::default()).unwrap();
        assert!(matches!(
            bad_eng.test_connection().await,
            Err(CoreError::Config(_))
        ));

        let state = Arc::new(Mutex::new(MockDavState::default()));
        let endpoint = spawn_mock_webdav(state.clone()).await;

        let cfg = WebDavSyncConfig {
            enabled: true,
            endpoint: endpoint.clone(),
            username: "user@example.com".into(),
            password: "app-password".into(),
            remote_dir: "nested/claude-rust".into(),
            auto_sync: false,
            auto_sync_interval_secs: 120,
        };
        let eng = WebDavSyncEngine::new(cfg.clone()).unwrap();

        // 401 -> Permission error
        state.lock().unwrap().force_status = Some(401);
        assert!(matches!(
            eng.test_connection().await,
            Err(CoreError::Permission(_))
        ));

        // 500 -> Sync error
        state.lock().unwrap().force_status = Some(500);
        assert!(matches!(
            eng.test_connection().await,
            Err(CoreError::Sync(_))
        ));

        // 207 -> Ok and creates progressive nested directories
        state.lock().unwrap().force_status = None;
        let msg = eng.test_connection().await.unwrap();
        assert!(msg.contains("Connected to WebDAV"));
        let mkcols = state.lock().unwrap().mkcol_paths.clone();
        assert_eq!(
            mkcols,
            vec![
                "/dav/nested",
                "/dav/nested/claude-rust",
                "/dav/nested/claude-rust/sessions",
                "/dav/nested/claude-rust/memory",
                "/dav/nested/claude-rust/companion",
                "/dav/nested/claude-rust/inbox",
                "/dav/nested/claude-rust/meta",
                "/dav/nested/claude-rust/workspaces",
                "/dav/nested/claude-rust/avatars",
                "/dav/nested/claude-rust/blobs",
            ]
        );
    }

    #[tokio::test]
    async fn sync_all_bidirectional_upload_download_skip_and_conflict_merge() {
        let state = Arc::new(Mutex::new(MockDavState::default()));
        let endpoint = spawn_mock_webdav(state.clone()).await;
        let cfg = WebDavSyncConfig {
            enabled: true,
            endpoint,
            username: "u".into(),
            password: "p".into(),
            remote_dir: "sync-test".into(),
            auto_sync: false,
            auto_sync_interval_secs: 60,
        };
        let eng = WebDavSyncEngine::new(cfg).unwrap();

        let (dir_a, dev_a) = temp_storage("dev_a");
        let (dir_b, dev_b) = temp_storage("dev_b");

        // 1. Device A creates a session and syncs -> uploaded = 1
        let s = Session::new("Shared Chat", SessionMode::Chat, ProviderKind::OpenAI, "qwen4-max", None);
        dev_a.create_session(&s).unwrap();
        let m1 = Message::new(&s.id, Role::User, vec![ContentBlock::Text { text: "From A1".into() }]);
        dev_a.save_message(&m1).unwrap();

        let rep1 = eng.sync_all(&dev_a).await.unwrap();
        assert_eq!((rep1.uploaded, rep1.downloaded, rep1.merged, rep1.skipped), (1, 0, 0, 0));

        // Second sync on Device A without changes -> skipped = 1, 0 redundant PUTs AND 0 redundant GETs (ETag cache!)
        let (gets_before, puts_before) = {
            let g = state.lock().unwrap();
            (g.get_count, g.put_count)
        };
        let rep2 = eng.sync_all(&dev_a).await.unwrap();
        assert_eq!((rep2.uploaded, rep2.downloaded, rep2.merged, rep2.skipped), (0, 0, 0, 1));
        let (gets_after, puts_after) = {
            let g = state.lock().unwrap();
            (g.get_count, g.put_count)
        };
        assert_eq!(gets_after, gets_before, "idempotent sync must skip GET via ETag match");
        assert_eq!(puts_after, puts_before, "idempotent sync must perform 0 PUTs");

        // 2. Device B syncs -> downloads remote-only session
        let rep_b1 = eng.sync_all(&dev_b).await.unwrap();
        assert_eq!((rep_b1.uploaded, rep_b1.downloaded, rep_b1.merged, rep_b1.skipped), (0, 1, 0, 0));
        assert_eq!(dev_b.list_messages(&s.id).unwrap().len(), 1);

        // Second sync on Device B -> skipped = 1 (proves import preserved sync_version!)
        let rep_b2 = eng.sync_all(&dev_b).await.unwrap();
        assert_eq!((rep_b2.uploaded, rep_b2.downloaded, rep_b2.merged, rep_b2.skipped), (0, 0, 0, 1));

        // 3. Concurrent offline edits on BOTH Device B and Device A (Device A edited AFTER Device B!)
        let m_b = Message::new(&s.id, Role::Assistant, vec![ContentBlock::Text { text: "From B offline".into() }]);
        dev_b.save_message(&m_b).unwrap();
        // Device B uploads first
        let rep_b3 = eng.sync_all(&dev_b).await.unwrap();
        assert_eq!(rep_b3.uploaded, 1);

        // Sleep briefly so Device A's updated_at is strictly newer than Device B's
        tokio::time::sleep(Duration::from_millis(15)).await;
        let m_a2 = Message::new(&s.id, Role::User, vec![ContentBlock::Text { text: "From A offline newer".into() }]);
        dev_a.save_message(&m_a2).unwrap();

        // Device A syncs: local is dirty AND newer than remote, yet remote has m_b -> MUST MERGE, not overwrite!
        let rep_a_merge = eng.sync_all(&dev_a).await.unwrap();
        assert_eq!(rep_a_merge.merged, 1);
        let a_msgs: Vec<String> = dev_a
            .list_messages(&s.id)
            .unwrap()
            .into_iter()
            .map(|m| m.plain_text())
            .collect();
        assert!(a_msgs.contains(&"From A1".to_string()));
        assert!(a_msgs.contains(&"From B offline".to_string()));
        assert!(a_msgs.contains(&"From A offline newer".to_string()));

        // Device B syncs again and receives Device A's merged message
        let rep_b4 = eng.sync_all(&dev_b).await.unwrap();
        assert_eq!(rep_b4.downloaded, 1);
        assert_eq!(dev_b.list_messages(&s.id).unwrap().len(), 3);

        let _ = std::fs::remove_dir_all(&dir_a);
        let _ = std::fs::remove_dir_all(&dir_b);
    }

    #[tokio::test]
    async fn sync_all_handles_older_local_conflict_deleted_sessions_and_corrupted_json() {
        let state = Arc::new(Mutex::new(MockDavState::default()));
        let endpoint = spawn_mock_webdav(state.clone()).await;
        let cfg = WebDavSyncConfig {
            enabled: true,
            endpoint,
            username: "u".into(),
            password: "p".into(),
            remote_dir: "edge-test".into(),
            auto_sync: false,
            auto_sync_interval_secs: 60,
        };
        let eng = WebDavSyncEngine::new(cfg).unwrap();

        let (dir_a, dev_a) = temp_storage("edge_a");
        let (dir_b, dev_b) = temp_storage("edge_b");

        // 1. Both devices start synced on session S1
        let s1 = Session::new("Conflict Older Local", SessionMode::Chat, ProviderKind::OpenAI, "gpt-4.1", None);
        dev_a.create_session(&s1).unwrap();
        dev_a.save_message(&Message::new(&s1.id, Role::User, vec![ContentBlock::Text { text: "base".into() }])).unwrap();
        eng.sync_all(&dev_a).await.unwrap();
        eng.sync_all(&dev_b).await.unwrap();

        // 2. Device A edits FIRST (older updated_at), then Device B edits LATER (newer updated_at) and uploads first
        dev_a.save_message(&Message::new(&s1.id, Role::User, vec![ContentBlock::Text { text: "from A older".into() }])).unwrap();
        tokio::time::sleep(Duration::from_millis(20)).await;
        dev_b.save_message(&Message::new(&s1.id, Role::Assistant, vec![ContentBlock::Text { text: "from B newer".into() }])).unwrap();
        assert_eq!(eng.sync_all(&dev_b).await.unwrap().uploaded, 1);

        // Device A merges -> must bump sync_version so Device B pulls "from A older"!
        let rep_a = eng.sync_all(&dev_a).await.unwrap();
        assert_eq!(rep_a.merged, 1);
        let rep_b = eng.sync_all(&dev_b).await.unwrap();
        assert_eq!(rep_b.downloaded, 1);
        let b_texts: Vec<String> = dev_b.list_messages(&s1.id).unwrap().into_iter().map(|m| m.plain_text()).collect();
        assert!(b_texts.contains(&"from A older".to_string()), "Device B lost Device A's older offline message: {b_texts:?}");
        assert!(b_texts.contains(&"from B newer".to_string()));

        // 3. Inject a corrupted remote JSON file alongside a healthy new remote session -> must not abort sync
        state.lock().unwrap().files.insert(
            "/dav/edge-test/sessions/corrupt-session.json".into(),
            (b"{not valid json!!!".to_vec(), "etag-corrupt".into()),
        );
        let s2 = Session::new("Healthy Session", SessionMode::Chat, ProviderKind::OpenAI, "gpt-4.1", None);
        dev_b.create_session(&s2).unwrap();
        let rep_b_corrupt = eng.sync_all(&dev_b).await.unwrap();
        assert_eq!(rep_b_corrupt.uploaded, 1);
        assert!(rep_b_corrupt.message.contains("corrupted"));

        // Device A still downloads s2 despite corrupt-session.json on server
        let rep_a_corrupt = eng.sync_all(&dev_a).await.unwrap();
        assert_eq!(rep_a_corrupt.downloaded, 1);
        assert!(dev_a.get_session(&s2.id).unwrap().is_some());

        // 4. Deleting S1 locally must DELETE it on WebDAV and NEVER resurrect it on subsequent syncs
        dev_a.delete_session(&s1.id).unwrap();
        eng.sync_all(&dev_a).await.unwrap();
        assert!(dev_a.get_session(&s1.id).unwrap().is_none());
        let expected_del = format!("/dav/edge-test/sessions/{}.json", s1.id);
        assert!(
            state.lock().unwrap().deleted_paths.contains(&expected_del),
            "expected WebDAV DELETE for {expected_del}"
        );
        // Second sync still does not resurrect S1
        eng.sync_all(&dev_a).await.unwrap();
        assert!(dev_a.get_session(&s1.id).unwrap().is_none());

        let _ = std::fs::remove_dir_all(&dir_a);
        let _ = std::fs::remove_dir_all(&dir_b);
    }

    #[tokio::test]
    async fn retries_on_429_rate_limit_and_succeeds() {
        let state = Arc::new(Mutex::new(MockDavState {
            fail_429_remaining: 1,
            ..Default::default()
        }));
        let endpoint = spawn_mock_webdav(state).await;
        let cfg = WebDavSyncConfig {
            enabled: true,
            endpoint,
            username: "u".into(),
            password: "p".into(),
            remote_dir: "retry-test".into(),
            auto_sync: false,
            auto_sync_interval_secs: 60,
        };
        let eng = WebDavSyncEngine::new(cfg).unwrap();
        let res = eng.test_connection().await;
        assert!(res.is_ok(), "expected retry after single 429 to succeed, got {res:?}");
    }

    fn temp_memory(label: &str) -> (PathBuf, MemoryStore) {
        let n = DIR_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "cr_sync_mem_{label}_{}_{n}",
            std::process::id()
        ));
        let store = MemoryStore::open(&dir).expect("open memory store");
        (dir, store)
    }

    #[tokio::test]
    async fn sync_everything_merges_sessions_memory_vault_diary_and_companion_pet_state() {
        let state = Arc::new(Mutex::new(MockDavState::default()));
        let endpoint = spawn_mock_webdav(state.clone()).await;
        let cfg = WebDavSyncConfig {
            enabled: true,
            endpoint,
            username: "u".into(),
            password: "p".into(),
            remote_dir: "full-sync".into(),
            auto_sync: false,
            auto_sync_interval_secs: 60,
        };
        let eng = WebDavSyncEngine::new(cfg).unwrap();

        let (dir_a, dev_a) = temp_storage("full_a");
        let (dir_b, dev_b) = temp_storage("full_b");
        let (mdir_a, mem_a) = temp_memory("full_a");
        let (mdir_b, mem_b) = temp_memory("full_b");

        let t0 = DateTime::parse_from_rfc3339("2026-06-10T08:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let t1 = t0 + chrono::Duration::hours(1);

        // Device A: session + memory + diary + leveled PetState with goggles & personal session
        let s = Session::new(
            "Eternal Personal",
            SessionMode::Chat,
            ProviderKind::Anthropic,
            "claude-sonnet-4-6",
            None,
        );
        dev_a.create_session(&s).unwrap();
        dev_a
            .save_message(&Message::new(
                &s.id,
                Role::User,
                vec![ContentBlock::Text {
                    text: "Remember our sync milestone".into(),
                }],
            ))
            .unwrap();

        mem_a
            .add("preference", "Prefers dark mode in editor", vec!["ui".into()], 5, Some(s.id.clone()))
            .unwrap();
        mem_a
            .save_custom_diary_entry(&cr_memory::DreamDiaryEntry {
                id: "diary-a".into(),
                swept_at: t0,
                light_staged: 1,
                rem_themes: vec!["ui".into()],
                deep_promoted: 1,
                deep_merged: 0,
                deep_skipped: 0,
                narrative: "Device A morning reflection.".into(),
            })
            .unwrap();

        let mut pet_a = PetState {
            name: "Lumi-A".into(),
            species: "kitten".into(),
            personality: "warm".into(),
            custom_persona_prompt: "Always greet warmly in Chinese".into(),
            personal_session_id: Some(s.id.clone()),
            xp: 800,
            level: 4,
            affection: 420,
            total_tokens_fed: 50_000,
            total_tasks_completed: 18,
            unlocked_accessories: vec!["goggles".into(), "headphones".into()],
            enabled: true,
            last_interaction_at: t0,
            ..PetState::default()
        };
        pet_a.care.total_compactions = 3;
        dev_a.save_pet_state(&pet_a).unwrap();

        let rep_a1 = eng.sync_everything(&dev_a, &mem_a).await.unwrap();
        assert_eq!(rep_a1.uploaded, 1);
        assert_eq!(rep_a1.memories_synced, 1);
        assert_eq!(rep_a1.diary_synced, 1);
        assert!(rep_a1.companion_synced);
        assert!(rep_a1.message.contains("Memory Vault"));
        assert!(rep_a1.message.contains("Companion"));

        // Device B: has its own memory, diary, and newer customization (beret + higher affection,
        // but missing personal_session_id & custom_persona_prompt and lower xp/tokens)
        mem_b
            .add("workflow", "Run cargo clippy with -D warnings", vec!["rust".into()], 5, None)
            .unwrap();
        mem_b
            .save_custom_diary_entry(&cr_memory::DreamDiaryEntry {
                id: "diary-b".into(),
                swept_at: t1,
                light_staged: 2,
                rem_themes: vec!["rust".into()],
                deep_promoted: 1,
                deep_merged: 0,
                deep_skipped: 0,
                narrative: "Device B afternoon engineering note.".into(),
            })
            .unwrap();

        let pet_b = PetState {
            name: "Mochi-B".into(),
            species: "puppy".into(),
            personality: "energetic".into(),
            custom_persona_prompt: String::new(),
            personal_session_id: None,
            xp: 300,
            level: 2,
            affection: 610,
            total_tokens_fed: 12_000,
            total_tasks_completed: 25,
            unlocked_accessories: vec!["beret".into()],
            enabled: true,
            last_interaction_at: t1,
            ..PetState::default()
        };
        dev_b.save_pet_state(&pet_b).unwrap();

        let rep_b = eng.sync_everything(&dev_b, &mem_b).await.unwrap();
        assert_eq!(rep_b.downloaded, 1);
        assert_eq!(rep_b.memories_synced, 2);
        assert_eq!(rep_b.diary_synced, 2);
        assert!(rep_b.companion_synced);

        // Verify Device B received both memories and both diary entries
        assert_eq!(mem_b.list().unwrap().len(), 2);
        assert_eq!(mem_b.list_dream_diary(10).unwrap().len(), 2);

        // Verify smart PetState merge on Device B
        let merged_b = dev_b.load_pet_state().unwrap();
        assert_eq!(merged_b.name, "Mochi-B"); // newer last_interaction_at wins customization
        assert_eq!(merged_b.species, "puppy");
        assert_eq!(merged_b.personality, "energetic");
        assert_eq!(merged_b.xp, 800); // max(xp)
        assert_eq!(merged_b.level, 4); // max(level)
        assert_eq!(merged_b.affection, 610); // max(affection)
        assert_eq!(merged_b.total_tokens_fed, 50_000); // max(total_tokens_fed)
        assert_eq!(merged_b.total_tasks_completed, 25); // max(total_tasks_completed)
        assert_eq!(merged_b.care.total_compactions, 3);
        assert_eq!(merged_b.personal_session_id.as_deref(), Some(s.id.as_str()));
        assert_eq!(
            merged_b.custom_persona_prompt,
            "Always greet warmly in Chinese"
        );
        for acc in ["beret", "goggles", "headphones"] {
            assert!(
                merged_b.unlocked_accessories.iter().any(|a| a == acc),
                "expected accessory {acc} in {:?}",
                merged_b.unlocked_accessories
            );
        }

        // Device A syncs again and pulls Device B's memory, diary, and merged PetState
        let rep_a2 = eng.sync_everything(&dev_a, &mem_a).await.unwrap();
        assert_eq!(rep_a2.memories_synced, 2);
        assert_eq!(rep_a2.diary_synced, 2);
        assert_eq!(mem_a.list().unwrap().len(), 2);
        assert_eq!(mem_a.list_dream_diary(10).unwrap().len(), 2);
        let merged_a = dev_a.load_pet_state().unwrap();
        assert_eq!(merged_a.name, "Mochi-B");
        assert_eq!(merged_a.affection, 610);
        assert_eq!(merged_a.total_tasks_completed, 25);

        let _ = std::fs::remove_dir_all(&dir_a);
        let _ = std::fs::remove_dir_all(&dir_b);
        let _ = std::fs::remove_dir_all(&mdir_a);
        let _ = std::fs::remove_dir_all(&mdir_b);
    }

    #[tokio::test]
    async fn sync_everything_fresh_new_mac_restores_remote_companion_despite_newer_default_timestamp() {
        let state = Arc::new(Mutex::new(MockDavState::default()));
        let endpoint = spawn_mock_webdav(state.clone()).await;
        let cfg = WebDavSyncConfig {
            enabled: true,
            endpoint,
            username: "u".into(),
            password: "p".into(),
            remote_dir: "new-mac-restore".into(),
            auto_sync: false,
            auto_sync_interval_secs: 60,
        };
        let eng = WebDavSyncEngine::new(cfg).unwrap();

        let (dir_old, old_mac) = temp_storage("old_mac");
        let (dir_new, new_mac) = temp_storage("new_mac");
        let (mdir_old, mem_old) = temp_memory("old_mac");
        let (mdir_new, mem_new) = temp_memory("new_mac");

        let past = Utc::now() - chrono::Duration::days(7);

        let mut old_pet = PetState {
            name: "小星 · Astra".into(),
            species: "kitten".into(),
            personality: "custom".into(),
            custom_persona_prompt: "你是陪伴我多年的温柔科研搭档".into(),
            personal_session_id: Some("eternal-sess-001".into()),
            xp: 1450,
            level: 5,
            affection: 780,
            total_tokens_fed: 98_000,
            total_tasks_completed: 42,
            total_pets: 19,
            skin: "starlight".into(),
            accessory: "headphones".into(),
            unlocked_accessories: vec!["goggles".into(), "headphones".into()],
            enabled: true,
            last_interaction_at: past,
            last_tick_at: past,
            created_at: past - chrono::Duration::days(30),
            ..PetState::default()
        };
        old_pet.reminders.push(cr_core::CompanionReminder {
            id: "rem-custom-tea".into(),
            title: "下午茶提醒".into(),
            kind: "custom".into(),
            enabled: true,
            interval_minutes: None,
            daily_time: Some("15:30".into()),
            fire_at: None,
            note: "泡一杯乌龙茶".into(),
            last_fired_at: None,
        });
        old_mac.save_pet_state(&old_pet).unwrap();
        mem_old
            .add("profile", "Prefers oolong tea at 15:30", vec!["life".into()], 5, None)
            .unwrap();

        // Old Mac backs up to Jianguoyun
        eng.sync_everything(&old_mac, &mem_old).await.unwrap();

        // Brand-new Mac has never saved pet_state: load_pet_state() returns PetState::default()
        // whose last_interaction_at = Utc::now() is 7 DAYS NEWER than old_pet!
        let default_new = new_mac.load_pet_state().unwrap();
        assert!(default_new.last_interaction_at > old_pet.last_interaction_at);
        assert_eq!(default_new.xp, 0);

        let rep = eng.sync_everything(&new_mac, &mem_new).await.unwrap();
        assert!(rep.companion_synced);
        assert_eq!(rep.memories_synced, 1);

        let restored = new_mac.load_pet_state().unwrap();
        assert_eq!(restored.name, "小星 · Astra");
        assert_eq!(restored.species, "kitten");
        assert_eq!(restored.personality, "custom");
        assert_eq!(restored.custom_persona_prompt, "你是陪伴我多年的温柔科研搭档");
        assert_eq!(restored.personal_session_id.as_deref(), Some("eternal-sess-001"));
        assert_eq!(restored.xp, 1450);
        assert_eq!(restored.level, 5);
        assert_eq!(restored.affection, 780);
        assert_eq!(restored.total_tokens_fed, 98_000);
        assert_eq!(restored.total_tasks_completed, 42);
        assert_eq!(restored.total_pets, 19);
        assert_eq!(restored.skin, "starlight");
        assert_eq!(restored.accessory, "headphones");
        assert!(restored.enabled);
        assert!(restored.reminders.iter().any(|r| r.id == "rem-custom-tea"));

        let _ = std::fs::remove_dir_all(&dir_old);
        let _ = std::fs::remove_dir_all(&dir_new);
        let _ = std::fs::remove_dir_all(&mdir_old);
        let _ = std::fs::remove_dir_all(&mdir_new);
    }

    #[tokio::test]
    async fn pull_and_clear_remote_inbox_supports_json_array_object_and_plain_lines() {
        let state = Arc::new(Mutex::new(MockDavState::default()));
        let endpoint = spawn_mock_webdav(state.clone()).await;
        let cfg = WebDavSyncConfig {
            enabled: true,
            endpoint,
            username: "u".into(),
            password: "p".into(),
            remote_dir: "inbox-test".into(),
            auto_sync: false,
            auto_sync_interval_secs: 60,
        };
        let eng = WebDavSyncEngine::new(cfg).unwrap();
        let inbox_path = "/dav/inbox-test/inbox/mobile_commands.json";

        // 1. Missing file returns empty without writing
        assert!(eng.pull_and_clear_remote_inbox().await.unwrap().is_empty());

        // 2. JSON array of strings -> pulled & cleared to "[]"
        state.lock().unwrap().files.insert(
            inbox_path.into(),
            (
                r#"["帮我总结今天的记忆", "  检查今晚日程  ", ""]"#.as_bytes().to_vec(),
                "etag-1".into(),
            ),
        );
        let cmds1 = eng.pull_and_clear_remote_inbox().await.unwrap();
        assert_eq!(cmds1, vec!["帮我总结今天的记忆", "检查今晚日程"]);
        assert_eq!(
            state.lock().unwrap().files.get(inbox_path).unwrap().0,
            b"[]"
        );
        // Calling again after clear returns empty
        assert!(eng.pull_and_clear_remote_inbox().await.unwrap().is_empty());

        // 3. JSON object {"commands": [...]} -> pulled & cleared
        state.lock().unwrap().files.insert(
            inbox_path.into(),
            (
                r#"{"commands": ["整理项目周报", "备份知识库"]}"#.as_bytes().to_vec(),
                "etag-2".into(),
            ),
        );
        let cmds2 = eng.pull_and_clear_remote_inbox().await.unwrap();
        assert_eq!(cmds2, vec!["整理项目周报", "备份知识库"]);
        assert_eq!(
            state.lock().unwrap().files.get(inbox_path).unwrap().0,
            b"[]"
        );

        // 4. Plain UTF-8 newline-separated lines from a phone note -> pulled & cleared
        state.lock().unwrap().files.insert(
            inbox_path.into(),
            (
                "\u{feff}帮我写一封邮件\n\n  提醒我明天九点开会  \n".as_bytes().to_vec(),
                "etag-3".into(),
            ),
        );
        let cmds3 = eng.pull_and_clear_remote_inbox().await.unwrap();
        assert_eq!(cmds3, vec!["帮我写一封邮件", "提醒我明天九点开会"]);
        assert_eq!(
            state.lock().unwrap().files.get(inbox_path).unwrap().0,
            b"[]"
        );
    }

    #[tokio::test]
    async fn sync_everything_with_workspaces_syncs_projects_tasks_skills_workspace_files_avatars_and_redacts_voice_keys() {
        let state = Arc::new(Mutex::new(MockDavState::default()));
        let endpoint = spawn_mock_webdav(state.clone()).await;
        let cfg = WebDavSyncConfig {
            enabled: true,
            endpoint,
            username: "u".into(),
            password: "p".into(),
            remote_dir: "full-cloud".into(),
            auto_sync: false,
            auto_sync_interval_secs: 60,
        };
        let eng = WebDavSyncEngine::new(cfg).unwrap();

        let (dir_a, dev_a) = temp_storage("ws_a");
        let (dir_b, dev_b) = temp_storage("ws_b");
        let (mdir_a, mem_a) = temp_memory("ws_a");
        let (mdir_b, mem_b) = temp_memory("ws_b");

        let ws_root_a = dir_a.join("Orrery-Workspaces");
        let ws_root_b = dir_b.join("Orrery-Workspaces");
        fs::create_dir_all(ws_root_a.join("companion")).unwrap();
        fs::create_dir_all(ws_root_a.join("s-demo123/site")).unwrap();
        fs::create_dir_all(ws_root_a.join("s-demo123/node_modules/pkg")).unwrap();

        // Populate companion + session workspace files (including binary PPTX bytes & ignored node_modules)
        fs::write(ws_root_a.join("companion/journal.md"), "# 伴侣笔记\n今天完成了云同步").unwrap();
        fs::write(ws_root_a.join("s-demo123/site/index.html"), "<h1>Hello Orrery</h1>").unwrap();
        fs::write(ws_root_a.join("s-demo123/deck.pptx"), b"PK\x03\x04FAKE_PPTX_BYTES").unwrap();
        fs::write(ws_root_a.join("s-demo123/node_modules/pkg/index.js"), "ignored").unwrap();

        // Populate Project, ScheduledTask, Custom Skill, Disabled Skills, and Custom Avatar (+ bundled vroid-* ignored)
        let now = Utc::now();
        let proj = Project {
            id: "proj-1".into(),
            name: "核心研发".into(),
            description: "Rust 与 AI Agent".into(),
            instructions: "保持代码简洁".into(),
            workspace_dir: Some("/Users/alice/Documents/Orrery-Workspaces/s-demo123".into()),
            knowledge_files: vec!["README.md".into()],
            created_at: now,
            updated_at: now,
        };
        dev_a.upsert_project(&proj).unwrap();

        let task = ScheduledTask {
            id: "task-morning".into(),
            name: "每日晨报".into(),
            prompt: "整理今日待办".into(),
            interval_minutes: 1440,
            provider: ProviderKind::OpenAI,
            model: "gpt-4.1".into(),
            workspace_dir: Some("/Users/alice/Documents/Orrery-Workspaces/companion".into()),
            enabled: true,
            last_run_at: Some(now),
            last_status: Some("ok".into()),
            created_at: now,
        };
        dev_a.upsert_scheduled_task(&task).unwrap();

        let mut sess = Session::new(
            "PPT & Web 作品",
            SessionMode::Chat,
            ProviderKind::Gemini,
            "gemini-3-pro",
            Some("/Users/alice/Documents/Orrery-Workspaces/s-demo123".into()),
        );
        sess.project_id = Some(proj.id.clone());
        dev_a.create_session(&sess).unwrap();
        dev_a
            .upsert_artifact(&cr_core::Artifact {
                id: "art-pptx".into(),
                session_id: sess.id.clone(),
                title: "季度汇报".into(),
                kind: cr_core::ArtifactKind::Pptx,
                language: Some("json".into()),
                content: r#"{"title":"季度汇报"}"#.into(),
                file_path: Some("/Users/alice/Documents/Orrery-Workspaces/s-demo123/deck.pptx".into()),
                version: 1,
                created_at: now,
                updated_at: now,
            })
            .unwrap();

        // Custom skill + disabled list
        fs::create_dir_all(dir_a.join("skills/my-custom-skill")).unwrap();
        fs::write(
            dir_a.join("skills/my-custom-skill/SKILL.md"),
            "---\nname: My Skill\n---\nAlways test.",
        )
        .unwrap();
        fs::write(dir_a.join("disabled_skills.json"), r#"["mac-autopilot"]"#).unwrap();

        // Custom avatar + bundled vroid avatar (bundled must NOT be uploaded)
        fs::create_dir_all(dir_a.join("avatars/my-cat-photo")).unwrap();
        fs::write(dir_a.join("avatars/my-cat-photo/avatar.png"), b"\x89PNG_CAT").unwrap();
        fs::create_dir_all(dir_a.join("avatars/vroid-chinatsu")).unwrap();
        fs::write(dir_a.join("avatars/vroid-chinatsu/model.vrm"), b"LARGE_BUNDLED_VRM").unwrap();

        // PetState with paid voice API keys -> must be REDACTED in cloud, preserved locally!
        let mut pet_a = PetState::default();
        pet_a.name = "云端小星".into();
        pet_a.xp = 500;
        pet_a.care.voice.tts_api_key = "sk-secret-tts-key".into();
        pet_a.care.voice.stt_api_key = "sk-secret-stt-key".into();
        dev_a.save_pet_state(&pet_a).unwrap();

        // 1. Mac A full sync
        let rep_a = eng
            .sync_everything_with_workspaces(&dev_a, &mem_a, Some(&ws_root_a))
            .await
            .unwrap();
        assert_eq!(rep_a.projects_synced, 1);
        assert_eq!(rep_a.tasks_synced, 1);
        assert_eq!(rep_a.skills_synced, 1);
        assert_eq!(rep_a.workspaces_synced, 2);
        assert_eq!(rep_a.workspaces_uploaded, 2);
        assert_eq!(rep_a.avatars_synced, 1);

        // Security check: cloud pet_state.json has NO API keys, and bundled vroid-* was NOT uploaded
        {
            let guard = state.lock().unwrap();
            let cloud_pet_bytes = &guard.files.get("/dav/full-cloud/companion/pet_state.json").unwrap().0;
            let cloud_pet_str = String::from_utf8_lossy(cloud_pet_bytes);
            assert!(!cloud_pet_str.contains("sk-secret-tts-key"));
            assert!(!cloud_pet_str.contains("sk-secret-stt-key"));
            assert!(!guard.files.contains_key("/dav/full-cloud/avatars/vroid-chinatsu.zip"));
            assert!(guard.files.contains_key("/dav/full-cloud/avatars/my-cat-photo.zip"));
        }

        // 2. Idempotent second sync on Mac A -> 0 workspace re-uploads & local voice API keys still intact!
        let rep_a2 = eng
            .sync_everything_with_workspaces(&dev_a, &mem_a, Some(&ws_root_a))
            .await
            .unwrap();
        assert_eq!(rep_a2.workspaces_uploaded, 0);
        assert_eq!(rep_a2.workspaces_downloaded, 0);
        let local_pet_a = dev_a.load_pet_state().unwrap();
        assert_eq!(local_pet_a.care.voice.tts_api_key, "sk-secret-tts-key");
        assert_eq!(local_pet_a.care.voice.stt_api_key, "sk-secret-stt-key");

        // 3. Brand-new Mac B full sync -> restores projects, tasks, skills, custom avatar, workspace files, AND remaps paths!
        let rep_b = eng
            .sync_everything_with_workspaces(&dev_b, &mem_b, Some(&ws_root_b))
            .await
            .unwrap();
        assert_eq!(rep_b.projects_synced, 1);
        assert_eq!(rep_b.tasks_synced, 1);
        assert_eq!(rep_b.skills_synced, 1);
        assert_eq!(rep_b.workspaces_downloaded, 2);
        assert_eq!(rep_b.avatars_synced, 1);

        // Verify restored files on Mac B (and node_modules excluded)
        assert_eq!(
            fs::read_to_string(ws_root_b.join("companion/journal.md")).unwrap(),
            "# 伴侣笔记\n今天完成了云同步"
        );
        assert_eq!(
            fs::read_to_string(ws_root_b.join("s-demo123/site/index.html")).unwrap(),
            "<h1>Hello Orrery</h1>"
        );
        assert_eq!(
            fs::read(ws_root_b.join("s-demo123/deck.pptx")).unwrap(),
            b"PK\x03\x04FAKE_PPTX_BYTES"
        );
        assert!(!ws_root_b.join("s-demo123/node_modules").exists());

        // Verify cross-machine path remapping on Session, Artifact, Project, and ScheduledTask!
        let restored_sess = dev_b.get_session(&sess.id).unwrap().unwrap();
        assert_eq!(
            restored_sess.workspace_dir.as_deref(),
            Some(ws_root_b.join("s-demo123").to_string_lossy().as_ref())
        );
        let restored_arts = dev_b.list_artifacts(&sess.id).unwrap();
        assert_eq!(
            restored_arts[0].file_path.as_deref(),
            Some(ws_root_b.join("s-demo123/deck.pptx").to_string_lossy().as_ref())
        );
        let restored_projs = dev_b.list_projects().unwrap();
        assert_eq!(restored_projs[0].name, "核心研发");
        assert_eq!(
            restored_projs[0].workspace_dir.as_deref(),
            Some(ws_root_b.join("s-demo123").to_string_lossy().as_ref())
        );
        let restored_tasks = dev_b.list_scheduled_tasks().unwrap();
        assert_eq!(restored_tasks[0].name, "每日晨报");

        // Verify custom skill + disabled list + custom avatar restored on Mac B
        assert!(dir_b.join("skills/my-custom-skill/SKILL.md").is_file());
        assert!(fs::read_to_string(dir_b.join("disabled_skills.json"))
            .unwrap()
            .contains("mac-autopilot"));
        assert_eq!(
            fs::read(dir_b.join("avatars/my-cat-photo/avatar.png")).unwrap(),
            b"\x89PNG_CAT"
        );

        let _ = fs::remove_dir_all(&dir_a);
        let _ = fs::remove_dir_all(&dir_b);
        let _ = fs::remove_dir_all(&mdir_a);
        let _ = fs::remove_dir_all(&mdir_b);
    }

    #[tokio::test]
    async fn full_session_restoration_sync_covers_versions_checkpoints_trajectory_checklist_attachments_settings_dreams_and_anti_resurrection() {
        let state = Arc::new(Mutex::new(MockDavState::default()));
        let endpoint = spawn_mock_webdav(state.clone()).await;
        let (dir_a, dev_a) = temp_storage("restore_a");
        let (dir_b, dev_b) = temp_storage("restore_b");
        let (mdir_a, mem_a) = temp_memory("restore_mem_a");
        let (mdir_b, mem_b) = temp_memory("restore_mem_b");
        let ws_root_a = dir_a.join("Orrery-Workspaces");
        let ws_root_b = dir_b.join("Orrery-Workspaces");
        fs::create_dir_all(&ws_root_a).unwrap();
        fs::create_dir_all(&ws_root_b).unwrap();

        let engine = WebDavSyncEngine::new(WebDavSyncConfig {
            enabled: true,
            endpoint,
            username: "alice@example.com".into(),
            password: "webdav-secret-password".into(),
            remote_dir: "/restore-cloud".into(),
            auto_sync: false,
            auto_sync_interval_secs: 120,
        })
        .unwrap();

        // 1. Seed Mac A with complete session state
        let sess_ws_a = ws_root_a.join("s-full");
        fs::create_dir_all(&sess_ws_a).unwrap();
        let sess = Session::new(
            "Full Restore Session",
            SessionMode::Cowork,
            ProviderKind::Anthropic,
            "claude-sonnet-4-6",
            Some(sess_ws_a.to_string_lossy().to_string()),
        );
        dev_a.create_session(&sess).unwrap();

        let mut m1 = Message::new(
            &sess.id,
            Role::User,
            vec![ContentBlock::Text {
                text: "Please analyze architecture".into(),
            }],
        );
        m1.id = "m-user-1".into();
        let mut m2 = Message::new(
            &sess.id,
            Role::Assistant,
            vec![
                ContentBlock::Thinking {
                    thinking: "Step 1: inspect modules...".into(),
                    signature: Some("sig-thinking".into()),
                },
                ContentBlock::ToolUse {
                    id: "call-1".into(),
                    name: "workspace_write_file".into(),
                    input: serde_json::json!({"path": "plan.md"}),
                    thought_signature: None,
                },
                ContentBlock::Text {
                    text: "Architecture analyzed.".into(),
                },
            ],
        );
        m2.id = "m-assistant-2".into();
        dev_a.save_message(&m1).unwrap();
        dev_a.save_message(&m2).unwrap();

        // Multi-version artifact (v1 & v2)
        let now = Utc::now();
        let mut art = cr_core::Artifact {
            id: "art-restore-1".into(),
            session_id: sess.id.clone(),
            title: "Plan v1".into(),
            kind: cr_core::ArtifactKind::Markdown,
            language: None,
            content: "# V1".into(),
            file_path: Some(sess_ws_a.join("plan.md").to_string_lossy().to_string()),
            version: 1,
            created_at: now,
            updated_at: now,
        };
        dev_a.upsert_artifact(&art).unwrap();
        art.title = "Plan v2".into();
        art.content = "# V2 refined".into();
        dev_a.upsert_artifact(&art).unwrap();

        // File checkpoint
        dev_a
            .save_checkpoint(&cr_core::FileCheckpoint {
                id: "cp-restore-1".into(),
                session_id: sess.id.clone(),
                file_path: sess_ws_a.join("plan.md").to_string_lossy().to_string(),
                existed_before: true,
                previous_content: Some("# V1".into()),
                summary: "Before refining plan.md".into(),
                created_at: now,
            })
            .unwrap();

        // Persisted Harness trajectory
        dev_a
            .append_trajectory_event(&cr_core::TrajectoryEvent {
                seq: 1,
                session_id: sess.id.clone(),
                turn: 1,
                step: 0,
                kind: cr_core::TrajectoryKind::TurnStart,
                summary: "Turn 1 start".into(),
                meta: serde_json::json!({}),
                timestamp: now,
            })
            .unwrap();
        dev_a
            .append_trajectory_event(&cr_core::TrajectoryEvent {
                seq: 2,
                session_id: sess.id.clone(),
                turn: 1,
                step: 1,
                kind: cr_core::TrajectoryKind::TurnEnd,
                summary: "Turn 1 done".into(),
                meta: serde_json::json!({}),
                timestamp: now,
            })
            .unwrap();

        // Persisted Co-work checklist
        dev_a
            .save_session_checklist(
                &sess.id,
                &[cr_core::ChecklistItem {
                    id: "c1".into(),
                    title: "Analyze code".into(),
                    status: "done".into(),
                }],
            )
            .unwrap();

        // Attachment & binary blob
        let att_bytes = b"BINARY_ATTACHMENT_PAYLOAD_123456";
        let att = dev_a
            .save_attachment("diagram.bin", "application/octet-stream", att_bytes)
            .unwrap();

        // Portable AppSettings with secrets on Mac A + client UI state (folders & prefs)
        let mut settings_a = AppSettings::default();
        settings_a.theme = "dark".into();
        settings_a.default_model = "gpt-5.4".into();
        settings_a.anthropic.api_key = "sk-ant-secret-mac-a".into();
        settings_a.search.tavily_api_key = "tvly-secret-mac-a".into();
        settings_a.webdav.password = "webdav-secret-password".into();
        settings_a.mcp_servers.push(cr_core::McpServerConfig {
            id: "mcp-gh".into(),
            name: "GitHub".into(),
            command: "npx".into(),
            args: vec!["@mcp/github".into()],
            env: HashMap::from([
                ("NODE_ENV".into(), "production".into()),
                ("GITHUB_TOKEN".into(), "ghp_secret_mac_a".into()),
            ]),
            enabled: true,
        });
        dev_a
            .save_settings_with_timestamp(&settings_a, now + chrono::Duration::seconds(10))
            .unwrap();
        dev_a
            .save_client_ui_state(serde_json::json!({
                "custom_folders": [{"id": "f1", "name": "Infra", "sessionIds": [sess.id]}],
                "auto_motion_cadence": "playful"
            }))
            .unwrap();

        // Dream diary entry in MemoryStore A
        mem_a
            .merge_backup_snapshot(&cr_memory::MemoryBackupSnapshot {
                version: 1,
                exported_at: now,
                memories: vec![],
                dream_diary: vec![cr_memory::DreamDiaryEntry {
                    id: "dream-1".into(),
                    swept_at: now,
                    light_staged: 3,
                    rem_themes: vec!["sync".into()],
                    deep_promoted: 1,
                    deep_merged: 0,
                    deep_skipped: 0,
                    narrative: "Reflected on complete cloud session recovery.".into(),
                }],
                dream_candidates: vec![],
            })
            .unwrap();

        // Seed Mac B with its OWN local secrets (older timestamp so Mac A's portable settings win)
        let mut settings_b = AppSettings::default();
        settings_b.anthropic.api_key = "sk-ant-local-mac-b".into();
        settings_b.search.tavily_api_key = "tvly-local-mac-b".into();
        settings_b.mcp_servers.push(cr_core::McpServerConfig {
            id: "mcp-gh".into(),
            name: "GitHub".into(),
            command: "npx".into(),
            args: vec![],
            env: HashMap::from([("GITHUB_TOKEN".into(), "ghp_local_mac_b".into())]),
            enabled: true,
        });
        dev_b
            .save_settings_with_timestamp(&settings_b, now - chrono::Duration::seconds(30))
            .unwrap();

        // 2. Sync Mac A -> Cloud -> Mac B
        let rep_a = engine
            .sync_everything_with_workspaces(&dev_a, &mem_a, Some(&ws_root_a))
            .await
            .unwrap();
        assert_eq!(rep_a.attachments_synced, 1);
        assert!(rep_a.settings_synced);

        // Security audit: cloud settings_portable.json must contain ZERO secrets!
        {
            let guard = state.lock().unwrap();
            let raw_settings = String::from_utf8(
                guard
                    .files
                    .get("/dav/restore-cloud/meta/settings_portable.json")
                    .expect("settings_portable.json uploaded")
                    .0
                    .clone(),
            )
            .unwrap();
            assert!(!raw_settings.contains("sk-ant-secret-mac-a"));
            assert!(!raw_settings.contains("tvly-secret-mac-a"));
            assert!(!raw_settings.contains("webdav-secret-password"));
            assert!(!raw_settings.contains("ghp_secret_mac_a"));
            assert!(raw_settings.contains("NODE_ENV"));
        }

        let rep_b = engine
            .sync_everything_with_workspaces(&dev_b, &mem_b, Some(&ws_root_b))
            .await
            .unwrap();
        assert_eq!(rep_b.downloaded, 1);
        assert_eq!(rep_b.attachments_synced, 1);
        assert!(rep_b.settings_synced);

        // 3. Verify EVERY piece of session + companion + settings state restored on Mac B
        let msgs_b = dev_b.list_messages(&sess.id).unwrap();
        assert_eq!(msgs_b.len(), 2);
        assert!(msgs_b[1]
            .blocks
            .iter()
            .any(|b| matches!(b, ContentBlock::Thinking { thinking, .. } if thinking.contains("Step 1"))));

        assert_eq!(dev_b.list_artifact_versions("art-restore-1").unwrap().len(), 2);
        let cps_b = dev_b.list_all_checkpoints(&sess.id).unwrap();
        assert_eq!(cps_b.len(), 1);
        assert_eq!(
            cps_b[0].file_path,
            ws_root_b.join("s-full/plan.md").to_string_lossy().as_ref()
        );
        assert_eq!(dev_b.list_trajectory_events(&sess.id, None).unwrap().len(), 2);
        assert_eq!(dev_b.get_session_checklist(&sess.id).unwrap().len(), 1);

        // Attachment metadata + verified binary blob restored on Mac B
        assert_eq!(dev_b.list_attachments().unwrap().len(), 1);
        assert_eq!(dev_b.read_blob(&att.sha256).unwrap(), att_bytes);

        // Portable settings synced while Mac B's local API keys & secret MCP tokens stayed intact!
        let restored_settings_b = dev_b.load_settings().unwrap();
        assert_eq!(restored_settings_b.theme, "dark");
        assert_eq!(restored_settings_b.default_model, "gpt-5.4");
        assert_eq!(restored_settings_b.anthropic.api_key, "sk-ant-local-mac-b");
        assert_eq!(restored_settings_b.search.tavily_api_key, "tvly-local-mac-b");
        let gh_b = restored_settings_b
            .mcp_servers
            .iter()
            .find(|s| s.id == "mcp-gh")
            .unwrap();
        assert_eq!(gh_b.env.get("NODE_ENV").map(String::as_str), Some("production"));
        assert_eq!(
            gh_b.env.get("GITHUB_TOKEN").map(String::as_str),
            Some("ghp_local_mac_b")
        );

        // Client UI state (custom folders & cadence) restored on Mac B
        let ui_b = dev_b.load_client_ui_state().unwrap().unwrap();
        assert_eq!(ui_b.data["auto_motion_cadence"], "playful");
        assert_eq!(ui_b.data["custom_folders"][0]["name"], "Infra");

        // DREAMS.md automatically materialized on Mac B's disk!
        let dreams_md_b = fs::read_to_string(dir_b.join("DREAMS.md")).unwrap();
        assert!(dreams_md_b.contains("Reflected on complete cloud session recovery."));

        // 4. Anti-resurrection check: Mac A deletes/compacts m1, syncs; Mac B pulls and purges m1
        let mut summary = Message::new(
            &sess.id,
            Role::Assistant,
            vec![ContentBlock::Text {
                text: "Summary replacing m1".into(),
            }],
        );
        summary.id = "m-summary-3".into();
        dev_a
            .compact_messages_by_ids(&sess.id, &[m1.id.clone()], &summary)
            .unwrap();

        engine
            .sync_everything_with_workspaces(&dev_a, &mem_a, Some(&ws_root_a))
            .await
            .unwrap();
        engine
            .sync_everything_with_workspaces(&dev_b, &mem_b, Some(&ws_root_b))
            .await
            .unwrap();

        let msgs_b_after = dev_b.list_messages(&sess.id).unwrap();
        assert!(msgs_b_after.iter().all(|m| m.id != "m-user-1"));
        assert!(msgs_b_after.iter().any(|m| m.id == "m-summary-3"));

        // Re-sync Mac A -> m1 stays gone!
        engine
            .sync_everything_with_workspaces(&dev_a, &mem_a, Some(&ws_root_a))
            .await
            .unwrap();
        let msgs_a_after = dev_a.list_messages(&sess.id).unwrap();
        assert!(msgs_a_after.iter().all(|m| m.id != "m-user-1"));

        let _ = fs::remove_dir_all(&dir_a);
        let _ = fs::remove_dir_all(&dir_b);
        let _ = fs::remove_dir_all(&mdir_a);
        let _ = fs::remove_dir_all(&mdir_b);
    }
}
