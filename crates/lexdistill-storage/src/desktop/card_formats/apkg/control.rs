use super::{Error, Result};
use std::sync::{
    Arc,
    atomic::{AtomicU8, Ordering},
};

const RUNNING: u8 = 0;
const CANCELLED: u8 = 1;
const COMMITTING: u8 = 2;

/// One handle per import. Cancellation and commit compete for the same transition.
#[derive(Default, Clone)]
pub struct ImportControl(Arc<AtomicU8>);

impl ImportControl {
    pub fn cancel(&self) -> bool {
        self.transition(CANCELLED)
    }

    fn transition(&self, next: u8) -> bool {
        self.0
            .compare_exchange(RUNNING, next, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    }

    pub(super) fn check(&self) -> Result<()> {
        if self.0.load(Ordering::SeqCst) == RUNNING {
            Ok(())
        } else {
            Err(Error::Cancelled)
        }
    }

    pub(super) fn begin_commit(&self) -> Result<()> {
        if self.transition(COMMITTING) {
            Ok(())
        } else {
            Err(Error::Cancelled)
        }
    }
}
