use gpui_kit::{
    AssetSource, Result, SharedString,
    assets::{Assets, icon_assets},
};
use std::borrow::Cow;

// Only ship the extra icons used by the workspace, alongside Kit's defaults.
icon_assets!(
    StudyIcons,
    [
        Layers,
        CalendarCheck,
        GraduationCap,
        Library,
        BookOpenText,
        ListOrdered,
        BookA,
        NotebookPen,
        Clock,
        Waypoints,
        ListChecks,
        Files,
        FileClock,
        Radar,
        ChartColumn,
        CalendarDays,
        Settings2,
        SquarePen,
        ClipboardCheck,
        Sparkles,
        Flame,
        Target,
        Moon,
        Sun,
        RefreshCw,
        PanelLeftOpen,
        PanelLeftClose,
        Palette,
        UserRound,
        Keyboard,
        ArrowUp,
        ArrowDown,
        ImageOff,
        Volume2,
        Square,
        Maximize,
        Minimize,
        Plus
    ]
);

pub const RIDGE: &str = "images/ridgeline-1x.webp";
pub const RIDGE_HD: &str = "images/ridgeline.webp";

pub struct Icons;
impl AssetSource for Icons {
    fn load(&self, path: &str) -> Result<Option<Cow<'static, [u8]>>> {
        if path == RIDGE {
            return Ok(Some(Cow::Borrowed(include_bytes!(concat!(
                env!("OUT_DIR"),
                "/ridgeline-1x.webp"
            )))));
        }
        if path == RIDGE_HD {
            return Ok(Some(Cow::Borrowed(include_bytes!(
                "../../assets/ridgeline.webp"
            ))));
        }
        match StudyIcons.load(path)? {
            Some(svg) => Ok(Some(svg)),
            None => Assets.load(path),
        }
    }
    fn list(&self, path: &str) -> Result<Vec<SharedString>> {
        let mut files = Assets.list(path)?;
        files.extend(StudyIcons.list(path)?);
        if path == "images" {
            files.push(RIDGE.into());
            files.push(RIDGE_HD.into());
        }
        files.sort();
        files.dedup();
        Ok(files)
    }
}
