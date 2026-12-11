pub mod dreaming;

pub use dreaming::{
    compute_dream_score, is_tainted_text, is_tainted_turn, jaccard_similarity,
    strip_recalled_context, tokenize_for_similarity, DreamCandidate, DreamConfig, DreamDiaryEntry,
    DreamScoreBreakdown, DreamSweepReport, DreamTranscriptTurn,
};

use chrono::{DateTime, SecondsFormat, Utc};
use cr_core::{CoreError, Result, ToolDefinition};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryBackupSnapshot {
    pub version: u32,
    pub exported_at: DateTime<Utc>,
    pub memories: Vec<MemoryItem>,
    pub dream_diary: Vec<DreamDiaryEntry>,
    pub dream_candidates: Vec<DreamCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryItem {
    pub id: String,
    pub category: String,
    pub content: String,
    pub tags: Vec<String>,
    pub importance: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_session_id: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Clone)]
pub struct MemoryStore {
    conn: Arc<Mutex<Connection>>,
    pub(crate) data_dir: PathBuf,
}

impl MemoryStore {
    pub fn open(data_dir: impl AsRef<Path>) -> Result<Self> {
        let data_dir_buf = data_dir.as_ref().to_path_buf();
        std::fs::create_dir_all(&data_dir_buf)?;
        let db_path = data_dir_buf.join("memory.db");
        let conn = Connection::open(db_path)
            .map_err(|e| CoreError::Storage(format!("open memory db: {e}")))?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA busy_timeout = 5000;
            PRAGMA temp_store = MEMORY;
            CREATE TABLE IF NOT EXISTS memories (
                id TEXT PRIMARY KEY,
                category TEXT NOT NULL DEFAULT 'general',
                content TEXT NOT NULL,
                tags_json TEXT NOT NULL DEFAULT '[]',
                importance INTEGER NOT NULL DEFAULT 3,
                source_session_id TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
                memory_id UNINDEXED,
                category,
                content,
                tags
            );
            ",
        )
        .map_err(|e| CoreError::Storage(format!("init memory schema: {e}")))?;

