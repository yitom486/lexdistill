use super::*;

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Geometry {
    x: f32,
    y: f32,
    width: f32,
    height: f32,
    maximized: bool,
}

impl Geometry {
    pub(super) fn capture(window: &Window) -> Self {
        let state = window.window_bounds();
        let bounds = state.get_bounds();
        Self {
            x: bounds.origin.x.into(),
            y: bounds.origin.y.into(),
            width: bounds.size.width.into(),
            height: bounds.size.height.into(),
            maximized: matches!(state, WindowBounds::Maximized(_)),
        }
    }
}

pub(crate) struct Startup(pub(super) Result<Option<Workspace>, ()>);
impl Startup {
    pub(crate) fn load(dir: &std::path::Path, lang: Language) -> Self {
        Self(Self::read_workspace(dir, lang))
    }

    pub(crate) fn bounds(&self, cx: &App) -> WindowBounds {
        let Some(g) = self
            .0
            .as_ref()
            .ok()
            .and_then(|data| data.as_ref())
            .and_then(|data| data.geometry.as_ref())
        else {
            return WindowBounds::centered(None, size(px(1160.), px(780.)), cx);
        };
        let requested = Bounds::new(
            point(px(g.x), px(g.y)),
            size(
                px(g.width.clamp(820., 16384.)),
                px(g.height.clamp(580., 16384.)),
            ),
        );
        let bounds = if cx.displays().iter().any(|display| {
            let area = display.visible_bounds();
            area.left() <= requested.left()
                && area.top() <= requested.top()
                && area.right() >= requested.right()
                && area.bottom() >= requested.bottom()
        }) {
            requested
        } else {
            // The monitor may have been unplugged, or its scale changed.
            let area = cx
                .primary_display()
                .map_or(size(px(1160.), px(780.)), |d| d.visible_bounds().size);
            Bounds::centered(
                None,
                size(
                    requested.size.width.min(area.width).max(px(820.)),
                    requested.size.height.min(area.height).max(px(580.)),
                ),
                cx,
            )
        };
        if g.maximized {
            WindowBounds::Maximized(bounds)
        } else {
            WindowBounds::Windowed(bounds)
        }
    }
}
