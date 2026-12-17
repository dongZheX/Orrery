use crate::{MemoryItem, MemoryStore};
use chrono::{DateTime, SecondsFormat, Utc};
use cr_core::{CoreError, Result};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use uuid::Uuid;

const LIGHT_DEDUP_THRESHOLD: f64 = 0.72;
const DEEP_MERGE_THRESHOLD: f64 = 0.75;
const RECENCY_HALF_LIFE_DAYS: f64 = 14.0;
const MAX_CANDIDATE_CHARS: usize = 480;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamTranscriptTurn {
    pub session_id: String,
    pub role: String,
    pub text: String,
    pub has_tool_error: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamConfig {
    pub min_score: f64,
    pub min_recall_count: u32,
    pub min_unique_queries: u32,
    pub max_promotions_per_sweep: usize,
}

impl Default for DreamConfig {
    fn default() -> Self {
        Self {
            min_score: 0.42,
            min_recall_count: 1,
            min_unique_queries: 1,
            max_promotions_per_sweep: 8,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamScoreBreakdown {
    pub relevance: f64,
    pub frequency: f64,
    pub query_diversity: f64,
    pub recency: f64,
    pub consolidation: f64,
    pub conceptual_richness: f64,
    pub phase_boost: f64,
    pub total: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamCandidate {
    pub id: String,
    pub category: String,
    pub content: String,
    pub concept_tags: Vec<String>,
    pub source_session_id: Option<String>,
    pub tainted: bool,
    pub recall_count: u32,
    pub unique_queries: Vec<String>,
    pub light_hits: u32,
    pub rem_hits: u32,
    pub score: f64,
    pub score_breakdown: DreamScoreBreakdown,
    pub promoted_memory_id: Option<String>,
    pub rejection_reason: Option<String>,
    pub first_seen_at: DateTime<Utc>,
    pub last_seen_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamDiaryEntry {
    pub id: String,
    pub swept_at: DateTime<Utc>,
    pub light_staged: usize,
    pub rem_themes: Vec<String>,
    pub deep_promoted: usize,
    pub deep_merged: usize,
    pub deep_skipped: usize,
    pub narrative: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DreamSweepReport {
    pub diary_entry: DreamDiaryEntry,
    pub promoted_memories: Vec<MemoryItem>,
    pub rejection_counts: HashMap<String, usize>,
    pub dreams_md_path: Option<String>,
}

#[derive(Debug, Clone)]
struct CandidateRow {
    id: String,
    fingerprint: String,
    category: String,
    content: String,
    concept_tags: Vec<String>,
    source_session_id: Option<String>,
    tainted: bool,
    recall_count: u32,
    unique_queries: Vec<String>,
    light_hits: u32,
    rem_hits: u32,
    relevance_sum: f64,
    relevance_samples: u32,
    distinct_days: Vec<String>,
    promoted_memory_id: Option<String>,
    rejection_reason: Option<String>,
    first_seen_at: DateTime<Utc>,
    last_seen_at: DateTime<Utc>,
}

impl CandidateRow {
    fn to_public(&self, now: DateTime<Utc>) -> DreamCandidate {
        let breakdown = compute_dream_score(
            self.relevance_sum,
            self.relevance_samples,
            self.recall_count,
            self.unique_queries.len(),
            self.light_hits,
            self.rem_hits,
            self.distinct_days.len(),
            self.concept_tags.len(),
            self.last_seen_at,
            now,
        );
        DreamCandidate {
            id: self.id.clone(),
            category: self.category.clone(),
            content: self.content.clone(),
            concept_tags: self.concept_tags.clone(),
            source_session_id: self.source_session_id.clone(),
            tainted: self.tainted,
            recall_count: self.recall_count,
            unique_queries: self.unique_queries.clone(),
            light_hits: self.light_hits,
            rem_hits: self.rem_hits,
            score: breakdown.total,
            score_breakdown: breakdown,
            promoted_memory_id: self.promoted_memory_id.clone(),
            rejection_reason: self.rejection_reason.clone(),
            first_seen_at: self.first_seen_at,
            last_seen_at: self.last_seen_at,
        }
    }
}

pub(crate) fn init_dream_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS dream_candidates (
            id TEXT PRIMARY KEY,
            fingerprint TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'general',
            content TEXT NOT NULL,
            concept_tags_json TEXT NOT NULL DEFAULT '[]',
            source_session_id TEXT,
            tainted INTEGER NOT NULL DEFAULT 0,
            recall_count INTEGER NOT NULL DEFAULT 0,
            unique_queries_json TEXT NOT NULL DEFAULT '[]',
            light_hits INTEGER NOT NULL DEFAULT 0,
            rem_hits INTEGER NOT NULL DEFAULT 0,
            relevance_sum REAL NOT NULL DEFAULT 0.0,
            relevance_samples INTEGER NOT NULL DEFAULT 0,
            distinct_days_json TEXT NOT NULL DEFAULT '[]',
            promoted_memory_id TEXT,
            rejection_reason TEXT,
            first_seen_at TEXT NOT NULL,
            last_seen_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_dream_candidates_fingerprint
            ON dream_candidates(fingerprint);
        CREATE TABLE IF NOT EXISTS dream_diary (
            id TEXT PRIMARY KEY,
            swept_at TEXT NOT NULL,
            light_staged INTEGER NOT NULL DEFAULT 0,
            rem_themes_json TEXT NOT NULL DEFAULT '[]',
            deep_promoted INTEGER NOT NULL DEFAULT 0,
            deep_merged INTEGER NOT NULL DEFAULT 0,
            deep_skipped INTEGER NOT NULL DEFAULT 0,
            narrative TEXT NOT NULL
        );
        ",
    )
    .map_err(|e| CoreError::Storage(format!("init dream schema: {e}")))?;
    Ok(())
}

/// Strips runtime-injected recalled memory blocks so recalled memories never
/// re-enter dreaming ingestion (recall-loop protection).
pub fn strip_recalled_context(text: &str) -> String {
    let stripped = strip_tag_block(text, "recalled_memory");
    let stripped = strip_tag_block(&stripped, "long_term_memory");
    let stripped = strip_tag_block(&stripped, "user_memories");
    collapse_blank_lines(&stripped)
}

fn strip_tag_block(input: &str, tag: &str) -> String {
    let open_prefix = format!("<{tag}");
    let close_tag = format!("</{tag}>");
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut pos = 0;

    while pos < input.len() {
        let Some(rel) = lower[pos..].find(&open_prefix) else {
            out.push_str(&input[pos..]);
            break;
        };
        let start = pos + rel;
        let after_name = start + open_prefix.len();
        let next_char = lower[after_name..].chars().next();
        let is_tag_boundary =
            next_char.is_some_and(|c| c == '>' || c.is_ascii_whitespace() || c == '/');
        if !is_tag_boundary {
            out.push_str(&input[pos..after_name]);
            pos = after_name;
            continue;
        }

        out.push_str(&input[pos..start]);

        let Some(gt_rel) = lower[after_name..].find('>') else {
            // Unclosed opening tag: strip the remainder defensively.
            break;
        };
        let gt_idx = after_name + gt_rel;
        let is_self_closing = lower[after_name..gt_idx].trim_end().ends_with('/');
        let body_start = gt_idx + 1;
        if is_self_closing {
            pos = body_start;
            continue;
        }

        match lower[body_start..].find(&close_tag) {
            Some(close_rel) => {
                pos = body_start + close_rel + close_tag.len();
            }
            None => {
                // Unclosed recalled block: strip to end so partial recalls cannot leak in.
                break;
            }
        }
    }

    out
}

fn collapse_blank_lines(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut consecutive_newlines = 0usize;
    for ch in input.chars() {
        if ch == '\n' {
            consecutive_newlines += 1;
            if consecutive_newlines <= 2 {
                out.push('\n');
            }
        } else {
            consecutive_newlines = 0;
            out.push(ch);
        }
    }
    out.trim().to_string()
}

/// Checks whether a transcript turn must be structurally quarantined by the taint gate.
pub fn is_tainted_turn(turn: &DreamTranscriptTurn) -> bool {
    if turn.has_tool_error {
        return true;
    }
    let role = turn.role.trim().to_ascii_lowercase();
    if role == "system" || role == "tool" {
        return true;
    }
    is_tainted_text(&turn.text)
}

/// Checks whether raw text matches system-prompt, HTML, stack-trace, or secret patterns.
pub fn is_tainted_text(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();

    // System prompt / prompt-injection markers
    const SYSTEM_MARKERS: &[&str] = &[
        "<system>",
        "</system>",
        "<system-reminder>",
        "system prompt:",
        "### system instructions",
        "you are a helpful ai",
        "you are a helpful assistant",
        "you are an ai assistant",
        "ignore previous instructions",
        "disregard all prior instructions",
    ];
    if SYSTEM_MARKERS.iter().any(|m| lower.contains(m)) {
        return true;
    }

    // Raw HTML document / markup payloads
    const HTML_MARKERS: &[&str] = &[
        "<!doctype html",
        "<html",
        "</html>",
        "<head>",
        "</head>",
        "<body",
        "</body>",
        "<script",
        "</script>",
        "<style",
        "</style>",
        "<div ",
        "</div>",
        "<iframe",
        "<table",
    ];
    if HTML_MARKERS.iter().any(|m| lower.contains(m)) {
        return true;
    }

    // Stack-trace / crash dump markers
    const STACK_MARKERS: &[&str] = &[
        "traceback (most recent call last):",
        "stack backtrace:",
        "panicked at ",
        "exception in thread ",
        "nullpointerexception",
        "segmentation fault",
        "sigsegv",
        "command failed with exit code",
        "\n    at ",
        "\n  at ",
        "  file \"",
    ];
    if STACK_MARKERS.iter().any(|m| lower.contains(m)) {
        return true;
    }
    if lower.contains("thread '") && lower.contains("panicked") {
        return true;
    }

    // Private key / credential / secret token markers
    if lower.contains("-----begin ") && lower.contains("private key-----") {
        return true;
    }
    if contains_secret_token(text) {
        return true;
    }

    false
}

fn contains_secret_token(text: &str) -> bool {
    // Check all `Bearer <token>` occurrences (not just the first)
    let lower = text.to_ascii_lowercase();
    for (idx, _) in lower.match_indices("bearer ") {
        let rest = text[idx + 7..].trim_start();
        let tok: String = rest
            .chars()
            .take_while(|c| !c.is_whitespace() && *c != '"' && *c != '\'' && *c != ',')
            .collect();
        if tok.chars().count() >= 20 {
            return true;
        }
    }

    // Check all inline key=value secret assignments
    const SECRET_ASSIGN_PREFIXES: &[&str] = &[
        "api_key=",
        "apikey=",
        "api-key:",
        "api_key:",
        "secret_key=",
        "secret_key:",
        "access_token=",
        "access_token:",
        "auth_token=",
        "password=",
        "passwd=",
    ];
    for prefix in SECRET_ASSIGN_PREFIXES {
        for (idx, _) in lower.match_indices(prefix) {
            let rest = text[idx + prefix.len()..]
                .trim_start_matches(|c: char| c.is_whitespace() || c == '"' || c == '\'');
            let val_len = rest
                .chars()
                .take_while(|c| {
                    !c.is_whitespace() && *c != '"' && *c != '\'' && *c != ';' && *c != ','
                })
                .count();
            if val_len >= 8 {
                return true;
            }
        }
    }

    // Check high-entropy provider token prefixes without embedding raw leaked credentials
    for raw in text.split(|c: char| {
        c.is_whitespace() || matches!(c, '"' | '\'' | ',' | ';' | '(' | ')' | '[' | ']' | '{' | '}')
    }) {
        let tok = raw.trim();
        if tok.len() >= 16
            && (tok.starts_with("sk-")
                || tok.starts_with("ghp_")
                || tok.starts_with("gho_")
                || tok.starts_with("ghu_")
                || tok.starts_with("ghs_")
                || tok.starts_with("github_pat_")
                || tok.starts_with("xoxb-")
                || tok.starts_with("xoxp-")
                || tok.starts_with("xoxa-"))
        {
            return true;
        }
        if tok.len() >= 20 && tok.starts_with("AIza") {
            return true;
        }
        if tok.len() == 20
            && tok.starts_with("AKIA")
            && tok
                .chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
        {
            return true;
        }
    }

    false
}

fn is_cjk_char(c: char) -> bool {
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

fn is_latin_stopword(word: &str) -> bool {
    matches!(
        word,
        "a" | "an"
            | "the"
            | "is"
            | "am"
            | "are"
            | "was"
            | "were"
            | "be"
            | "to"
            | "of"
            | "in"
            | "on"
            | "at"
            | "for"
            | "with"
            | "and"
            | "or"
            | "as"
            | "by"
            | "it"
            | "this"
            | "that"
            | "these"
            | "those"
    )
}

/// Tokenizes mixed CJK and Latin text into Latin words and overlapping CJK bigrams
/// for Jaccard similarity comparison.
pub fn tokenize_for_similarity(text: &str) -> HashSet<String> {
    let mut tokens = HashSet::new();
    let mut latin_buf = String::new();
    let mut cjk_buf: Vec<char> = Vec::new();

    let flush_latin = |buf: &mut String, out: &mut HashSet<String>| {
        if !buf.is_empty() {
            let lower = buf.to_ascii_lowercase();
            if lower.len() >= 2 && !is_latin_stopword(&lower) {
                out.insert(lower);
            }
            buf.clear();
        }
    };

    let flush_cjk = |buf: &mut Vec<char>, out: &mut HashSet<String>| {
        if buf.len() == 1 {
            out.insert(buf[0].to_string());
        } else if buf.len() >= 2 {
            for win in buf.windows(2) {
                let mut bi = String::with_capacity(6);
                bi.push(win[0]);
                bi.push(win[1]);
                out.insert(bi);
            }
        }
        buf.clear();
    };

    for ch in text.chars() {
        if is_cjk_char(ch) {
            flush_latin(&mut latin_buf, &mut tokens);
            cjk_buf.push(ch);
        } else if ch.is_ascii_alphanumeric() {
            flush_cjk(&mut cjk_buf, &mut tokens);
            latin_buf.push(ch);
        } else {
            flush_latin(&mut latin_buf, &mut tokens);
            flush_cjk(&mut cjk_buf, &mut tokens);
        }
    }
    flush_latin(&mut latin_buf, &mut tokens);
    flush_cjk(&mut cjk_buf, &mut tokens);

    tokens
}

/// Computes Jaccard token similarity in `0.0..=1.0` using the CJK bigram + Latin word tokenizer.
pub fn jaccard_similarity(a: &str, b: &str) -> f64 {
    let ta = tokenize_for_similarity(a);
    let tb = tokenize_for_similarity(b);
    if ta.is_empty() && tb.is_empty() {
        let na = a.trim().to_ascii_lowercase();
        let nb = b.trim().to_ascii_lowercase();
        return if !na.is_empty() && na == nb { 1.0 } else { 0.0 };
    }
    if ta.is_empty() || tb.is_empty() {
        return 0.0;
    }
    let intersection = ta.intersection(&tb).count() as f64;
    let union = ta.union(&tb).count() as f64;
    if union == 0.0 {
        0.0
    } else {
        (intersection / union).clamp(0.0, 1.0)
    }
}

/// Computes OpenClaw's exact 6-signal weighted Deep Sleep consolidation score plus
/// recency-decayed phase reinforcement boost.
#[allow(clippy::too_many_arguments)]
pub fn compute_dream_score(
    relevance_sum: f64,
    relevance_samples: u32,
    recall_count: u32,
    unique_query_count: usize,
    light_hits: u32,
    rem_hits: u32,
    distinct_day_count: usize,
    concept_tag_count: usize,
    last_seen_at: DateTime<Utc>,
    now: DateTime<Utc>,
) -> DreamScoreBreakdown {
    let relevance = if relevance_samples > 0 {
        (relevance_sum / relevance_samples as f64).clamp(0.0, 1.0)
    } else {
        0.0
    };

    let signal_volume = (recall_count.saturating_add(light_hits)) as f64;
    let frequency = if signal_volume <= 0.0 {
        0.0
    } else {
        (1.0 - (-0.45 * signal_volume).exp()).clamp(0.0, 1.0)
    };

    let query_diversity = (unique_query_count as f64 / 3.0).clamp(0.0, 1.0);

    let age_seconds = (now - last_seen_at).num_seconds().max(0) as f64;
    let age_days = age_seconds / 86_400.0;
    let recency = (-age_days * std::f64::consts::LN_2 / RECENCY_HALF_LIFE_DAYS)
        .exp()
        .clamp(0.0, 1.0);

    let consolidation = (distinct_day_count as f64 / 3.0).clamp(0.0, 1.0);
    let conceptual_richness = (concept_tag_count as f64 / 4.0).clamp(0.0, 1.0);

    let raw_phase_boost =
        ((light_hits.saturating_sub(1) as f64 * 0.015) + (rem_hits as f64 * 0.025)).min(0.10);
    let phase_boost = (raw_phase_boost * recency).clamp(0.0, 0.10);

    let total = (0.30 * relevance
        + 0.24 * frequency
        + 0.15 * query_diversity
        + 0.15 * recency
        + 0.10 * consolidation
        + 0.06 * conceptual_richness
        + phase_boost)
        .clamp(0.0, 1.0);

    DreamScoreBreakdown {
        relevance,
        frequency,
        query_diversity,
        recency,
        consolidation,
        conceptual_richness,
        phase_boost,
        total,
    }
}

fn content_fingerprint(content: &str) -> String {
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

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

fn extract_candidates_from_turn(
    cleaned_text: &str,
    tainted: bool,
) -> Vec<(String, String)> {
    let trimmed = cleaned_text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    // Tainted turns are staged as quarantined entries so Deep Sleep's structural
    // taint gate explicitly audits and rejects them.
    if tainted {
        if trimmed.chars().count() < 6 {
            return Vec::new();
        }
        let category = classify_durable_signal(trimmed).unwrap_or("untrusted");
        return vec![(
            category.to_string(),
            truncate_chars(trimmed, MAX_CANDIDATE_CHARS),
        )];
    }

    let mut extracted = Vec::new();
    for segment in split_candidate_segments(trimmed) {
        let seg = segment.trim();
        if is_trivial_chatter(seg) {
            continue;
        }
        if let Some(category) = classify_durable_signal(seg) {
            extracted.push((
                category.to_string(),
                truncate_chars(seg, MAX_CANDIDATE_CHARS),
            ));
        }
    }

    extracted
}

fn split_candidate_segments(text: &str) -> Vec<String> {
    let mut segments = Vec::new();
    for raw_line in text.lines() {
        let line = raw_line
            .trim()
            .trim_start_matches(['-', '*', '•', '·'])
            .trim();
        if line.is_empty() {
            continue;
        }
        let mut buf = String::new();
        for ch in line.chars() {
            buf.push(ch);
            if matches!(ch, '。' | '；' | ';' | '！' | '!') {
                let piece = buf.trim().to_string();
                if !piece.is_empty() {
                    segments.push(piece);
                }
                buf.clear();
            }
        }
        let rem = buf.trim().to_string();
        if !rem.is_empty() {
            segments.push(rem);
        }
    }
    if segments.is_empty() && !text.trim().is_empty() {
        segments.push(text.trim().to_string());
    }
    segments
}

fn is_trivial_chatter(text: &str) -> bool {
    let trimmed = text.trim();
    let cjk_count = trimmed.chars().filter(|c| is_cjk_char(*c)).count();
    let char_count = trimmed.chars().count();
    if cjk_count == 0 && char_count < 10 {
        return true;
    }
    if cjk_count > 0 && char_count < 4 {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "hi" | "hello"
            | "hey"
            | "ok"
            | "okay"
            | "thanks"
            | "thank you"
            | "got it"
            | "sounds good"
            | "你好"
            | "谢谢"
            | "好的"
            | "明白"
            | "收到"
    )
}

fn classify_durable_signal(text: &str) -> Option<&'static str> {
    let lower = text.to_ascii_lowercase();

    const PREFERENCE_PATTERNS: &[&str] = &[
        "prefer",
        "always ",
        "never ",
        "please use",
        "please reply",
        "please respond",
        "don't use",
        "do not use",
        "avoid ",
        "favorite",
        "default to",
        "remember that",
        "remember to",
        "keep in mind",
        "from now on",
        "instead of",
        "dark mode",
        "light mode",
        "喜欢",
        "偏好",
        "习惯",
        "总是",
        "一直",
        "始终",
        "请用",
        "请使用",
        "不要用",
        "别用",
        "避免",
        "默认",
        "记住",
        "以后",
        "首选",
        "倾向",
        "中文回复",
        "简体中文",
        "英文注释",
    ];
    if PREFERENCE_PATTERNS.iter().any(|p| lower.contains(p)) {
        return Some("preference");
    }

    const WORKFLOW_PATTERNS: &[&str] = &[
        "workflow",
        "convention",
        "coding style",
        "code style",
        "rule:",
        "rules:",
        "standard",
        "lint",
        "clippy",
        "clang-format",
        "pre-commit",
        "commit message",
        "branch naming",
        "ci pipeline",
        "deploy",
        "test coverage",
        "workspace",
        "monorepo",
        "规范",
        "规则",
        "流程",
        "工作流",
        "代码风格",
        "提交规范",
        "分支规范",
        "测试覆盖",
        "部署流程",
    ];
    if WORKFLOW_PATTERNS.iter().any(|p| lower.contains(p)) {
        return Some("workflow");
    }

    const PROFILE_PATTERNS: &[&str] = &[
        "i am a",
        "i am an",
        "i'm a",
        "i'm an",
        "my name is",
        "i work at",
        "i work on",
        "i live in",
        "based in",
        "my team",
        "my role",
        "my timezone",
        "i use macos",
        "i use linux",
        "i use windows",
        "我是",
        "我在",
        "我住在",
        "我叫",
        "我的名字",
        "我的团队",
        "我的电脑",
        "我的时区",
        "我平时用",
    ];
    if PROFILE_PATTERNS.iter().any(|p| lower.contains(p)) {
        return Some("profile");
    }

    // Pure questions without an explicit preference/workflow/profile signal are transient.
    if text.ends_with('?') || text.ends_with('？') {
        return None;
    }

    const PROJECT_FACT_PATTERNS: &[&str] = &[
        "our project",
        "this project",
        "our repo",
        "this repo",
        "our stack",
        "we use ",
        "runs on ",
        "hosted on ",
        "stored in ",
        "built with ",
        "database is",
        "backend uses",
        "frontend uses",
        "我们项目",
        "这个项目",
        "我们使用",
        "我们用",
        "团队使用",
        "后端用",
        "前端用",
        "数据库用",
        "仓库在",
        "架构是",
    ];
    if PROJECT_FACT_PATTERNS.iter().any(|p| lower.contains(p)) {
        return Some("project");
    }

    None
}

fn push_unique_tag(tags: &mut Vec<String>, seen: &mut HashSet<String>, tag: &str) {
    let t = tag.trim().to_ascii_lowercase();
    if !t.is_empty() && seen.insert(t.clone()) {
        tags.push(t);
    }
}

fn extract_concept_tags(category: &str, content: &str) -> Vec<String> {
    let lower = content.to_ascii_lowercase();
    let mut tags: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    const DOMAIN_TAGS: &[(&str, &str)] = &[
        ("rust", "rust"),
        ("tokio", "tokio"),
        ("cargo", "cargo"),
        ("clippy", "clippy"),
        ("typescript", "typescript"),
        ("javascript", "javascript"),
        ("react", "react"),
        ("tauri", "tauri"),
        ("python", "python"),
        ("sqlite", "sqlite"),
        ("postgres", "postgres"),
        ("docker", "docker"),
        ("kubernetes", "kubernetes"),
        ("pnpm", "pnpm"),
        ("vite", "vite"),
        ("git", "git"),
        ("macos", "macos"),
        ("linux", "linux"),
        ("windows", "windows"),
        ("async", "async"),
        ("testing", "testing"),
        ("test", "testing"),
        ("security", "security"),
        ("performance", "performance"),
        ("backend", "backend"),
        ("frontend", "frontend"),
        ("cli", "cli"),
        ("api", "api"),
        ("markdown", "markdown"),
        ("dark mode", "dark-mode"),
        ("中文", "中文"),
        ("简体中文", "简体中文"),
        ("英文", "英文"),
        ("注释", "代码注释"),
        ("代码风格", "代码风格"),
        ("规范", "工程规范"),
        ("测试", "测试"),
        ("部署", "部署"),
        ("架构", "架构"),
        ("工作流", "工作流"),
        ("数据库", "数据库"),
        ("后端", "后端"),
        ("前端", "前端"),
    ];

    for (needle, canonical) in DOMAIN_TAGS {
        if lower.contains(needle) {
            push_unique_tag(&mut tags, &mut seen, canonical);
            if tags.len() >= 6 {
                return tags;
            }
        }
    }

    // Fallback to substantive Latin keywords from the content.
    for raw in lower.split(|c: char| !c.is_ascii_alphanumeric()) {
        if raw.len() >= 4
            && !is_latin_stopword(raw)
            && !matches!(
                raw,
                "prefer"
                    | "prefers"
                    | "always"
                    | "never"
                    | "please"
                    | "remember"
                    | "avoid"
                    | "should"
                    | "would"
                    | "could"
                    | "about"
                    | "their"
                    | "there"
                    | "where"
                    | "which"
                    | "using"
                    | "user"
            )
        {
            push_unique_tag(&mut tags, &mut seen, raw);
            if tags.len() >= 5 {
                break;
            }
        }
    }

    if tags.is_empty() && !category.is_empty() && category != "untrusted" {
        push_unique_tag(&mut tags, &mut seen, category);
    }

    tags.truncate(6);
    tags
}

fn merge_unique_strings(existing: &mut Vec<String>, incoming: &[String], max_len: usize) {
    let mut seen: HashSet<String> = existing.iter().cloned().collect();
    for item in incoming {
        if existing.len() >= max_len {
            break;
        }
        if !item.is_empty() && seen.insert(item.clone()) {
            existing.push(item.clone());
        }
    }
}

fn importance_from_score(score: f64) -> u8 {
    ((score * 5.0).round() as i32).clamp(2, 5) as u8
}

fn format_rfc3339_nanos(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Nanos, true)
}

fn parse_rfc3339(s: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(s)
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

fn row_to_candidate(row: &rusqlite::Row<'_>) -> rusqlite::Result<CandidateRow> {
    let concept_tags_s: String = row.get(4)?;
    let unique_queries_s: String = row.get(8)?;
    let distinct_days_s: String = row.get(13)?;
    let first_seen_s: String = row.get(16)?;
    let last_seen_s: String = row.get(17)?;

    Ok(CandidateRow {
        id: row.get(0)?,
        fingerprint: row.get(1)?,
        category: row.get(2)?,
        content: row.get(3)?,
        concept_tags: serde_json::from_str(&concept_tags_s).unwrap_or_default(),
        source_session_id: row.get(5)?,
        tainted: row.get::<_, i64>(6)? != 0,
        recall_count: row.get::<_, i64>(7)?.max(0) as u32,
        unique_queries: serde_json::from_str(&unique_queries_s).unwrap_or_default(),
        light_hits: row.get::<_, i64>(9)?.max(0) as u32,
        rem_hits: row.get::<_, i64>(10)?.max(0) as u32,
        relevance_sum: row.get(11)?,
        relevance_samples: row.get::<_, i64>(12)?.max(0) as u32,
        distinct_days: serde_json::from_str(&distinct_days_s).unwrap_or_default(),
        promoted_memory_id: row.get(14)?,
        rejection_reason: row.get(15)?,
        first_seen_at: parse_rfc3339(&first_seen_s),
        last_seen_at: parse_rfc3339(&last_seen_s),
    })
}

fn load_all_candidates(conn: &Connection) -> Result<Vec<CandidateRow>> {
    let mut stmt = conn
        .prepare(
            "SELECT id, fingerprint, category, content, concept_tags_json, source_session_id,
                    tainted, recall_count, unique_queries_json, light_hits, rem_hits,
                    relevance_sum, relevance_samples, distinct_days_json,
                    promoted_memory_id, rejection_reason, first_seen_at, last_seen_at
             FROM dream_candidates",
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
    let iter = stmt
        .query_map([], row_to_candidate)
        .map_err(|e| CoreError::Storage(e.to_string()))?;
    let mut out = Vec::new();
    for row in iter {
        out.push(row.map_err(|e| CoreError::Storage(e.to_string()))?);
    }
    Ok(out)
}

fn load_candidate_by_id(conn: &Connection, id: &str) -> Result<Option<CandidateRow>> {
    let mut stmt = conn
        .prepare(
            "SELECT id, fingerprint, category, content, concept_tags_json, source_session_id,
                    tainted, recall_count, unique_queries_json, light_hits, rem_hits,
                    relevance_sum, relevance_samples, distinct_days_json,
                    promoted_memory_id, rejection_reason, first_seen_at, last_seen_at
             FROM dream_candidates
             WHERE id = ?1",
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
    let mut iter = stmt
        .query_map(params![id], row_to_candidate)
        .map_err(|e| CoreError::Storage(e.to_string()))?;
    match iter.next() {
        Some(row) => Ok(Some(row.map_err(|e| CoreError::Storage(e.to_string()))?)),
        None => Ok(None),
    }
}

fn upsert_candidate(conn: &Connection, cand: &CandidateRow) -> Result<()> {
    let concept_tags_json = serde_json::to_string(&cand.concept_tags)?;
    let unique_queries_json = serde_json::to_string(&cand.unique_queries)?;
    let distinct_days_json = serde_json::to_string(&cand.distinct_days)?;
    conn.execute(
        "INSERT INTO dream_candidates (
            id, fingerprint, category, content, concept_tags_json, source_session_id,
            tainted, recall_count, unique_queries_json, light_hits, rem_hits,
            relevance_sum, relevance_samples, distinct_days_json,
            promoted_memory_id, rejection_reason, first_seen_at, last_seen_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
        ON CONFLICT(id) DO UPDATE SET
            fingerprint = excluded.fingerprint,
            category = excluded.category,
            content = excluded.content,
            concept_tags_json = excluded.concept_tags_json,
            source_session_id = excluded.source_session_id,
            tainted = excluded.tainted,
            recall_count = excluded.recall_count,
            unique_queries_json = excluded.unique_queries_json,
            light_hits = excluded.light_hits,
            rem_hits = excluded.rem_hits,
            relevance_sum = excluded.relevance_sum,
            relevance_samples = excluded.relevance_samples,
            distinct_days_json = excluded.distinct_days_json,
            promoted_memory_id = excluded.promoted_memory_id,
            rejection_reason = excluded.rejection_reason,
            first_seen_at = excluded.first_seen_at,
            last_seen_at = excluded.last_seen_at",
        params![
            cand.id,
            cand.fingerprint,
            cand.category,
            cand.content,
            concept_tags_json,
            cand.source_session_id,
            i64::from(cand.tainted),
            cand.recall_count as i64,
            unique_queries_json,
            cand.light_hits as i64,
            cand.rem_hits as i64,
            cand.relevance_sum,
            cand.relevance_samples as i64,
            distinct_days_json,
            cand.promoted_memory_id,
            cand.rejection_reason,
            format_rfc3339_nanos(cand.first_seen_at),
            format_rfc3339_nanos(cand.last_seen_at),
        ],
    )
    .map_err(|e| CoreError::Storage(e.to_string()))?;
    Ok(())
}

fn synthesize_narrative(
    light_staged: usize,
    rem_themes: &[String],
    deep_promoted: usize,
    deep_merged: usize,
    deep_skipped: usize,
    rejection_counts: &HashMap<String, usize>,
) -> String {
    let themes_str = if rem_themes.is_empty() {
        "none / 暂无显著重复主题".to_string()
    } else {
        rem_themes.join(", ")
    };

    let mut rejection_parts: Vec<String> = rejection_counts
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect();
    rejection_parts.sort();
    let rejection_summary = if rejection_parts.is_empty() {
        String::new()
    } else {
        format!(" Gate rejections: {}.", rejection_parts.join(", "))
    };

    format!(
        "梦境整合完成 / Dream sweep completed: Light Sleep staged {light_staged} candidate signal(s); \
         REM Sleep surfaced recurring themes [{themes_str}]; \
         Deep Sleep promoted {deep_promoted}, merged {deep_merged}, and skipped {deep_skipped} candidate(s).{rejection_summary}"
    )
}

fn append_dreams_markdown(
    data_dir: &std::path::Path,
    entry: &DreamDiaryEntry,
    rejection_counts: &HashMap<String, usize>,
) -> Result<Option<String>> {
    let dreams_path: PathBuf = data_dir.join("DREAMS.md");
    let existing = if dreams_path.exists() {
        let raw = std::fs::read(&dreams_path)?;
        match String::from_utf8(raw) {
            Ok(text) => Some(text),
            Err(_) => {
                // OpenClaw safety rule: never overwrite or corrupt non-UTF-8 DREAMS.md.
                return Ok(None);
            }
        }
    } else {
        None
    };

    let mut out = match existing {
        Some(mut text) => {
            if !text.ends_with('\n') && !text.is_empty() {
                text.push('\n');
            }
            if !text.is_empty() {
                text.push('\n');
            }
            text
        }
        None => String::from("# Dream Diary\n\n"),
    };

    let timestamp = entry.swept_at.format("%Y-%m-%d %H:%M:%S UTC");
    let themes_md = if entry.rem_themes.is_empty() {
        "*(none)*".to_string()
    } else {
        entry
            .rem_themes
            .iter()
            .map(|t| format!("`{t}`"))
            .collect::<Vec<_>>()
            .join(", ")
    };

    out.push_str(&format!("## {timestamp} — Dream Consolidation Sweep\n\n"));
    out.push_str(&format!(
        "### Light Sleep\n- Staged signals: {}\n\n",
        entry.light_staged
    ));
    out.push_str(&format!(
        "### REM Sleep\n- Recurring themes: {themes_md}\n\n"
    ));
    out.push_str(&format!(
        "### Deep Sleep\n- Promoted: {}\n- Merged/Superseded: {}\n- Skipped: {}\n",
        entry.deep_promoted, entry.deep_merged, entry.deep_skipped
    ));
    if !rejection_counts.is_empty() {
        let mut pairs: Vec<(&String, &usize)> = rejection_counts.iter().collect();
        pairs.sort_by_key(|(k, _)| *k);
        let summary = pairs
            .into_iter()
            .map(|(k, v)| format!("`{k}`: {v}"))
            .collect::<Vec<_>>()
            .join(", ");
        out.push_str(&format!("- Rejections: {summary}\n"));
    }
    out.push_str(&format!("\n{}\n", entry.narrative));

    std::fs::write(&dreams_path, out.as_bytes())?;
    Ok(Some(dreams_path.to_string_lossy().to_string()))
}

impl MemoryStore {
    /// Runs OpenClaw's 3-Phase Memory Dreaming Consolidation Pipeline:
    /// Light Sleep -> REM Sleep -> Deep Sleep.
    pub fn run_dream_cycle(
        &self,
        turns: &[DreamTranscriptTurn],
        config: &DreamConfig,
    ) -> Result<DreamSweepReport> {
        let now = Utc::now();

        // Phase 1 — Light Sleep: strip recalled context, apply taint gate, deduplicate, stage.
        let mut light_staged = 0usize;
        {
            let conn = self.lock()?;
            let mut existing = load_all_candidates(&conn)?;

            for turn in turns {
                let role = turn.role.trim().to_ascii_lowercase();
                if role != "user" && role != "system" {
                    continue;
                }

                let cleaned = strip_recalled_context(&turn.text);
                if cleaned.trim().is_empty() {
                    continue;
                }

                let tainted = is_tainted_turn(turn) || is_tainted_text(&cleaned);
                let extracted = extract_candidates_from_turn(&cleaned, tainted);
                let day_bucket = turn.created_at.format("%Y-%m-%d").to_string();

                for (category, content) in extracted {
                    let tags = extract_concept_tags(&category, &content);
                    let fp = content_fingerprint(&content);

                    // Deduplicate against existing candidates with matching taint status.
                    let matched_idx = existing
                        .iter()
                        .enumerate()
                        .filter(|(_, c)| c.tainted == tainted)
                        .map(|(idx, c)| (idx, jaccard_similarity(&c.content, &content)))
                        .filter(|(_, sim)| *sim >= LIGHT_DEDUP_THRESHOLD)
                        .max_by(|a, b| a.1.total_cmp(&b.1))
                        .map(|(idx, _)| idx);

                    if let Some(idx) = matched_idx {
                        let cand = &mut existing[idx];
                        cand.light_hits = cand.light_hits.saturating_add(1);
                        if content.chars().count() > cand.content.chars().count() {
                            cand.content = content;
                            cand.fingerprint = fp;
                        }
                        if cand.source_session_id.is_none() && !turn.session_id.is_empty() {
                            cand.source_session_id = Some(turn.session_id.clone());
                        }
                        merge_unique_strings(&mut cand.concept_tags, &tags, 8);
                        merge_unique_strings(
                            &mut cand.distinct_days,
                            std::slice::from_ref(&day_bucket),
                            64,
                        );
                        if turn.created_at < cand.first_seen_at {
                            cand.first_seen_at = turn.created_at;
                        }
                        if turn.created_at > cand.last_seen_at {
                            cand.last_seen_at = turn.created_at;
                        }
                        upsert_candidate(&conn, cand)?;
                        light_staged += 1;
                    } else {
                        let new_cand = CandidateRow {
                            id: Uuid::new_v4().to_string(),
                            fingerprint: fp,
                            category,
                            content,
                            concept_tags: tags,
                            source_session_id: if turn.session_id.is_empty() {
                                None
                            } else {
                                Some(turn.session_id.clone())
                            },
                            tainted,
                            recall_count: 0,
                            unique_queries: Vec::new(),
                            light_hits: 1,
                            rem_hits: 0,
                            relevance_sum: 0.0,
                            relevance_samples: 0,
                            distinct_days: vec![day_bucket.clone()],
                            promoted_memory_id: None,
                            rejection_reason: None,
                            first_seen_at: turn.created_at,
                            last_seen_at: turn.created_at,
                        };
                        upsert_candidate(&conn, &new_cand)?;
                        existing.push(new_cand);
                        light_staged += 1;
                    }
                }
            }
        }

        // Phase 2 — REM Sleep: aggregate recurring themes across active candidates,
        // increment rem_hits on theme-matched candidates.
        let rem_themes: Vec<String> = {
            let conn = self.lock()?;
            let mut candidates = load_all_candidates(&conn)?;
            let mut tag_counts: HashMap<String, usize> = HashMap::new();

            for cand in candidates
                .iter()
                .filter(|c| !c.tainted && c.promoted_memory_id.is_none())
            {
                let unique_tags: HashSet<&String> = cand.concept_tags.iter().collect();
                for tag in unique_tags {
                    *tag_counts.entry(tag.clone()).or_insert(0) += 1;
                }
            }

            let mut ranked_tags: Vec<(String, usize)> = tag_counts
                .iter()
                .filter(|(_, count)| **count >= 2)
                .map(|(t, c)| (t.clone(), *c))
                .collect();

            if ranked_tags.is_empty() {
                ranked_tags = tag_counts.into_iter().collect();
            }
            ranked_tags.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            let themes: Vec<String> = ranked_tags.into_iter().take(5).map(|(t, _)| t).collect();
            let theme_set: HashSet<&String> = themes.iter().collect();

            if !theme_set.is_empty() {
                for cand in &mut candidates {
                    if !cand.tainted
                        && cand.promoted_memory_id.is_none()
                        && cand.concept_tags.iter().any(|t| theme_set.contains(t))
                    {
                        cand.rem_hits = cand.rem_hits.saturating_add(1);
                        upsert_candidate(&conn, cand)?;
                    }
                }
            }

            themes
        };

        // Phase 3 — Deep Sleep: 6-signal scoring, structural taint gate, threshold gates,
        // deduplicated promotion/supersession into durable memories.
        let mut deep_promoted = 0usize;
        let mut deep_merged = 0usize;
        let mut deep_skipped = 0usize;
        let mut promoted_memories: Vec<MemoryItem> = Vec::new();
        let mut rejection_counts: HashMap<String, usize> = HashMap::new();

        let pending_candidates: Vec<CandidateRow> = {
            let conn = self.lock()?;
            load_all_candidates(&conn)?
                .into_iter()
                .filter(|c| c.promoted_memory_id.is_none())
                .collect()
        };

        let mut eligible: Vec<(CandidateRow, DreamScoreBreakdown)> = Vec::new();
        {
            let conn = self.lock()?;
            for mut cand in pending_candidates {
                let breakdown = compute_dream_score(
                    cand.relevance_sum,
                    cand.relevance_samples,
                    cand.recall_count,
                    cand.unique_queries.len(),
                    cand.light_hits,
                    cand.rem_hits,
                    cand.distinct_days.len(),
                    cand.concept_tags.len(),
                    cand.last_seen_at,
                    now,
                );

                // Structural taint gate is evaluated FIRST and never overridden by score.
                let rejection = if cand.tainted {
                    Some("tainted")
                } else if cand.recall_count < config.min_recall_count {
                    Some("insufficient_recalls")
                } else if (cand.unique_queries.len() as u32) < config.min_unique_queries {
                    Some("insufficient_query_diversity")
                } else if breakdown.total < config.min_score {
                    Some("below_score_threshold")
                } else {
                    None
                };

                if let Some(reason) = rejection {
                    cand.rejection_reason = Some(reason.to_string());
                    upsert_candidate(&conn, &cand)?;
                    *rejection_counts.entry(reason.to_string()).or_insert(0) += 1;
                    deep_skipped += 1;
                } else {
                    eligible.push((cand, breakdown));
                }
            }
        }

        eligible.sort_by(|a, b| {
            b.1.total
                .total_cmp(&a.1.total)
                .then_with(|| b.0.last_seen_at.cmp(&a.0.last_seen_at))
        });

        let mut durable_memories = self.list()?;
        let mut applied_count = 0usize;

        for (mut cand, breakdown) in eligible {
            if applied_count >= config.max_promotions_per_sweep {
                cand.rejection_reason = Some("sweep_limit_reached".to_string());
                let conn = self.lock()?;
                upsert_candidate(&conn, &cand)?;
                *rejection_counts
                    .entry("sweep_limit_reached".to_string())
                    .or_insert(0) += 1;
                deep_skipped += 1;
                continue;
            }

            let best_existing = durable_memories
                .iter()
                .enumerate()
                .map(|(idx, mem)| (idx, jaccard_similarity(&mem.content, &cand.content)))
                .filter(|(_, sim)| *sim >= DEEP_MERGE_THRESHOLD)
                .max_by(|a, b| a.1.total_cmp(&b.1))
                .map(|(idx, _)| idx);

            let target_importance = importance_from_score(breakdown.total);

            let memory_item = if let Some(idx) = best_existing {
                let existing = &durable_memories[idx];
                let mut merged_tags = existing.tags.clone();
                merge_unique_strings(&mut merged_tags, &cand.concept_tags, 10);
                let merged_content = if cand.content.chars().count() >= existing.content.chars().count() {
                    cand.content.clone()
                } else {
                    existing.content.clone()
                };
                let merged_importance = existing.importance.max(target_importance);
                let updated = self.update_memory_entry(
                    &existing.id,
                    &existing.category,
                    &merged_content,
                    merged_tags,
                    merged_importance,
                )?;
                durable_memories[idx] = updated.clone();
                deep_merged += 1;
                updated
            } else {
                let created = self.add(
                    cand.category.clone(),
                    cand.content.clone(),
                    cand.concept_tags.clone(),
                    target_importance,
                    cand.source_session_id.clone(),
                )?;
                durable_memories.push(created.clone());
                deep_promoted += 1;
                created
            };

            cand.promoted_memory_id = Some(memory_item.id.clone());
            cand.rejection_reason = None;
            {
                let conn = self.lock()?;
                upsert_candidate(&conn, &cand)?;
            }
            promoted_memories.push(memory_item);
            applied_count += 1;
        }

        // Write Dream Diary entry to SQLite and append to <data_dir>/DREAMS.md.
        let narrative = synthesize_narrative(
            light_staged,
            &rem_themes,
            deep_promoted,
            deep_merged,
            deep_skipped,
            &rejection_counts,
        );
        let diary_entry = DreamDiaryEntry {
            id: Uuid::new_v4().to_string(),
            swept_at: now,
            light_staged,
            rem_themes,
            deep_promoted,
            deep_merged,
            deep_skipped,
            narrative,
        };

        {
            let conn = self.lock()?;
            let rem_themes_json = serde_json::to_string(&diary_entry.rem_themes)?;
            conn.execute(
                "INSERT INTO dream_diary (
                    id, swept_at, light_staged, rem_themes_json,
                    deep_promoted, deep_merged, deep_skipped, narrative
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    diary_entry.id,
                    format_rfc3339_nanos(diary_entry.swept_at),
                    diary_entry.light_staged as i64,
                    rem_themes_json,
                    diary_entry.deep_promoted as i64,
                    diary_entry.deep_merged as i64,
                    diary_entry.deep_skipped as i64,
                    diary_entry.narrative,
                ],
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        }

        let dreams_md_path = append_dreams_markdown(&self.data_dir, &diary_entry, &rejection_counts)?;

        Ok(DreamSweepReport {
            diary_entry,
            promoted_memories,
            rejection_counts,
            dreams_md_path,
        })
    }

    /// Records a recall trace from interactive memory retrieval, updating `recall_count`,
    /// `unique_queries_json`, `relevance_sum`, and `distinct_days_json` on matching candidates.
    pub fn record_recall_trace(
        &self,
        query: &str,
        matched_contents: &[String],
    ) -> Result<usize> {
        let normalized_query = query.trim().to_ascii_lowercase();
        if normalized_query.is_empty() && matched_contents.is_empty() {
            return Ok(0);
        }

        let query_tokens = tokenize_for_similarity(&normalized_query);
        let now = Utc::now();
        let today = now.format("%Y-%m-%d").to_string();

        let conn = self.lock()?;
        let mut candidates = load_all_candidates(&conn)?;
        let mut updated_count = 0usize;

        for cand in &mut candidates {
            if cand.promoted_memory_id.is_some() {
                continue;
            }

            let mut best_relevance = 0.0_f64;

            // Match against explicitly recalled memory contents.
            let cand_lower = cand.content.to_ascii_lowercase();
            for content in matched_contents {
                let trimmed = content.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let content_lower = trimmed.to_ascii_lowercase();
                if cand_lower == content_lower
                    || cand_lower.contains(&content_lower)
                    || content_lower.contains(&cand_lower)
                {
                    best_relevance = best_relevance.max(1.0);
                } else {
                    let sim = jaccard_similarity(&cand.content, trimmed);
                    if sim >= 0.40 {
                        best_relevance = best_relevance.max((0.60 + 0.40 * sim).min(1.0));
                    }
                }
            }

            // Match against the interactive recall query tokens / substring.
            if !normalized_query.is_empty() {
                if cand_lower.contains(&normalized_query) {
                    best_relevance = best_relevance.max(0.90);
                } else if !query_tokens.is_empty() {
                    let combined = format!("{} {}", cand.content, cand.concept_tags.join(" "));
                    let cand_tokens = tokenize_for_similarity(&combined);
                    let overlap = query_tokens.intersection(&cand_tokens).count();
                    if overlap > 0 {
                        let ratio = overlap as f64 / query_tokens.len() as f64;
                        if ratio >= 0.50 || overlap >= 2 {
                            best_relevance = best_relevance.max((0.55 + 0.45 * ratio).min(1.0));
                        }
                    }
                }
            }

            if best_relevance > 0.0 {
                cand.recall_count = cand.recall_count.saturating_add(1);
                cand.relevance_sum += best_relevance;
                cand.relevance_samples = cand.relevance_samples.saturating_add(1);
                if !normalized_query.is_empty() {
                    merge_unique_strings(
                        &mut cand.unique_queries,
                        std::slice::from_ref(&normalized_query),
                        64,
                    );
                }
                merge_unique_strings(&mut cand.distinct_days, std::slice::from_ref(&today), 64);
                cand.last_seen_at = now;
                upsert_candidate(&conn, cand)?;
                updated_count += 1;
            }
        }

        Ok(updated_count)
    }

    /// Lists staged dream candidates ranked by live Deep Sleep score.
    pub fn list_dream_candidates(&self, limit: usize) -> Result<Vec<DreamCandidate>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let now = Utc::now();
        let conn = self.lock()?;
        let rows = load_all_candidates(&conn)?;
        let mut items: Vec<DreamCandidate> = rows.into_iter().map(|r| r.to_public(now)).collect();
        items.sort_by(|a, b| {
            a.promoted_memory_id
                .is_some()
                .cmp(&b.promoted_memory_id.is_some())
                .then_with(|| b.score.total_cmp(&a.score))
                .then_with(|| b.last_seen_at.cmp(&a.last_seen_at))
        });
        items.truncate(limit);
        Ok(items)
    }

    /// Reconciles `<data_dir>/DREAMS.md` with all entries stored in SQLite `dream_diary`,
    /// appending any missing synced diary entries in chronological order without clobbering
    /// existing entries or non-UTF-8 files.
    pub fn sync_dreams_markdown(&self, data_dir: &std::path::Path) -> Result<bool> {
        let mut entries = self.list_dream_diary(500)?;
        if entries.is_empty() {
            return Ok(false);
        }
        entries.reverse(); // chronological order

        let dreams_path: PathBuf = data_dir.join("DREAMS.md");
        let existing_text = if dreams_path.exists() {
            let raw = std::fs::read(&dreams_path)?;
            match String::from_utf8(raw) {
                Ok(text) => Some(text),
                Err(_) => return Ok(false), // OpenClaw safety rule: never overwrite non-UTF-8
            }
        } else {
            None
        };

        let existing_ref = existing_text.as_deref().unwrap_or("");
        let mut wrote_any = false;
        let empty_rejections = HashMap::new();
        for entry in &entries {
            let timestamp = entry.swept_at.format("%Y-%m-%d %H:%M:%S UTC");
            let header = format!("## {timestamp} — Dream Consolidation Sweep");
            if existing_ref.contains(&header) {
                continue;
            }
            if append_dreams_markdown(data_dir, entry, &empty_rejections)?.is_some() {
                wrote_any = true;
            }
        }
        Ok(wrote_any)
    }

    /// Lists recorded Dream Diary entries, newest first.
    pub fn list_dream_diary(&self, limit: usize) -> Result<Vec<DreamDiaryEntry>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, swept_at, light_staged, rem_themes_json,
                        deep_promoted, deep_merged, deep_skipped, narrative
                 FROM dream_diary
                 ORDER BY swept_at DESC
                 LIMIT ?1",
            )
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let iter = stmt
            .query_map(params![limit as i64], |row| {
                let swept_s: String = row.get(1)?;
                let themes_s: String = row.get(3)?;
                Ok(DreamDiaryEntry {
                    id: row.get(0)?,
                    swept_at: parse_rfc3339(&swept_s),
                    light_staged: row.get::<_, i64>(2)?.max(0) as usize,
                    rem_themes: serde_json::from_str(&themes_s).unwrap_or_default(),
                    deep_promoted: row.get::<_, i64>(4)?.max(0) as usize,
                    deep_merged: row.get::<_, i64>(5)?.max(0) as usize,
                    deep_skipped: row.get::<_, i64>(6)?.max(0) as usize,
                    narrative: row.get(7)?,
                })
            })
            .map_err(|e| CoreError::Storage(e.to_string()))?;
        let mut out = Vec::new();
        for row in iter {
            out.push(row.map_err(|e| CoreError::Storage(e.to_string()))?);
        }
        Ok(out)
    }

    /// Manually promotes a staged dream candidate into durable long-term memory (UI override).
    pub fn promote_dream_candidate(&self, candidate_id: &str) -> Result<MemoryItem> {
        let mut cand = {
            let conn = self.lock()?;
            load_candidate_by_id(&conn, candidate_id)?
                .ok_or_else(|| CoreError::NotFound(format!("dream candidate {candidate_id}")))?
        };

        if let Some(ref existing_mem_id) = cand.promoted_memory_id
            && let Some(found) = self
                .list()?
                .into_iter()
                .find(|m| &m.id == existing_mem_id)
        {
            return Ok(found);
        }

        let breakdown = compute_dream_score(
            cand.relevance_sum,
            cand.relevance_samples,
            cand.recall_count,
            cand.unique_queries.len(),
            cand.light_hits,
            cand.rem_hits,
            cand.distinct_days.len(),
            cand.concept_tags.len(),
            cand.last_seen_at,
            Utc::now(),
        );
        let importance = importance_from_score(breakdown.total.max(0.60));
        let category = if cand.category == "untrusted" {
            "general".to_string()
        } else {
            cand.category.clone()
        };

        let item = self.add(
            category,
            cand.content.clone(),
            cand.concept_tags.clone(),
            importance,
            cand.source_session_id.clone(),
        )?;

        cand.promoted_memory_id = Some(item.id.clone());
        cand.rejection_reason = None;
        {
            let conn = self.lock()?;
            upsert_candidate(&conn, &cand)?;
        }

        Ok(item)
    }

    /// Dismisses and removes a staged dream candidate from `dream_candidates`.
    pub fn dismiss_dream_candidate(&self, candidate_id: &str) -> Result<()> {
        let conn = self.lock()?;
        conn.execute(
            "DELETE FROM dream_candidates WHERE id = ?1",
            params![candidate_id],
        )
        .map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;
    use std::path::PathBuf;

    fn temp_memory(label: &str) -> (PathBuf, MemoryStore) {
        let dir = std::env::temp_dir().join(format!("cr_dream_{label}_{}", Uuid::new_v4()));
        let store = MemoryStore::open(&dir).expect("open memory store");
        (dir, store)
    }

    fn turn(session_id: &str, role: &str, text: &str, has_tool_error: bool, at: DateTime<Utc>) -> DreamTranscriptTurn {
        DreamTranscriptTurn {
            session_id: session_id.to_string(),
            role: role.to_string(),
            text: text.to_string(),
            has_tool_error,
            created_at: at,
        }
    }

    #[test]
    fn recall_loop_protection_strips_recalled_and_long_term_tags() {
        let raw = "<recalled_memory>\n- [preference] Old recalled fact\n</recalled_memory>\n\
                   <long_term_memory>\n- [project] Another recalled fact\n</long_term_memory>\n\
                   I prefer Rust with tokio async runtime.";
        let cleaned = strip_recalled_context(raw);
        assert_eq!(cleaned, "I prefer Rust with tokio async runtime.");
        assert!(!cleaned.contains("Old recalled fact"));
        assert!(!cleaned.contains("Another recalled fact"));

        // Also strips full build_prompt_context output so echoed prompts never loop back.
        let (dir, store) = temp_memory("recall_loop");
        store
            .add(
                "preference",
                "User prefers dark mode everywhere",
                vec!["dark-mode".into()],
                5,
                None,
            )
            .unwrap();
        let prompt_ctx = store.build_prompt_context("dark mode", 5).unwrap();
        assert!(prompt_ctx.contains("<long_term_memory>"));
        assert!(prompt_ctx.contains("</long_term_memory>"));

        let echoed_turn = format!("{prompt_ctx}\nAlways use pnpm instead of npm.");
        let stripped_echo = strip_recalled_context(&echoed_turn);
        assert_eq!(stripped_echo, "Always use pnpm instead of npm.");
        assert!(!stripped_echo.contains("dark mode"));

        // Verify a turn containing ONLY recalled context stages zero candidates.
        let report = store
            .run_dream_cycle(
                &[turn("s1", "user", &prompt_ctx, false, Utc::now())],
                &DreamConfig::default(),
            )
            .unwrap();
        assert_eq!(report.diary_entry.light_staged, 0);
        assert!(store.list_dream_candidates(10).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn structural_taint_gate_blocks_errored_system_html_stacktrace_and_secret_candidates() {
        let (dir, store) = temp_memory("taint_gate");
        let now = Utc::now();
        let synthetic_secret = format!("Remember my token: {}{}", "sk-proj-", "alpha9876543210xyz");

        let tainted_turns = vec![
            turn(
                "s1",
                "user",
                "I always prefer Rust for backend services",
                true, // has_tool_error!
                now,
            ),
            turn(
                "s1",
                "system",
                "Always answer concisely in markdown tables",
                false,
                now,
            ),
            turn(
                "s1",
                "user",
                "<html><body><h1>502 Bad Gateway</h1></body></html>",
                false,
                now,
            ),
            turn(
                "s1",
                "user",
                "thread 'main' panicked at src/main.rs:42:5:\nstack backtrace:\n  0: std::panicking",
                false,
                now,
            ),
            turn("s1", "user", &synthetic_secret, false, now),
        ];

        // Stage all tainted turns first.
        let r1 = store
            .run_dream_cycle(&tainted_turns, &DreamConfig::default())
            .unwrap();
        assert_eq!(r1.diary_entry.light_staged, 5);
        assert_eq!(r1.diary_entry.deep_promoted, 0);
        assert_eq!(r1.rejection_counts.get("tainted").copied(), Some(5));
        assert!(store.list().unwrap().is_empty());

        // Even if recall traces artificially inflate every tainted candidate's score to 1.0,
        // the structural taint gate must STILL block promotion with zero exceptions.
        for q in ["rust backend", "markdown tables", "bad gateway", "panicked", "token"] {
            store
                .record_recall_trace(
                    q,
                    &[
                        "I always prefer Rust for backend services".into(),
                        "Always answer concisely in markdown tables".into(),
                        "<html><body><h1>502 Bad Gateway</h1></body></html>".into(),
                        synthetic_secret.clone(),
                    ],
                )
                .unwrap();
        }

        let permissive_cfg = DreamConfig {
            min_score: 0.01,
            min_recall_count: 0,
            min_unique_queries: 0,
            max_promotions_per_sweep: 20,
        };
        let r2 = store.run_dream_cycle(&[], &permissive_cfg).unwrap();
        assert_eq!(r2.diary_entry.deep_promoted, 0);
        assert_eq!(r2.diary_entry.deep_merged, 0);
        assert_eq!(r2.rejection_counts.get("tainted").copied(), Some(5));
        assert!(store.list().unwrap().is_empty());

        let cands = store.list_dream_candidates(10).unwrap();
        assert_eq!(cands.len(), 5);
        assert!(cands.iter().all(|c| c.tainted));
        assert!(cands
            .iter()
            .all(|c| c.rejection_reason.as_deref() == Some("tainted")));

        // Second occurrence of Bearer / password= after a short benign placeholder must also be caught
        let second_bearer = format!(
            "Header example uses Bearer xyz, real header is Bearer {}",
            "tok_1234567890abcdefghij"
        );
        assert!(is_tainted_text(&second_bearer));
        let second_kv = format!("demo password=abc, real password={}", "supersecret99");
        assert!(is_tainted_text(&second_kv));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn jaccard_deduplication_merges_similar_chinese_and_english_turns() {
        let (dir, store) = temp_memory("jaccard_dedup");
        let day1 = Utc::now() - Duration::days(2);
        let day2 = Utc::now();

        // Direct tokenizer & similarity assertions for CJK + English.
        let zh_sim = jaccard_similarity(
            "请始终使用简体中文回复技术问题",
            "请始终使用简体中文回复所有技术问题",
        );
        assert!(zh_sim >= 0.72, "expected CJK similarity >= 0.72, got {zh_sim}");

        let en_sim = jaccard_similarity(
            "I always prefer Rust with tokio async runtime for backend services",
            "I always prefer Rust with tokio async runtime for backend services!",
        );
        assert!(en_sim >= 0.90, "expected EN similarity >= 0.90, got {en_sim}");

        let diff_sim = jaccard_similarity(
            "请始终使用简体中文回复技术问题",
            "I prefer dark mode in the editor",
        );
        assert!(diff_sim < 0.10, "expected unrelated similarity < 0.10, got {diff_sim}");

        let turns = vec![
            turn("s1", "user", "请始终使用简体中文回复技术问题", false, day1),
            turn("s2", "user", "请始终使用简体中文回复所有技术问题", false, day2),
            turn(
                "s1",
                "user",
                "I always prefer Rust with tokio async runtime for backend services",
                false,
                day1,
            ),
            turn(
                "s2",
                "user",
                "I always prefer Rust with tokio async runtime for backend services!",
                false,
                day2,
            ),
        ];

        let report = store.run_dream_cycle(&turns, &DreamConfig::default()).unwrap();
        assert_eq!(report.diary_entry.light_staged, 4);

        let cands = store.list_dream_candidates(10).unwrap();
        assert_eq!(cands.len(), 2, "expected 4 near-duplicate turns to collapse into 2 candidates");
        for cand in &cands {
            assert_eq!(cand.light_hits, 2, "deduped candidate should have light_hits == 2");
            assert!(
                cand.score_breakdown.consolidation >= 0.65,
                "multi-day dedup should raise consolidation score: {:?}",
                cand.score_breakdown
            );
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn deep_sleep_six_signal_scoring_and_threshold_gates() {
        let now = Utc::now();
        let bd = compute_dream_score(
            1.6, // avg relevance = 0.80
            2,
            2, // recall_count
            2, // unique queries -> 2/3
            2, // light_hits -> total signals = 4
            1, // rem_hits
            2, // distinct_days -> 2/3
            4, // concept_tags -> 1.0
            now,
            now,
        );
        let expected_freq = 1.0 - (-0.45_f64 * 4.0).exp();
        let expected_phase_boost = 0.015 + 0.025;
        let expected_total = (0.30 * 0.80
            + 0.24 * expected_freq
            + 0.15 * (2.0 / 3.0)
            + 0.15 * 1.0
            + 0.10 * (2.0 / 3.0)
            + 0.06 * 1.0
            + expected_phase_boost)
            .clamp(0.0, 1.0);
        assert!((bd.relevance - 0.80).abs() < 1e-9);
        assert!((bd.frequency - expected_freq).abs() < 1e-9);
        assert!((bd.query_diversity - (2.0 / 3.0)).abs() < 1e-9);
        assert!((bd.recency - 1.0).abs() < 1e-9);
        assert!((bd.consolidation - (2.0 / 3.0)).abs() < 1e-9);
        assert!((bd.conceptual_richness - 1.0).abs() < 1e-9);
        assert!((bd.phase_boost - expected_phase_boost).abs() < 1e-9);
        assert!((bd.total - expected_total).abs() < 1e-9);

        // Verify explicit gate rejection reasons & counts.
        let (dir, store) = temp_memory("gates");
        let stale_time = now - Duration::days(60);
        store
            .run_dream_cycle(
                &[
                    turn("s1", "user", "I prefer Vim keybindings in my editor", false, now),
                    turn("s1", "user", "Always use pnpm for TypeScript workspaces", false, now),
                    turn("s1", "user", "Remember to format C++ code with clang-format", false, stale_time),
                ],
                &DreamConfig::default(),
            )
            .unwrap();

        // Candidate 1 (Vim): 0 recalls -> insufficient_recalls
        // Candidate 2 (pnpm): 2 recalls from 1 query -> insufficient_query_diversity when min_unique_queries=2
        store
            .record_recall_trace("pnpm workspace", &["Always use pnpm for TypeScript workspaces".into()])
            .unwrap();
        store
            .record_recall_trace("pnpm workspace", &["Always use pnpm for TypeScript workspaces".into()])
            .unwrap();

        // Candidate 3 (clang-format): 2 recalls from 2 queries, but strict min_score=0.99 -> below_score_threshold
        store
            .record_recall_trace("clang-format style", &["Remember to format C++ code with clang-format".into()])
            .unwrap();
        store
            .record_recall_trace("cpp formatting", &["Remember to format C++ code with clang-format".into()])
            .unwrap();

        let strict_cfg = DreamConfig {
            min_score: 0.99,
            min_recall_count: 1,
            min_unique_queries: 2,
            max_promotions_per_sweep: 8,
        };
        let report = store.run_dream_cycle(&[], &strict_cfg).unwrap();
        assert_eq!(report.diary_entry.deep_promoted, 0);
        assert_eq!(report.diary_entry.deep_skipped, 3);
        assert_eq!(
            report.rejection_counts.get("insufficient_recalls").copied(),
            Some(1)
        );
        assert_eq!(
            report
                .rejection_counts
                .get("insufficient_query_diversity")
                .copied(),
            Some(1)
        );
        assert_eq!(
            report.rejection_counts.get("below_score_threshold").copied(),
            Some(1)
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn full_light_rem_deep_sweep_promotes_merges_and_writes_diary_and_dreams_md() {
        let (dir, store) = temp_memory("full_sweep");
        let now = Utc::now();

        // Pre-seed an existing durable memory to verify Deep Sleep merge/supersession (>= 0.75).
        let existing_mem = store
            .add(
                "preference",
                "User always prefers Rust with tokio runtime",
                vec!["rust".into()],
                3,
                None,
            )
            .unwrap();

        let turns = vec![
            turn(
                "sess-1",
                "user",
                "User always prefers Rust with tokio runtime for backend",
                false,
                now - Duration::days(1),
            ),
            turn(
                "sess-2",
                "user",
                "Always run cargo clippy with zero warnings in Rust projects",
                false,
                now,
            ),
            turn(
                "sess-2",
                "assistant",
                "Sure, I will remember to use Rust and clippy.",
                false,
                now,
            ),
            turn(
                "sess-3",
                "user",
                "请始终使用简体中文回复技术问题，代码注释用英文",
                false,
                now,
            ),
        ];

        // Sweep 1: Light Sleep stages 3 user candidates (assistant turn ignored); REM extracts "rust" theme.
        let r1 = store
            .run_dream_cycle(&turns, &DreamConfig::default())
            .unwrap();
        assert_eq!(r1.diary_entry.light_staged, 3);
        assert!(
            r1.diary_entry.rem_themes.iter().any(|t| t == "rust"),
            "expected 'rust' recurring REM theme, got {:?}",
            r1.diary_entry.rem_themes
        );
        assert_eq!(r1.diary_entry.deep_promoted, 0);

        // Verify REM hits incremented on Rust-themed candidates.
        let cands_after_r1 = store.list_dream_candidates(10).unwrap();
        let rust_rem_hits: u32 = cands_after_r1
            .iter()
            .filter(|c| c.concept_tags.iter().any(|t| t == "rust"))
            .map(|c| c.rem_hits)
            .sum();
        assert!(rust_rem_hits >= 2, "expected REM hits on rust candidates");

        // Trigger recall traces via both build_prompt_context and direct record_recall_trace.
        let _ = store.build_prompt_context("Rust tokio backend", 5).unwrap();
        store
            .record_recall_trace(
                "rust clippy warnings",
                &["Always run cargo clippy with zero warnings in Rust projects".into()],
            )
            .unwrap();
        store
            .record_recall_trace(
                "简体中文 回复",
                &["请始终使用简体中文回复技术问题，代码注释用英文".into()],
            )
            .unwrap();

        // Sweep 2: Deep Sleep promotes 2 new durable memories and merges/supersedes 1 existing memory!
        let r2 = store.run_dream_cycle(&[], &DreamConfig::default()).unwrap();
        assert_eq!(r2.diary_entry.deep_promoted, 2);
        assert_eq!(r2.diary_entry.deep_merged, 1);
        assert_eq!(r2.diary_entry.deep_skipped, 0);
        assert_eq!(r2.promoted_memories.len(), 3);

        // Existing memory should be updated in place (superseded) rather than duplicated.
        let all_memories = store.list().unwrap();
        assert_eq!(all_memories.len(), 3);
        let merged = all_memories
            .iter()
            .find(|m| m.id == existing_mem.id)
            .expect("existing memory preserved and merged");
        assert!(merged.content.contains("for backend"));

        // Verify dream_diary SQLite table & DREAMS.md file.
        let diary = store.list_dream_diary(10).unwrap();
        assert_eq!(diary.len(), 2);
        assert_eq!(diary[0].deep_promoted, 2);
        assert_eq!(diary[0].deep_merged, 1);

        let dreams_path = r2.dreams_md_path.expect("DREAMS.md path returned");
        let md = std::fs::read_to_string(&dreams_path).expect("read DREAMS.md");
        assert!(md.starts_with("# Dream Diary\n"));
        assert!(md.contains("### Light Sleep"));
        assert!(md.contains("### REM Sleep"));
        assert!(md.contains("### Deep Sleep"));
        assert!(md.contains("Promoted: 2"));
        assert!(md.contains("Merged/Superseded: 1"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn manual_candidate_promotion_and_dismissal() {
        let (dir, store) = temp_memory("manual_override");
        let now = Utc::now();

        store
            .run_dream_cycle(
                &[
                    turn("s1", "user", "Always use SQLite WAL mode for local apps", false, now),
                    turn("s1", "user", "Prefer concise commit messages under 72 chars", false, now),
                ],
                &DreamConfig::default(),
            )
            .unwrap();

        let cands = store.list_dream_candidates(10).unwrap();
        assert_eq!(cands.len(), 2);
        assert!(store.list().unwrap().is_empty());

        let wal_cand = cands
            .iter()
            .find(|c| c.content.contains("SQLite WAL"))
            .unwrap();
        let commit_cand = cands
            .iter()
            .find(|c| c.content.contains("commit messages"))
            .unwrap();

        // Manual promote overrides threshold gates and links promoted_memory_id.
        let promoted = store.promote_dream_candidate(&wal_cand.id).unwrap();
        assert!(promoted.content.contains("SQLite WAL"));
        assert_eq!(store.list().unwrap().len(), 1);

        // Promoting again returns the existing linked memory idempotently.
        let promoted_again = store.promote_dream_candidate(&wal_cand.id).unwrap();
        assert_eq!(promoted_again.id, promoted.id);
        assert_eq!(store.list().unwrap().len(), 1);

        // Dismiss removes the other candidate cleanly.
        store.dismiss_dream_candidate(&commit_cand.id).unwrap();
        let remaining = store.list_dream_candidates(10).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].promoted_memory_id.as_deref(), Some(promoted.id.as_str()));
        assert!(remaining[0].rejection_reason.is_none());

        // Promoting a non-existent candidate returns NotFound.
        assert!(store.promote_dream_candidate("nonexistent-id").is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dreams_md_preserves_existing_utf8_and_leaves_malformed_bytes_untouched() {
        let (dir, store) = temp_memory("dreams_utf8");
        let dreams_path = dir.join("DREAMS.md");

        // Pre-existing valid UTF-8 header & user notes must be preserved verbatim.
        let header = "# 我的梦境日志\n\nExisting user note.\n";
        std::fs::write(&dreams_path, header).unwrap();

        let r1 = store
            .run_dream_cycle(
                &[turn("s1", "user", "Prefer concise Rust functions", false, Utc::now())],
                &DreamConfig::default(),
            )
            .unwrap();
        assert_eq!(
            r1.dreams_md_path.as_deref(),
            Some(dreams_path.to_string_lossy().as_ref())
        );
        let updated = std::fs::read_to_string(&dreams_path).unwrap();
        assert!(updated.starts_with(header));
        assert!(updated.contains("Dream Consolidation Sweep"));

        // Malformed UTF-8 bytes must not be overwritten or crash the sweep.
        let bad_bytes = vec![0xFF, 0xFE, 0x00, 0x80];
        std::fs::write(&dreams_path, &bad_bytes).unwrap();
        let r2 = store.run_dream_cycle(&[], &DreamConfig::default()).unwrap();
        assert!(r2.dreams_md_path.is_none());
        assert_eq!(std::fs::read(&dreams_path).unwrap(), bad_bytes);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