        dreaming::init_dream_schema(&conn)?;

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            data_dir: data_dir_buf,
        })
    }

    pub(crate) fn lock(&self) -> Result<std::sync::MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|e| CoreError::Storage(format!("memory db lock: {e}")))
    }

    pub fn add(
        &self,
        category: impl Into<String>,
        content: impl Into<String>,
        tags: Vec<String>,
        importance: u8,
        source_session_id: Option<String>,
    ) -> Result<MemoryItem> {
        let now = Utc::now();
        let item = MemoryItem {
            id: Uuid::new_v4().to_string(),
            category: category.into(),
            content: content.into(),
            tags,
            importance: importance.clamp(1, 5),
            source_session_id,
            created_at: now,
            updated_at: now,
        };
        let conn = self.lock()?;
        let tags_json = serde_json::to_string(&item.tags)?;
        conn.execute(
            "INSERT INTO memories (id, category, content, tags_json, importance, source_session_id, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                item.id,
                item.category,
                item.content,
                tags_json,
                item.importance as i32,
                item.source_session_id,
                item.created_at.to_rfc3339(),
                item.updated_at.to_rfc3339(),
            ],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;

        let _ = conn.execute(
            "INSERT INTO memories_fts (memory_id, category, content, tags) VALUES (?1, ?2, ?3, ?4)",
            params![item.id, item.category, item.content, item.tags.join(" ")],
        );

        Ok(item)
    }

    pub fn list(&self) -> Result<Vec<MemoryItem>> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, category, content, tags_json, importance, source_session_id, created_at, updated_at
                 FROM memories ORDER BY importance DESC, updated_at DESC",
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let iter = stmt
            .query_map([], Self::row_to_item)
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for row in iter {
            out.push(row.map_err(|e| CoreError::Storage(e.to_string()))?);
        }
        Ok(out)
    }

    pub fn search(&self, query: &str, limit: usize) -> Result<Vec<MemoryItem>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let q = query.trim();
        if q.is_empty() {
            let mut all = self.list()?;
            all.truncate(limit);
            return Ok(all);
        }
        let conn = self.lock()?;
        let like = format!("%{}%", escape_like(q));
        let fts_query = build_fts5_query(q, false);

        let mut out = Vec::new();
        if let Some(fts_q) = fts_query {
            let mut stmt = conn
                .prepare(
                    "SELECT id, category, content, tags_json, importance, source_session_id, created_at, updated_at
                     FROM memories
                     WHERE content LIKE ?1 ESCAPE '\\'
                        OR category LIKE ?1 ESCAPE '\\'
                        OR tags_json LIKE ?1 ESCAPE '\\'
                        OR id IN (SELECT memory_id FROM memories_fts WHERE memories_fts MATCH ?2)
                     ORDER BY importance DESC, updated_at DESC
                     LIMIT ?3",
                )
                .map_err(|e| CoreError::Storage(e.to_string()))?;
            let iter = stmt
                .query_map(params![like, fts_q, limit as i64], Self::row_to_item)
                .map_err(|e| CoreError::Storage(e.to_string()))?;
            for row in iter {
                out.push(row.map_err(|e| CoreError::Storage(e.to_string()))?);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, category, content, tags_json, importance, source_session_id, created_at, updated_at
                     FROM memories
                     WHERE content LIKE ?1 ESCAPE '\\'
                        OR category LIKE ?1 ESCAPE '\\'
                        OR tags_json LIKE ?1 ESCAPE '\\'
                     ORDER BY importance DESC, updated_at DESC
                     LIMIT ?2",
                )
                .map_err(|e| CoreError::Storage(e.to_string()))?;
            let iter = stmt
                .query_map(params![like, limit as i64], Self::row_to_item)
                .map_err(|e| CoreError::Storage(e.to_string()))?;
            for row in iter {
                out.push(row.map_err(|e| CoreError::Storage(e.to_string()))?);
            }
        }
        Ok(out)
    }

    fn search_any_terms(&self, query: &str, limit: usize) -> Result<Vec<MemoryItem>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let Some(fts_or) = build_fts5_query(query, true) else {
            return Ok(Vec::new());
        };
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT m.id, m.category, m.content, m.tags_json, m.importance, m.source_session_id, m.created_at, m.updated_at
                 FROM memories m
                 JOIN memories_fts f ON f.memory_id = m.id
                 WHERE memories_fts MATCH ?1
                 ORDER BY bm25(memories_fts), m.importance DESC, m.updated_at DESC
                 LIMIT ?2",
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let iter = stmt
            .query_map(params![fts_or, limit as i64], Self::row_to_item)
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for row in iter {
            out.push(row.map_err(|e| CoreError::Storage(e.to_string()))?);
        }
        Ok(out)
    }

    pub fn delete(&self, id: &str) -> Result<()> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM memories WHERE id = ?1", params![id])
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let _ = conn.execute("DELETE FROM memories_fts WHERE memory_id = ?1", params![id]);
        Ok(())
    }

    pub(crate) fn update_memory_entry(
        &self,
        id: &str,
        category: &str,
        content: &str,
        tags: Vec<String>,
        importance: u8,
    ) -> Result<MemoryItem> {
        let now = Utc::now();
        let clamped_importance = importance.clamp(1, 5);
        let tags_json = serde_json::to_string(&tags)?;
        let conn = self.lock()?;

        let updated_rows = conn
            .execute(
                "UPDATE memories
                 SET category = ?1, content = ?2, tags_json = ?3, importance = ?4, updated_at = ?5
                 WHERE id = ?6",
                params![
                    category,
                    content,
                    tags_json,
                    clamped_importance as i32,
                    now.to_rfc3339(),
                    id
                ],
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;

        if updated_rows == 0 {
            return Err(CoreError::NotFound(format!("memory {id}")));
        }

        let _ = conn.execute("DELETE FROM memories_fts WHERE memory_id = ?1", params![id]);
        let _ = conn.execute(
            "INSERT INTO memories_fts (memory_id, category, content, tags) VALUES (?1, ?2, ?3, ?4)",
            params![id, category, content, tags.join(" ")],
        );

        let mut stmt = conn
            .prepare(
                "SELECT id, category, content, tags_json, importance, source_session_id, created_at, updated_at
                 FROM memories WHERE id = ?1",
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        stmt.query_row(params![id], Self::row_to_item)
            .map_err(|e| CoreError::Storage(e.to_string()))
    }

    pub fn build_prompt_context(&self, query_hint: &str, limit: usize) -> Result<String> {
        if limit == 0 {
            return Ok(String::new());
        }
        let mut items = if query_hint.trim().is_empty() {
            self.list()?
        } else {
            let mut matched = self.search(query_hint, limit)?;
            if matched.len() < limit {
                for m in self.search_any_terms(query_hint, limit)? {
                    if !matched.iter().any(|x| x.id == m.id) {
                        matched.push(m);
                        if matched.len() >= limit {
                            break;
                        }
                    }
                }
            }
            if matched.len() < limit {
                for m in self.list()? {
                    if !matched.iter().any(|x| x.id == m.id) {
                        matched.push(m);
                        if matched.len() >= limit {
                            break;
                        }
                    }
                }
            }
            matched
        };
        items.truncate(limit);
        if items.is_empty() {
            if !query_hint.trim().is_empty() {
                let _ = self.record_recall_trace(query_hint, &[]);
            }
            return Ok(String::new());
        }
        let matched_contents: Vec<String> = items.iter().map(|m| m.content.clone()).collect();
        let _ = self.record_recall_trace(query_hint, &matched_contents);

        let mut buf = String::from("<user_memories>\n<long_term_memory>\n");
        for m in items {
            buf.push_str(&format!(
                "- [{} | id={}] {}\n",
                m.category, m.id, m.content
            ));
        }
        buf.push_str("</long_term_memory>\n</user_memories>");
        Ok(buf)
    }

    pub fn export_backup_snapshot(&self) -> Result<MemoryBackupSnapshot> {
        let memories = self.list()?;
        let dream_diary = self.list_dream_diary(500)?;
        let dream_candidates = self.list_dream_candidates(usize::MAX)?;
        Ok(MemoryBackupSnapshot {
            version: 1,
            exported_at: Utc::now(),
            memories,
            dream_diary,
            dream_candidates,
        })
    }

    pub fn merge_backup_snapshot(&self, snap: &MemoryBackupSnapshot) -> Result<(usize, usize)> {
        let mut memories_merged = 0usize;
        let mut diary_merged = 0usize;

        let conn = self.lock()?;

        // Track existing normalized memory contents to skip content-identical duplicates.
        let mut known_contents: HashSet<String> = {
            let mut stmt = conn
                .prepare("SELECT content FROM memories")
                .map_err(|e| CoreError::Storage(e.to_string()))?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| CoreError::Storage(e.to_string()))?;
            let mut set = HashSet::new();
            for row in rows {
                let c = row.map_err(|e| CoreError::Storage(e.to_string()))?;
                set.insert(c.trim().to_string());
            }
            set
        };

        // 1. Merge durable memories
        for item in &snap.memories {
            let local_row: Option<(String, String)> = conn
                .query_row(
                    "SELECT updated_at, content FROM memories WHERE id = ?1",
                    params![item.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| CoreError::Storage(e.to_string()))?;

            let tags_json = serde_json::to_string(&item.tags)?;
            let importance = item.importance.clamp(1, 5) as i32;

            if let Some((local_updated_s, local_content)) = local_row {
                let local_updated = parse_rfc3339_utc(&local_updated_s);
                if item.updated_at > local_updated {
                    conn.execute(
                        "UPDATE memories
                         SET category = ?1, content = ?2, tags_json = ?3, importance = ?4,
                             source_session_id = ?5, created_at = ?6, updated_at = ?7
                         WHERE id = ?8",
                        params![
                            item.category,
                            item.content,
                            tags_json,
                            importance,
                            item.source_session_id,
                            item.created_at.to_rfc3339(),
                            item.updated_at.to_rfc3339(),
                            item.id,
                        ],
                    )
                    .map_err(|e| CoreError::Storage(e.to_string()))?;
                    let _ = conn.execute(
                        "DELETE FROM memories_fts WHERE memory_id = ?1",
                        params![item.id],
                    );
                    let _ = conn.execute(
                        "INSERT INTO memories_fts (memory_id, category, content, tags) VALUES (?1, ?2, ?3, ?4)",
                        params![item.id, item.category, item.content, item.tags.join(" ")],
                    );
                    if local_content.trim() != item.content.trim() {
                        known_contents.insert(item.content.trim().to_string());
                    }
                    memories_merged += 1;
                }
            } else {
                let norm_content = item.content.trim().to_string();
                if known_contents.contains(&norm_content) {
                    continue;
                }
                conn.execute(
                    "INSERT INTO memories (id, category, content, tags_json, importance, source_session_id, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![
                        item.id,
                        item.category,
                        item.content,
                        tags_json,
                        importance,
                        item.source_session_id,
                        item.created_at.to_rfc3339(),
                        item.updated_at.to_rfc3339(),
                    ],
                )
                .map_err(|e| CoreError::Storage(e.to_string()))?;
                let _ = conn.execute(
                    "INSERT INTO memories_fts (memory_id, category, content, tags) VALUES (?1, ?2, ?3, ?4)",
                    params![item.id, item.category, item.content, item.tags.join(" ")],
                );
                known_contents.insert(norm_content);
                memories_merged += 1;
            }
        }

        // 2. Merge dream diary entries
        for entry in &snap.dream_diary {
            let local_row: Option<(String, String)> = conn
                .query_row(
                    "SELECT swept_at, narrative FROM dream_diary WHERE id = ?1",
                    params![entry.id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| CoreError::Storage(e.to_string()))?;

            let rem_themes_json = serde_json::to_string(&entry.rem_themes)?;
            let swept_at_s = entry.swept_at.to_rfc3339_opts(SecondsFormat::Nanos, true);

            match local_row {
                None => {
                    conn.execute(
                        "INSERT INTO dream_diary (
                            id, swept_at, light_staged, rem_themes_json,
                            deep_promoted, deep_merged, deep_skipped, narrative
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                        params![
                            entry.id,
                            swept_at_s,
                            entry.light_staged as i64,
                            rem_themes_json,
                            entry.deep_promoted as i64,
                            entry.deep_merged as i64,
                            entry.deep_skipped as i64,
                            entry.narrative,
                        ],
                    )
                    .map_err(|e| CoreError::Storage(e.to_string()))?;
                    diary_merged += 1;
                }
                Some((local_swept_s, local_narrative)) => {
                    let local_swept = parse_rfc3339_utc(&local_swept_s);
                    let is_newer = entry.swept_at > local_swept;
                    let is_longer = entry.narrative.chars().count() > local_narrative.chars().count();
                    if entry.narrative != local_narrative && (is_newer || is_longer) {
                        if is_newer {
                            conn.execute(
                                "UPDATE dream_diary
                                 SET swept_at = ?1, light_staged = ?2, rem_themes_json = ?3,
                                     deep_promoted = ?4, deep_merged = ?5, deep_skipped = ?6,
                                     narrative = ?7
                                 WHERE id = ?8",
                                params![
                                    swept_at_s,
                                    entry.light_staged as i64,
                                    rem_themes_json,
                                    entry.deep_promoted as i64,
                                    entry.deep_merged as i64,
                                    entry.deep_skipped as i64,
                                    entry.narrative,
                                    entry.id,
                                ],
                            )
                            .map_err(|e| CoreError::Storage(e.to_string()))?;
                        } else {
                            conn.execute(
                                "UPDATE dream_diary SET narrative = ?1 WHERE id = ?2",
                                params![entry.narrative, entry.id],
                            )
                            .map_err(|e| CoreError::Storage(e.to_string()))?;
                        }
                        diary_merged += 1;
                    }
                }
            }
        }

        // 3. Merge dream candidates (preserving max recall_count when existing)
        struct LocalCandidateMergeRow {
            recall_count: i64,
            light_hits: i64,
            rem_hits: i64,
            tags_json: String,
            queries_json: String,
            promoted_memory_id: Option<String>,
            first_seen_at: String,
            last_seen_at: String,
        }

        for cand in &snap.dream_candidates {
            let local_row: Option<LocalCandidateMergeRow> = conn
                .query_row(
                    "SELECT recall_count, light_hits, rem_hits, concept_tags_json,
                            unique_queries_json, promoted_memory_id, first_seen_at, last_seen_at
                     FROM dream_candidates WHERE id = ?1",
                    params![cand.id],
                    |r| {
                        Ok(LocalCandidateMergeRow {
                            recall_count: r.get(0)?,
                            light_hits: r.get(1)?,
                            rem_hits: r.get(2)?,
                            tags_json: r.get(3)?,
                            queries_json: r.get(4)?,
                            promoted_memory_id: r.get(5)?,
                            first_seen_at: r.get(6)?,
                            last_seen_at: r.get(7)?,
                        })
                    },
                )
                .optional()
                .map_err(|e| CoreError::Storage(e.to_string()))?;

            match local_row {
                None => {
                    let fingerprint = candidate_content_fingerprint(&cand.content);
                    let concept_tags_json = serde_json::to_string(&cand.concept_tags)?;
                    let unique_queries_json = serde_json::to_string(&cand.unique_queries)?;
                    let mut days = vec![cand.first_seen_at.format("%Y-%m-%d").to_string()];
                    let last_day = cand.last_seen_at.format("%Y-%m-%d").to_string();
                    if !days.contains(&last_day) {
                        days.push(last_day);
                    }
                    let distinct_days_json = serde_json::to_string(&days)?;
                    let (rel_sum, rel_samples) = if cand.score_breakdown.relevance > 0.0 {
                        (cand.score_breakdown.relevance, 1_i64)
                    } else {
                        (0.0_f64, 0_i64)
                    };
                    conn.execute(
                        "INSERT INTO dream_candidates (
                            id, fingerprint, category, content, concept_tags_json, source_session_id,
                            tainted, recall_count, unique_queries_json, light_hits, rem_hits,
                            relevance_sum, relevance_samples, distinct_days_json,
                            promoted_memory_id, rejection_reason, first_seen_at, last_seen_at
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
                        params![
                            cand.id,
                            fingerprint,
                            cand.category,
                            cand.content,
                            concept_tags_json,
                            cand.source_session_id,
                            i64::from(cand.tainted),
                            cand.recall_count as i64,
                            unique_queries_json,
                            cand.light_hits as i64,
                            cand.rem_hits as i64,
                            rel_sum,
                            rel_samples,
                            distinct_days_json,
                            cand.promoted_memory_id,
                            cand.rejection_reason,
                            cand.first_seen_at.to_rfc3339_opts(SecondsFormat::Nanos, true),
                            cand.last_seen_at.to_rfc3339_opts(SecondsFormat::Nanos, true),
                        ],
                    )
                    .map_err(|e| CoreError::Storage(e.to_string()))?;
                }
                Some(local) => {
                    let merged_recalls =
                        (local.recall_count.max(0) as u32).max(cand.recall_count);
                    let merged_light = (local.light_hits.max(0) as u32).max(cand.light_hits);
                    let merged_rem = (local.rem_hits.max(0) as u32).max(cand.rem_hits);
                    let mut tags: Vec<String> =
                        serde_json::from_str(&local.tags_json).unwrap_or_default();
                    for t in &cand.concept_tags {
                        if !tags.contains(t) {
                            tags.push(t.clone());
                        }
                    }
                    let mut queries: Vec<String> =
                        serde_json::from_str(&local.queries_json).unwrap_or_default();
                    for q in &cand.unique_queries {
                        if !queries.contains(q) {
                            queries.push(q.clone());
                        }
                    }
                    let promoted = local
                        .promoted_memory_id
                        .or_else(|| cand.promoted_memory_id.clone());
                    let first_seen = parse_rfc3339_utc(&local.first_seen_at).min(cand.first_seen_at);
                    let last_seen = parse_rfc3339_utc(&local.last_seen_at).max(cand.last_seen_at);
                    conn.execute(
                        "UPDATE dream_candidates
                         SET recall_count = ?1, light_hits = ?2, rem_hits = ?3,
                             concept_tags_json = ?4, unique_queries_json = ?5,
                             promoted_memory_id = ?6, first_seen_at = ?7, last_seen_at = ?8
                         WHERE id = ?9",
                        params![
                            merged_recalls as i64,
                            merged_light as i64,
                            merged_rem as i64,
                            serde_json::to_string(&tags)?,
                            serde_json::to_string(&queries)?,
                            promoted,
                            first_seen.to_rfc3339_opts(SecondsFormat::Nanos, true),
                            last_seen.to_rfc3339_opts(SecondsFormat::Nanos, true),
                            cand.id,
                        ],
                    )
                    .map_err(|e| CoreError::Storage(e.to_string()))?;
                }
            }
        }

        Ok((memories_merged, diary_merged))
    }

    pub fn save_custom_diary_entry(&self, entry: &DreamDiaryEntry) -> Result<DreamDiaryEntry> {
        let conn = self.lock()?;
        let rem_themes_json = serde_json::to_string(&entry.rem_themes)?;
        let swept_at_s = entry.swept_at.to_rfc3339_opts(SecondsFormat::Nanos, true);
        conn.execute(
            "INSERT INTO dream_diary (
                id, swept_at, light_staged, rem_themes_json,
                deep_promoted, deep_merged, deep_skipped, narrative
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
                swept_at = excluded.swept_at,
                light_staged = excluded.light_staged,
                rem_themes_json = excluded.rem_themes_json,
                deep_promoted = excluded.deep_promoted,
                deep_merged = excluded.deep_merged,
                deep_skipped = excluded.deep_skipped,
                narrative = excluded.narrative",
            params![
                entry.id,
                swept_at_s,
                entry.light_staged as i64,
                rem_themes_json,
                entry.deep_promoted as i64,
                entry.deep_merged as i64,
                entry.deep_skipped as i64,
                entry.narrative,
            ],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(entry.clone())
    }

    pub fn update_diary_narrative(
        &self,
        entry_id: &str,
        narrative: &str,
    ) -> Result<DreamDiaryEntry> {
        let conn = self.lock()?;
        let updated = conn
            .execute(
                "UPDATE dream_diary SET narrative = ?1 WHERE id = ?2",
                params![narrative, entry_id],
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        if updated == 0 {
            return Err(CoreError::NotFound(format!("dream diary entry {entry_id}")));
        }
        conn.query_row(
            "SELECT id, swept_at, light_staged, rem_themes_json,
                    deep_promoted, deep_merged, deep_skipped, narrative
             FROM dream_diary WHERE id = ?1",
            params![entry_id],
            |row| {
                let swept_s: String = row.get(1)?;
                let themes_s: String = row.get(3)?;
                Ok(DreamDiaryEntry {
                    id: row.get(0)?,
                    swept_at: parse_rfc3339_utc(&swept_s),
                    light_staged: row.get::<_, i64>(2)?.max(0) as usize,
                    rem_themes: serde_json::from_str(&themes_s).unwrap_or_default(),
                    deep_promoted: row.get::<_, i64>(4)?.max(0) as usize,
                    deep_merged: row.get::<_, i64>(5)?.max(0) as usize,
                    deep_skipped: row.get::<_, i64>(6)?.max(0) as usize,
                    narrative: row.get(7)?,
                })
            },
        )
        .map_err(|e| CoreError::Storage(e.to_string()))
    }

    fn row_to_item(row: &rusqlite::Row<'_>) -> rusqlite::Result<MemoryItem> {
        let tags_s: String = row.get(3)?;
        let created_s: String = row.get(6)?;
        let updated_s: String = row.get(7)?;
        Ok(MemoryItem {
            id: row.get(0)?,
            category: row.get(1)?,
            content: row.get(2)?,
            tags: serde_json::from_str(&tags_s).unwrap_or_default(),
            importance: row.get::<_, i32>(4)? as u8,
            source_session_id: row.get(5)?,
            created_at: DateTime::parse_from_rfc3339(&created_s)
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or_else(|_| Utc::now()),
            updated_at: DateTime::parse_from_rfc3339(&updated_s)
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or_else(|_| Utc::now()),
        })
    }
}

pub fn memory_tool_definitions() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            name: "memory_save".into(),
            description: "Save a durable user preference, profile fact, or project convention into long-term cross-session memory.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "category": { "type": "string", "description": "Category e.g. preference, profile, workflow, project" },
                    "content": { "type": "string", "description": "Concise fact to remember" },
                    "tags": { "type": "array", "items": { "type": "string" } },
                    "importance": { "type": "integer", "minimum": 1, "maximum": 5 }
                },
                "required": ["content"]
            }),
        },
        ToolDefinition {
            name: "memory_search".into(),
            description: "Search long-term cross-session memories by keyword.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 20 }
                },
                "required": ["query"]
            }),
        },
    ]
}

