//! Shared palette names and swatches mirror the shipped study workspace.
use crate::preferences::{Palette, Preferences};
use gpui_kit::{
    App, Hsla,
    component::{Theme, ThemeMode},
    px, rgb,
};

#[derive(Clone, Copy)]
pub struct Ink {
    pub canvas: Hsla,
    pub panel: Hsla,
    pub active: Hsla,
    pub subtle: Hsla,
    pub text: Hsla,
    pub muted: Hsla,
    pub line: Hsla,
    pub contrast: Hsla,
    pub danger: Hsla,
    pub violet: Hsla,
    pub amber: Hsla,
    pub night: Hsla,
    pub on_night: Hsla,
    pub mint: Hsla,
}

impl Palette {
    pub fn swatch(self, dark: bool) -> Hsla {
        let pair = match self {
            Self::Forest => (0x007868, 0x50e1c8),
            Self::Ocean => (0x1365cd, 0x72bdff),
            Self::Iris => (0x6845c8, 0xb8a3ff),
            Self::Clay => (0xad4c2b, 0xffab82),
        };
        rgb(if dark { pair.1 } else { pair.0 }).into()
    }
}

impl Ink {
    pub fn from(p: Preferences) -> Self {
        let active = p.palette.swatch(p.dark);
        let pick = |light, dark| Hsla::from(rgb(if p.dark { dark } else { light }));
        Self {
            active,
            canvas: pick(0xf3f6fa, 0x0a101b),
            panel: pick(0xffffff, 0x121d2d),
            text: pick(0x14263a, 0xeef5fe),
            muted: pick(0x576b80, 0x9cb0c8),
            line: pick(0xdfe7ef, 0x243348),
            danger: pick(0xb33938, 0xffa8a1),
            contrast: pick(0xffffff, 0x081829),
            violet: pick(0x7256d4, 0xb1a1ff),
            amber: pick(0xbb570b, 0xffb368),
            night: rgb(0x081a30).into(),
            on_night: rgb(0xf7fcff).into(),
            mint: rgb(0x7df5df).into(),
            subtle: active.opacity(if p.dark { 0.14 } else { 0.085 }),
        }
    }
}

pub fn apply(p: Preferences, cx: &mut App) {
    let ink = Ink::from(p);
    Theme::change(
        if p.dark {
            ThemeMode::Dark
        } else {
            ThemeMode::Light
        },
        None,
        cx,
    );
    let available = cx.text_system().all_font_names();
    let family = ["Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC"]
        .into_iter()
        .find(|name| available.iter().any(|f| f == name));
    Theme::update(cx, |t| {
        if let Some(family) = family {
            t.font_family = family.into();
        }
        t.radius = px(8.);
        t.radius_lg = px(14.);
        let c = &mut t.colors;
        c.input = ink.line;
        c.button = ink.panel;
        c.button_foreground = ink.text;
        c.button_hover = ink.subtle;
        c.button_active = ink.active.opacity(0.18);
        c.selection = ink.active.opacity(0.25);
        c.primary = ink.active;
        c.primary_foreground = ink.contrast;
        c.primary_hover = ink.active.opacity(0.90);
        c.primary_active = ink.active.opacity(0.84);
        c.button_primary = ink.active;
        c.button_primary_foreground = ink.contrast;
        c.button_primary_hover = c.primary_hover;
        c.button_primary_active = c.primary_active;
        c.background = ink.panel;
        c.foreground = ink.text;
        c.popover = ink.panel;
        c.popover_foreground = ink.text;
        c.muted = ink.canvas;
        c.secondary = ink.canvas;
        c.secondary_foreground = ink.text;
        c.muted_foreground = ink.muted;
        c.border = ink.line;
        c.ring = ink.active;
        c.link = ink.active;
        c.accent = ink.subtle;
        c.accent_foreground = ink.active;
    });
    cx.refresh_windows();
}
