//! Native tool tickets are single-use and cannot outlive the prompt that issued them.
use crate::wire::emit;
use serde_json::json;
use std::sync::{Arc, Mutex};
use tokio::sync::{oneshot, watch};
use uuid::Uuid;

#[derive(Default, Clone)]
pub struct Approvals(Arc<Mutex<Scope>>);

#[derive(Default)]
struct Scope {
    turn: Option<u64>,
    waiting: Option<(String, oneshot::Sender<bool>)>,
    denied: Option<watch::Sender<bool>>,
}

impl Approvals {
    pub fn begin(&self, turn: u64) -> watch::Receiver<bool> {
        let (tx, rx) = watch::channel(false);
        *self.0.lock().unwrap() = Scope {
            turn: Some(turn),
            waiting: None,
            denied: Some(tx),
        };
        rx
    }
    pub fn end(&self) {
        *self.0.lock().unwrap() = Scope::default();
    }
    pub fn turn(&self) -> Option<u64> {
        self.0.lock().unwrap().turn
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
        let turn = {
            let mut scope = self.0.lock().unwrap();
            let Some(turn) = scope.turn else {
                return false;
            };
            if scope.waiting.is_some() {
                return false;
            }
            scope.waiting = Some((ticket.clone(), tx));
            turn
        };
        frame["turn"] = json!(turn);
        frame["ticket"] = json!(ticket);
        if !emit(frame) {
            return false;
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
