//! The current prompt owns the ordered output and single-use tool tickets.
use crate::wire::emit;
use serde_json::json;
use std::sync::{Arc, Mutex};
use tokio::sync::{oneshot, watch};
use uuid::Uuid;

#[derive(Default, Clone)]
pub struct TurnStream(Arc<Mutex<Scope>>);

#[derive(Default)]
struct Scope {
    turn: Option<u64>,
    count: u64,
    waiting: Option<(String, oneshot::Sender<bool>)>,
    denied: Option<watch::Sender<bool>>,
}

impl Scope {
    // Number and write under the same lock as cancellation and completion.
    fn send(&mut self, mut frame: serde_json::Value) -> bool {
        let Some(turn) = self.turn else { return false };
        self.count += 1;
        frame["turn"] = json!(turn);
        frame["seq"] = json!(self.count);
        emit(frame)
    }
}

impl TurnStream {
    pub fn begin(&self, turn: u64) -> watch::Receiver<bool> {
        let (tx, rx) = watch::channel(false);
        *self.0.lock().unwrap() = Scope {
            turn: Some(turn),
            count: 0,
            waiting: None,
            denied: Some(tx),
        };
        rx
    }
    pub fn stop(&self) {
        let mut scope = self.0.lock().unwrap();
        scope.turn = None;
        scope.waiting = None;
    }

    pub fn finish(&self, context: Option<(u64, u64)>) -> u64 {
        let mut scope = self.0.lock().unwrap();
        if let Some((used, size)) = context
            && size > 0
            && used <= 9_007_199_254_740_991
            && size <= 9_007_199_254_740_991
        {
            scope.send(
                json!({"event":"update","update":{"type":"usage_update","used":used,"size":size}}),
            );
        }
        std::mem::take(&mut *scope).count
    }

    pub fn message(&self, text: &str, summary: bool) {
        if text.is_empty() {
            return;
        }
        let role = if summary { "thought" } else { "agent" };
        self.0.lock().unwrap().send(json!({"event":"update",
            "update":{"type":"message_delta","role":role,"text":text}}));
    }

    pub fn activity(&self) {
        self.0
            .lock()
            .unwrap()
            .send(json!({"event":"update","update":{"type":"tool_call"}}));
    }
    pub fn block_tool(&self) {
        if let Some(denied) = &self.0.lock().unwrap().denied {
            denied.send_replace(true);
        }
    }
    pub async fn ask(&self, tool: String) -> bool {
        self.request(json!({"event":"approval","tool":tool})).await
    }
    pub async fn request(&self, mut frame: serde_json::Value) -> bool {
        let ticket = Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        {
            let mut scope = self.0.lock().unwrap();
            if scope.turn.is_none() || scope.waiting.is_some() {
                return false;
            }
            frame["ticket"] = json!(ticket);
            if !scope.send(frame) {
                return false;
            }
            scope.waiting = Some((ticket, tx));
        }
        rx.await.unwrap_or(false)
    }
    pub fn answer(&self, ticket: &str, allow: bool) -> bool {
        let mut scope = self.0.lock().unwrap();
        if !matches!(&scope.waiting,Some((id,_)) if id==ticket) {
            return false;
        }
        scope
            .waiting
            .take()
            .is_some_and(|(_, tx)| tx.send(allow).is_ok())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stopped_turn_rejects_late_output_and_closes_approval() {
        let stream = TurnStream::default();
        let _denied = stream.begin(7);
        let (tx, mut rx) = oneshot::channel();
        stream.0.lock().unwrap().waiting = Some(("pending".into(), tx));
        stream.stop();
        assert_eq!(rx.try_recv(), Err(oneshot::error::TryRecvError::Closed));
        assert!(!stream.answer("pending", true));
        stream.message("late", false);
        stream.activity();
        assert_eq!(stream.finish(Some((1, 50))), 0);
    }

    #[test]
    fn unusable_context_never_creates_a_frame() {
        let stream = TurnStream::default();
        for invalid in [(1, 0), (u64::MAX, 10), (42, u64::MAX)] {
            let _denied = stream.begin(1);
            stream.message("", false);
            assert_eq!(stream.finish(Some(invalid)), 0);
        }
    }
}
