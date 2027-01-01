use super::{
    Pane, Phase,
    reveal::{Pace, Reveal},
};
use gpui_kit::{
    base::motion::Easing,
    component::{ActiveTheme, text::TextViewMotion},
    *,
};
use lexdistill_agent::tutor::Change;
use std::time::{Duration, Instant};
use tokio::sync::oneshot;
use uuid::Uuid;

const FADE: Duration = Duration::from_millis(150);
const STAGGER: Duration = Duration::from_millis(4);

pub(super) fn near_bottom(offset: Pixels, maximum: Pixels) -> bool {
    offset + maximum <= px(8.)
}

// Stay on the window's frame clock for motion and nearby boundaries. For
// sparse text, wake just before the next useful frame instead of polling.
pub(super) fn sleep_before_frame(delay: Duration, interval: Option<Duration>) -> Option<Duration> {
    let frame = interval
        .filter(|d| !d.is_zero())
        .unwrap_or(Duration::from_nanos(16_666_667));
    (delay > frame.saturating_mul(2)).then(|| delay - frame / 2)
}

pub(super) struct LiveAnswer {
    pane: WeakEntity<Pane>,
    turn: Uuid,
    clock: Instant,
    reveal: Reveal,
    displayed: usize,
    wake: Option<Task<()>>,
    after_render: Option<oneshot::Sender<()>>,
    fade_until: Duration,
    #[cfg(feature = "frame-profiler")]
    sample: super::profile::Sample,
}

impl LiveAnswer {
    pub(super) fn new(pane: WeakEntity<Pane>, turn: Uuid, offset: usize) -> Self {
        Self {
            pane,
            turn,
            clock: Instant::now(),
            reveal: Reveal::caught_up(offset),
            displayed: offset,
            wake: None,
            after_render: None,
            fade_until: Duration::ZERO,
            #[cfg(feature = "frame-profiler")]
            sample: Default::default(),
        }
    }
}

impl Render for LiveAnswer {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let row = div().w_full().min_w_0().line_height(px(23.));
        if let Some(rendered) = self.after_render.take() {
            let _ = rendered.send(());
        }
        let Some(pane) = self.pane.upgrade() else {
            return row;
        };
        let p = pane.read(cx);
        let Some(turn) = p
            .state
            .turns
            .last()
            .filter(|t| t.id == self.turn && p.visible)
        else {
            return row;
        };
        let following = near_bottom(p.scroll.offset().y, p.scroll.max_offset().y);
        let pace = if !following
            || !window.is_visible()
            || !window.is_window_active()
            || cx.reduce_motion()
            || p.state.approval.is_some()
            || turn.cancelled
            || matches!(p.state.phase, Phase::Stopping | Phase::Failed)
        {
            Pace::Instant
        } else if p.running() {
            Pace::Live
        } else {
            Pace::Finishing
        };
        let text = &turn.answer;
        let now = self.clock.elapsed();
        let end = self.reveal.step(text, now, pace);
        let pending = end < text.len();
        let running = p.running();
        // Kit can commit an asynchronous Markdown layout on a frame with
        // no new bytes. Keep the tail anchored through that height change.
        if following {
            p.scroll.scroll_to_bottom();
        }
        let Some(doc) = p.documents.last().cloned() else {
            return row;
        };
        let waiting = text.is_empty() && running && p.state.approval.is_none();
        let stopping = p.state.phase == Phase::Stopping;
        let appended = end > self.displayed;
        if pace == Pace::Instant || end < self.displayed {
            self.fade_until = Duration::ZERO;
        } else if appended && self.displayed > 0 {
            // The first glyph appears immediately. Kit caps the stagger of
            // even a large burst at one additional fade duration.
            let stagger = STAGGER.saturating_mul((end - self.displayed - 1) as u32);
            self.fade_until = self.fade_until.max(now + FADE + stagger.min(FADE));
        }
        let fading = now < self.fade_until;
        if end != self.displayed {
            let start = if appended { self.displayed } else { 0 };
            let delta = text[start..end].to_owned();
            doc.update(cx, |view, cx| {
                let motion = if fading {
                    TextViewMotion::default()
                        .with_stream_fade(FADE)
                        .with_stream_fade_stagger(STAGGER)
                        .with_stream_fade_easing(Easing::EaseOut)
                } else {
                    TextViewMotion::default()
                };
                view.set_motion(motion);
                if appended {
                    view.push_str(&delta, cx);
                } else {
                    view.set_text(&delta, cx);
                }
            });
        }
        self.displayed = end;
        self.wake = None;
        if fading || pending {
            let sleep = self
                .reveal
                .pause(now)
                .filter(|_| !fading)
                .and_then(|delay| sleep_before_frame(delay, window.refresh_interval(cx)));
            if let Some(delay) = sleep {
                self.wake = Some(cx.spawn(async move |this, cx| {
                    cx.background_executor().timer(delay).await;
                    let _ = this.update(cx, |_, cx| cx.notify());
                }));
            } else {
                window.request_animation_frame();
            }
        }
        #[cfg(feature = "frame-profiler")]
        self.sample
            .observe(window, appended, !running && !pending && !fading);
        if waiting {
            return row
                .text_color(cx.theme().muted_foreground)
                .child(if stopping {
                    "正在停止…"
                } else {
                    "等待导师回复…"
                });
        }
        let content = super::rich::display(&doc, cx);
        row.child(if fading {
            content
        } else {
            content.motion(TextViewMotion::default())
        })
    }
}

