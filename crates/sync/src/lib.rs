use chrono::{DateTime, Utc};
use cr_core::{CoreError, PetState, Result, WebDavSyncConfig};
use cr_memory::{MemoryBackupSnapshot, MemoryStore};
use cr_storage::{SessionSnapshot, Storage};
use quick_xml::events::Event;
use quick_xml::Reader;
use reqwest::{Client, Method, StatusCode};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tracing::{info, warn};
use url::Url;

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

    fn memory_vault_url(&self) -> String {
        Self::append_segments(&self.memory_url(), &["memory_vault.json"])
    }

    fn companion_state_url(&self) -> String {
        Self::append_segments(&self.companion_url(), &["pet_state.json"])
    }

    fn mobile_inbox_url(&self) -> String {
        Self::append_segments(&self.inbox_url(), &["mobile_commands.json"])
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
        let payload = serde_json::to_string_pretty(snapshot)?;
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
                let remote_snap = match self.download_snapshot(id).await {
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
                let remote_snap = match self.download_snapshot(id).await {
                    Ok(snap) => snap,
                    Err(CoreError::Serde(e)) => {
                        warn!("Skipping corrupted remote snapshot '{id}': {e}");
                        skipped += 1;
                        corrupt_skipped += 1;
                        continue;
                    }
                    Err(e) => return Err(e),
                };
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
                let remote_snap = match self.download_snapshot(id).await {
                    Ok(snap) => snap,
                    Err(CoreError::Serde(e)) => {
                        warn!("Skipping corrupted remote-only snapshot '{id}': {e}");
                        skipped += 1;
                        corrupt_skipped += 1;
                        continue;
                    }
                    Err(e) => return Err(e),
                };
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
        })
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
    /// and Companion `PetState`.
    pub async fn sync_everything(
        &self,
        storage: &Storage,
        memory: &MemoryStore,
    ) -> Result<SyncReport> {
        // 1. Incremental session sync (also ensures sessions/, memory/, companion/, inbox/)
        let mut report = self.sync_all(storage).await?;

        // 2. Memory Vault bidirectional sync (memory/memory_vault.json)
        let vault_url = self.memory_vault_url();
        if let Some(remote_text) = self.download_optional_text(&vault_url).await? {
            match serde_json::from_str::<MemoryBackupSnapshot>(&remote_text) {
                Ok(remote_snap) => {
                    let (m_merged, d_merged) = memory.merge_backup_snapshot(&remote_snap)?;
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
        let merged_snap = memory.export_backup_snapshot()?;
        let vault_payload = serde_json::to_string_pretty(&merged_snap)?;
        self.upload_json_text(&vault_url, vault_payload).await?;
        report.memories_synced = merged_snap.memories.len();
        report.diary_synced = merged_snap.dream_diary.len();

        // 3. Companion PetState bidirectional sync (companion/pet_state.json)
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
        let pet_payload = serde_json::to_string_pretty(&final_pet)?;
        self.upload_json_text(&pet_url, pet_payload).await?;
        report.companion_synced = true;

        // 4. Unified human-readable summary
        report.synced_at = Utc::now();
        report.message = format!(
            "{} | Memory Vault: {} memories, {} diary entries | Companion state synced",
            report.message, report.memories_synced, report.diary_synced
        );

        Ok(report)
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
    merged.sync_level_and_unlocks();
    merged.level = merged.level.max(max_level);
    merged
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
    remote_snap
        .messages
        .iter()
        .any(|rm| !local_snap.messages.iter().any(|lm| lm.id == rm.id))
        || remote_snap.artifacts.iter().any(|ra| {
            !local_snap
                .artifacts
                .iter()
                .any(|la| la.id == ra.id && la.content == ra.content && la.title == ra.title)
        })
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
        files: HashMap<String, (String, String)>, // path -> (body, etag)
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
                    let body = String::from_utf8_lossy(&raw[end..]).to_string();

                    let (status_line, extra_hdrs, resp_body) = {
                        let mut guard = st.lock().unwrap();
                        if guard.fail_429_remaining > 0 {
                            guard.fail_429_remaining -= 1;
                            ("429 Too Many Requests", String::new(), "rate limited".to_string())
                        } else if let Some(code) = guard.force_status {
                            match code {
                                401 => ("401 Unauthorized", String::new(), "unauthorized".to_string()),
                                500 => ("500 Internal Server Error", String::new(), "boom".to_string()),
                                _ => ("400 Bad Request", String::new(), "err".to_string()),
                            }
                        } else {
                            match method {
                                "MKCOL" => {
                                    guard.mkcol_paths.push(path.to_string());
                                    ("201 Created", String::new(), String::new())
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
                                        xml,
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
                                        String::new(),
                                    )
                                }
                                "GET" => {
                                    guard.get_count += 1;
                                    if let Some((content, etag)) = guard.files.get(path).cloned() {
                                        (
                                            "200 OK",
                                            format!(
                                                "Content-Type: application/json\r\nETag: \"{etag}\"\r\n"
                                            ),
                                            content,
                                        )
                                    } else {
                                        ("404 Not Found", String::new(), "not found".to_string())
                                    }
                                }
                                "DELETE" => {
                                    guard.deleted_paths.push(path.to_string());
                                    if guard.files.remove(path).is_some() {
                                        ("204 No Content", String::new(), String::new())
                                    } else {
                                        ("404 Not Found", String::new(), String::new())
                                    }
                                }
                                _ => ("405 Method Not Allowed", String::new(), String::new()),
                            }
                        }
                    };

                    let response = format!(
                        "HTTP/1.1 {status_line}\r\n{extra_hdrs}Content-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                        resp_body.len()
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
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
            ("{not valid json!!!".into(), "etag-corrupt".into()),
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
                r#"["帮我总结今天的记忆", "  检查今晚日程  ", ""]"#.into(),
                "etag-1".into(),
            ),
        );
        let cmds1 = eng.pull_and_clear_remote_inbox().await.unwrap();
        assert_eq!(cmds1, vec!["帮我总结今天的记忆", "检查今晚日程"]);
        assert_eq!(
            state.lock().unwrap().files.get(inbox_path).unwrap().0,
            "[]"
        );
        // Calling again after clear returns empty
        assert!(eng.pull_and_clear_remote_inbox().await.unwrap().is_empty());

        // 3. JSON object {"commands": [...]} -> pulled & cleared
        state.lock().unwrap().files.insert(
            inbox_path.into(),
            (
                r#"{"commands": ["整理项目周报", "备份知识库"]}"#.into(),
                "etag-2".into(),
            ),
        );
        let cmds2 = eng.pull_and_clear_remote_inbox().await.unwrap();
        assert_eq!(cmds2, vec!["整理项目周报", "备份知识库"]);
        assert_eq!(
            state.lock().unwrap().files.get(inbox_path).unwrap().0,
            "[]"
        );

        // 4. Plain UTF-8 newline-separated lines from a phone note -> pulled & cleared
        state.lock().unwrap().files.insert(
            inbox_path.into(),
            (
                "\u{feff}帮我写一封邮件\n\n  提醒我明天九点开会  \n".into(),
                "etag-3".into(),
            ),
        );
        let cmds3 = eng.pull_and_clear_remote_inbox().await.unwrap();
        assert_eq!(cmds3, vec!["帮我写一封邮件", "提醒我明天九点开会"]);
        assert_eq!(
            state.lock().unwrap().files.get(inbox_path).unwrap().0,
            "[]"
        );
    }
}
