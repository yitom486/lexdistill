//! Frame-paced display of text already received from the tutor.
use std::time::Duration;
use unicode_segmentation::{GraphemeCursor, UnicodeSegmentation};

const INITIAL: Duration = Duration::from_millis(72);
const MIN: Duration = Duration::from_millis(36);
const HOLD: Duration = Duration::from_millis(200);
const MAX: Duration = Duration::from_millis(110);

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Pace {
    Live,
    Finishing,
    Instant,
}

#[derive(Default)]
pub(super) struct Reveal {
    seen: usize,
    shown: usize,
    cursor: f64,
    holding: Option<Duration>,
    next_boundary: Option<Duration>,
    arrival: Duration,
    tick: Duration,
    window: Duration,
}

impl Reveal {
    pub fn caught_up(bytes: usize) -> Self {
        Self {
            seen: bytes,
            shown: bytes,
            cursor: bytes as f64,
            window: INITIAL,
            ..Self::default()
        }
    }

    // A new delta invalidates the view immediately. In its absence, only a
    // whole grapheme or a Markdown deadline can advance the visible prefix.
    pub fn pause(&self, now: Duration) -> Option<Duration> {
        self.next_boundary
            .into_iter()
            .chain(self.holding.map(|since| since + HOLD))
            .filter_map(|deadline| deadline.checked_sub(now))
            .filter(|delay| !delay.is_zero())
            .min()
    }

    // Use the observed interval between bursts, independent of display refresh
    // rate. Fractional byte credit survives a frame with no complete grapheme.
    pub fn step(&mut self, text: &str, now: Duration, pace: Pace) -> usize {
        if pace == Pace::Instant || text.len() < self.seen {
            *self = Self::caught_up(text.len());
            return self.shown;
        }
        let remaining = (self.arrival + self.window).saturating_sub(self.tick);
        let dt = now.saturating_sub(self.tick);
        if dt >= remaining {
            self.cursor = self.seen as f64;
        } else {
            self.cursor +=
                (self.seen as f64 - self.cursor) * (dt.as_secs_f64() / remaining.as_secs_f64());
        }
        self.tick = now;
        if self.seen != text.len() {
            let gap = now.saturating_sub(self.arrival);
            self.window = if self.seen == 0 || gap > MAX * 3 {
                // Give immediate feedback on the first character after a pause.
                let first = text[self.seen..].graphemes(true).next().map_or(0, str::len);
                self.cursor = (self.seen + first) as f64;
                INITIAL
            } else {
                (self.window * 3 + gap.clamp(MIN, MAX)) / 4
            };
            self.seen = text.len();
            self.arrival = now;
        }
        let mut at = (self.cursor as usize).min(text.len());
        while !text.is_char_boundary(at) {
            at -= 1;
        }
        // Include the full string as context for combining marks, ZWJ and flags.
        let mut edge = GraphemeCursor::new(at, text.len(), true);
        if !edge.is_boundary(text, 0).unwrap_or(false) {
            at = edge
                .prev_boundary(text, 0)
                .ok()
                .flatten()
                .unwrap_or(self.shown);
        }
        // The cursor moves linearly between arrivals. Solve for the time at
        // the next boundary, using the same full-string Unicode context.
        self.next_boundary = if self.cursor < self.seen as f64 {
            let next = edge
                .next_boundary(text, 0)
                .ok()
                .flatten()
                .unwrap_or(self.seen);
            let fraction = (next as f64 - self.cursor) / (self.seen as f64 - self.cursor);
            let left = (self.arrival + self.window).saturating_sub(now);
            Some(now + left.mul_f64(fraction.clamp(0., 1.)))
        } else {
            None
        };
        if at > self.shown
            && (pace == Pace::Live || at < self.seen)
            && let Some(cut) = unfinished(&text[self.shown..at])
        {
            if now.saturating_sub(*self.holding.get_or_insert(now)) < HOLD {
                at = self.shown + cut;
            }
        } else {
            self.holding = None;
        }
        self.shown = self.shown.max(at);
        if self.shown == self.seen {
            self.holding = None;
        }
        self.shown
    }
}

// Only delay a short unresolved suffix. The Kit parser owns Markdown syntax.
// A pause or a literal marker must never withhold text indefinitely.
fn unfinished(delta: &str) -> Option<usize> {
    let start = delta.len().saturating_sub(96);
    let tail = &delta[delta.ceil_char_boundary(start)..];
    let line = tail.rsplit('\n').next()?;
    let base = delta.len() - line.len();
    let trimmed = line.trim_end();
    if trimmed.starts_with('|') && (trimmed.len() == 1 || !trimmed.ends_with('|')) {
        return Some(base);
    }
    if trimmed.starts_with('#') && trimmed.len() <= 6 && trimmed.bytes().all(|b| b == b'#') {
        return Some(base);
    }
    let index = line.rfind(['*', '`'])?;
    let marker = line.as_bytes()[index];
    let double = index > 0 && line.as_bytes()[index - 1] == marker;
    if marker == b'*' && !double && index + 1 != line.len() {
        return None;
    }
    let pos = index - usize::from(double);
    let before = line[..pos].chars().next_back();
    before
        .is_none_or(|c| c.is_whitespace() || "（「：，。(".contains(c))
        .then_some(base + pos)
}
