//! Production Agent Loop Harness Primitives (`cr-harness`).
//!
//! Synthesizes core agent loop building blocks:
//! - `compaction`: Zero-LLM proactive context pruning & hard-ceiling exchange folding
//! - `inbox`: Step-boundary steering and next-turn follow-up input queue
//! - `retry`: Structured error taxonomy and exponential backoff policy
//! - `guard`: Doom-loop and consecutive-error stagnation circuit breaker
//! - `scheduler`: Parallel read-only vs serial mutating tool wave planner
//! - `trajectory`: Bounded per-session turn-enclosure execution trajectory store
//! - `design`: OpenDesign direction library, Slim Charter v2 prompt directive, and 4-panelist Design Jury

pub mod compaction;
pub mod design;
pub mod guard;
pub mod inbox;
pub mod retry;
pub mod scheduler;
pub mod trajectory;

pub use compaction::{
    compact_history_for_step, estimate_messages_tokens, estimate_text_tokens,
    find_current_turn_start, CompactionConfig, CompactionOutcome,
};
pub use design::{
    build_design_harness_directive, built_in_design_directions, compute_composite_score,
    critique_design_artifact, decide_round, design_tool_definitions,
    detect_design_direction_in_text, find_design_direction, is_design_task_prompt, parse_hex_rgb,
    select_best_critique_round, wcag_contrast_ratio, CritiqueSeverity, DesignCritiqueIssue,
    DesignCritiqueReport, DesignDirection, DesignPalette, PanelistRole, PanelistScore,
    RoundDecision, CRITIQUE_WEIGHT_A11Y, CRITIQUE_WEIGHT_BRAND, CRITIQUE_WEIGHT_COPY,
    CRITIQUE_WEIGHT_CRITIC, DEFAULT_CRITIQUE_THRESHOLD,
};
pub use guard::{GuardAction, LoopGuard};
pub use inbox::{InboxTarget, QueuedInput, SessionInbox};
pub use retry::{classify_error, ErrorClass, RetryPolicy};
pub use scheduler::{is_parallel_safe_tool, plan_tool_waves, ToolWave};
pub use trajectory::{
    TrajectoryEvent, TrajectoryKind, TrajectoryPersistence, TrajectoryStore, MAX_EVENTS_PER_SESSION,
};
