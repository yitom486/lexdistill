//! Updates are wakeups, not a second history. A slow reader catches up from the
//! authoritative answer in one read and never retains a worker or an approval.
use super::{Approval, CLOSED, Phase, STALE, Snapshot, Tutor};
use std::{
    ops::{Deref, DerefMut},
    sync::{Arc, Mutex, MutexGuard, Weak},
};
use tokio::sync::watch;
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Feed {
    snapshot: Mutex<Snapshot>,
    changed: watch::Sender<()>,
}

impl Feed {
    pub(super) fn read(&self) -> MutexGuard<'_, Snapshot> {
        self.snapshot.lock().unwrap()
    }
    pub(super) fn edit(&self) -> Edit<'_> {
        Edit {
            view: self.read(),
            changed: &self.changed,
        }
    }
}

pub(super) struct Edit<'a> {
    view: MutexGuard<'a, Snapshot>,
    changed: &'a watch::Sender<()>,
}
impl Deref for Edit<'_> {
    type Target = Snapshot;
    fn deref(&self) -> &Snapshot {
        &self.view
    }
}
impl DerefMut for Edit<'_> {
    fn deref_mut(&mut self) -> &mut Snapshot {
        &mut self.view
    }
}
impl Drop for Edit<'_> {
    fn drop(&mut self) {
        self.changed.send_replace(());
    }
}

pub struct Updates {
    feed: Weak<Feed>,
    events: watch::Receiver<()>,
    turn: Uuid,
    offset: usize,
}

pub struct Change {
    weekly: Option<Arc<super::weekly::Proposal>>,
    confirmed_model: Option<String>,
    turn: Uuid,
    offset: usize,
    retract: bool,
    pub(super) appended: String,
    phase: Phase,
    approval: Option<Approval>,
    error: Option<&'static str>,
    cancelled: bool,
}

impl Tutor {
    /// Subscribe from a byte offset in the current turn. The first read also
    /// covers text received between taking a snapshot and attaching this reader.
    pub fn follow(&self, turn: Uuid, offset: usize) -> Result<Updates, &'static str> {
        let view = self.state.read();
        let last = view.turns.last().ok_or(STALE)?;
        if last.id != turn || !last.answer.is_char_boundary(offset) {
            return Err(STALE);
        }
        let mut events = self.state.changed.subscribe();
        events.mark_changed();
        Ok(Updates {
            feed: Arc::downgrade(&self.state),
            events,
            turn,
            offset,
        })
    }
}

impl Updates {
    /// Stop reading after the running/stopping phase ends.
    pub async fn next(&mut self) -> Result<Change, &'static str> {
        self.events.changed().await.map_err(|_| CLOSED)?;
        let feed = self.feed.upgrade().ok_or(CLOSED)?;
        let view = feed.read();
        self.events.borrow_and_update();
        let last = view
            .turns
            .last()
            .filter(|t| t.id == self.turn)
            .ok_or(STALE)?;
        // A blocked response is explicitly retracted by the transport.
        let offset = self.offset;
        let retract = last.answer.is_empty() && offset > 0;
        let appended = if retract {
            String::new()
        } else {
            last.answer.get(offset..).ok_or(STALE)?.to_owned()
        };
        self.offset = last.answer.len();
        let mut approval = view.approval.clone();
        if let Some(a) = approval.as_mut() {
            a.decision = None;
        }
        Ok(Change {
            weekly: view.weekly.clone(),
            confirmed_model: view.confirmed_model.clone(),
            turn: self.turn,
            offset,
            retract,
            appended,
            phase: view.phase,
            approval,
            error: view.error,
            cancelled: last.cancelled,
        })
    }
}

impl Change {
    /// Only the exact observed prefix can be extended. Return whether controls
    /// (phase, approval, cancellation, error) need to be redrawn as well.
    pub fn apply(self, view: &mut Snapshot) -> Result<bool, &'static str> {
        let turn = view
            .turns
            .last_mut()
            .filter(|t| t.id == self.turn)
            .ok_or(STALE)?;
        if turn.answer.len() != self.offset {
            return Err(STALE);
        }
        let controls = view.weekly.is_some() != self.weekly.is_some()
            || view.confirmed_model != self.confirmed_model
            || turn.cancelled != self.cancelled
            || view.phase != self.phase
            || view.error != self.error
            || view.approval.as_ref().map(|a| a.id) != self.approval.as_ref().map(|a| a.id);
        if self.retract {
            turn.answer.clear();
        }
        turn.answer.push_str(&self.appended);
        turn.cancelled = self.cancelled;
        view.confirmed_model = self.confirmed_model;
        view.weekly = self.weekly;
        view.phase = self.phase;
        view.approval = self.approval;
        view.error = self.error;
        Ok(controls)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc;
    #[tokio::test]
    async fn delayed_empty_change_cannot_erase_newer_text_but_a_retraction_clears_it() {
        let (tx, _rx) = mpsc::channel(2);
        let tutor = Tutor {
            state: Default::default(),
            requests: Some(tx),
            task: None,
        };
        let id = tutor.send(None, "test").unwrap();
        let mut display = tutor.snapshot();
        let mut stream = tutor.follow(id, 0).unwrap();
        let delayed = stream.next().await.unwrap();
        tutor.state.edit().turns[0].answer.push_str("partial");
        stream.next().await.unwrap().apply(&mut display).unwrap();
        assert!(delayed.apply(&mut display).is_err());
        assert_eq!(display.turns[0].answer, "partial");
        {
            let mut s = tutor.state.edit();
            s.turns[0].answer.clear();
            s.phase = Phase::Failed;
            s.error = Some("blocked");
        }
        assert!(stream.next().await.unwrap().apply(&mut display).unwrap());
        assert!(display.turns[0].answer.is_empty());
        assert_eq!(display.error, Some("blocked"));
    }
}
