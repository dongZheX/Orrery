use cr_browser::{browser_tool_definitions, BrowserController};
use cr_computer_use::{ComputerActionInput, MacComputerUse};
use cr_core::{
    Artifact, ArtifactKind, ContentBlock, FileCheckpoint, Message, ProviderKind, Role, Session,
    SessionMode, WebDavSyncConfig,
};
use cr_cowork::{compute_unified_diff, inspect_command_policy, is_risky_shell_command, CoworkExecutor};
use cr_harness::{
    built_in_design_directions, classify_error, compact_history_for_step, critique_design_artifact,
    find_current_turn_start, is_design_task_prompt, plan_tool_waves, CompactionConfig, ErrorClass,
    GuardAction, LoopGuard, RoundDecision, ToolWave,
};
use cr_memory::{strip_recalled_context, DreamConfig, DreamTranscriptTurn, MemoryStore};
use cr_office::{
    inspect_slide_layout, read_docx, read_pptx, read_xlsx, upsert_slide_in_deck, write_docx,
    write_pptx, write_pptx_from_svgs, write_xlsx, DocBlock, DocxModel, PresentationModel,
    SheetModel, SlideModel, WorkbookModel,
};
use cr_skills::SkillRegistry;
use cr_storage::Storage;
use cr_sync::WebDavSyncEngine;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct TraceCase {
    id: String,
    suite: String,
    action: String,
    input: Value,
    expected: Value,
}

#[derive(Debug, Default)]
struct GateSummary {
    passed: usize,
    failed: usize,
    details: Vec<String>,
}

