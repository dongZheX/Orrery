use chrono::Utc;
pub use cr_core::{TrajectoryEvent, TrajectoryKind};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

/// Default per-session ring buffer capacity for recorded trajectory events.
pub const MAX_EVENTS_PER_SESSION: usize = 500;

/// Optional durable persistence backend for [`TrajectoryStore`].
pub trait TrajectoryPersistence: Send + Sync {
    fn load_events(&self, session_id: &str) -> Vec<TrajectoryEvent>;
    fn save_event(&self, event: &TrajectoryEvent);
    fn clear_events(&self, session_id: &str);
}

#[derive(Debug, Default)]
struct SessionLog {
    next_seq: u64,
    last_turn: u32,
    hydrated: bool,
    events: VecDeque<TrajectoryEvent>,
}

/// Thread-safe, per-session bounded ring buffer recording turn and step execution trajectories,
/// optionally backed by durable SQLite persistence so restarts and cloud sync preserve full history.
#[derive(Clone)]
pub struct TrajectoryStore {
    max_events_per_session: usize,
    sessions: Arc<Mutex<HashMap<String, SessionLog>>>,
    persistence: Option<Arc<dyn TrajectoryPersistence>>,
}

impl std::fmt::Debug for TrajectoryStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TrajectoryStore")
            .field("max_events_per_session", &self.max_events_per_session)
            .field("persistent", &self.persistence.is_some())
            .finish()
    }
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
            persistence: None,
        }
    }

    /// Creates a `TrajectoryStore` backed by a durable persistence implementation.
    pub fn with_persistence(
        max_events_per_session: usize,
        persistence: Arc<dyn TrajectoryPersistence>,
    ) -> Self {
        Self {
            max_events_per_session: max_events_per_session.max(1),
            sessions: Arc::new(Mutex::new(HashMap::new())),
            persistence: Some(persistence),
        }
    }

    fn ensure_hydrated(&self, guard: &mut HashMap<String, SessionLog>, session_id: &str) {
        if guard.get(session_id).is_some_and(|l| l.hydrated) {
            return;
        }
        let loaded = self
            .persistence
            .as_ref()
            .map(|p| p.load_events(session_id))
            .unwrap_or_default();
        let log = guard.entry(session_id.to_string()).or_default();
        if !log.hydrated {
            for ev in loaded {
                if ev.seq > log.next_seq {
                    log.next_seq = ev.seq;
                }
                if ev.turn > log.last_turn {
                    log.last_turn = ev.turn;
                }
                if log.events.len() >= self.max_events_per_session {
                    log.events.pop_front();
                }
                log.events.push_back(ev);
            }
            log.hydrated = true;
        }
    }

    /// Drops cached in-memory trajectory logs so subsequent reads re-hydrate from durable storage
    /// (e.g., after a cloud sync merges remote trajectory events).
    pub fn invalidate_cache(&self, session_id: Option<&str>) {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        match session_id {
            Some(sid) => {
                guard.remove(sid);
            }
            None => {
                guard.clear();
            }
        }
    }

    /// Allocates and returns the next monotonically increasing 1-based turn number for `session_id`.
    pub fn next_turn_number(&self, session_id: &str) -> u32 {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        self.ensure_hydrated(&mut guard, session_id);
        let log = guard.entry(session_id.to_string()).or_default();
        log.last_turn = log.last_turn.saturating_add(1);
        log.last_turn
    }

    /// Appends a new trajectory event to `session_id`'s bounded ring buffer (and durable backend if configured).
    pub fn record(
        &self,
        session_id: &str,
        turn: u32,
        step: u32,
        kind: TrajectoryKind,
        summary: impl Into<String>,
        meta: Value,
    ) -> TrajectoryEvent {
        let event = {
            let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            self.ensure_hydrated(&mut guard, session_id);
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
        };
        if let Some(p) = &self.persistence {
            p.save_event(&event);
        }
        event
    }

    /// Lists recorded events for `session_id` in chronological order.
    /// When `limit` is `Some(n)`, returns at most the latest `n` events.
    pub fn list(&self, session_id: &str, limit: Option<usize>) -> Vec<TrajectoryEvent> {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        self.ensure_hydrated(&mut guard, session_id);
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
        {
            let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            guard.remove(session_id);
        }
        if let Some(p) = &self.persistence {
            p.clear_events(session_id);
        }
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

    #[test]
    fn persistent_trajectory_hydrates_across_restart_and_invalidates_cache() {
        #[derive(Default)]
        struct MemBackend {
            events: Mutex<HashMap<String, Vec<TrajectoryEvent>>>,
        }
        impl TrajectoryPersistence for MemBackend {
            fn load_events(&self, session_id: &str) -> Vec<TrajectoryEvent> {
                self.events
                    .lock()
                    .unwrap()
                    .get(session_id)
                    .cloned()
                    .unwrap_or_default()
            }
            fn save_event(&self, event: &TrajectoryEvent) {
                self.events
                    .lock()
                    .unwrap()
                    .entry(event.session_id.clone())
                    .or_default()
                    .push(event.clone());
            }
            fn clear_events(&self, session_id: &str) {
                self.events.lock().unwrap().remove(session_id);
            }
        }

        let backend = Arc::new(MemBackend::default());
        let store_a = TrajectoryStore::with_persistence(500, backend.clone());
        let t1 = store_a.next_turn_number("s-persist");
        assert_eq!(t1, 1);
        store_a.record(
            "s-persist",
            t1,
            0,
            TrajectoryKind::TurnStart,
            "Turn 1 start",
            json!({}),
        );
        store_a.record(
            "s-persist",
            t1,
            1,
            TrajectoryKind::TurnEnd,
            "Turn 1 end",
            json!({}),
        );

        // Simulate app restart with a fresh TrajectoryStore backed by the same durable store
        let store_b = TrajectoryStore::with_persistence(500, backend.clone());
        let restored = store_b.list("s-persist", None);
        assert_eq!(restored.len(), 2);
        assert_eq!(restored[1].seq, 2);
        // Turn and seq counters continue monotonically across restarts!
        assert_eq!(store_b.next_turn_number("s-persist"), 2);
        let ev3 = store_b.record(
            "s-persist",
            2,
            0,
            TrajectoryKind::TurnStart,
            "Turn 2 start",
            json!({}),
        );
        assert_eq!(ev3.seq, 3);

        // Invalidating cache re-hydrates external writes (e.g. cloud sync)
        store_a.invalidate_cache(None);
        assert_eq!(store_a.list("s-persist", None).len(), 3);
    }
}
