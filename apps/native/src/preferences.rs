use lexdistill_storage::desktop::cards::Language;
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum Palette {
    #[default]
    Forest,
    Ocean,
    Iris,
    Clay,
}

impl Palette {
    pub const ALL: [(Self, &'static str); 4] = [
        (Self::Forest, "松林青"),
        (Self::Ocean, "海湾蓝"),
        (Self::Iris, "紫藤"),
        (Self::Clay, "陶土"),
    ];
}

#[derive(Clone, Copy, Serialize, Deserialize)]
pub struct Preferences {
    pub palette: Palette,
    pub dark: bool,
    #[serde(default)]
    pub compact_nav: bool,
    // Existing profiles explicitly stored their sidebar density. Keep that layout on upgrade.
    #[serde(default = "legacy_sidebar")]
    pub pinned_nav: bool,
    pub lang: Language,
    #[serde(default = "default_nav")]
    pub nav_width: u16,
    #[serde(default = "default_tutor")]
    pub tutor_width: u16,
}

fn legacy_sidebar() -> bool {
    true
}
fn default_nav() -> u16 {
    202
}
fn default_tutor() -> u16 {
    330
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            palette: Palette::Forest,
            dark: false,
            compact_nav: false,
            pinned_nav: false,
            lang: Language::En,
            nav_width: default_nav(),
            tutor_width: default_tutor(),
        }
    }
}

impl Preferences {
    pub fn load(dir: &Path) -> Result<Self, String> {
        match std::fs::read(dir.join("native-ui.json")) {
            Ok(data) => serde_json::from_slice(&data)
                .map_err(|_| "无法读取界面偏好，请检查 native-ui.json。".into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(format!("读取界面偏好失败：{e}")),
        }
    }

    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&mut temp, self)?;
        temp.flush()?;
        temp.persist(dir.join("native-ui.json"))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_appearance_keeps_the_expanded_sidebar() {
        let mut record = serde_json::to_value(Preferences::default()).unwrap();
        record.as_object_mut().unwrap().remove("compact_nav");
        let prefs: Preferences = serde_json::from_value(record).unwrap();
        assert!(!prefs.compact_nav);
        let mut legacy = serde_json::to_value(Preferences::default()).unwrap();
        legacy.as_object_mut().unwrap().remove("pinned_nav");
        let old: Preferences = serde_json::from_value(legacy).unwrap();
        assert!(old.pinned_nav);
        assert!(!Preferences::default().pinned_nav);
    }

    #[test]
    fn appearance_and_track_survive_restart() {
        let dir = tempfile::tempdir().unwrap();
        for (palette, _) in Palette::ALL {
            for dark in [false, true] {
                Preferences {
                    palette,
                    dark,
                    compact_nav: true,
                    lang: Language::Ko,
                    ..Default::default()
                }
                .save(dir.path())
                .unwrap();
                let p = Preferences::load(dir.path()).unwrap();
                assert!(p.compact_nav);
                assert_eq!((p.palette, p.dark, p.lang), (palette, dark, Language::Ko));
            }
        }
    }
}
