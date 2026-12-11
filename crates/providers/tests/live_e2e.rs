use cr_browser::BrowserController;
use cr_core::{
    AppSettings, Artifact, ArtifactKind, ContentBlock, FileCheckpoint, Message, ProviderConfig,
    ProviderKind, Role, Session, SessionMode,
};
use cr_cowork::{
    compute_unified_diff, cowork_tool_definitions, detect_local_agent_clis, inspect_command_policy,
    is_risky_shell_command, CoworkExecutor,
};
use cr_memory::{memory_tool_definitions, MemoryStore};
use cr_office::{
    office_tool_definitions, read_docx, read_pptx, read_xlsx, write_docx, write_pptx,
    write_pptx_from_svgs, write_xlsx, DocxModel, PresentationModel, WorkbookModel,
};
use cr_providers::{CompletionRequest, StreamChunk, UnifiedRouter};
use cr_skills::SkillRegistry;
use cr_storage::Storage;
use serde_json::json;
use std::fs;
use tokio::sync::mpsc;

#[tokio::test]
async fn offline_full_stack_cowork_storage_memory_skills_office() {
    let dir = std::env::temp_dir().join(format!("cr_e2e_offline_{}", uuid::Uuid::new_v4()));
    let ws = dir.join("workspace");
    fs::create_dir_all(&ws).unwrap();

    // 1. Storage: session, messages, artifact versions v1->v2, branch delete, checkpoint rollback
    let storage = Storage::open(&dir).unwrap();
    let sess = Session::new(
        "E2E Session",
        SessionMode::Cowork,
        ProviderKind::OpenAI,
        "qwen4-max",
        Some(ws.to_string_lossy().to_string()),
    );
    storage.create_session(&sess).unwrap();

    let m1 = Message::new(&sess.id, Role::User, vec![ContentBlock::Text { text: "First".into() }]);
    let m2 = Message::new(&sess.id, Role::Assistant, vec![ContentBlock::Text { text: "Reply".into() }]);
    storage.save_message(&m1).unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    storage.save_message(&m2).unwrap();
    assert_eq!(storage.list_messages(&sess.id).unwrap().len(), 2);

    let removed = storage.delete_messages_from(&sess.id, &m2.id).unwrap();
    assert_eq!(removed, 1);
    assert_eq!(storage.list_messages(&sess.id).unwrap().len(), 1);

    let now = chrono::Utc::now();
    let mut art = Artifact {
        id: "art-1".into(),
        session_id: sess.id.clone(),
        title: "Counter".into(),
        kind: ArtifactKind::React,
        language: Some("tsx".into()),
        content: "export default function App(){ return <div>v1</div>; }".into(),
        file_path: None,
        version: 1,
        created_at: now,
        updated_at: now,
    };
    let v1 = storage.upsert_artifact(&art).unwrap();
    assert_eq!(v1.version, 1);
    art.content = "export default function App(){ return <div>v2</div>; }".into();
    let v2 = storage.upsert_artifact(&art).unwrap();
    assert_eq!(v2.version, 2);
    let versions = storage.list_artifact_versions("art-1").unwrap();
    assert_eq!(versions.len(), 2);

    // 2. Co-work executor + diff + path escape security + checkpoint
    let cowork = CoworkExecutor::new(&ws);
    cowork.write_file("notes.txt", "line1\nline2\n").unwrap();
    let prev = cowork.read_raw_optional("notes.txt").unwrap().unwrap();
    let cp = FileCheckpoint {
        id: uuid::Uuid::new_v4().to_string(),
        session_id: sess.id.clone(),
        file_path: ws.join("notes.txt").to_string_lossy().to_string(),
        existed_before: true,
        previous_content: Some(prev.clone()),
        summary: "Before edit".into(),
        created_at: chrono::Utc::now(),
    };
    storage.save_checkpoint(&cp).unwrap();
    assert_eq!(storage.list_checkpoints(&sess.id).unwrap().len(), 1);

    cowork.edit_file("notes.txt", "line2", "line2-edited").unwrap();
    let after = cowork.read_raw_optional("notes.txt").unwrap().unwrap();
    let diff = compute_unified_diff("notes.txt", &prev, &after);
    assert!(diff.contains("-   2 | line2"));
    assert!(diff.contains("+   2 | line2-edited"));

    assert!(cowork.resolve_path("../../etc/passwd").is_err());
    assert!(!is_risky_shell_command("ls -la"));
    assert!(is_risky_shell_command("rm -rf foo"));
    assert!(inspect_command_policy("rm -rf /").is_err());
    assert!(inspect_command_policy("echo safe").is_ok());
    let clis = detect_local_agent_clis();
    assert!(!clis.is_empty());

    let cmd_out = cowork.run_command("echo cowork-ok", 10).await.unwrap();
    assert!(cmd_out.contains("cowork-ok"));

    // 3. Memory + Skills
    let mem = MemoryStore::open(&dir).unwrap();
    mem.add("preference", "User prefers Rust and dark mode", vec!["rust".into()], 5, None)
        .unwrap();
    let ctx = mem.build_prompt_context("Rust", 5).unwrap();
    assert!(ctx.contains("User prefers Rust"));

    let skills = SkillRegistry::new(&dir).unwrap();
    skills
        .create_skill("custom-test", "Custom Test", "Test skill desc", "# Body")
        .unwrap();
    let idx = skills.build_prompt_index(Some(&ws));
    assert!(idx.contains("custom-test"));

    // 4. Browser init sanity
    let _browser = BrowserController::new().unwrap();

    let _ = fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn live_qwen4_max_streaming_thinking_and_multitool_loop() {
    let Ok(api_key) = std::env::var("TEST_OPENAI_API_KEY") else {
        // Skipped cleanly in offline CI unless TEST_OPENAI_API_KEY is supplied
        return;
    };
    let base_url = std::env::var("TEST_OPENAI_BASE_URL")
        .unwrap_or_else(|_| "https://api.openai.com/v1".into());
    let model = std::env::var("TEST_OPENAI_MODEL").unwrap_or_else(|_| "qwen4-max".into());

    let dir = std::env::temp_dir().join(format!("cr_live_qwen_{}", uuid::Uuid::new_v4()));
    let ws = dir.join("workspace");
    fs::create_dir_all(&ws).unwrap();

    let settings = AppSettings {
        openai: ProviderConfig {
            api_key,
            base_url: Some(base_url),
            custom_models: vec![model.clone()],
        },
        ..AppSettings::default()
    };
    let router = UnifiedRouter::new(settings);

    // Phase 1: Verify streaming text + thinking + usage
    let (tx, mut rx) = mpsc::unbounded_channel::<StreamChunk>();
    let req = CompletionRequest {
        provider: ProviderKind::OpenAI,
        model: model.clone(),
        system_prompt: "You are a concise assistant.".into(),
        messages: vec![Message::new(
            "s1",
            Role::User,
            vec![ContentBlock::Text {
                text: "What is 17 * 23? Answer with the exact number.".into(),
            }],
        )],
        tools: Vec::new(),
        max_tokens: 400,
        enable_thinking: true,
        thinking_budget: 1024,
    };
    let resp = router.stream_complete(&req, tx).await.expect("live qwen4-max stream");
    let mut text_chunks = 0usize;
    let mut thinking_chunks = 0usize;
    while let Ok(ch) = rx.try_recv() {
        match ch {
            StreamChunk::TextDelta(_) => text_chunks += 1,
            StreamChunk::ThinkingDelta(_) => thinking_chunks += 1,
            _ => {}
        }
    }
    let full_answer: String = resp
        .blocks
        .iter()
        .filter_map(|b| match b {
            ContentBlock::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert!(full_answer.contains("391"), "expected 391 in '{full_answer}'");
    assert!(text_chunks > 0, "expected streamed text deltas");
    assert!(resp.usage.input_tokens > 0 && resp.usage.output_tokens > 0);
    println!(
        "[LIVE VERIFY 1] qwen4-max streaming OK: text_chunks={text_chunks}, thinking_chunks={thinking_chunks}, in={}, out={}",
        resp.usage.input_tokens, resp.usage.output_tokens
    );

    // Phase 2: Multi-turn real tool calling (Co-work file + Excel + Word + PPT + Memory)
    let mut tools = cowork_tool_definitions();
    tools.extend(office_tool_definitions());
    tools.extend(memory_tool_definitions());

    let cowork = CoworkExecutor::new(&ws);
    let mem = MemoryStore::open(&dir).unwrap();

    let mut history = vec![Message::new(
        "s2",
        Role::User,
        vec![ContentBlock::Text {
            text: "Please perform these 3 tool actions right now:\n\
                   1. Use `workspace_write_file` to create `hello.txt` containing `Hello from qwen4-max`.\n\
                   2. Use `office_create_xlsx` to create `q4.xlsx` with title `Q4` and 1 sheet `Sales` having header `['Item','Amount']`, row `['Pro','100']`, row `['Team','250']`, row `['Total','=SUM(B2:B3)']`.\n\
                   3. Use `office_create_pptx_from_svgs` to create `pitch.pptx` with title `Claude Rust` and 1 SVG slide (`<svg viewBox='0 0 1280 720'>...</svg>`) containing a title text and a KPI card rect.\n\
                   4. Use `memory_save` to remember that my preferred language is Rust.\n\
                   Call the tools directly."
                .into(),
        }],
    )];

    let mut executed_tools = Vec::new();
    for _round in 0..4 {
        let (tx2, _rx2) = mpsc::unbounded_channel();
        let r = CompletionRequest {
            provider: ProviderKind::OpenAI,
            model: model.clone(),
            system_prompt: "You are Claude Rust Co-work. Execute requested tools accurately.".into(),
            messages: history.clone(),
            tools: tools.clone(),
            max_tokens: 1500,
            enable_thinking: true,
            thinking_budget: 1024,
        };
        let out = router.stream_complete(&r, tx2).await.expect("tool round");
        let calls: Vec<_> = out
            .blocks
            .iter()
            .filter_map(|b| match b {
                ContentBlock::ToolUse { id, name, input, .. } => {
                    Some((id.clone(), name.clone(), input.clone()))
                }
                _ => None,
            })
            .collect();

        history.push(Message::new("s2", Role::Assistant, out.blocks));
        if calls.is_empty() {
            break;
        }

        let mut results = Vec::new();
        for (id, name, input) in calls {
            executed_tools.push(name.clone());
            let res_str = match name.as_str() {
                "workspace_write_file" => {
                    let p = input["path"].as_str().unwrap_or("hello.txt");
                    let c = input["content"].as_str().unwrap_or("");
                    cowork.write_file(p, c).unwrap()
                }
                "office_create_xlsx" => {
                    let f = input["filename"].as_str().unwrap_or("q4.xlsx").to_string();
                    let wb: WorkbookModel = serde_json::from_value(input).unwrap();
                    write_xlsx(ws.join(&f), &wb).unwrap();
                    format!("Created {f}")
                }
                "office_create_docx" => {
                    let f = input["filename"].as_str().unwrap_or("doc.docx").to_string();
                    let doc: DocxModel = serde_json::from_value(input).unwrap();
                    write_docx(ws.join(&f), &doc).unwrap();
                    let _ = read_docx(ws.join(&f)).unwrap();
                    format!("Created {f}")
                }
                "office_create_pptx" => {
                    let f = input["filename"].as_str().unwrap_or("deck.pptx").to_string();
                    let deck: PresentationModel = serde_json::from_value(input).unwrap();
                    write_pptx(ws.join(&f), &deck).unwrap();
                    let _ = read_pptx(ws.join(&f)).unwrap();
                    format!("Created {f}")
                }
                "office_create_pptx_from_svgs" => {
                    let f = input["filename"].as_str().unwrap_or("pitch.pptx").to_string();
                    let title = input["title"].as_str().unwrap_or("Pitch").to_string();
                    let svgs: Vec<String> = input["svg_slides"]
                        .as_array()
                        .map(|a| {
                            a.iter()
                                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                                .collect()
                        })
                        .unwrap_or_default();
                    write_pptx_from_svgs(ws.join(&f), &title, &svgs).unwrap();
                    let parsed = read_pptx(ws.join(&f)).unwrap();
                    assert!(!parsed.slides.is_empty());
                    format!("Compiled {} SVG slide(s) into {f}", svgs.len())
                }
                "memory_save" => {
                    let c = input["content"].as_str().unwrap_or("Rust");
                    mem.add("preference", c, vec![], 4, Some("s2".into())).unwrap();
                    "Saved memory".into()
                }
                other => json!({"ok": true, "tool": other}).to_string(),
            };
            results.push(ContentBlock::ToolResult {
                tool_use_id: id,
                name,
                content: res_str,
                is_error: false,
                image_base64: None,
                image_media_type: None,
            });
        }
        history.push(Message::new("s2", Role::User, results));
    }

    println!("[LIVE VERIFY 2] Executed tools via qwen4-max: {:?}", executed_tools);
    assert!(
        ws.join("hello.txt").exists(),
        "expected workspace_write_file to create hello.txt"
    );
    assert!(
        ws.join("q4.xlsx").exists(),
        "expected office_create_xlsx to create q4.xlsx"
    );
    let read_wb = read_xlsx(ws.join("q4.xlsx")).unwrap();
    assert!(!read_wb.sheets.is_empty());
    assert!(
        ws.join("pitch.pptx").exists(),
        "expected office_create_pptx_from_svgs to compile pitch.pptx"
    );
    let read_deck = read_pptx(ws.join("pitch.pptx")).unwrap();
    assert!(!read_deck.slides.is_empty());
    assert!(
        !mem.list().unwrap().is_empty(),
        "expected memory_save to persist memory"
    );

    let _ = fs::remove_dir_all(&dir);
}