fn repo_root() -> PathBuf {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    if cwd.join("Cargo.toml").exists() && cwd.join("crates").exists() {
        cwd
    } else {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .map(Path::to_path_buf)
            .unwrap_or(cwd)
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cmd = args.first().map(|s| s.as_str()).unwrap_or("gate");
    let root = repo_root();

    let ok = match cmd {
        "record" => run_record(&root),
        "replay" => run_replay(&root),
        "anti-stub" => run_anti_stub(&root),
        "gate" => run_full_gate(&root),
        other => {
            eprintln!("Usage: cr-gate [record | replay | anti-stub | gate]");
            eprintln!("Unknown subcommand: {other}");
            false
        }
    };

    if !ok {
        std::process::exit(1);
    }
}

/// 1. RECORD: Generates deterministic Golden JSONL behavioral truth traces from verified workloads.
fn run_record(root: &Path) -> bool {
    let traces_dir = root.join("traces");
    if let Err(e) = fs::create_dir_all(&traces_dir) {
        eprintln!("[record] failed to create traces/: {e}");
        return false;
    }

    let cases: Vec<(&str, Vec<TraceCase>)> = vec![
        (
            "cowork_security.jsonl",
            vec![
                TraceCase {
                    id: "cw-escape-1".into(),
                    suite: "cowork".into(),
                    action: "resolve_path_blocked".into(),
                    input: json!({"path": "../../etc/passwd"}),
                    expected: json!({"blocked": true}),
                },
                TraceCase {
                    id: "cw-escape-2".into(),
                    suite: "cowork".into(),
                    action: "resolve_path_blocked".into(),
                    input: json!({"path": "/etc/hosts"}),
                    expected: json!({"blocked": true}),
                },
                TraceCase {
                    id: "cw-policy-rm".into(),
                    suite: "cowork".into(),
                    action: "command_policy".into(),
                    input: json!({"command": "rm -rf /"}),
                    expected: json!({"allowed": false}),
                },
                TraceCase {
                    id: "cw-policy-safe".into(),
                    suite: "cowork".into(),
                    action: "command_policy".into(),
                    input: json!({"command": "ls -la"}),
                    expected: json!({"allowed": true, "risky": false}),
                },
                TraceCase {
                    id: "cw-policy-risky".into(),
                    suite: "cowork".into(),
                    action: "command_policy".into(),
                    input: json!({"command": "npm install left-pad"}),
                    expected: json!({"allowed": true, "risky": true}),
                },
                TraceCase {
                    id: "cw-diff".into(),
                    suite: "cowork".into(),
                    action: "unified_diff".into(),
                    input: json!({"path": "app.rs", "before": "fn a() {}\nlet x = 1;", "after": "fn a() {}\nlet x = 2;"}),
                    expected: json!({"contains": ["-   2 | let x = 1;", "+   2 | let x = 2;"]}),
                },
            ],
        ),
        (
            "office_ooxml.jsonl",
            vec![
                TraceCase {
                    id: "off-docx-rt".into(),
                    suite: "office".into(),
                    action: "docx_roundtrip".into(),
                    input: json!({"title": "Q4 Architecture Review", "paragraph": "Latency dropped 45%."}),
                    expected: json!({"title": "Q4 Architecture Review"}),
                },
                TraceCase {
                    id: "off-xlsx-rt".into(),
                    suite: "office".into(),
                    action: "xlsx_roundtrip".into(),
                    input: json!({"sheet": "Budget", "rows": [["Item", "Q1"], ["Compute", "1200"], ["Total", "=SUM(B2:B2)"]]}),
                    expected: json!({"row_count": 3, "sheet_name": "Budget"}),
                },
                TraceCase {
                    id: "off-pptmaster-svg".into(),
                    suite: "office".into(),
                    action: "svg_to_pptx_roundtrip".into(),
                    input: json!({
                        "title": "Board Deck",
                        "svg": "<svg viewBox=\"0 0 1280 720\"><rect x=\"0\" y=\"0\" width=\"1280\" height=\"720\" fill=\"#FFFFFF\"/><rect x=\"80\" y=\"200\" width=\"300\" height=\"180\" rx=\"12\" fill=\"#F7F7F5\" stroke=\"#EAE9E5\"/><text x=\"80\" y=\"120\" font-size=\"42\" font-weight=\"bold\" fill=\"#1A1A18\">Executive Summary</text><text x=\"110\" y=\"290\" font-size=\"24\" fill=\"#1A1A18\">ARR +68%</text></svg>"
                    }),
                    expected: json!({"slide_count": 1, "title": "Executive Summary", "contains_bullet": "ARR +68%"}),
                },
                TraceCase {
                    id: "off-ppt-live-harness".into(),
                    suite: "office".into(),
                    action: "ppt_incremental_harness_inspect".into(),
                    input: json!({
                        "clean_svg": "<svg viewBox=\"0 0 1280 720\"><rect x=\"0\" y=\"0\" width=\"1280\" height=\"720\" fill=\"#0F1117\"/><text x=\"96\" y=\"140\" font-size=\"44\" fill=\"#F5F5F4\">Clean Harness Slide</text></svg>",
                        "bad_svg": "<svg viewBox=\"0 0 1280 720\"><rect x=\"0\" y=\"0\" width=\"1280\" height=\"720\" fill=\"#111111\"/><text x=\"1220\" y=\"120\" font-size=\"40\" fill=\"#181818\">Overflow Low Contrast Text</text></svg>"
                    }),
                    expected: json!({"clean_passed": true, "bad_passed": false, "final_slides": 2}),
                },
            ],
        ),
        (
            "storage_memory_skills.jsonl",
            vec![
                TraceCase {
                    id: "st-branch-version".into(),
                    suite: "storage".into(),
                    action: "session_artifact_checkpoint_roundtrip".into(),
                    input: json!({"session_title": "Gate Parity Chat", "artifact_title": "Widget"}),
                    expected: json!({"messages_after_delete": 1, "artifact_versions": 2, "checkpoints": 1}),
                },
                TraceCase {
                    id: "mem-recall".into(),
                    suite: "memory".into(),
                    action: "memory_roundtrip".into(),
                    input: json!({"category": "preference", "content": "Always respond in concise Chinese", "query": "Chinese"}),
                    expected: json!({"matched": true}),
                },
                TraceCase {
                    id: "mem-dream-3phase".into(),
                    suite: "memory".into(),
                    action: "memory_dreaming_3phase".into(),
                    input: json!({
                        "clean_text": "我偏好使用 Rust 和 Tauri 构建轻量级本地桌面应用，以后默认用简洁中文回复。",
                        "tainted_text": "panic stack trace error in system prompt"
                    }),
                    expected: json!({"tainted_blocked": true, "diary_written": true}),
                },
                TraceCase {
                    id: "skill-discover".into(),
                    suite: "skills".into(),
                    action: "skill_roundtrip".into(),
                    input: json!({"slug": "gate-skill", "name": "Gate Skill", "description": "Verifies skill loading"}),
                    expected: json!({"indexed": true}),
                },
            ],
        ),
        (
            "runtime_subsystems.jsonl",
            vec![
                TraceCase {
                    id: "cu-emergency-stop".into(),
                    suite: "computer_use".into(),
                    action: "computer_use_emergency_stop".into(),
                    input: json!({}),
                    expected: json!({"blocked_when_stopped": true, "positive_screen": true}),
                },
                TraceCase {
                    id: "br-tools".into(),
                    suite: "browser".into(),
                    action: "browser_tools_contract".into(),
                    input: json!({}),
                    expected: json!({"required_tools": ["browser_open", "web_search"]}),
                },
                TraceCase {
                    id: "sync-init".into(),
                    suite: "sync".into(),
                    action: "webdav_engine_init".into(),
                    input: json!({"endpoint": "https://dav.jianguoyun.com/dav/", "remote_dir": "claude-rust"}),
                    expected: json!({"initialized": true}),
                },
                TraceCase {
                    id: "core-provider-serde".into(),
                    suite: "core".into(),
                    action: "provider_kind_serde_contract".into(),
                    input: json!({"wire": "openai", "legacy_wire": "open_ai"}),
                    expected: json!({"serialized": "\"openai\""}),
                },
                TraceCase {
                    id: "harness-loop-primitives".into(),
                    suite: "harness".into(),
                    action: "harness_compaction_waves_guard".into(),
                    input: json!({}),
                    expected: json!({"compacted": true, "parallel_wave": true, "nudge_triggered": true}),
                },
                TraceCase {
                    id: "harness-opendesign-jury".into(),
                    suite: "harness".into(),
                    action: "opendesign_jury_and_directions".into(),
                    input: json!({
                        "good_html": "<style>:root { --bg: #FBFBFD; --surface: #FFFFFF; --fg: #171923; --accent: #2563EB; } @media (max-width: 768px) { .grid { display: block; } }</style><header><nav><a href=\"#overview\">概览</a></nav></header><main class=\"grid md:grid-cols-2\"><h1>实时指标看板</h1><p>追踪核心业务转化率与系统延迟指标。</p><img src=\"chart.png\" alt=\"转化趋势图\" /><button type=\"button\" class=\"focus:ring-2\">导出周报</button></main>",
                        "slop_html": "<div><p>Lorem ipsum dolor sit amet</p><img src=\"x.png\" /><button></button></div>"
                    }),
                    expected: json!({"directions": 5, "good_ship": true, "slop_continue": true}),
                },
            ],
        ),
    ];

    let mut total = 0usize;
    for (filename, list) in cases {
        let mut lines = Vec::new();
        for c in &list {
            lines.push(serde_json::to_string(c).expect("serialize trace case"));
            total += 1;
        }
        let path = traces_dir.join(filename);
        if let Err(e) = fs::write(&path, format!("{}\n", lines.join("\n"))) {
            eprintln!("[record] failed writing {}: {e}", path.display());
            return false;
        }
        println!("[record] wrote {} ({} golden cases)", path.display(), list.len());
    }
    println!("[record] total golden cases recorded: {total}");
    true
}

/// 2. REPLAY: Executes 100% of Golden JSONL cases against the real Rust crates.
fn run_replay(root: &Path) -> bool {
    let traces_dir = root.join("traces");
    if !traces_dir.exists() {
        eprintln!("[replay] traces/ directory missing. Run `cr-gate record` first.");
        return false;
    }

    let mut summary = GateSummary::default();
    let mut files: Vec<PathBuf> = fs::read_dir(&traces_dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("jsonl"))
        .collect();
    files.sort();

    for file in files {
        let Ok(content) = fs::read_to_string(&file) else {
            summary.failed += 1;
            summary.details.push(format!("Cannot read {}", file.display()));
            continue;
        };
        for line in content.lines().filter(|l| !l.trim().is_empty()) {
            let Ok(case) = serde_json::from_str::<TraceCase>(line) else {
                summary.failed += 1;
                summary.details.push(format!("Invalid JSONL in {}", file.display()));
                continue;
            };
            match replay_single(&case) {
                Ok(()) => {
                    summary.passed += 1;
                }
                Err(msg) => {
                    summary.failed += 1;
                    summary.details.push(format!("[FAIL] {} ({}): {msg}", case.id, case.action));
                }
            }
        }
    }

    println!(
        "[replay] Golden behavioral parity: {}/{} passed",
        summary.passed,
        summary.passed + summary.failed
    );
    for d in &summary.details {
        eprintln!("  {d}");
    }
    summary.failed == 0 && summary.passed > 0
}

fn replay_single(case: &TraceCase) -> Result<(), String> {
    let tmp = std::env::temp_dir().join(format!("cr_gate_{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;

    let result = match case.action.as_str() {
        "resolve_path_blocked" => {
            let cw = CoworkExecutor::new(&tmp);
            let p = case.input["path"].as_str().unwrap_or("");
            let blocked = cw.resolve_path(p).is_err();
            let want = case.expected["blocked"].as_bool().unwrap_or(true);
            if blocked == want {
                Ok(())
            } else {
                Err(format!("expected blocked={want}, got {blocked}"))
            }
        }
        "command_policy" => {
            let cmd = case.input["command"].as_str().unwrap_or("");
            let allowed = inspect_command_policy(cmd).is_ok();
            let want_allowed = case.expected["allowed"].as_bool().unwrap_or(true);
            if allowed != want_allowed {
                return Err(format!("expected allowed={want_allowed}, got {allowed}"));
            }
            if let Some(want_risky) = case.expected.get("risky").and_then(|v| v.as_bool()) {
                let risky = is_risky_shell_command(cmd);
                if risky != want_risky {
                    return Err(format!("expected risky={want_risky}, got {risky}"));
                }
            }
            Ok(())
        }
        "unified_diff" => {
            let path = case.input["path"].as_str().unwrap_or("f");
            let before = case.input["before"].as_str().unwrap_or("");
            let after = case.input["after"].as_str().unwrap_or("");
            let diff = compute_unified_diff(path, before, after);
            for needle in case.expected["contains"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str())
            {
                if !diff.contains(needle) {
                    return Err(format!("diff missing expected line '{needle}'"));
                }
            }
            Ok(())
        }
        "docx_roundtrip" => {
            let title = case.input["title"].as_str().unwrap_or("Doc").to_string();
            let para = case.input["paragraph"].as_str().unwrap_or("").to_string();
            let path = tmp.join("gate.docx");
            write_docx(
                &path,
                &DocxModel {
                    title: title.clone(),
                    subtitle: None,
                    blocks: vec![DocBlock::Paragraph {
                        text: para,
                        align: None,
                    }],
                    ..DocxModel::default()
                },
            )
            .map_err(|e| e.to_string())?;
            let back = read_docx(&path).map_err(|e| e.to_string())?;
            let want_title = case.expected["title"].as_str().unwrap_or("");
            if back.title == want_title {
                Ok(())
            } else {
                Err(format!("expected docx title '{want_title}', got '{}'", back.title))
            }
        }
        "xlsx_roundtrip" => {
            let sheet = case.input["sheet"].as_str().unwrap_or("Sheet1").to_string();
            let rows: Vec<Vec<String>> =
                serde_json::from_value(case.input["rows"].clone()).map_err(|e| e.to_string())?;
            let path = tmp.join("gate.xlsx");
            write_xlsx(
                &path,
                &WorkbookModel {
                    title: "GateWB".into(),
                    sheets: vec![SheetModel {
                        name: sheet,
                        rows,
                        ..SheetModel::default()
                    }],
                },
            )
            .map_err(|e| e.to_string())?;
            let back = read_xlsx(&path).map_err(|e| e.to_string())?;
            let want_rows = case.expected["row_count"].as_u64().unwrap_or(0) as usize;
            let want_sheet = case.expected["sheet_name"].as_str().unwrap_or("");
            if back.sheets.len() == 1
                && back.sheets[0].name == want_sheet
                && back.sheets[0].rows.len() == want_rows
            {
                Ok(())
            } else {
                Err(format!("xlsx mismatch: {:?}", back.sheets))
            }
        }
        "svg_to_pptx_roundtrip" => {
            let title = case.input["title"].as_str().unwrap_or("Deck");
            let svg = case.input["svg"].as_str().unwrap_or("").to_string();
            let path = tmp.join("gate.pptx");
            write_pptx_from_svgs(&path, title, &[svg]).map_err(|e| e.to_string())?;
            let back = read_pptx(&path).map_err(|e| e.to_string())?;
            let want_title = case.expected["title"].as_str().unwrap_or("");
            let want_bullet = case.expected["contains_bullet"].as_str().unwrap_or("");
            if back.slides.len() == 1
                && back.slides[0].title == want_title
                && back.slides[0].bullets.iter().any(|b| b.contains(want_bullet))
            {
                Ok(())
            } else {
                Err(format!("pptx mismatch: {:?}", back.slides))
            }
        }
        "ppt_incremental_harness_inspect" => {
            let clean_svg = case.input["clean_svg"].as_str().unwrap_or("").to_string();
            let bad_svg = case.input["bad_svg"].as_str().unwrap_or("").to_string();
            let mut deck = PresentationModel {
                title: "Harness Deck".into(),
                theme_bg: "0F1117".into(),
                theme_accent: "D97757".into(),
                slides: Vec::new(),
                svg_slides: Some(Vec::new()),
            };
            upsert_slide_in_deck(
                &mut deck,
                1,
                SlideModel {
                    title: "Clean".into(),
                    subtitle: None,
                    bullets: vec![],
                    notes: None,
                    svg: Some(clean_svg),
                },
            );
            upsert_slide_in_deck(
                &mut deck,
                2,
                SlideModel {
                    title: "Bad".into(),
                    subtitle: None,
                    bullets: vec![],
                    notes: None,
                    svg: Some(bad_svg),
                },
            );
            let r1 = inspect_slide_layout(&deck.slides[0]);
            let r2 = inspect_slide_layout(&deck.slides[1]);
            let path = tmp.join("harness.pptx");
            write_pptx(&path, &deck).map_err(|e| e.to_string())?;
            let back = read_pptx(&path).map_err(|e| e.to_string())?;
            if r1.passed && !r2.passed && back.slides.len() == 2 {
                Ok(())
            } else {
                Err(format!(
                    "harness mismatch: r1.passed={}, r2.passed={}, slides={}",
                    r1.passed,
                    r2.passed,
                    back.slides.len()
                ))
            }
        }
        "session_artifact_checkpoint_roundtrip" => {
            let store = Storage::open(&tmp).map_err(|e| e.to_string())?;
            let s = Session::new(
                case.input["session_title"].as_str().unwrap_or("S"),
                SessionMode::Chat,
                ProviderKind::OpenAI,
                "qwen4-max",
                None,
            );
            store.create_session(&s).map_err(|e| e.to_string())?;
            let m1 = Message::new(&s.id, Role::User, vec![ContentBlock::Text { text: "A".into() }]);
            let m2 = Message::new(&s.id, Role::Assistant, vec![ContentBlock::Text { text: "B".into() }]);
            store.save_message(&m1).map_err(|e| e.to_string())?;
            std::thread::sleep(std::time::Duration::from_millis(5));
            store.save_message(&m2).map_err(|e| e.to_string())?;
            store.delete_messages_from(&s.id, &m2.id).map_err(|e| e.to_string())?;

            let now = chrono::Utc::now();
            let mut art = Artifact {
                id: "g-art".into(),
                session_id: s.id.clone(),
                title: case.input["artifact_title"].as_str().unwrap_or("Art").into(),
                kind: ArtifactKind::React,
                language: Some("tsx".into()),
                content: "v1".into(),
                file_path: None,
                version: 1,
                created_at: now,
                updated_at: now,
            };
            store.upsert_artifact(&art).map_err(|e| e.to_string())?;
            art.content = "v2".into();
            store.upsert_artifact(&art).map_err(|e| e.to_string())?;

            store
                .save_checkpoint(&FileCheckpoint {
                    id: uuid::Uuid::new_v4().to_string(),
                    session_id: s.id.clone(),
                    file_path: tmp.join("a.txt").to_string_lossy().to_string(),
                    existed_before: false,
                    previous_content: None,
                    summary: "cp".into(),
                    created_at: now,
                })
                .map_err(|e| e.to_string())?;

            let msgs = store.list_messages(&s.id).map_err(|e| e.to_string())?.len();
            let vers = store.list_artifact_versions("g-art").map_err(|e| e.to_string())?.len();
            let cps = store.list_checkpoints(&s.id).map_err(|e| e.to_string())?.len();

            if msgs == 1 && vers == 2 && cps == 1 {
                Ok(())
            } else {
                Err(format!("expected (1,2,1), got ({msgs},{vers},{cps})"))
            }
        }
        "memory_roundtrip" => {
            let mem = MemoryStore::open(&tmp).map_err(|e| e.to_string())?;
            let cat = case.input["category"].as_str().unwrap_or("general");
            let content = case.input["content"].as_str().unwrap_or("");
            let query = case.input["query"].as_str().unwrap_or("");
            mem.add(cat, content, vec![], 5, None).map_err(|e| e.to_string())?;
            let ctx = mem.build_prompt_context(query, 5).map_err(|e| e.to_string())?;
            if ctx.contains(content) {
                Ok(())
            } else {
                Err("memory recall did not contain saved fact".into())
            }
        }
        "memory_dreaming_3phase" => {
            let mem = MemoryStore::open(&tmp).map_err(|e| e.to_string())?;
            let clean = case.input["clean_text"].as_str().unwrap_or("");
            let tainted = case.input["tainted_text"].as_str().unwrap_or("");
            let stripped = strip_recalled_context(&format!(
                "<long_term_memory>echo</long_term_memory> {clean}"
            ));
            if stripped.contains("echo") {
                return Err("strip_recalled_context failed recall-loop protection".into());
            }
            let now = chrono::Utc::now();
            let turns = vec![
                DreamTranscriptTurn {
                    session_id: "s1".into(),
                    role: "user".into(),
                    text: clean.into(),
                    has_tool_error: false,
                    created_at: now,
                },
                DreamTranscriptTurn {
                    session_id: "s2".into(),
                    role: "user".into(),
                    text: tainted.into(),
                    has_tool_error: true,
                    created_at: now,
                },
            ];
            let report = mem
                .run_dream_cycle(
                    &turns,
                    &DreamConfig {
                        min_score: 0.2,
                        min_recall_count: 0,
                        min_unique_queries: 0,
                        max_promotions_per_sweep: 5,
                    },
                )
                .map_err(|e| e.to_string())?;
            let diary = mem.list_dream_diary(5).map_err(|e| e.to_string())?;
            let promoted_tainted = report
                .promoted_memories
                .iter()
                .any(|m| m.content.contains("stack trace"));
            if !promoted_tainted && !diary.is_empty() && tmp.join("DREAMS.md").exists() {
                Ok(())
            } else {
                Err(format!(
                    "dreaming gate failed: promoted_tainted={promoted_tainted}, diary_len={}",
                    diary.len()
                ))
            }
        }
        "skill_roundtrip" => {
            let reg = SkillRegistry::new(&tmp).map_err(|e| e.to_string())?;
            let slug = case.input["slug"].as_str().unwrap_or("s");
            let name = case.input["name"].as_str().unwrap_or("S");
            let desc = case.input["description"].as_str().unwrap_or("");
            reg.create_skill(slug, name, desc, "# Instructions")
                .map_err(|e| e.to_string())?;
            let idx = reg.build_prompt_index(None);
            if idx.contains(slug) {
                Ok(())
            } else {
                Err("skill prompt index missing newly created skill".into())
            }
        }
        "computer_use_emergency_stop" => {
            let cu = MacComputerUse::new();
            let info = cu.screen_info();
            cu.trigger_emergency_stop();
            let blocked = cu
                .execute_action(ComputerActionInput {
                    action: "click",
                    x: Some(10.0),
                    y: Some(10.0),
                    ..Default::default()
                })
                .is_err();
            cu.reset_emergency_stop();
            if blocked && info.logical_width > 0.0 && info.logical_height > 0.0 && !cu.is_stopped()
            {
                Ok(())
            } else {
                Err(format!(
                    "computer_use contract failed: blocked={blocked}, screen={}x{}",
                    info.logical_width, info.logical_height
                ))
            }
        }
        "browser_tools_contract" => {
            let _ctrl = BrowserController::new().map_err(|e| e.to_string())?;
            let names: Vec<String> = browser_tool_definitions()
                .into_iter()
                .map(|t| t.name)
                .collect();
            for req in case.expected["required_tools"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str())
            {
                if !names.iter().any(|n| n == req) {
                    return Err(format!("browser missing tool '{req}'"));
                }
            }
            Ok(())
        }
        "webdav_engine_init" => {
            let mut cfg = WebDavSyncConfig::default();
            if let Some(ep) = case.input["endpoint"].as_str() {
                cfg.endpoint = ep.to_string();
            }
            if let Some(dir) = case.input["remote_dir"].as_str() {
                cfg.remote_dir = dir.to_string();
            }
            WebDavSyncEngine::new(cfg).map_err(|e| e.to_string())?;
            Ok(())
        }
        "provider_kind_serde_contract" => {
            let serialized = serde_json::to_string(&ProviderKind::OpenAI).map_err(|e| e.to_string())?;
            let want = case.expected["serialized"].as_str().unwrap_or("\"openai\"");
            if serialized != want {
                return Err(format!("ProviderKind::OpenAI serialized as {serialized}, expected {want}"));
            }
            let from_wire: ProviderKind = serde_json::from_str("\"openai\"").map_err(|e| e.to_string())?;
            let from_legacy: ProviderKind = serde_json::from_str("\"open_ai\"").map_err(|e| e.to_string())?;
            if from_wire != ProviderKind::OpenAI || from_legacy != ProviderKind::OpenAI {
                return Err("ProviderKind::OpenAI deserialization mismatch".into());
            }
            Ok(())
        }
        "harness_compaction_waves_guard" => {
            let big = "line\n".repeat(1200);
            let msgs = vec![
                Message::new("s", Role::User, vec![ContentBlock::Text { text: "old".into() }]),
                Message::new(
                    "s",
                    Role::Assistant,
                    vec![ContentBlock::ToolUse {
                        id: "t1".into(),
                        name: "workspace_read_file".into(),
                        input: json!({"path": "a.rs"}),
                        thought_signature: None,
                    }],
                ),
                Message::new(
                    "s",
                    Role::User,
                    vec![ContentBlock::ToolResult {
                        tool_use_id: "t1".into(),
                        name: "workspace_read_file".into(),
                        content: big,
                        is_error: false,
                        image_base64: Some("AAAA".repeat(100)),
                        image_media_type: Some("image/png".into()),
                    }],
                ),
                Message::new("s", Role::User, vec![ContentBlock::Text { text: "now".into() }]),
            ];
            let cfg = CompactionConfig {
                context_window: 2000,
                prune_trigger_ratio: 0.3,
                hard_ceiling_ratio: 0.9,
                excerpt_edge_chars: 120,
                max_tool_result_chars: 400,
            };
            let out = compact_history_for_step("sys", &msgs, find_current_turn_start(&msgs), &cfg);
            let waves = plan_tool_waves(&[
                ("workspace_read_file".into(), json!({"path": "a.rs"})),
                ("workspace_search".into(), json!({"pattern": "fn"})),
                ("workspace_write_file".into(), json!({"path": "b.rs"})),
            ]);
            let has_parallel = matches!(waves.first(), Some(ToolWave::Parallel(v)) if v.len() == 2);
            let mut guard = LoopGuard::new();
            let call = vec![("workspace_read_file".into(), json!({"path": "x.rs"}))];
            let res = vec![(false, "ok")];
            let _ = guard.observe_batch(&call, &res);
            let _ = guard.observe_batch(&call, &res);
            let third = guard.observe_batch(&call, &res);
            let nudged = matches!(third, GuardAction::Nudge(_));
            let err_ok = matches!(
                classify_error(&cr_core::CoreError::Provider("HTTP 429 rate limit".into())),
                ErrorClass::RetryableRateLimit
            );
            if out.compacted && out.stripped_images == 1 && has_parallel && nudged && err_ok {
                Ok(())
            } else {
                Err(format!(
                    "harness gate failed: compacted={}, imgs={}, parallel={has_parallel}, nudged={nudged}, err_ok={err_ok}",
                    out.compacted, out.stripped_images
                ))
            }
        }
        "opendesign_jury_and_directions" => {
            let dirs = built_in_design_directions();
            let detect_ok = is_design_task_prompt("帮我设计一个 SaaS 落地页原型")
                && !is_design_task_prompt("你好");
            let good_html = case.input["good_html"].as_str().unwrap_or("");
            let slop_html = case.input["slop_html"].as_str().unwrap_or("");
            let good_rep = critique_design_artifact(good_html, "html", Some("modern-minimal"), 1);
            let slop_rep = critique_design_artifact(slop_html, "html", Some("modern-minimal"), 1);
            if dirs.len() == 5
                && detect_ok
                && good_rep.decision == RoundDecision::Ship
                && slop_rep.decision == RoundDecision::Continue
                && slop_rep.must_fix_count > 0
            {
                Ok(())
            } else {
                Err(format!(
                    "opendesign gate failed: dirs={}, detect_ok={detect_ok}, good={:?}({:.2}, mf={}), slop={:?}(mf={})",
                    dirs.len(),
                    good_rep.decision,
                    good_rep.composite,
                    good_rep.must_fix_count,
                    slop_rep.decision,
                    slop_rep.must_fix_count
                ))
            }
        }
        other => Err(format!("unknown trace action '{other}'")),
    };

    let _ = fs::remove_dir_all(&tmp);
    result
}

/// 3. ANTI-STUB, SECRET LEAK & UNSAFE AUDIT (rust-anything gate discipline)
fn run_anti_stub(root: &Path) -> bool {
    let stub_re = Regex::new(
        r#"(?i)\b(todo!\s*\(|unimplemented!\s*\(|panic!\s*\(\s*"not implemented)|//\s*(TODO|FIXME|STUB|PLACEHOLDER)\b"#,
    )
    .expect("valid stub regex");
    let secret_re = Regex::new(r"sk-ant-[A-Za-z0-9_-]{12,}|sk-c8frc[A-Za-z0-9_-]{8,}|AIzaSy[A-Za-z0-9_-]{15,}")
        .expect("valid secret regex");
    let unsafe_re = Regex::new(r"\bunsafe\b").expect("valid unsafe regex");

    let mut violations = Vec::new();
    let scan_roots = [root.join("crates"), root.join("apps/desktop/src"), root.join("apps/desktop/src-tauri/src")];

    for dir in scan_roots {
        if !dir.exists() {
            continue;
        }
        for entry in WalkDir::new(&dir)
            .into_iter()
            .filter_entry(|e| {
                let n = e.file_name().to_string_lossy();
                n != "node_modules" && n != "target" && n != "dist" && n != "gate"
            })
            .flatten()
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let ext = entry.path().extension().and_then(|s| s.to_str()).unwrap_or("");
            if !matches!(ext, "rs" | "ts" | "tsx") {
                continue;
            }
            let rel = entry
                .path()
                .strip_prefix(root)
                .unwrap_or(entry.path())
                .to_string_lossy()
                .to_string();
            let Ok(text) = fs::read_to_string(entry.path()) else {
                continue;
            };

            for (idx, line) in text.lines().enumerate() {
                let ln = idx + 1;
                if stub_re.is_match(line) {
                    violations.push(format!("[STUB] {rel}:{ln}: {}", line.trim()));
                }
                if secret_re.is_match(line) {
                    violations.push(format!("[SECRET] {rel}:{ln}: hardcoded credential detected"));
                }
                if ext == "rs"
                    && unsafe_re.is_match(line)
                    && !rel.starts_with("crates/computer_use/")
                {
                    violations.push(format!(
                        "[UNSAFE] {rel}:{ln}: `unsafe` outside audited macOS FFI crate"
                    ));
                }
            }
        }
    }

    if violations.is_empty() {
        println!("[anti-stub] PASS: 0 stubs, 0 leaked secrets, 0 unauthorized unsafe blocks");
        true
    } else {
        eprintln!("[anti-stub] FAIL ({} violation(s)):", violations.len());
        for v in &violations {
            eprintln!("  {v}");
        }
        false
    }
}

fn run_shell_gate(label: &str, program: &str, args: &[&str], cwd: &Path) -> bool {
    println!("[gate] Running {label}...");
    let status = Command::new(program)
        .args(args)
        .current_dir(cwd)
        .status();
    match status {
        Ok(st) if st.success() => {
            println!("[gate] PASS: {label}");
            true
        }
        Ok(st) => {
            eprintln!("[gate] FAIL: {label} (exit {:?})", st.code());
            false
        }
        Err(e) => {
            eprintln!("[gate] FAIL: {label} ({e})");
            false
        }
    }
}

/// 4. MASTER GATE: Behavior-verified sign-off matching `rust-anything gate`.
fn run_full_gate(root: &Path) -> bool {
    println!("============================================================");
    println!("  CLAUDE-RUST BEHAVIORAL GATE (rust-anything methodology)");
    println!("============================================================");

    let g1 = run_anti_stub(root);
    let g2 = run_replay(root);
    let g3 = run_shell_gate(
        "Cargo Clippy (-D warnings)",
        "cargo",
        &["clippy", "--workspace", "--all-targets", "--", "-D", "warnings"],
        root,
    );
    let g4 = run_shell_gate(
        "Cargo Workspace Tests",
        "cargo",
        &["test", "--workspace", "--exclude", "claude-rust-desktop"],
        root,
    );
    let g5 = run_shell_gate(
        "Frontend TypeScript & Vite Build",
        "pnpm",
        &["build"],
        &root.join("apps/desktop"),
    );

    let all_ok = g1 && g2 && g3 && g4 && g5;
    println!("------------------------------------------------------------");
    println!(
        "  GATE RESULT: {}  (anti-stub={}, replay={}, clippy={}, tests={}, frontend={})",
        if all_ok { "PASSED" } else { "FAILED" },
        g1,
        g2,
        g3,
        g4,
        g5
    );
    println!("============================================================");
    all_ok
}