impl Pane {
    pub(super) fn subscribe(&mut self, cx: &mut Context<Self>) {
        self.subscription = None;
        self.live = None;
        if !self.visible || !self.running() {
            return;
        }
        let Some(last) = self.state.turns.last() else {
            return;
        };
        let turn = last.id;
        let offset = last.answer.len();
        let Ok(mut updates) = self.service.follow(self.lang, self.saved, turn, offset) else {
            self.error = Some("无法订阅当前回复，请重新打开导师面板。");
            return;
        };
        let pane = cx.weak_entity();
        // A lesson is rendered only after validation. No Markdown or frame
        // acknowledgement is needed for its partial JSON.
        if super::Mode::goal(self.lang, &last.question).is_none() {
            self.live = Some(cx.new(|_| LiveAnswer::new(pane, turn, offset)));
        }
        self.subscription = Some(cx.spawn(async move |this, cx| {
            loop {
                let (receiver, result) = cx
                    .background_spawn(async move {
                        let change = updates.next().await;
                        (updates, change)
                    })
                    .await;
                updates = receiver;
                let (rendered, frame) = oneshot::channel();
                let keep = this
                    .update(cx, |p, cx| {
                        if !p.visible
                            || p.task.is_some()
                            || p.state.turns.last().map(|t| t.id) != Some(turn)
                        {
                            return false;
                        }
                        p.receive_change(result, rendered, cx)
                    })
                    .unwrap_or(false);
                if !keep {
                    break;
                }
                // Only this view's reader waits. The watch channel coalesces
                // arrivals in the meantime, without delaying the producer.
                let _ = frame.await;
            }
        }));
    }

    fn receive_change(
        &mut self,
        result: Result<Change, &'static str>,
        rendered: oneshot::Sender<()>,
        cx: &mut Context<Self>,
    ) -> bool {
        let offset = self.state.turns.last().map(|turn| turn.answer.len());
        match result.and_then(|change| change.apply(&mut self.state)) {
            Ok(controls) => {
                // A text-only change invalidates this answer, not the editor,
                // earlier turns or the study workspace.
                let changed = offset != self.state.turns.last().map(|turn| turn.answer.len());
                if (changed || controls)
                    && let Some(live) = &self.live
                {
                    live.update(cx, |v, cx| {
                        if changed && self.running() {
                            v.after_render = Some(rendered);
                        }
                        cx.notify();
                    });
                }
                if controls {
                    if !self.running() && self.live.is_none() {
                        self.proposals.sync(self.lang, &self.state);
                        self.lessons.sync(self.lang, &self.state);
                        self.scroll.scroll_to_bottom();
                    }
                    cx.notify();
                }
                self.running()
            }
            Err(error) => {
                self.error = Some(error);
                cx.notify();
                false
            }
        }
    }
}