fn parse_rfc3339_utc(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

fn candidate_content_fingerprint(content: &str) -> String {
    let mut tokens: Vec<String> = tokenize_for_similarity(content).into_iter().collect();
    tokens.sort();
    let canonical = if tokens.is_empty() {
        content.trim().to_ascii_lowercase()
    } else {
        tokens.join(" ")
    };
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in canonical.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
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

fn build_fts5_query(input: &str, use_or: bool) -> Option<String> {
    if !use_or
        && !input.chars().any(char::is_whitespace)
        && (input.contains('%') || input.contains('_'))
    {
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
    } else if use_or {
        Some(tokens.join(" OR "))
    } else {
        Some(tokens.join(" "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_memory(label: &str) -> (PathBuf, MemoryStore) {
        let dir = std::env::temp_dir().join(format!("cr_memory_{label}_{}", Uuid::new_v4()));
        let store = MemoryStore::open(&dir).expect("open memory store");
        (dir, store)
    }

    #[test]
    fn add_list_importance_clamp_and_delete() {
        let (dir, mem) = temp_memory("crud");

        let low = mem
            .add("profile", "Lives in Beijing", vec!["city".into()], 0, Some("s1".into()))
            .unwrap();
        let high = mem
            .add("preference", "Prefers concise Rust code", vec!["rust".into()], 99, None)
            .unwrap();
        assert_eq!(low.importance, 1);
        assert_eq!(high.importance, 5);

        let listed = mem.list().unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, high.id);
        assert_eq!(listed[1].id, low.id);

        mem.delete(&high.id).unwrap();
        assert_eq!(mem.list().unwrap().len(), 1);
        assert!(mem.search("Rust", 10).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fts5_search_handles_multiword_chinese_and_special_punctuation() {
        let (dir, mem) = temp_memory("search");

        mem.add(
            "preference",
            "User prefers Rust with tokio async runtime and 100% test coverage",
            vec!["rust".into(), "backend".into()],
            5,
            None,
        )
        .unwrap();
        mem.add(
            "locale",
            "请始终使用简体中文回复技术问题，代码注释用英文",
            vec!["中文".into(), "language".into()],
            4,
            None,
        )
        .unwrap();
        mem.add(
            "tooling",
            "Uses C++20 & clang-format (LLVM style): foo/bar",
            vec!["cpp".into()],
            3,
            None,
        )
        .unwrap();

        // Multi-word non-adjacent FTS5 search
        let r1 = mem.search("Rust coverage", 5).unwrap();
        assert_eq!(r1.len(), 1);
        assert!(r1[0].content.contains("tokio"));

        // Tag search
        let r_tag = mem.search("backend", 5).unwrap();
        assert_eq!(r_tag.len(), 1);

        // Chinese substring search
        let r_zh = mem.search("简体中文", 5).unwrap();
        assert_eq!(r_zh.len(), 1);
        assert_eq!(r_zh[0].category, "locale");

        // Special punctuation that would crash unescaped FTS5 syntax
        for tricky in [
            "C++20 (LLVM): \"quoted\" -neg* OR NOT NEAR/2",
            "\"unterminated quote",
            "foo:bar baz*",
            "??? !!! --- () [] {}",
            "简体中文！？（测试）",
        ] {
            let res = mem.search(tricky, 5);
            assert!(res.is_ok(), "search panicked/errored on '{tricky}': {res:?}");
        }

        // Literal C++20 match
        let r_cpp = mem.search("C++20", 5).unwrap();
        assert_eq!(r_cpp.len(), 1);

        // Escaped LIKE wildcards: "100%" matches literal "100%", "100_" does not
        assert_eq!(mem.search("100%", 5).unwrap().len(), 1);
        assert!(mem.search("100_", 5).unwrap().is_empty());

        // Empty query returns top limit
        assert_eq!(mem.search("   ", 2).unwrap().len(), 2);
        assert!(mem.search("Rust", 0).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_prompt_context_surfaces_relevant_memories_for_sentence_hints() {
        let (dir, mem) = temp_memory("prompt_ctx");
        assert_eq!(mem.build_prompt_context("anything", 5).unwrap(), "");

        mem.add("general", "Favorite food is ramen", vec![], 5, None)
            .unwrap();
        mem.add("general", "Uses macOS daily", vec![], 5, None)
            .unwrap();
        mem.add(
            "coding",
            "Prefers Rust with clippy pedantic lints",
            vec!["rust".into()],
            3,
            None,
        )
        .unwrap();

        // Natural-language user prompt with extra words must still surface the Rust memory first!
        let ctx = mem
            .build_prompt_context("Help me write a Rust CLI tool for parsing logs!", 2)
            .unwrap();
        assert!(ctx.starts_with("<user_memories>\n"));
        assert!(ctx.ends_with("</user_memories>"));
        assert!(
            ctx.contains("Prefers Rust with clippy"),
            "expected Rust memory to be prioritized in:\n{ctx}"
        );
        // Respects limit of 2 entries
        let bullet_count = ctx.lines().filter(|l| l.starts_with("- [")).count();
        assert_eq!(bullet_count, 2);

        // Mixed Chinese+English without spaces around "Rust" must still surface the Rust memory!
        let ctx_mixed = mem
            .build_prompt_context("请帮我写一个Rust工具分析日志", 2)
            .unwrap();
        assert!(
            ctx_mixed.contains("Prefers Rust with clippy"),
            "expected mixed CJK+Latin prompt hint to surface Rust memory in:\n{ctx_mixed}"
        );

        // Empty limit returns empty string
        assert_eq!(mem.build_prompt_context("Rust", 0).unwrap(), "");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn memory_tool_definitions_contract() {
        let defs = memory_tool_definitions();
        assert_eq!(defs.len(), 2);
        assert_eq!(defs[0].name, "memory_save");
        assert_eq!(defs[1].name, "memory_search");
    }

    #[test]
    fn backup_snapshot_bidirectional_idempotent_merge_and_diary_edits() {
        let (dir_a, store_a) = temp_memory("backup_a");
        let (dir_b, store_b) = temp_memory("backup_b");

        let t0 = DateTime::parse_from_rfc3339("2026-06-01T08:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        // Seed store A with memories, dream candidates, and a custom diary entry
        let mem_a1 = store_a
            .add(
                "preference",
                "Always reply in concise Chinese",
                vec!["locale".into()],
                5,
                Some("sess-a".into()),
            )
            .unwrap();
        let _mem_dup_src = store_a
            .add("profile", "Uses Apple Silicon MacBook Pro", vec!["mac".into()], 4, None)
            .unwrap();

        // Seed store B with a distinct memory AND a content-identical duplicate with a different id
        let mem_b1 = store_b
            .add(
                "project",
                "Backend uses Rust and SQLite WAL",
                vec!["rust".into()],
                5,
                Some("sess-b".into()),
            )
            .unwrap();
        let _mem_dup_b = store_b
            .add("profile", "Uses Apple Silicon MacBook Pro", vec!["mac".into()], 3, None)
            .unwrap();

        // Run a dream sweep on A so dream_candidates & dream_diary exist
        let _ = store_a
            .run_dream_cycle(
                &[DreamTranscriptTurn {
                    session_id: "sess-a".into(),
                    role: "user".into(),
                    text: "I prefer Rust with tokio async runtime for all services.".into(),
                    has_tool_error: false,
                    created_at: t0,
                }],
                &DreamConfig::default(),
            )
            .unwrap();

        // Save custom diary entry on A and update its narrative
        let diary_custom = DreamDiaryEntry {
            id: "diary-daily-1".into(),
            swept_at: t0,
            light_staged: 2,
            rem_themes: vec!["rust".into(), "companion".into()],
            deep_promoted: 1,
            deep_merged: 0,
            deep_skipped: 0,
            narrative: "Today we worked on Rust.".into(),
        };
        let saved_diary = store_a.save_custom_diary_entry(&diary_custom).unwrap();
        assert_eq!(saved_diary.id, "diary-daily-1");

        let updated_diary = store_a
            .update_diary_narrative(
                "diary-daily-1",
                "Today we worked on Rust and built the cloud memory vault.",
            )
            .unwrap();
        assert!(updated_diary.narrative.contains("cloud memory vault"));
        assert!(matches!(
            store_a.update_diary_narrative("missing-diary-id", "nope"),
            Err(CoreError::NotFound(_))
        ));

        // Save an older/shorter version of diary-daily-1 on B to verify merge upgrades it
        store_b
            .save_custom_diary_entry(&DreamDiaryEntry {
                id: "diary-daily-1".into(),
                swept_at: t0,
                light_staged: 1,
                rem_themes: vec!["rust".into()],
                deep_promoted: 0,
                deep_merged: 0,
                deep_skipped: 0,
                narrative: "Short draft.".into(),
            })
            .unwrap();

        // Export A -> Merge into B
        let snap_a = store_a.export_backup_snapshot().unwrap();
        assert_eq!(snap_a.version, 1);
        assert_eq!(snap_a.memories.len(), 2);
        assert_eq!(snap_a.dream_diary.len(), 2);
        assert!(!snap_a.dream_candidates.is_empty());

        let (mem_merged_b, diary_merged_b) = store_b.merge_backup_snapshot(&snap_a).unwrap();
        // Only mem_a1 should be inserted (duplicate "Uses Apple Silicon MacBook Pro" skipped!)
        assert_eq!(mem_merged_b, 1);
        // Both dream sweep diary entry (new) + diary-daily-1 (longer narrative) merged!
        assert_eq!(diary_merged_b, 2);

        // Idempotent second merge into B returns (0, 0)
        assert_eq!(store_b.merge_backup_snapshot(&snap_a).unwrap(), (0, 0));

        // Bump recall_count on B's candidate copy and verify max(recall_count) is preserved back on A
        let cand_id = snap_a.dream_candidates[0].id.clone();
        store_b.record_recall_trace("rust tokio async", &[]).unwrap();
        store_b.record_recall_trace("rust services", &[]).unwrap();

        // Also simulate an updated memory on B with newer updated_at for mem_a1
        let mut snap_b = store_b.export_backup_snapshot().unwrap();
        if let Some(m) = snap_b.memories.iter_mut().find(|m| m.id == mem_a1.id) {
            m.content = "Always reply in concise Chinese with Rust examples".into();
            m.updated_at = mem_a1.updated_at + chrono::Duration::seconds(60);
        }

        let (mem_merged_a, _diary_merged_a) = store_a.merge_backup_snapshot(&snap_b).unwrap();
        // mem_b1 inserted + mem_a1 updated = 2
        assert_eq!(mem_merged_a, 2);
        assert!(store_a
            .list()
            .unwrap()
            .iter()
            .any(|m| m.id == mem_b1.id && m.content.contains("SQLite WAL")));
        assert!(store_a
            .search("Rust examples", 5)
            .unwrap()
            .iter()
            .any(|m| m.id == mem_a1.id));

        let cands_a = store_a.list_dream_candidates(10).unwrap();
        let merged_cand = cands_a.iter().find(|c| c.id == cand_id).unwrap();
        assert!(merged_cand.recall_count >= 2);

        // Idempotent merge on A returns (0, 0)
        assert_eq!(store_a.merge_backup_snapshot(&snap_b).unwrap(), (0, 0));

        let _ = std::fs::remove_dir_all(&dir_a);
        let _ = std::fs::remove_dir_all(&dir_b);
    }
}
