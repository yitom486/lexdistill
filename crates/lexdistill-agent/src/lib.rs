//! One process per native session. The desktop shell and the integration binary
//! share this entry point. No local HTTP listener or second conversation database.
mod endpoint;
mod probe;
mod stdio;
mod stream;
mod telemetry;
pub mod tutor;
mod wire;
mod worker;

// This executable mode owns exactly one provider. The SDK kills its subprocess
// on a dropped open/turn future, but that path does not await the child's exit.
// Keep the stdio receipt pending until no provider can outlive that connection.
#[cfg(unix)]
fn reaped() -> bool {
    use rustix::io::Errno;
    use rustix::process::{WaitOptions, wait};
    use std::time::{Duration, Instant};

    let deadline = Instant::now() + Duration::from_secs(2);
    while Instant::now() < deadline {
        match wait(WaitOptions::NOHANG) {
            Err(Errno::CHILD) => return true,
            Ok(Some(_)) | Err(Errno::INTR) => continue,
            Ok(None) => std::thread::sleep(Duration::from_millis(5)),
            Err(_) => return false,
        }
    }
    false
}

#[must_use]
pub fn run_stdio() -> bool {
    let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return false;
    };
    tokio::task::LocalSet::new().block_on(&runtime, worker::serve(wire::read_frames()));
    drop(runtime);
    #[cfg(unix)]
    {
        reaped()
    }
    #[cfg(not(unix))]
    {
        true
    }
}
