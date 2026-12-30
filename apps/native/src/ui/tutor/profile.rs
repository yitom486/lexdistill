//! Optional local diagnostics for a single visible reply. Only aggregate
//! timing data is written to stderr. A display change starts a separate bin.
use gpui_kit::{FrameDurationSnapshot, Window};

#[derive(Default)]
pub(super) struct Sample(Option<FrameDurationSnapshot>);

impl Sample {
    pub fn observe(&mut self, window: &Window, appended: bool, settled: bool) {
        if appended && self.0.is_none() {
            self.0 = Some(window.frame_duration_snapshot());
        }
        if settled && let Some(before) = self.0.take() {
            // The frame containing the final characters has not been submitted yet.
            window.on_next_frame(move |window, _| {
                report(before, window.frame_duration_snapshot());
            });
        }
    }
}

fn report(before: FrameDurationSnapshot, after: FrameDurationSnapshot) {
    for bin in after.by_refresh_interval {
        let delta = before
            .by_refresh_interval
            .iter()
            .find(|prev| prev.refresh_interval == bin.refresh_interval)
            .map(|prev| bin.since(prev))
            .unwrap_or(bin);
        if delta.frames_drawn == 0 {
            continue;
        }
        // GPUI's on-time budget has an 8.33 ms floor. Compare measured work
        // against the actual display period, including above 120 Hz.
        let over = delta
            .refresh_interval
            .filter(|_| !delta.work.is_empty())
            .map(|period| delta.work.len() - delta.work.count_between(0, period.as_nanos() as u64));
        eprintln!(
            "[LexDistill] refresh={:?} drawn={} measured={} work_over_period={over:?} unmeasured={}",
            delta.refresh_interval,
            delta.frames_drawn,
            delta.work.len(),
            delta.frames_unmeasured
        );
    }
    for (name, start, mut samples) in [
        (
            "draw",
            before.draw_duration_histogram,
            after.draw_duration_histogram,
        ),
        (
            "present_interval",
            before.present_interval_histogram,
            after.present_interval_histogram,
        ),
    ] {
        if samples.subtract(start).is_err() || samples.is_empty() {
            eprintln!("[LexDistill] {name} no samples");
            continue;
        }
        let ms = |q| samples.value_at_quantile(q) as f64 / 1e6;
        eprintln!(
            "[LexDistill] {name} n={} p50={:.2}ms p95={:.2}ms p99={:.2}ms",
            samples.len(),
            ms(0.5),
            ms(0.95),
            ms(0.99)
        );
    }
}
