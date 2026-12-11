use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

/// Default per-session ring buffer capacity for recorded trajectory events.
pub const MAX_EVENTS_PER_SESSION: usize = 500;

/// Lifecycle event kinds forming a DSH-style turn-enclosure execution trajectory.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrajectoryKind {
    TurnStart,
    StepStart,
    ContextCompacted,
    RetryScheduled,
    SteeringInjected,
    ToolWavePlanned,
    DoomLoopNudge,
    StepEnd,
    TurnEnd,
}

/// One structured execution trajectory entry belonging to a session turn/step.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrajectoryEvent {
    pub seq: u64,
    pub session_id: String,
    pub turn: u32,
    pub step: u32,
    pub kind: TrajectoryKind,
    pub summary: String,
    pub meta: Value,
    pub timestamp: DateTime<Utc>,
}

#[derive(Debug, Default)]
struct SessionLog {
    next_seq: u64,
    last_turn: u32,
    events: VecDeque<TrajectoryEvent>,
}

/// Thread-safe, per-session bounded ring buffer recording turn and step execution trajectories.
#[derive(Debug, Clone)]
pub struct TrajectoryStore {
    max_events_per_session: usize,
    sessions: Arc<Mutex<HashMap<String, SessionLog>>>,
}

impl Default for TrajectoryStore {
    fn default() -> Self {
        Self::new()
    }
}

impl TrajectoryStore {
    /// Creates a `TrajectoryStore` retaining up to `MAX_EVENTS_PER_SESSION` (500) events per session.
    pub fn new() -> Self {
        Self::with_max_events(MAX_EVENTS_PER_SESSION)
    }

    /// Creates a `TrajectoryStore` with a custom per-session ring buffer bound (minimum 1).
    pub fn with_max_events(max_events_per_session: usize) -> Self {
        Self {
            max_events_per_session: max_events_per_session.max(1),
            sessions: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Allocates and returns the next monotonically increasing 1-based turn number for `session_id`.
    pub fn next_turn_number(&self, session_id: &str) -> u32 {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let log = guard.entry(session_id.to_string()).or_default();
        log.last_turn = log.last_turn.saturating_add(1);
        log.last_turn
    }

    /// Appends a new trajectory event to `session_id`'s bounded ring buffer and returns it.
    pub fn record(
        &self,
        session_id: &str,
        turn: u32,
        step: u32,
        kind: TrajectoryKind,
        summary: impl Into<String>,
        meta: Value,
    ) -> TrajectoryEvent {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let log = guard.entry(session_id.to_string()).or_default();
        log.next_seq = log.next_seq.saturating_add(1);
        if turn > log.last_turn {
            log.last_turn = turn;
        }
        let event = TrajectoryEvent {
            seq: log.next_seq,
            session_id: session_id.to_string(),
            turn,
            step,
            kind,
            summary: summary.into(),
            meta,
            timestamp: Utc::now(),
        };
        if log.events.len() >= self.max_events_per_session {
            log.events.pop_front();
        }
        log.events.push_back(event.clone());
        event
    }

    /// Lists recorded events for `session_id` in chronological order.
    /// When `limit` is `Some(n)`, returns at most the latest `n` events.
    pub fn list(&self, session_id: &str, limit: Option<usize>) -> Vec<TrajectoryEvent> {
        let guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let Some(log) = guard.get(session_id) else {
            return Vec::new();
        };
        let len = log.events.len();
        let skip = match limit {
            Some(n) if n < len => len - n,
            Some(_) | None => 0,
        };
        log.events.iter().skip(skip).cloned().collect()
    }

    /// Clears all trajectory state and turn counters for `session_id`.
    pub fn clear(&self, session_id: &str) {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(session_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn turn_enclosure_and_monotonic_sequence_numbers() {
        let store = TrajectoryStore::new();
        let cloned = store.clone();

        let t1 = store.next_turn_number("s1");
        assert_eq!(t1, 1);

        let e1 = store.record("s1", t1, 0, TrajectoryKind::TurnStart, "Turn 1 start", json!({}));
        let e2 = cloned.record("s1", t1, 1, TrajectoryKind::StepStart, "Step 1 start", json!({}));
        let e3 = store.record(
            "s1",
            t1,
            1,
            TrajectoryKind::ToolWavePlanned,
            "1 parallel wave",
            json!({"waves": 1}),
        );
        let e4 = store.record("s1", t1, 1, TrajectoryKind::StepEnd, "Step 1 end", json!({}));
        let e5 = store.record("s1", t1, 1, TrajectoryKind::TurnEnd, "Turn 1 done", json!({}));

        assert_eq!([e1.seq, e2.seq, e3.seq, e4.seq, e5.seq], [1, 2, 3, 4, 5]);
        assert_eq!(store.next_turn_number("s1"), 2);
        assert_eq!(store.next_turn_number("s2"), 1);

        let all = store.list("s1", None);
        assert_eq!(all.len(), 5);
        assert_eq!(all[0].kind, TrajectoryKind::TurnStart);
        assert_eq!(all[4].kind, TrajectoryKind::TurnEnd);

        let last_two = store.list("s1", Some(2));
        assert_eq!(last_two.len(), 2);
        assert_eq!(last_two[0].seq, 4);
        assert_eq!(last_two[1].seq, 5);
    }

    #[test]
    fn ring_buffer_enforces_500_event_bound_and_clear_resets() {
        let store = TrajectoryStore::new();
        for i in 1..=540u32 {
            store.record(
                "s-bound",
                1,
                i,
                TrajectoryKind::StepStart,
                format!("step {i}"),
                json!({"i": i}),
            );
        }

        let events = store.list("s-bound", None);
        assert_eq!(events.len(), MAX_EVENTS_PER_SESSION);
        assert_eq!(events.first().unwrap().seq, 41);
        assert_eq!(events.last().unwrap().seq, 540);

        store.clear("s-bound");
        assert!(store.list("s-bound", None).is_empty());
        assert_eq!(store.next_turn_number("s-bound"), 1);
    }

    #[test]
    fn trajectory_store_is_send_sync_clone_and_event_serializes_cleanly() {
        fn assert_traits<T: Clone + Send + Sync + 'static>() {}
        assert_traits::<TrajectoryStore>();

        let store = TrajectoryStore::new();
        let ev = store.record(
            "s-serde",
            3,
            2,
            TrajectoryKind::DoomLoopNudge,
            "nudged model",
            json!({"repeats": 3}),
        );
        // Next turn number must advance beyond any explicitly recorded turn.
        assert_eq!(store.next_turn_number("s-serde"), 4);

        let encoded = serde_json::to_string(&ev).expect("serialize trajectory event");
        let decoded: TrajectoryEvent =
            serde_json::from_str(&encoded).expect("deserialize trajectory event");
        assert_eq!(decoded, ev);
    }
}
