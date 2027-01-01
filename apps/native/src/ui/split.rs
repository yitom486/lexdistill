use super::*;
use gpui_kit::{
    base::{InteractiveElementExt, Transition, transition},
    component::{
        ActiveTheme,
        resizable::{HandleEdge, resize_handle},
    },
};

#[derive(Clone, Copy)]
pub(super) enum Edge {
    Nav,
    Tutor,
}

impl StudyApp {
    pub(super) fn rail_width(&self) -> Pixels {
        px(if !self.prefs.pinned_nav {
            0.
        } else if self.prefs.compact_nav {
            68.
        } else {
            self.prefs.nav_width.clamp(178, 360) as f32
        })
    }
    pub(super) fn nav_size(&self, w: &Window) -> Pixels {
        self.rail_width()
            .min((w.viewport_size().width - px(620.)).max(px(178.)))
    }
    pub(super) fn tutor_size(&self, w: &Window) -> Pixels {
        px(self.prefs.tutor_width.clamp(330, 960) as f32)
            .min((w.viewport_size().width - self.nav_size(w) - px(524.)).max(px(330.)))
    }
    pub(super) fn motion(&self, w: &mut Window, cx: &mut Context<Self>) -> (Pixels, f32) {
        let motion = cx.theme().motion_tokens();
        let policy = Transition::new(motion.duration_normal).easing(motion.easing_move.clone());
        let collapse = transition(
            "sidebar-collapse",
            if self.prefs.compact_nav { 1f32 } else { 0. },
            policy.clone(),
            w,
            cx,
        );
        let alpha = transition(
            "tutor-entrance",
            if self.tutors.open() { 1f32 } else { 0. },
            policy,
            w,
            cx,
        );
        let expanded = px(self.prefs.nav_width.clamp(178, 360) as f32)
            .min((w.viewport_size().width - px(620.)).max(px(178.)));
        (expanded + (px(68.) - expanded) * collapse, alpha)
    }
    pub(super) fn divider(&self, edge: Edge, cx: &Context<Self>) -> impl IntoElement {
        let (id, side) = match edge {
            Edge::Nav => ("nav-edge", HandleEdge::Trailing),
            Edge::Tutor => ("tutor-edge", HandleEdge::Leading),
        };
        resize_handle(id, Axis::Horizontal)
            .inside(side)
            .on_drag(edge, |_, _, _, cx| cx.new(|_| Empty))
            .on_double_click(cx.listener(move |s, _, _, cx| {
                let default = Preferences::default();
                match edge {
                    Edge::Nav => s.prefs.nav_width = default.nav_width,
                    Edge::Tutor => s.prefs.tutor_width = default.tutor_width,
                }
                s.resizing = true;
                s.finish_resize(cx)
            }))
    }
    pub(super) fn resize(
        &mut self,
        event: &DragMoveEvent<Edge>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let x = event.event.position.x;
        let window = w.viewport_size().width;
        match event.drag(cx) {
            Edge::Nav => {
                let reserve = if self.tutors.open() && !self.tutor_fills_body(w) {
                    854.
                } else {
                    620.
                };
                let max = (window - px(reserve)).clamp(px(178.), px(360.));
                self.prefs.nav_width = f32::from(x.clamp(px(178.), max)).round() as u16;
            }
            Edge::Tutor => {
                let max = (window - self.nav_size(w) - px(524.)).clamp(px(330.), px(960.));
                self.prefs.tutor_width =
                    f32::from((window - x).clamp(px(330.), max)).round() as u16;
            }
        }
        self.resizing = true;
        cx.notify();
    }
    pub(super) fn finish_resize(&mut self, cx: &mut Context<Self>) {
        if std::mem::take(&mut self.resizing) {
            if let Err(error) = self.prefs.save(&self.dir) {
                self.error = Some(format!("无法保存分栏宽度：{error}"));
            }
            cx.notify();
        }
    }
}
