use chrono::{DateTime, Utc};
use cr_core::{
    AppSettings, Artifact, ArtifactKind, ArtifactVersion, ContentBlock, CoreError, FileCheckpoint,
    Message, PetState, Project, ProviderKind, Result, Role, ScheduledTask, Session, SessionMode,
    TokenUsage,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionSnapshot {
    pub session: Session,
    pub messages: Vec<Message>,
    pub artifacts: Vec<Artifact>,
    pub exported_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttachmentMeta {
    pub id: String,
    pub sha256: String,
    pub filename: String,
    pub media_type: String,
    pub size_bytes: u64,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SyncJournalEntry {
    pub session_id: String,
    pub last_synced_version: i64,
    pub remote_etag: Option<String>,
    pub deleted: bool,
}

#[derive(Clone)]
pub struct Storage {
    conn: Arc<Mutex<Connection>>,
    data_dir: PathBuf,
}

impl Storage {
    pub fn open(data_dir: impl AsRef<Path>) -> Result<Self> {
        let data_dir = data_dir.as_ref().to_path_buf();
        fs::create_dir_all(&data_dir)?;
        fs::create_dir_all(data_dir.join("blobs"))?;

        let db_path = data_dir.join("claude_rust.db");
        let conn = Connection::open(&db_path)
            .map_err(|e| CoreError::Storage(format!("open sqlite failed: {e}")))?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;
            PRAGMA synchronous = NORMAL;
            PRAGMA busy_timeout = 5000;
            PRAGMA temp_store = MEMORY;

            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                instructions TEXT NOT NULL DEFAULT '',
                workspace_dir TEXT,
                knowledge_files_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS scheduled_tasks (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                prompt TEXT NOT NULL,
                interval_minutes INTEGER NOT NULL DEFAULT 60,
                provider TEXT NOT NULL,
                model TEXT NOT NULL,
                workspace_dir TEXT,
                enabled INTEGER NOT NULL DEFAULT 1,
                last_run_at TEXT,
                last_status TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                mode TEXT NOT NULL,
                provider TEXT NOT NULL,
                model TEXT NOT NULL,
                project_id TEXT,
                workspace_dir TEXT,
                acp_harness_id TEXT,
                pinned INTEGER NOT NULL DEFAULT 0,
                archived INTEGER NOT NULL DEFAULT 0,
                sync_version INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_sessions_list
                ON sessions(archived, pinned DESC, updated_at DESC);

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                role TEXT NOT NULL,
                blocks_json TEXT NOT NULL,
                plain_text TEXT NOT NULL DEFAULT '',
                provider TEXT,
                model TEXT,
                usage_json TEXT,
                created_at TEXT NOT NULL,
                FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_messages_session_time
                ON messages(session_id, created_at);

            CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
                message_id UNINDEXED,
                session_id UNINDEXED,
                plain_text
            );

            CREATE TABLE IF NOT EXISTS artifacts (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                title TEXT NOT NULL,
                kind TEXT NOT NULL,
                language TEXT,
                content TEXT NOT NULL,
                file_path TEXT,
                version INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_artifacts_session_updated
                ON artifacts(session_id, updated_at DESC);

            CREATE INDEX IF NOT EXISTS idx_artifacts_updated
                ON artifacts(updated_at DESC);

            CREATE TABLE IF NOT EXISTS artifact_versions (
                artifact_id TEXT NOT NULL,
                version INTEGER NOT NULL,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL,
                PRIMARY KEY (artifact_id, version),
                FOREIGN KEY (artifact_id) REFERENCES artifacts(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS attachments (
                id TEXT PRIMARY KEY,
                sha256 TEXT NOT NULL,
                filename TEXT NOT NULL,
                media_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sync_journal (
                session_id TEXT PRIMARY KEY,
                last_synced_version INTEGER NOT NULL DEFAULT 0,
                remote_etag TEXT,
                last_synced_at TEXT,
                deleted INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS file_checkpoints (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                file_path TEXT NOT NULL,
                existed_before INTEGER NOT NULL DEFAULT 0,
                previous_content TEXT,
                summary TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_checkpoints_session
                ON file_checkpoints(session_id, created_at DESC);
            ",
        )
        .map_err(|e| CoreError::Storage(format!("init schema failed: {e}")))?;

        // Safe additive migration for existing DBs
        let _ = conn.execute("ALTER TABLE sessions ADD COLUMN project_id TEXT", []);
        let _ = conn.execute("ALTER TABLE sessions ADD COLUMN acp_harness_id TEXT", []);

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            data_dir,
        })
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn blobs_dir(&self) -> PathBuf {
        self.data_dir.join("blobs")
    }

    fn lock_conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|e| CoreError::Storage(format!("db lock poisoned: {e}")))
    }

    // ---- Settings ----

    pub fn load_settings(&self) -> Result<AppSettings> {
        let conn = self.lock_conn()?;
        let row: Option<String> = conn
            .query_row(
                "SELECT value_json FROM settings WHERE key = 'app_settings'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| CoreError::Storage(e.to_string()))?;

        match row {
            Some(json) => Ok(serde_json::from_str(&json)?),
            None => Ok(AppSettings::default()),
        }
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<()> {
        let conn = self.lock_conn()?;
        let json = serde_json::to_string(settings)?;
        conn.execute(
            "INSERT INTO settings (key, value_json) VALUES ('app_settings', ?1)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![json],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    // ---- Desktop Pet State ----

    pub fn load_pet_state(&self) -> Result<PetState> {
        let conn = self.lock_conn()?;
        let row: Option<String> = conn
            .query_row(
                "SELECT value_json FROM settings WHERE key = 'pet_state'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| CoreError::Storage(e.to_string()))?;

        match row {
            Some(json) => Ok(serde_json::from_str(&json)?),
            None => Ok(PetState::default()),
        }
    }

    pub fn save_pet_state(&self, pet: &PetState) -> Result<()> {
        let conn = self.lock_conn()?;
        let json = serde_json::to_string(pet)?;
        conn.execute(
            "INSERT INTO settings (key, value_json) VALUES ('pet_state', ?1)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![json],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    /// Atomically loads, mutates, and persists `PetState` inside a single `BEGIN IMMEDIATE`
    /// SQLite transaction so concurrent updates never suffer lost-update races.
    pub fn update_pet_state<F, R>(&self, f: F) -> Result<R>
    where
        F: FnOnce(&mut PetState) -> Result<R>,
    {
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| CoreError::Storage(e.to_string()))?;

        let row: Option<String> = tx
            .query_row(
                "SELECT value_json FROM settings WHERE key = 'pet_state'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| CoreError::Storage(e.to_string()))?;

        let mut pet: PetState = match row.as_deref() {
            Some(json) => serde_json::from_str(json)?,
            None => PetState::default(),
        };

        let result = f(&mut pet)?;
        let new_json = serde_json::to_string(&pet)?;
        if row.as_deref() != Some(new_json.as_str()) {
            tx.execute(
                "INSERT INTO settings (key, value_json) VALUES ('pet_state', ?1)
                 ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                params![new_json],
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        }
        tx.commit().map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(result)
    }

    // ---- Sessions ----

    pub fn create_session(&self, session: &Session) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO sessions (id, title, mode, provider, model, project_id, workspace_dir, pinned, archived, sync_version, created_at, updated_at, acp_harness_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                session.id,
                session.title,
                serde_json::to_string(&session.mode)?,
                serde_json::to_string(&session.provider)?,
                session.model,
                session.project_id,
                session.workspace_dir,
                session.pinned as i32,
                session.archived as i32,
                session.sync_version,
                session.created_at.to_rfc3339(),
                session.updated_at.to_rfc3339(),
                session.acp_harness_id,
            ],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    pub fn upsert_session(&self, session: &Session) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO sessions (id, title, mode, provider, model, project_id, workspace_dir, pinned, archived, sync_version, created_at, updated_at, acp_harness_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
             ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                mode = excluded.mode,
                provider = excluded.provider,
                model = excluded.model,
                project_id = excluded.project_id,
                workspace_dir = excluded.workspace_dir,
                pinned = excluded.pinned,
                archived = excluded.archived,
                sync_version = excluded.sync_version,
                updated_at = excluded.updated_at,
                acp_harness_id = excluded.acp_harness_id",
            params![
                session.id,
                session.title,
                serde_json::to_string(&session.mode)?,
                serde_json::to_string(&session.provider)?,
                session.model,
                session.project_id,
                session.workspace_dir,
                session.pinned as i32,
                session.archived as i32,
                session.sync_version,
                session.created_at.to_rfc3339(),
                session.updated_at.to_rfc3339(),
                session.acp_harness_id,
            ],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    pub fn get_session(&self, id: &str) -> Result<Option<Session>> {
        let conn = self.lock_conn()?;
        let row = conn
            .query_row(
                "SELECT id, title, mode, provider, model, project_id, workspace_dir, pinned, archived, sync_version, created_at, updated_at, acp_harness_id
                 FROM sessions WHERE id = ?1",
                params![id],
                Self::row_to_session,
            )
            .optional()
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(row)
    }

    pub fn list_sessions(&self, include_archived: bool) -> Result<Vec<Session>> {
        let conn = self.lock_conn()?;
        let sql = if include_archived {
            "SELECT id, title, mode, provider, model, project_id, workspace_dir, pinned, archived, sync_version, created_at, updated_at, acp_harness_id
             FROM sessions ORDER BY pinned DESC, updated_at DESC"
        } else {
            "SELECT id, title, mode, provider, model, project_id, workspace_dir, pinned, archived, sync_version, created_at, updated_at, acp_harness_id
             FROM sessions WHERE archived = 0 ORDER BY pinned DESC, updated_at DESC"
        };
        let mut stmt = conn
            .prepare(sql)
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let iter = stmt
            .query_map([], Self::row_to_session)
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for item in iter {
            out.push(item.map_err(|e| CoreError::Storage(e.to_string()))?);
        }
        Ok(out)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_session_meta(
        &self,
        id: &str,
        title: Option<&str>,
        mode: Option<SessionMode>,
        provider: Option<ProviderKind>,
        model: Option<&str>,
        workspace_dir: Option<Option<&str>>,
        pinned: Option<bool>,
    ) -> Result<Session> {
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| CoreError::Storage(e.to_string()))?;

        let mut s = tx
            .query_row(
                "SELECT id, title, mode, provider, model, project_id, workspace_dir, pinned, archived, sync_version, created_at, updated_at, acp_harness_id
                 FROM sessions WHERE id = ?1",
                params![id],
                Self::row_to_session,
            )
            .optional()
            .map_err(|e| CoreError::Storage(e.to_string()))?
            .ok_or_else(|| CoreError::NotFound(format!("session {id}")))?;

        if let Some(t) = title {
            s.title = t.to_string();
        }
        if let Some(m) = mode {
            s.mode = m;
        }
        if let Some(p) = provider {
            s.provider = p;
        }
        if let Some(m) = model {
            s.model = m.to_string();
        }
        if let Some(w) = workspace_dir {
            s.workspace_dir = w.map(|x| x.to_string());
        }
        if let Some(p) = pinned {
            s.pinned = p;
        }
        s.sync_version += 1;
        s.updated_at = Utc::now();

        tx.execute(
            "UPDATE sessions SET
                title = ?1,
                mode = ?2,
                provider = ?3,
                model = ?4,
                workspace_dir = ?5,
                pinned = ?6,
                sync_version = ?7,
                updated_at = ?8
             WHERE id = ?9",
            params![
                s.title,
                serde_json::to_string(&s.mode)?,
                serde_json::to_string(&s.provider)?,
                s.model,
                s.workspace_dir,
                s.pinned as i32,
                s.sync_version,
                s.updated_at.to_rfc3339(),
                s.id,
            ],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;

        tx.commit().map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(s)
    }

    pub fn set_session_acp_harness(
        &self,
        id: &str,
        acp_harness_id: Option<&str>,
    ) -> Result<Session> {
        let normalized = acp_harness_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| CoreError::Storage(e.to_string()))?;

        let mut s = tx
            .query_row(
                "SELECT id, title, mode, provider, model, project_id, workspace_dir, pinned, archived, sync_version, created_at, updated_at, acp_harness_id
                 FROM sessions WHERE id = ?1",
                params![id],
                Self::row_to_session,
            )
            .optional()
            .map_err(|e| CoreError::Storage(e.to_string()))?
            .ok_or_else(|| CoreError::NotFound(format!("session {id}")))?;

        s.acp_harness_id = normalized;
        s.sync_version += 1;
        s.updated_at = Utc::now();

        tx.execute(
            "UPDATE sessions SET acp_harness_id = ?1, sync_version = ?2, updated_at = ?3 WHERE id = ?4",
            params![
                s.acp_harness_id,
                s.sync_version,
                s.updated_at.to_rfc3339(),
                s.id,
            ],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;

        tx.commit().map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(s)
    }

    pub fn delete_session(&self, id: &str) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute("DELETE FROM messages_fts WHERE session_id = ?1", params![id])
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        conn.execute("DELETE FROM file_checkpoints WHERE session_id = ?1", params![id])
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        conn.execute("DELETE FROM sessions WHERE id = ?1", params![id])
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        conn.execute(
            "INSERT INTO sync_journal (session_id, last_synced_version, deleted) VALUES (?1, 0, 1)
             ON CONFLICT(session_id) DO UPDATE SET deleted = 1",
            params![id],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    fn row_to_session(row: &rusqlite::Row<'_>) -> rusqlite::Result<Session> {
        let mode_s: String = row.get(2)?;
        let provider_s: String = row.get(3)?;
        let created_s: String = row.get(10)?;
        let updated_s: String = row.get(11)?;
        Ok(Session {
            id: row.get(0)?,
            title: row.get(1)?,
            mode: serde_json::from_str(&mode_s).unwrap_or(SessionMode::Chat),
            provider: serde_json::from_str(&provider_s).unwrap_or(ProviderKind::Anthropic),
            model: row.get(4)?,
            project_id: row.get(5)?,
            workspace_dir: row.get(6)?,
            acp_harness_id: row.get(12)?,
            pinned: row.get::<_, i32>(7)? != 0,
            archived: row.get::<_, i32>(8)? != 0,
            sync_version: row.get(9)?,
            created_at: DateTime::parse_from_rfc3339(&created_s)
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or_else(|_| Utc::now()),
            updated_at: DateTime::parse_from_rfc3339(&updated_s)
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or_else(|_| Utc::now()),
        })
    }

    // ---- Messages ----

    fn save_message_raw(conn: &Connection, msg: &Message) -> Result<()> {
        let blocks_json = serde_json::to_string(&msg.blocks)?;
        let plain_text = msg.plain_text();
        let provider_json = msg
            .provider
            .as_ref()
            .map(serde_json::to_string)
            .transpose()?;
        let usage_json = msg.usage.as_ref().map(serde_json::to_string).transpose()?;

        conn.execute(
            "INSERT INTO messages (id, session_id, role, blocks_json, plain_text, provider, model, usage_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
                blocks_json = excluded.blocks_json,
                plain_text = excluded.plain_text,
                usage_json = excluded.usage_json",
            params![
                msg.id,
                msg.session_id,
                serde_json::to_string(&msg.role)?,
                blocks_json,
                plain_text,
                provider_json,
                msg.model,
                usage_json,
                msg.created_at.to_rfc3339(),
            ],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;

        let _ = conn.execute(
            "DELETE FROM messages_fts WHERE message_id = ?1",
            params![msg.id],
        );
        let _ = conn.execute(
            "INSERT INTO messages_fts (message_id, session_id, plain_text) VALUES (?1, ?2, ?3)",
            params![msg.id, msg.session_id, plain_text],
        );
        Ok(())
    }

    pub fn save_message(&self, msg: &Message) -> Result<()> {
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| CoreError::Storage(e.to_string()))?;

        Self::save_message_raw(&tx, msg)?;

        let now = Utc::now().to_rfc3339();
        tx.execute(
            "UPDATE sessions SET updated_at = ?1, sync_version = sync_version + 1 WHERE id = ?2",
            params![now, msg.session_id],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;

        tx.commit().map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    pub fn count_messages(&self, session_id: &str) -> Result<usize> {
        let conn = self.lock_conn()?;
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM messages WHERE session_id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(count.max(0) as usize)
    }

    pub fn latest_message_time(&self, session_id: &str) -> Result<Option<DateTime<Utc>>> {
        let conn = self.lock_conn()?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT MAX(created_at) FROM messages WHERE session_id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(raw.and_then(|s| DateTime::parse_from_rfc3339(&s).ok().map(|dt| dt.with_timezone(&Utc))))
    }

    /// Atomically deletes only the specified `older_ids` (and their FTS entries) for `session_id`
    /// and inserts `summary_msg`, preserving any messages appended concurrently during compaction.
    pub fn compact_messages_by_ids(
        &self,
        session_id: &str,
        older_ids: &[String],
        summary_msg: &Message,
    ) -> Result<()> {
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| CoreError::Storage(e.to_string()))?;

        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sessions WHERE id = ?1)",
                params![session_id],
                |r| r.get(0),
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        if !exists {
            return Err(CoreError::NotFound(format!("session {session_id}")));
        }

        for chunk in older_ids.chunks(400) {
            if chunk.is_empty() {
                continue;
            }
            let placeholders = (0..chunk.len())
                .map(|i| format!("?{}", i + 2))
                .collect::<Vec<_>>()
                .join(", ");
            let fts_sql = format!(
                "DELETE FROM messages_fts WHERE session_id = ?1 AND message_id IN ({placeholders})"
            );
            let msg_sql = format!(
                "DELETE FROM messages WHERE session_id = ?1 AND id IN ({placeholders})"
            );
            let _ = tx.execute(
                &fts_sql,
                rusqlite::params_from_iter(
                    std::iter::once(session_id).chain(chunk.iter().map(String::as_str)),
                ),
            );
            tx.execute(
                &msg_sql,
                rusqlite::params_from_iter(
                    std::iter::once(session_id).chain(chunk.iter().map(String::as_str)),
                ),
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        }

        if summary_msg.session_id == session_id {
            Self::save_message_raw(&tx, summary_msg)?;
        } else {
            let mut normalized = summary_msg.clone();
            normalized.session_id = session_id.to_string();
            Self::save_message_raw(&tx, &normalized)?;
        }

        let now = Utc::now().to_rfc3339();
        tx.execute(
            "UPDATE sessions SET updated_at = ?1, sync_version = sync_version + 1 WHERE id = ?2",
            params![now, session_id],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;

        tx.commit().map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    pub fn delete_messages_from(&self, session_id: &str, from_message_id: &str) -> Result<usize> {
        let conn = self.lock_conn()?;
        let target: Option<(String, i64)> = conn
            .query_row(
                "SELECT created_at, rowid FROM messages WHERE id = ?1 AND session_id = ?2",
                params![from_message_id, session_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| CoreError::Storage(e.to_string()))?;

        let Some((ts, rowid)) = target else {
            return Ok(0);
        };

        let _ = conn.execute(
            "DELETE FROM messages_fts WHERE message_id IN (
                SELECT id FROM messages
                WHERE session_id = ?1 AND (created_at > ?2 OR (created_at = ?2 AND rowid >= ?3))
             )",
            params![session_id, ts, rowid],
        );
        let deleted = conn
            .execute(
                "DELETE FROM messages
                 WHERE session_id = ?1 AND (created_at > ?2 OR (created_at = ?2 AND rowid >= ?3))",
                params![session_id, ts, rowid],
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        if deleted > 0 {
            let now = Utc::now().to_rfc3339();
            conn.execute(
                "UPDATE sessions SET updated_at = ?1, sync_version = sync_version + 1 WHERE id = ?2",
                params![now, session_id],
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        }
        Ok(deleted)
    }

    pub fn replace_session_messages(&self, session_id: &str, messages: &[Message]) -> Result<()> {
        let mut conn = self.lock_conn()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| CoreError::Storage(e.to_string()))?;

        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sessions WHERE id = ?1)",
                params![session_id],
                |r| r.get(0),
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        if !exists {
            return Err(CoreError::NotFound(format!("session {session_id}")));
        }

        let _ = tx.execute(
            "DELETE FROM messages_fts WHERE session_id = ?1 OR message_id IN (
                SELECT id FROM messages WHERE session_id = ?1
             )",
            params![session_id],
        );
        tx.execute(
            "DELETE FROM messages WHERE session_id = ?1",
            params![session_id],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;

        for msg in messages {
            let blocks_json = serde_json::to_string(&msg.blocks)?;
            let plain_text = msg.plain_text();
            let provider_json = msg
                .provider
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?;
            let usage_json = msg.usage.as_ref().map(serde_json::to_string).transpose()?;

            tx.execute(
                "INSERT INTO messages (id, session_id, role, blocks_json, plain_text, provider, model, usage_json, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    msg.id,
                    session_id,
                    serde_json::to_string(&msg.role)?,
                    blocks_json,
                    plain_text,
                    provider_json,
                    msg.model,
                    usage_json,
                    msg.created_at.to_rfc3339(),
                ],
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;

            let _ = tx.execute(
                "DELETE FROM messages_fts WHERE message_id = ?1",
                params![msg.id],
            );
            let _ = tx.execute(
                "INSERT INTO messages_fts (message_id, session_id, plain_text) VALUES (?1, ?2, ?3)",
                params![msg.id, session_id, plain_text],
            );
        }

        let now = Utc::now().to_rfc3339();
        tx.execute(
            "UPDATE sessions SET updated_at = ?1, sync_version = sync_version + 1 WHERE id = ?2",
            params![now, session_id],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;

        tx.commit().map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    pub fn list_messages(&self, session_id: &str) -> Result<Vec<Message>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, session_id, role, blocks_json, provider, model, usage_json, created_at
                 FROM messages WHERE session_id = ?1 ORDER BY created_at ASC, rowid ASC",
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let iter = stmt
            .query_map(params![session_id], |row| {
                let role_s: String = row.get(2)?;
                let blocks_s: String = row.get(3)?;
                let provider_s: Option<String> = row.get(4)?;
                let usage_s: Option<String> = row.get(6)?;
                let created_s: String = row.get(7)?;
                Ok(Message {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    role: serde_json::from_str(&role_s).unwrap_or(Role::User),
                    blocks: serde_json::from_str::<Vec<ContentBlock>>(&blocks_s)
                        .unwrap_or_default(),
                    provider: provider_s.and_then(|s| serde_json::from_str(&s).ok()),
                    model: row.get(5)?,
                    usage: usage_s.and_then(|s| serde_json::from_str::<TokenUsage>(&s).ok()),
                    created_at: DateTime::parse_from_rfc3339(&created_s)
                        .map(|d| d.with_timezone(&Utc))
                        .unwrap_or_else(|_| Utc::now()),
                })
            })
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for item in iter {
            out.push(item.map_err(|e| CoreError::Storage(e.to_string()))?);
        }
        Ok(out)
    }

    pub fn search_sessions(&self, query: &str) -> Result<Vec<Session>> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return self.list_sessions(false);
        }
        let conn = self.lock_conn()?;
        let like = format!("%{}%", escape_like(trimmed));
        let fts_query = build_fts5_query(trimmed);

        let mut out = Vec::new();
        if let Some(fts_q) = fts_query {
            let mut stmt = conn
                .prepare(
                    "SELECT s.id, s.title, s.mode, s.provider, s.model, s.project_id, s.workspace_dir,
                            s.pinned, s.archived, s.sync_version, s.created_at, s.updated_at, s.acp_harness_id
                     FROM sessions s
                     WHERE s.archived = 0 AND s.id IN (
                         SELECT id FROM sessions WHERE archived = 0 AND title LIKE ?1 ESCAPE '\\'
                         UNION
                         SELECT session_id FROM messages_fts WHERE messages_fts MATCH ?2
                     )
                     ORDER BY s.pinned DESC, s.updated_at DESC
                     LIMIT 50",
                )
                .map_err(|e| CoreError::Storage(e.to_string()))?;
            let iter = stmt
                .query_map(params![like, fts_q], Self::row_to_session)
                .map_err(|e| CoreError::Storage(e.to_string()))?;
            for item in iter {
                out.push(item.map_err(|e| CoreError::Storage(e.to_string()))?);
            }
            if !out.is_empty() {
                return Ok(out);
            }
        }

        let mut stmt = conn
            .prepare(
                "SELECT s.id, s.title, s.mode, s.provider, s.model, s.project_id, s.workspace_dir,
                        s.pinned, s.archived, s.sync_version, s.created_at, s.updated_at, s.acp_harness_id
                 FROM sessions s
                 WHERE s.archived = 0 AND (
                     s.title LIKE ?1 ESCAPE '\\'
                     OR EXISTS (
                         SELECT 1 FROM messages m
                         WHERE m.session_id = s.id AND m.plain_text LIKE ?1 ESCAPE '\\'
                     )
                 )
                 ORDER BY s.pinned DESC, s.updated_at DESC
                 LIMIT 50",
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let iter = stmt
            .query_map(params![like], Self::row_to_session)
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        for item in iter {
            out.push(item.map_err(|e| CoreError::Storage(e.to_string()))?);
        }
        Ok(out)
    }

    // ---- Artifacts ----

    fn upsert_artifact_raw(conn: &Connection, artifact: &Artifact) -> Result<Artifact> {
        let prev_ver: Option<u32> = conn
            .query_row(
                "SELECT version FROM artifacts WHERE id = ?1",
                params![artifact.id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| CoreError::Storage(e.to_string()))?;

        let mut saved = artifact.clone();
        saved.version = prev_ver.map(|v| v + 1).unwrap_or(artifact.version.max(1));
        saved.updated_at = Utc::now();

        conn.execute(
            "INSERT INTO artifacts (id, session_id, title, kind, language, content, file_path, version, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                kind = excluded.kind,
                language = excluded.language,
                content = excluded.content,
                file_path = excluded.file_path,
                version = excluded.version,
                updated_at = excluded.updated_at",
            params![
                saved.id,
                saved.session_id,
                saved.title,
                serde_json::to_string(&saved.kind)?,
                saved.language,
                saved.content,
                saved.file_path,
                saved.version,
                saved.created_at.to_rfc3339(),
                saved.updated_at.to_rfc3339(),
            ],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;

        conn.execute(
            "INSERT OR REPLACE INTO artifact_versions (artifact_id, version, title, content, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                saved.id,
                saved.version,
                saved.title,
                saved.content,
                saved.updated_at.to_rfc3339(),
            ],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;

        Ok(saved)
    }

    pub fn upsert_artifact(&self, artifact: &Artifact) -> Result<Artifact> {
        let conn = self.lock_conn()?;
        let saved = Self::upsert_artifact_raw(&conn, artifact)?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE sessions SET updated_at = ?1, sync_version = sync_version + 1 WHERE id = ?2",
            params![now, saved.session_id],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(saved)
    }

    fn row_to_artifact(row: &rusqlite::Row<'_>) -> rusqlite::Result<Artifact> {
        let kind_s: String = row.get(3)?;
        let created_s: String = row.get(8)?;
        let updated_s: String = row.get(9)?;
        Ok(Artifact {
            id: row.get(0)?,
            session_id: row.get(1)?,
            title: row.get(2)?,
            kind: serde_json::from_str(&kind_s).unwrap_or(ArtifactKind::Code),
            language: row.get(4)?,
            content: row.get(5)?,
            file_path: row.get(6)?,
            version: row.get(7)?,
            created_at: DateTime::parse_from_rfc3339(&created_s)
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or_else(|_| Utc::now()),
            updated_at: DateTime::parse_from_rfc3339(&updated_s)
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or_else(|_| Utc::now()),
        })
    }

    pub fn get_artifact(&self, id: &str) -> Result<Option<Artifact>> {
        let conn = self.lock_conn()?;
        let row = conn
            .query_row(
                "SELECT id, session_id, title, kind, language, content, file_path, version, created_at, updated_at
                 FROM artifacts WHERE id = ?1",
                params![id],
                Self::row_to_artifact,
            )
            .optional()
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(row)
    }

    pub fn list_artifacts(&self, session_id: &str) -> Result<Vec<Artifact>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, session_id, title, kind, language, content, file_path, version, created_at, updated_at
                 FROM artifacts WHERE session_id = ?1 ORDER BY updated_at DESC",
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let iter = stmt
            .query_map(params![session_id], Self::row_to_artifact)
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for item in iter {
            out.push(item.map_err(|e| CoreError::Storage(e.to_string()))?);
        }
        Ok(out)
    }

    pub fn list_artifact_versions(&self, artifact_id: &str) -> Result<Vec<ArtifactVersion>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT artifact_id, version, title, content, created_at
                 FROM artifact_versions WHERE artifact_id = ?1 ORDER BY version DESC",
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let iter = stmt
            .query_map(params![artifact_id], |row| {
                let created_s: String = row.get(4)?;
                Ok(ArtifactVersion {
                    artifact_id: row.get(0)?,
                    version: row.get(1)?,
                    title: row.get(2)?,
                    content: row.get(3)?,
                    created_at: DateTime::parse_from_rfc3339(&created_s)
                        .map(|d| d.with_timezone(&Utc))
                        .unwrap_or_else(|_| Utc::now()),
                })
            })
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for item in iter {
            out.push(item.map_err(|e| CoreError::Storage(e.to_string()))?);
        }
        Ok(out)
    }

    pub fn list_all_artifacts(&self) -> Result<Vec<Artifact>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, session_id, title, kind, language, content, file_path, version, created_at, updated_at
                 FROM artifacts ORDER BY updated_at DESC LIMIT 200",
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let iter = stmt
            .query_map([], Self::row_to_artifact)
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for item in iter {
            out.push(item.map_err(|e| CoreError::Storage(e.to_string()))?);
        }
        Ok(out)
    }

    // ---- Projects ----

    pub fn upsert_project(&self, p: &Project) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO projects (id, name, description, instructions, workspace_dir, knowledge_files_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                description = excluded.description,
                instructions = excluded.instructions,
                workspace_dir = excluded.workspace_dir,
                knowledge_files_json = excluded.knowledge_files_json,
                updated_at = excluded.updated_at",
            params![
                p.id,
                p.name,
                p.description,
                p.instructions,
                p.workspace_dir,
                serde_json::to_string(&p.knowledge_files)?,
                p.created_at.to_rfc3339(),
                p.updated_at.to_rfc3339(),
            ],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    pub fn list_projects(&self) -> Result<Vec<Project>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, description, instructions, workspace_dir, knowledge_files_json, created_at, updated_at
                 FROM projects ORDER BY updated_at DESC",
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let iter = stmt
            .query_map([], |row| {
                let kf: String = row.get(5)?;
                let cs: String = row.get(6)?;
                let us: String = row.get(7)?;
                Ok(Project {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    description: row.get(2)?,
                    instructions: row.get(3)?,
                    workspace_dir: row.get(4)?,
                    knowledge_files: serde_json::from_str(&kf).unwrap_or_default(),
                    created_at: DateTime::parse_from_rfc3339(&cs)
                        .map(|d| d.with_timezone(&Utc))
                        .unwrap_or_else(|_| Utc::now()),
                    updated_at: DateTime::parse_from_rfc3339(&us)
                        .map(|d| d.with_timezone(&Utc))
                        .unwrap_or_else(|_| Utc::now()),
                })
            })
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for item in iter {
            out.push(item.map_err(|e| CoreError::Storage(e.to_string()))?);
        }
        Ok(out)
    }

    pub fn get_project(&self, id: &str) -> Result<Option<Project>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, name, description, instructions, workspace_dir, knowledge_files_json, created_at, updated_at
             FROM projects WHERE id = ?1",
            params![id],
            |row| {
                let kf: String = row.get(5)?;
                let cs: String = row.get(6)?;
                let us: String = row.get(7)?;
                Ok(Project {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    description: row.get(2)?,
                    instructions: row.get(3)?,
                    workspace_dir: row.get(4)?,
                    knowledge_files: serde_json::from_str(&kf).unwrap_or_default(),
                    created_at: DateTime::parse_from_rfc3339(&cs)
                        .map(|d| d.with_timezone(&Utc))
                        .unwrap_or_else(|_| Utc::now()),
                    updated_at: DateTime::parse_from_rfc3339(&us)
                        .map(|d| d.with_timezone(&Utc))
                        .unwrap_or_else(|_| Utc::now()),
                })
            },
        )
        .optional()
        .map_err(|e| CoreError::Storage(e.to_string()))
    }

    pub fn delete_project(&self, id: &str) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute("DELETE FROM projects WHERE id = ?1", params![id])
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    // ---- Scheduled Tasks ----

    pub fn upsert_scheduled_task(&self, t: &ScheduledTask) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO scheduled_tasks (id, name, prompt, interval_minutes, provider, model, workspace_dir, enabled, last_run_at, last_status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                prompt = excluded.prompt,
                interval_minutes = excluded.interval_minutes,
                provider = excluded.provider,
                model = excluded.model,
                workspace_dir = excluded.workspace_dir,
                enabled = excluded.enabled,
                last_run_at = excluded.last_run_at,
                last_status = excluded.last_status",
            params![
                t.id,
                t.name,
                t.prompt,
                t.interval_minutes as i64,
                serde_json::to_string(&t.provider)?,
                t.model,
                t.workspace_dir,
                t.enabled as i32,
                t.last_run_at.map(|d| d.to_rfc3339()),
                t.last_status,
                t.created_at.to_rfc3339(),
            ],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    pub fn list_scheduled_tasks(&self) -> Result<Vec<ScheduledTask>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, prompt, interval_minutes, provider, model, workspace_dir, enabled, last_run_at, last_status, created_at
                 FROM scheduled_tasks ORDER BY created_at DESC",
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let iter = stmt
            .query_map([], |row| {
                let ps: String = row.get(4)?;
                let lrs: Option<String> = row.get(8)?;
                let cs: String = row.get(10)?;
                Ok(ScheduledTask {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    prompt: row.get(2)?,
                    interval_minutes: row.get::<_, i64>(3)? as u64,
                    provider: serde_json::from_str(&ps).unwrap_or(ProviderKind::Anthropic),
                    model: row.get(5)?,
                    workspace_dir: row.get(6)?,
                    enabled: row.get::<_, i32>(7)? != 0,
                    last_run_at: lrs.and_then(|s| {
                        DateTime::parse_from_rfc3339(&s)
                            .ok()
                            .map(|d| d.with_timezone(&Utc))
                    }),
                    last_status: row.get(9)?,
                    created_at: DateTime::parse_from_rfc3339(&cs)
                        .map(|d| d.with_timezone(&Utc))
                        .unwrap_or_else(|_| Utc::now()),
                })
            })
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for item in iter {
            out.push(item.map_err(|e| CoreError::Storage(e.to_string()))?);
        }
        Ok(out)
    }

    pub fn delete_scheduled_task(&self, id: &str) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute("DELETE FROM scheduled_tasks WHERE id = ?1", params![id])
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    // ---- File Checkpoints (Co-work Rollback) ----

    pub fn save_checkpoint(&self, cp: &FileCheckpoint) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO file_checkpoints (id, session_id, file_path, existed_before, previous_content, summary, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                cp.id,
                cp.session_id,
                cp.file_path,
                cp.existed_before as i32,
                cp.previous_content,
                cp.summary,
                cp.created_at.to_rfc3339(),
            ],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    pub fn list_checkpoints(&self, session_id: &str) -> Result<Vec<FileCheckpoint>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, session_id, file_path, existed_before, previous_content, summary, created_at
                 FROM file_checkpoints WHERE session_id = ?1 ORDER BY created_at DESC LIMIT 50",
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let iter = stmt
            .query_map(params![session_id], |row| {
                let created_s: String = row.get(6)?;
                Ok(FileCheckpoint {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    file_path: row.get(2)?,
                    existed_before: row.get::<_, i32>(3)? != 0,
                    previous_content: row.get(4)?,
                    summary: row.get(5)?,
                    created_at: DateTime::parse_from_rfc3339(&created_s)
                        .map(|d| d.with_timezone(&Utc))
                        .unwrap_or_else(|_| Utc::now()),
                })
            })
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for item in iter {
            out.push(item.map_err(|e| CoreError::Storage(e.to_string()))?);
        }
        Ok(out)
    }

    pub fn get_checkpoint(&self, id: &str) -> Result<Option<FileCheckpoint>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, session_id, file_path, existed_before, previous_content, summary, created_at
             FROM file_checkpoints WHERE id = ?1",
            params![id],
            |row| {
                let created_s: String = row.get(6)?;
                Ok(FileCheckpoint {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    file_path: row.get(2)?,
                    existed_before: row.get::<_, i32>(3)? != 0,
                    previous_content: row.get(4)?,
                    summary: row.get(5)?,
                    created_at: DateTime::parse_from_rfc3339(&created_s)
                        .map(|d| d.with_timezone(&Utc))
                        .unwrap_or_else(|_| Utc::now()),
                })
            },
        )
        .optional()
        .map_err(|e| CoreError::Storage(e.to_string()))
    }

    // ---- Attachments (Content-Addressed Storage) ----

    pub fn save_attachment(
        &self,
        filename: &str,
        media_type: &str,
        bytes: &[u8],
    ) -> Result<AttachmentMeta> {
        let mut hasher = Sha256::new();
        hasher.update(bytes);
        let sha = hex::encode(hasher.finalize());
        let blob_path = self.blobs_dir().join(&sha);
        if !blob_path.exists() {
            fs::write(&blob_path, bytes)?;
        }

        let meta = AttachmentMeta {
            id: uuid::Uuid::new_v4().to_string(),
            sha256: sha,
            filename: filename.to_string(),
            media_type: media_type.to_string(),
            size_bytes: bytes.len() as u64,
            created_at: Utc::now(),
        };

        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO attachments (id, sha256, filename, media_type, size_bytes, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                meta.id,
                meta.sha256,
                meta.filename,
                meta.media_type,
                meta.size_bytes as i64,
                meta.created_at.to_rfc3339(),
            ],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(meta)
    }

    pub fn read_blob(&self, sha256: &str) -> Result<Vec<u8>> {
        if sha256.is_empty() || !sha256.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(CoreError::Permission(format!(
                "invalid blob digest '{sha256}'"
            )));
        }
        let path = self.blobs_dir().join(sha256);
        Ok(fs::read(path)?)
    }

    // ---- Snapshots for Remote Sync (Nutstore WebDAV) ----

    pub fn export_session_snapshot(&self, session_id: &str) -> Result<SessionSnapshot> {
        let session = self
            .get_session(session_id)?
            .ok_or_else(|| CoreError::NotFound(format!("session {session_id}")))?;
        let messages = self.list_messages(session_id)?;
        let artifacts = self.list_artifacts(session_id)?;
        Ok(SessionSnapshot {
            session,
            messages,
            artifacts,
            exported_at: Utc::now(),
        })
    }

    pub fn import_session_snapshot(&self, snapshot: &SessionSnapshot) -> Result<()> {
        let existing = self.get_session(&snapshot.session.id)?;
        let merged_session = match existing {
            Some(local) if local.updated_at > snapshot.session.updated_at => {
                let mut s = local;
                s.sync_version = s.sync_version.max(snapshot.session.sync_version) + 1;
                s
            }
            Some(local) => {
                let mut s = snapshot.session.clone();
                s.sync_version = s.sync_version.max(local.sync_version);
                s
            }
            None => snapshot.session.clone(),
        };
        self.upsert_session(&merged_session)?;

        {
            let conn = self.lock_conn()?;
            for msg in &snapshot.messages {
                if msg.session_id != snapshot.session.id {
                    continue;
                }
                Self::save_message_raw(&conn, msg)?;
            }
        }
        for art in &snapshot.artifacts {
            if art.session_id != snapshot.session.id {
                continue;
            }
            let conn = self.lock_conn()?;
            let existing_art: Option<bool> = conn
                .query_row(
                    "SELECT title, kind, language, content, file_path FROM artifacts WHERE id = ?1",
                    params![art.id],
                    |r| {
                        let title: String = r.get(0)?;
                        let kind_s: String = r.get(1)?;
                        let lang: Option<String> = r.get(2)?;
                        let content: String = r.get(3)?;
                        let fp: Option<String> = r.get(4)?;
                        Ok(title == art.title
                            && serde_json::from_str::<ArtifactKind>(&kind_s).ok()
                                == Some(art.kind)
                            && lang == art.language
                            && content == art.content
                            && fp == art.file_path)
                    },
                )
                .optional()
                .map_err(|e| CoreError::Storage(e.to_string()))?;
            if !existing_art.unwrap_or(false) {
                Self::upsert_artifact_raw(&conn, art)?;
            }
        }
        Ok(())
    }

    pub fn mark_session_synced(&self, session_id: &str, version: i64, etag: Option<&str>) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO sync_journal (session_id, last_synced_version, remote_etag, last_synced_at, deleted)
             VALUES (?1, ?2, ?3, ?4, 0)
             ON CONFLICT(session_id) DO UPDATE SET
                last_synced_version = excluded.last_synced_version,
                remote_etag = excluded.remote_etag,
                last_synced_at = excluded.last_synced_at,
                deleted = 0",
            params![session_id, version, etag, Utc::now().to_rfc3339()],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }

    pub fn get_last_synced_version(&self, session_id: &str) -> Result<i64> {
        let conn = self.lock_conn()?;
        let ver: Option<i64> = conn
            .query_row(
                "SELECT last_synced_version FROM sync_journal WHERE session_id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(ver.unwrap_or(0))
    }

    pub fn get_sync_journal(&self, session_id: &str) -> Result<Option<SyncJournalEntry>> {
        let conn = self.lock_conn()?;
        let row = conn
            .query_row(
                "SELECT session_id, last_synced_version, remote_etag, deleted
                 FROM sync_journal WHERE session_id = ?1",
                params![session_id],
                |r| {
                    Ok(SyncJournalEntry {
                        session_id: r.get(0)?,
                        last_synced_version: r.get(1)?,
                        remote_etag: r.get(2)?,
                        deleted: r.get::<_, i32>(3)? != 0,
                    })
                },
            )
            .optional()
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(row)
    }

    pub fn list_deleted_session_ids(&self) -> Result<Vec<String>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare("SELECT session_id FROM sync_journal WHERE deleted = 1")
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let iter = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for item in iter {
            out.push(item.map_err(|e| CoreError::Storage(e.to_string()))?);
        }
        Ok(out)
    }

    pub fn clear_sync_journal_entry(&self, session_id: &str) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "DELETE FROM sync_journal WHERE session_id = ?1",
            params![session_id],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }
}

fn is_cjk(c: char) -> bool {
    matches!(
        c as u32,
        0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0x3040..=0x309F
            | 0x30A0..=0x30FF
            | 0xAC00..=0xD7AF
    )
}

fn escape_like(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

/// Build a safe FTS5 AND-prefix query by extracting alphanumeric tokens
/// (splitting CJK/Latin boundaries) and double-quoting each token so FTS5
/// operators/punctuation can never trigger syntax errors.
fn build_fts5_query(input: &str) -> Option<String> {
    if !input.chars().any(char::is_whitespace) && (input.contains('%') || input.contains('_')) {
        return None;
    }
    let mut tokens = Vec::new();
    let mut buf = String::new();
    let mut buf_is_cjk: Option<bool> = None;

    for ch in input.chars() {
        if !ch.is_alphanumeric() {
            if !buf.is_empty() {
                tokens.push(format!("\"{}\"*", buf.replace('"', "\"\"")));
                buf.clear();
                buf_is_cjk = None;
            }
            continue;
        }
        let cjk = is_cjk(ch);
        if let Some(prev) = buf_is_cjk
            && prev != cjk
            && !buf.is_empty()
        {
            tokens.push(format!("\"{}\"*", buf.replace('"', "\"\"")));
            buf.clear();
        }
        buf.push(ch);
        buf_is_cjk = Some(cjk);
    }
    if !buf.is_empty() {
        tokens.push(format!("\"{}\"*", buf.replace('"', "\"\"")));
    }

    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cr_core::{ContentBlock, ProviderKind, Role, SessionMode};

    fn temp_storage(label: &str) -> (PathBuf, Storage) {
        let dir = std::env::temp_dir().join(format!("cr_storage_{label}_{}", uuid::Uuid::new_v4()));
        let store = Storage::open(&dir).expect("open storage");
        (dir, store)
    }

    #[test]
    fn roundtrip_session_messages_and_snapshot() {
        let (dir, store) = temp_storage("roundtrip");

        let s = Session::new(
            "Test Chat",
            SessionMode::Cowork,
            ProviderKind::Anthropic,
            "claude-sonnet-4-6",
            Some("/tmp".into()),
        );
        store.create_session(&s).unwrap();

        let msg = Message::new(
            &s.id,
            Role::User,
            vec![ContentBlock::Text {
                text: "Hello world".into(),
            }],
        );
        store.save_message(&msg).unwrap();

        let fetched = store.list_messages(&s.id).unwrap();
        assert_eq!(fetched.len(), 1);
        assert_eq!(fetched[0].plain_text(), "Hello world");

        let found = store.search_sessions("Hello").unwrap();
        assert_eq!(found.len(), 1);

        let snap = store.export_session_snapshot(&s.id).unwrap();
        assert_eq!(snap.messages.len(), 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn sessions_crud_pin_archive_and_update_meta() {
        let (dir, store) = temp_storage("sessions");

        let mut s1 = Session::new("Older", SessionMode::Chat, ProviderKind::OpenAI, "gpt-4.1", None);
        s1.updated_at = Utc::now() - chrono::Duration::minutes(10);
        let mut s2 = Session::new("Newer", SessionMode::Chat, ProviderKind::OpenAI, "gpt-4.1", None);
        s2.updated_at = Utc::now() - chrono::Duration::minutes(5);
        let mut s3 = Session::new("Archived", SessionMode::Design, ProviderKind::Gemini, "gemini-2.5-pro", None);
        s3.archived = true;

        store.create_session(&s1).unwrap();
        store.create_session(&s2).unwrap();
        store.create_session(&s3).unwrap();

        // Active list excludes archived and orders by pinned DESC, updated_at DESC
        let active = store.list_sessions(false).unwrap();
        assert_eq!(active.len(), 2);
        assert_eq!(active[0].id, s2.id);
        assert_eq!(active[1].id, s1.id);

        let all = store.list_sessions(true).unwrap();
        assert_eq!(all.len(), 3);

        // Pin s1 and update metadata
        let updated = store
            .update_session_meta(
                &s1.id,
                Some("Pinned Title"),
                Some(SessionMode::Cowork),
                Some(ProviderKind::Anthropic),
                Some("claude-opus-4-6"),
                Some(Some("/ws/demo")),
                Some(true),
            )
            .unwrap();
        assert_eq!(updated.title, "Pinned Title");
        assert_eq!(updated.mode, SessionMode::Cowork);
        assert_eq!(updated.provider, ProviderKind::Anthropic);
        assert_eq!(updated.model, "claude-opus-4-6");
        assert_eq!(updated.workspace_dir.as_deref(), Some("/ws/demo"));
        assert!(updated.pinned);
        assert_eq!(updated.sync_version, 2);

        // Pinned session comes first
        let active2 = store.list_sessions(false).unwrap();
        assert_eq!(active2[0].id, s1.id);

        // Nonexistent session meta update returns NotFound
        assert!(matches!(
            store.update_session_meta("missing-id", Some("x"), None, None, None, None, None),
            Err(CoreError::NotFound(_))
        ));

        // Delete removes session
        store.delete_session(&s2.id).unwrap();
        assert!(store.get_session(&s2.id).unwrap().is_none());
        assert_eq!(store.list_sessions(false).unwrap().len(), 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fts5_and_like_session_search_handles_multiword_cjk_and_punctuation() {
        let (dir, store) = temp_storage("search");

        let s1 = Session::new("Rust Workspace", SessionMode::Chat, ProviderKind::OpenAI, "qwen4-max", None);
        let s2 = Session::new("中文讨论", SessionMode::Chat, ProviderKind::OpenAI, "qwen4-max", None);
        let mut s3 = Session::new("Archived Rust", SessionMode::Chat, ProviderKind::OpenAI, "qwen4-max", None);
        s3.archived = true;

        store.create_session(&s1).unwrap();
        store.create_session(&s2).unwrap();
        store.create_session(&s3).unwrap();

        store
            .save_message(&Message::new(
                &s1.id,
                Role::User,
                vec![ContentBlock::Text {
                    text: "We built a fast async tokio service with 100% coverage and C++ bindings".into(),
                }],
            ))
            .unwrap();
        store
            .save_message(&Message::new(
                &s2.id,
                Role::User,
                vec![ContentBlock::Text {
                    text: "今天测试简体中文全文检索功能".into(),
                }],
            ))
            .unwrap();

        // Multi-word non-adjacent FTS5 query matches s1
        let r1 = store.search_sessions("async coverage").unwrap();
        assert_eq!(r1.len(), 1);
        assert_eq!(r1[0].id, s1.id);

        // Chinese substring match works
        let r2 = store.search_sessions("全文检索").unwrap();
        assert_eq!(r2.len(), 1);
        assert_eq!(r2[0].id, s2.id);

        // Special FTS5 punctuation does not crash and matches real tokens
        let r3 = store
            .search_sessions("C++ (service): \"tokio\" -bindings*")
            .unwrap();
        assert_eq!(r3.len(), 1);
        assert_eq!(r3[0].id, s1.id);
        // Unbalanced quotes / FTS5 operators never trigger syntax errors
        assert!(store
            .search_sessions("\"unclosed (OR NOT NEAR/2) ??? ---")
            .is_ok());

        // LIKE wildcard characters are escaped literally
        let r4 = store.search_sessions("100%").unwrap();
        assert_eq!(r4.len(), 1);
        assert_eq!(r4[0].id, s1.id);
        assert!(store.search_sessions("100_").unwrap().is_empty());

        // Archived sessions are excluded from search
        let r5 = store.search_sessions("Rust").unwrap();
        assert_eq!(r5.len(), 1);
        assert_eq!(r5[0].id, s1.id);

        // Empty query returns active sessions
        assert_eq!(store.search_sessions("   ").unwrap().len(), 2);

        // Deleting s1 removes it from FTS index too
        store.delete_session(&s1.id).unwrap();
        assert!(store.search_sessions("tokio").unwrap().is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn delete_messages_from_handles_identical_timestamps_and_updates_fts() {
        let (dir, store) = temp_storage("branch_delete");
        let s = Session::new("Branch", SessionMode::Chat, ProviderKind::OpenAI, "gpt-4.1", None);
        store.create_session(&s).unwrap();

        // Force exact identical created_at timestamps on all 3 messages
        let fixed_ts = Utc::now();
        let mut m1 = Message::new(&s.id, Role::User, vec![ContentBlock::Text { text: "alpha".into() }]);
        let mut m2 = Message::new(&s.id, Role::Assistant, vec![ContentBlock::Text { text: "beta_unique".into() }]);
        let mut m3 = Message::new(&s.id, Role::User, vec![ContentBlock::Text { text: "gamma_unique".into() }]);
        m1.created_at = fixed_ts;
        m2.created_at = fixed_ts;
        m3.created_at = fixed_ts;

        store.save_message(&m1).unwrap();
        store.save_message(&m2).unwrap();
        store.save_message(&m3).unwrap();
        let ver_before = store.get_session(&s.id).unwrap().unwrap().sync_version;

        // Delete starting at m2: must keep m1 and remove m2 + m3
        let deleted = store.delete_messages_from(&s.id, &m2.id).unwrap();
        assert_eq!(deleted, 2);
        let remaining = store.list_messages(&s.id).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, m1.id);

        // Deleted text must be gone from FTS search
        assert!(store.search_sessions("beta_unique").unwrap().is_empty());
        assert!(store.search_sessions("gamma_unique").unwrap().is_empty());
        assert_eq!(store.search_sessions("alpha").unwrap().len(), 1);

        // sync_version bumped
        let ver_after = store.get_session(&s.id).unwrap().unwrap().sync_version;
        assert_eq!(ver_after, ver_before + 1);

        // Nonexistent message returns 0
        assert_eq!(store.delete_messages_from(&s.id, "nope").unwrap(), 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn artifacts_multi_version_history_and_list_all() {
        let (dir, store) = temp_storage("artifacts");
        let s1 = Session::new("S1", SessionMode::Design, ProviderKind::Anthropic, "claude-sonnet-4-6", None);
        let s2 = Session::new("S2", SessionMode::Design, ProviderKind::Anthropic, "claude-sonnet-4-6", None);
        store.create_session(&s1).unwrap();
        store.create_session(&s2).unwrap();

        let now = Utc::now();
        let mut a1 = Artifact {
            id: "art-1".into(),
            session_id: s1.id.clone(),
            title: "Dashboard v1".into(),
            kind: ArtifactKind::React,
            language: Some("tsx".into()),
            content: "<div>v1</div>".into(),
            file_path: None,
            version: 1,
            created_at: now,
            updated_at: now,
        };
        let saved1 = store.upsert_artifact(&a1).unwrap();
        assert_eq!(saved1.version, 1);

        a1.title = "Dashboard v2".into();
        a1.content = "<div>v2</div>".into();
        let saved2 = store.upsert_artifact(&a1).unwrap();
        assert_eq!(saved2.version, 2);

        a1.content = "<div>v3</div>".into();
        let saved3 = store.upsert_artifact(&a1).unwrap();
        assert_eq!(saved3.version, 3);

        let a2 = Artifact {
            id: "art-2".into(),
            session_id: s2.id.clone(),
            title: "Diagram".into(),
            kind: ArtifactKind::Mermaid,
            language: None,
            content: "graph TD; A-->B;".into(),
            file_path: None,
            version: 1,
            created_at: now,
            updated_at: now,
        };
        store.upsert_artifact(&a2).unwrap();

        assert_eq!(store.list_artifacts(&s1.id).unwrap().len(), 1);
        assert_eq!(store.list_all_artifacts().unwrap().len(), 2);

        let fetched_a1 = store.get_artifact("art-1").unwrap().expect("art-1 should exist");
        assert_eq!(fetched_a1.title, "Dashboard v2");
        assert_eq!(fetched_a1.version, 3);
        assert_eq!(fetched_a1.content, "<div>v3</div>");
        assert_eq!(fetched_a1.kind, ArtifactKind::React);
        assert!(store.get_artifact("nonexistent-art").unwrap().is_none());

        let versions = store.list_artifact_versions("art-1").unwrap();
        assert_eq!(versions.len(), 3);
        assert_eq!(versions[0].version, 3);
        assert_eq!(versions[0].content, "<div>v3</div>");
        assert_eq!(versions[2].version, 1);
        assert_eq!(versions[2].content, "<div>v1</div>");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn projects_scheduled_tasks_checkpoints_attachments_and_settings_crud() {
        let (dir, store) = temp_storage("entities");
        let now = Utc::now();

        // 1. Settings roundtrip
        let default_settings = store.load_settings().unwrap();
        assert_eq!(default_settings.default_provider, ProviderKind::Anthropic);
        let mut custom = default_settings;
        custom.default_provider = ProviderKind::Gemini;
        custom.theme = "dark".into();
        custom.writing_style = "concise".into();
        store.save_settings(&custom).unwrap();
        let loaded = store.load_settings().unwrap();
        assert_eq!(loaded.default_provider, ProviderKind::Gemini);
        assert_eq!(loaded.theme, "dark");
        assert_eq!(loaded.writing_style, "concise");

        // 2. Projects CRUD
        let mut proj = Project {
            id: "proj-1".into(),
            name: "Alpha".into(),
            description: "First".into(),
            instructions: "Use Rust".into(),
            workspace_dir: Some("/tmp/alpha".into()),
            knowledge_files: vec!["README.md".into()],
            created_at: now,
            updated_at: now,
        };
        store.upsert_project(&proj).unwrap();
        assert_eq!(store.list_projects().unwrap().len(), 1);
        assert_eq!(store.get_project("proj-1").unwrap().unwrap().name, "Alpha");
        proj.name = "Alpha Updated".into();
        store.upsert_project(&proj).unwrap();
        assert_eq!(store.get_project("proj-1").unwrap().unwrap().name, "Alpha Updated");
        store.delete_project("proj-1").unwrap();
        assert!(store.get_project("proj-1").unwrap().is_none());

        // 3. Scheduled Tasks CRUD
        let mut task = ScheduledTask {
            id: "task-1".into(),
            name: "Daily Digest".into(),
            prompt: "Summarize repo".into(),
            interval_minutes: 60,
            provider: ProviderKind::OpenAI,
            model: "qwen4-max".into(),
            workspace_dir: Some("/tmp".into()),
            enabled: true,
            last_run_at: None,
            last_status: None,
            created_at: now,
        };
        store.upsert_scheduled_task(&task).unwrap();
        assert_eq!(store.list_scheduled_tasks().unwrap().len(), 1);
        task.enabled = false;
        task.last_run_at = Some(now);
        task.last_status = Some("ok".into());
        store.upsert_scheduled_task(&task).unwrap();
        let tasks = store.list_scheduled_tasks().unwrap();
        assert!(!tasks[0].enabled);
        assert_eq!(tasks[0].last_status.as_deref(), Some("ok"));
        store.delete_scheduled_task("task-1").unwrap();
        assert!(store.list_scheduled_tasks().unwrap().is_empty());

        // 4. File Checkpoints CRUD
        let cp = FileCheckpoint {
            id: "cp-1".into(),
            session_id: "sess-cp".into(),
            file_path: "/tmp/a.rs".into(),
            existed_before: true,
            previous_content: Some("old".into()),
            summary: "Before refactor".into(),
            created_at: now,
        };
        store.save_checkpoint(&cp).unwrap();
        assert_eq!(store.list_checkpoints("sess-cp").unwrap().len(), 1);
        let fetched_cp = store.get_checkpoint("cp-1").unwrap().unwrap();
        assert_eq!(fetched_cp.previous_content.as_deref(), Some("old"));
        assert!(store.get_checkpoint("missing").unwrap().is_none());

        // 5. Attachments / Content-Addressed Storage
        let payload = b"hello binary content";
        let m1 = store.save_attachment("a.txt", "text/plain", payload).unwrap();
        let m2 = store.save_attachment("b.txt", "text/plain", payload).unwrap();
        assert_eq!(m1.sha256, m2.sha256);
        assert_ne!(m1.id, m2.id);
        assert_eq!(store.read_blob(&m1.sha256).unwrap(), payload);
        assert!(matches!(
            store.read_blob("../../etc/passwd"),
            Err(CoreError::Permission(_))
        ));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_session_snapshot_preserves_sync_version_and_avoids_duplicate_artifact_versions() {
        let (dir1, store1) = temp_storage("snap_src");
        let (dir2, store2) = temp_storage("snap_dst");

        let s = Session::new("Sync Test", SessionMode::Chat, ProviderKind::OpenAI, "qwen4-max", None);
        store1.create_session(&s).unwrap();
        let msg = Message::new(&s.id, Role::User, vec![ContentBlock::Text { text: "msg1".into() }]);
        store1.save_message(&msg).unwrap();
        let now = Utc::now();
        let art = Artifact {
            id: "a1".into(),
            session_id: s.id.clone(),
            title: "Doc".into(),
            kind: ArtifactKind::Markdown,
            language: None,
            content: "# Hello".into(),
            file_path: None,
            version: 1,
            created_at: now,
            updated_at: now,
        };
        store1.upsert_artifact(&art).unwrap();

        let snap = store1.export_session_snapshot(&s.id).unwrap();
        store2.import_session_snapshot(&snap).unwrap();

        // Imported session must preserve sync_version and updated_at (no message-save drift!)
        let imported = store2.get_session(&s.id).unwrap().unwrap();
        assert_eq!(imported.sync_version, snap.session.sync_version);
        assert_eq!(imported.updated_at, snap.session.updated_at);
        assert_eq!(store2.list_messages(&s.id).unwrap().len(), 1);
        assert_eq!(store2.list_artifact_versions("a1").unwrap().len(), 1);

        // Re-importing identical snapshot must NOT create spurious artifact v2
        store2.import_session_snapshot(&snap).unwrap();
        assert_eq!(store2.list_artifact_versions("a1").unwrap().len(), 1);

        // Sync journal roundtrip
        assert_eq!(store2.get_last_synced_version(&s.id).unwrap(), 0);
        store2
            .mark_session_synced(&s.id, imported.sync_version, Some("etag-1"))
            .unwrap();
        assert_eq!(
            store2.get_last_synced_version(&s.id).unwrap(),
            imported.sync_version
        );
        let journal = store2.get_sync_journal(&s.id).unwrap().unwrap();
        assert_eq!(journal.remote_etag.as_deref(), Some("etag-1"));
        assert!(!journal.deleted);

        // Updating an artifact locally must bump sync_version so WebDAV sync uploads it
        let ver_before_art = store2.get_session(&s.id).unwrap().unwrap().sync_version;
        let mut art_v2 = art.clone();
        art_v2.content = "# Updated".into();
        store2.upsert_artifact(&art_v2).unwrap();
        let ver_after_art = store2.get_session(&s.id).unwrap().unwrap().sync_version;
        assert_eq!(ver_after_art, ver_before_art + 1);

        // Deleting a session sets tombstone and removes checkpoints
        store2.delete_session(&s.id).unwrap();
        assert!(store2.list_deleted_session_ids().unwrap().contains(&s.id));
        store2.clear_sync_journal_entry(&s.id).unwrap();
        assert!(store2.get_sync_journal(&s.id).unwrap().is_none());

        let _ = fs::remove_dir_all(&dir1);
        let _ = fs::remove_dir_all(&dir2);
    }

    #[test]
    fn migrates_legacy_db_missing_project_id_and_ignores_mismatched_snapshot_items() {
        let dir = std::env::temp_dir().join(format!("cr_storage_legacy_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("claude_rust.db");

        // Create a legacy sessions table without project_id
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE sessions (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    mode TEXT NOT NULL,
                    provider TEXT NOT NULL,
                    model TEXT NOT NULL,
                    workspace_dir TEXT,
                    pinned INTEGER NOT NULL DEFAULT 0,
                    archived INTEGER NOT NULL DEFAULT 0,
                    sync_version INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );",
            )
            .unwrap();
        }

        // Opening Storage must migrate cleanly and preserve operability
        let store = Storage::open(&dir).expect("migrate legacy db");
        let s = Session::new("Post Migration", SessionMode::Chat, ProviderKind::OpenAI, "gpt-4.1", None);
        store.create_session(&s).unwrap();
        assert_eq!(store.list_sessions(false).unwrap().len(), 1);

        // Snapshot with a foreign-session message must not trigger FK failure
        let mut bad_snap = store.export_session_snapshot(&s.id).unwrap();
        bad_snap.messages.push(Message::new(
            "nonexistent-foreign-session",
            Role::User,
            vec![ContentBlock::Text { text: "rogue".into() }],
        ));
        store.import_session_snapshot(&bad_snap).unwrap();
        assert!(store.list_messages(&s.id).unwrap().is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pet_state_persistence_roundtrip() {
        let (dir, store) = temp_storage("pet_state");

        // Fresh DB returns default PetState
        let initial = store.load_pet_state().unwrap();
        assert_eq!(initial.name, "星灵 · Lumi");
        assert_eq!(initial.level, 1);
        assert!(!initial.enabled);

        // Save customized & leveled state and reload
        let mut pet = initial;
        let now = Utc::now();
        pet.record_work(2400, Some("workspace_write_file"), 75, true, now);
        pet.interact(
            "customize",
            Some("Mochi"),
            Some("kitten"),
            Some("tsundere"),
            Some("自定义温柔伴侣提示词"),
            Some("jade"),
            None,
            now,
        )
        .unwrap();
        pet.interact("pet", None, None, None, None, None, None, now)
            .unwrap();
        pet.enabled = true;
        store.save_pet_state(&pet).unwrap();

        let reloaded = store.load_pet_state().unwrap();
        assert_eq!(reloaded, pet);
        assert_eq!(reloaded.name, "Mochi");
        assert_eq!(reloaded.species, "kitten");
        assert_eq!(reloaded.personality, "tsundere");
        assert_eq!(reloaded.custom_persona_prompt, "自定义温柔伴侣提示词");
        assert_eq!(reloaded.skin, "jade");
        assert!(reloaded.enabled);
        assert_eq!(reloaded.total_tokens_fed, 2400);
        assert_eq!(reloaded.total_tools_watched, 1);
        assert_eq!(reloaded.total_tasks_completed, 1);
        assert_eq!(reloaded.total_pets, 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn replace_session_messages_atomically_replaces_updates_fts_and_bumps_sync_version() {
        let (dir, store) = temp_storage("replace_msgs");
        let s = Session::new(
            "Eternal Companion",
            SessionMode::Chat,
            ProviderKind::Anthropic,
            "claude-sonnet-4-6",
            None,
        );
        store.create_session(&s).unwrap();

        let old1 = Message::new(
            &s.id,
            Role::User,
            vec![ContentBlock::Text {
                text: "ephemeral_old_topic_alpha".into(),
            }],
        );
        let old2 = Message::new(
            &s.id,
            Role::Assistant,
            vec![ContentBlock::Text {
                text: "ephemeral_old_reply_beta".into(),
            }],
        );
        store.save_message(&old1).unwrap();
        store.save_message(&old2).unwrap();

        assert_eq!(store.search_sessions("ephemeral_old_topic_alpha").unwrap().len(), 1);
        let ver_before = store.get_session(&s.id).unwrap().unwrap().sync_version;

        let t0 = DateTime::parse_from_rfc3339("2026-06-01T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let mut compacted_summary = Message::new(
            &s.id,
            Role::Assistant,
            vec![ContentBlock::Text {
                text: "compacted_digest_gamma summary of earlier turns".into(),
            }],
        );
        compacted_summary.id = "msg-compact-1".into();
        compacted_summary.provider = Some(ProviderKind::Anthropic);
        compacted_summary.model = Some("claude-sonnet-4-6".into());
        compacted_summary.usage = Some(TokenUsage {
            input_tokens: 1200,
            output_tokens: 300,
            cache_read_tokens: 400,
            cache_write_tokens: 0,
            thinking_tokens: 50,
        });
        compacted_summary.created_at = t0;

        let mut recent_msg = Message::new(
            &s.id,
            Role::User,
            vec![ContentBlock::Text {
                text: "recent_turn_delta".into(),
            }],
        );
        recent_msg.id = "msg-recent-2".into();
        recent_msg.created_at = t0 + chrono::Duration::seconds(10);

        store
            .replace_session_messages(&s.id, &[compacted_summary.clone(), recent_msg.clone()])
            .unwrap();

        let listed = store.list_messages(&s.id).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, "msg-compact-1");
        assert_eq!(listed[0].provider, Some(ProviderKind::Anthropic));
        assert_eq!(listed[0].model.as_deref(), Some("claude-sonnet-4-6"));
        assert_eq!(listed[0].usage.as_ref().unwrap().input_tokens, 1200);
        assert_eq!(listed[1].id, "msg-recent-2");

        // Old terms are removed from FTS, new terms are indexed
        assert!(store.search_sessions("ephemeral_old_topic_alpha").unwrap().is_empty());
        assert!(store.search_sessions("ephemeral_old_reply_beta").unwrap().is_empty());
        assert_eq!(store.search_sessions("compacted_digest_gamma").unwrap().len(), 1);
        assert_eq!(store.search_sessions("recent_turn_delta").unwrap().len(), 1);

        // sync_version incremented
        let ver_after = store.get_session(&s.id).unwrap().unwrap().sync_version;
        assert_eq!(ver_after, ver_before + 1);

        // Missing session returns CoreError::NotFound
        assert!(matches!(
            store.replace_session_messages("missing-session", &[]),
            Err(CoreError::NotFound(_))
        ));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn compact_messages_by_ids_preserves_concurrently_appended_messages() {
        let (dir, store) = temp_storage("compact_by_ids");
        let s = Session::new(
            "Eternal Companion",
            SessionMode::Chat,
            ProviderKind::Anthropic,
            "claude-sonnet-4-6",
            None,
        );
        store.create_session(&s).unwrap();

        let t0 = DateTime::parse_from_rfc3339("2026-06-01T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let mk = |id: &str, role: Role, text: &str, secs: i64| {
            let mut m = Message::new(
                &s.id,
                role,
                vec![ContentBlock::Text {
                    text: text.to_string(),
                }],
            );
            m.id = id.to_string();
            m.created_at = t0 + chrono::Duration::seconds(secs);
            m
        };

        let old1 = mk("old-1", Role::User, "ancient_alpha_topic", 0);
        let old2 = mk("old-2", Role::Assistant, "ancient_beta_reply", 10);
        let recent1 = mk("recent-1", Role::User, "recent_gamma_turn", 20);
        store.save_message(&old1).unwrap();
        store.save_message(&old2).unwrap();
        store.save_message(&recent1).unwrap();
        assert_eq!(store.count_messages(&s.id).unwrap(), 3);

        // Simulate a concurrent user message arriving while an LLM summary call is in-flight
        let concurrent_msg = mk(
            "concurrent-1",
            Role::User,
            "brand_new_concurrent_delta_message",
            30,
        );
        store.save_message(&concurrent_msg).unwrap();
        assert_eq!(store.count_messages(&s.id).unwrap(), 4);

        let ver_before = store.get_session(&s.id).unwrap().unwrap().sync_version;
        let mut summary = Message::new(
            &s.id,
            Role::Assistant,
            vec![ContentBlock::Text {
                text: "<eternal_memory_summary>compacted_summary_omega</eternal_memory_summary>"
                    .into(),
            }],
        );
        summary.id = "summary-1".into();
        summary.created_at = recent1.created_at - chrono::Duration::milliseconds(1);

        store
            .compact_messages_by_ids(&s.id, &[old1.id.clone(), old2.id.clone()], &summary)
            .unwrap();

        assert_eq!(store.count_messages(&s.id).unwrap(), 3);
        let listed = store.list_messages(&s.id).unwrap();
        let ids: Vec<&str> = listed.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, vec!["summary-1", "recent-1", "concurrent-1"]);

        // Old messages removed from FTS; summary + recent + concurrent message remain searchable
        assert!(store.search_sessions("ancient_alpha_topic").unwrap().is_empty());
        assert!(store.search_sessions("ancient_beta_reply").unwrap().is_empty());
        assert_eq!(store.search_sessions("compacted_summary_omega").unwrap().len(), 1);
        assert_eq!(
            store
                .search_sessions("brand_new_concurrent_delta_message")
                .unwrap()
                .len(),
            1
        );

        let ver_after = store.get_session(&s.id).unwrap().unwrap().sync_version;
        assert_eq!(ver_after, ver_before + 1);

        assert!(matches!(
            store.compact_messages_by_ids("missing-session", &[], &summary),
            Err(CoreError::NotFound(_))
        ));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn update_pet_state_is_atomic_under_concurrent_updates_and_rolls_back_on_error() {
        let (dir, store) = temp_storage("atomic_pet");

        let mut handles = Vec::new();
        for _ in 0..8 {
            let st = store.clone();
            handles.push(std::thread::spawn(move || {
                for _ in 0..10 {
                    st.update_pet_state(|pet| {
                        pet.total_pets += 1;
                        Ok(())
                    })
                    .unwrap();
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(store.load_pet_state().unwrap().total_pets, 80);

        // Returning Err rolls back mutations cleanly
        let err_res: Result<()> = store.update_pet_state(|pet| {
            pet.total_pets = 9999;
            Err(CoreError::Storage("simulated failure".into()))
        });
        assert!(err_res.is_err());
        assert_eq!(store.load_pet_state().unwrap().total_pets, 80);

        let _ = fs::remove_dir_all(&dir);
    }
}
