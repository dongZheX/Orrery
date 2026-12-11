use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use uuid::Uuid;

/// Delivery boundary for queued user input while a session turn is running.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InboxTarget {
    /// Delivered at the very next step boundary inside the currently running turn.
    NextStep,
    /// Delivered as a brand-new turn after the active turn finishes.
    NextTurn,
}

/// A queued user steering or follow-up message awaiting delivery by the agent driver.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueuedInput {
    pub id: String,
    pub text: String,
    pub attachments: Vec<(String, String)>,
    pub target: InboxTarget,
    pub queued_at: DateTime<Utc>,
}

/// Thread-safe per-session inbox supporting DSH-style step-boundary steering and next-turn follow-ups.
#[derive(Debug, Clone, Default)]
pub struct SessionInbox {
    queues: Arc<Mutex<HashMap<String, Vec<QueuedInput>>>>,
}

impl SessionInbox {
    pub fn new() -> Self {
        Self::default()
    }

    fn enqueue(
        &self,
        session_id: &str,
        text: String,
        attachments: Vec<(String, String)>,
        target: InboxTarget,
    ) -> QueuedInput {
        let item = QueuedInput {
            id: Uuid::new_v4().to_string(),
            text,
            attachments,
            target,
            queued_at: Utc::now(),
        };
        let mut guard = self.queues.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .entry(session_id.to_string())
            .or_default()
            .push(item.clone());
        item
    }

    /// Enqueues steering input to be injected at the very next step boundary of the active turn.
    pub fn enqueue_steer(
        &self,
        session_id: &str,
        text: String,
        attachments: Vec<(String, String)>,
    ) -> QueuedInput {
        self.enqueue(session_id, text, attachments, InboxTarget::NextStep)
    }

    /// Enqueues follow-up input to start the next turn once the current turn finishes.
    pub fn enqueue_followup(
        &self,
        session_id: &str,
        text: String,
        attachments: Vec<(String, String)>,
    ) -> QueuedInput {
        self.enqueue(session_id, text, attachments, InboxTarget::NextTurn)
    }

    fn claim_target(&self, session_id: &str, target: InboxTarget) -> Vec<QueuedInput> {
        let mut guard = self.queues.lock().unwrap_or_else(|e| e.into_inner());
        let Some(queue) = guard.get_mut(session_id) else {
            return Vec::new();
        };

        let mut claimed = Vec::new();
        let mut remaining = Vec::with_capacity(queue.len());
        for item in queue.drain(..) {
            if item.target == target {
                claimed.push(item);
            } else {
                remaining.push(item);
            }
        }

        if remaining.is_empty() {
            guard.remove(session_id);
        } else {
            *queue = remaining;
        }
        claimed
    }

    /// Claims all pending `NextStep` steering inputs for `session_id` in FIFO order.
    pub fn claim_next_step(&self, session_id: &str) -> Vec<QueuedInput> {
        self.claim_target(session_id, InboxTarget::NextStep)
    }

    /// Claims all pending `NextTurn` follow-up inputs for `session_id` in FIFO order.
    pub fn claim_next_turn(&self, session_id: &str) -> Vec<QueuedInput> {
        self.claim_target(session_id, InboxTarget::NextTurn)
    }

    /// Returns total pending inputs (both `NextStep` and `NextTurn`) for `session_id`.
    pub fn pending_count(&self, session_id: &str) -> usize {
        let guard = self.queues.lock().unwrap_or_else(|e| e.into_inner());
        guard.get(session_id).map_or(0, Vec::len)
    }

    /// Discards all pending queued inputs for `session_id`.
    pub fn clear(&self, session_id: &str) {
        let mut guard = self.queues.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(session_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steer_and_followup_isolate_and_preserve_fifo_order() {
        let inbox = SessionInbox::new();
        let cloned = inbox.clone();

        let f1 = inbox.enqueue_followup("s1", "followup 1".into(), vec![]);
        let s1 = cloned.enqueue_steer(
            "s1",
            "steer 1".into(),
            vec![("image/png".into(), "base64data".into())],
        );
        let f2 = inbox.enqueue_followup("s1", "followup 2".into(), vec![]);
        let s2 = inbox.enqueue_steer("s1", "steer 2".into(), vec![]);
        let _other = inbox.enqueue_steer("s2", "other session".into(), vec![]);

        assert_eq!(f1.target, InboxTarget::NextTurn);
        assert_eq!(s1.target, InboxTarget::NextStep);
        assert_eq!(inbox.pending_count("s1"), 4);
        assert_eq!(inbox.pending_count("s2"), 1);

        let claimed_steps = inbox.claim_next_step("s1");
        assert_eq!(claimed_steps.len(), 2);
        assert_eq!(claimed_steps[0].id, s1.id);
        assert_eq!(claimed_steps[0].attachments.len(), 1);
        assert_eq!(claimed_steps[1].id, s2.id);
        assert_eq!(inbox.pending_count("s1"), 2);

        // Second claim_next_step is empty while followups stay queued
        assert!(inbox.claim_next_step("s1").is_empty());

        let claimed_turns = inbox.claim_next_turn("s1");
        assert_eq!(claimed_turns.len(), 2);
        assert_eq!(claimed_turns[0].id, f1.id);
        assert_eq!(claimed_turns[1].id, f2.id);
        assert_eq!(inbox.pending_count("s1"), 0);
        assert_eq!(inbox.pending_count("s2"), 1);
    }

    #[test]
    fn clear_removes_all_pending_for_target_session_only() {
        let inbox = SessionInbox::new();
        inbox.enqueue_steer("s1", "stop".into(), vec![]);
        inbox.enqueue_followup("s1", "next".into(), vec![]);
        inbox.enqueue_followup("s2", "keep".into(), vec![]);

        inbox.clear("s1");
        assert_eq!(inbox.pending_count("s1"), 0);
        assert!(inbox.claim_next_step("s1").is_empty());
        assert!(inbox.claim_next_turn("s1").is_empty());
        assert_eq!(inbox.pending_count("s2"), 1);
    }

    #[test]
    fn inbox_is_send_sync_clone_for_shared_app_state() {
        fn assert_traits<T: Clone + Send + Sync + 'static>() {}
        assert_traits::<SessionInbox>();
    }
}
