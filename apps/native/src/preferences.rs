use directories::BaseDirs;
use lexdistill_storage::desktop::cards::Language;
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};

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
    pub lang: Language,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            palette: Palette::Forest,
            dark: false,
            compact_nav: false,
            lang: Language::En,
        }
    }
}

pub fn directory() -> Result<PathBuf, String> {
    let mut args = std::env::args_os().skip(1);
    let path = match (args.next(), args.next(), args.next()) {
        (None, None, None) => BaseDirs::new()
            .ok_or("无法确定系统数据目录。")?
            .data_dir()
            .join("com.lexdistill.native"),
        (Some(key), Some(path), None) if key == "--data-dir" && !path.is_empty() => {
            PathBuf::from(path)
        }
        _ => return Err("用法：lexdistill-native [--data-dir 预览数据目录]".into()),
    };
    std::fs::create_dir_all(&path).map_err(|e| format!("无法创建学习目录：{e}"))?;
    Ok(path)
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
