//! Shared presentation assets. Neither a preview nor a template edit touches learner cards.
pub mod anki;
#[cfg(feature = "apkg")]
pub mod apkg;
mod render;
use super::{
    catalog::{Catalog, PrepareError},
    timestamp,
    vocabulary_card::trimmed,
    writer,
};
use indexmap::IndexMap;
pub use render::{Preview, Request};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::path::Path;

type Fields = IndexMap<String, String>;
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Format {
    pub id: String,
    pub name: String,
    pub entry_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deck_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
    pub fields: Fields,
    pub front_template: String,
    pub back_template: String,
    pub css: String,
    pub template_version: u32,
    pub user_modified: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum FormatError {
    #[error("{0}")]
    Invalid(String),
    #[error("模板已更新，请重新读取再操作。")]
    Conflict,
    #[error("无法访问卡片模板，请检查学习库版本与文件权限。")]
    Store(#[from] PrepareError),
    #[error("卡片模板读写失败，请检查学习库后重试。")]
    Sql(#[from] rusqlite::Error),
}
type Result<T> = std::result::Result<T, FormatError>;

impl Format {
    fn normalize(&mut self) -> Result<()> {
        let len = |s: &str| s.encode_utf16().count();
        if !(1..=64).contains(&self.id.len())
            || !self
                .id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            || trimmed(&self.name).is_empty()
            || len(&self.name) > 64
            || !matches!(self.entry_type.as_str(), "term" | "kanji" | "sentence")
            || [&self.deck_name, &self.model_name]
                .into_iter()
                .flatten()
                .any(|s| len(s) > 64)
            || !(1..=32).contains(&self.fields.len())
            || self
                .fields
                .iter()
                .any(|(k, v)| k == "__proto__" || len(k) > 8000 || len(v) > 8000)
            || [&self.front_template, &self.back_template, &self.css]
                .iter()
                .any(|s| len(s) > 20000)
        {
            return Err(FormatError::Invalid(
                "模板结构不正确，请检查名称、字段映射和正反面模板。".into(),
            ));
        }
        self.name = trimmed(&self.name).into();
        self.deck_name = self.deck_name.take().filter(|s| !s.is_empty());
        self.model_name = self.model_name.take().filter(|s| !s.is_empty());
        Ok(())
    }

    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        // Match the existing reader: malformed field JSON is repairable in the editor.
        let raw: String = row.get("fields_json")?;
        let fields = serde_json::from_str::<IndexMap<String, serde_json::Value>>(&raw)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|(k, v)| match v {
                serde_json::Value::String(s) if k != "__proto__" => Some((k, s)),
                _ => None,
            })
            .collect();
        Ok(Self {
            id: row.get("id")?,
            name: row.get("name")?,
            entry_type: row.get("entry_type")?,
            deck_name: row
                .get::<_, Option<String>>("deck_name")?
                .filter(|s| !s.is_empty()),
            model_name: row
                .get::<_, Option<String>>("model_name")?
                .filter(|s| !s.is_empty()),
            fields,
            front_template: row.get("front_template")?,
            back_template: row.get("back_template")?,
            css: row.get("css")?,
            template_version: row.get("template_version")?,
            user_modified: row.get("user_modified")?,
        })
    }

    fn load(db: &Connection, id: &str) -> Result<Option<Self>> {
        Ok(db
            .query_row(
                "SELECT * FROM anki_card_formats WHERE id=?1",
                [id],
                Self::read,
            )
            .optional()?)
    }

    fn write(&self, db: &Connection, now: &str) -> Result<()> {
        let changed=db.execute("INSERT INTO anki_card_formats(id,name,entry_type,deck_name,model_name,fields_json,
            front_template,back_template,css,template_version,user_modified,updated_at)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name,entry_type=excluded.entry_type,
            deck_name=excluded.deck_name,model_name=excluded.model_name,fields_json=excluded.fields_json,
            front_template=excluded.front_template,back_template=excluded.back_template,css=excluded.css,
            template_version=excluded.template_version,user_modified=excluded.user_modified,updated_at=excluded.updated_at",
            params![self.id,self.name,self.entry_type,self.deck_name,self.model_name,
                serde_json::to_string(&self.fields).map_err(|_|FormatError::Invalid("字段映射无法保存。".into()))?,
                self.front_template,self.back_template,self.css,self.template_version,self.user_modified,now])?;
        if changed != 1 || Self::load(db, &self.id)?.as_ref() != Some(self) {
            return Err(FormatError::Conflict);
        }
        Ok(())
    }
}

impl Catalog {
    pub fn is_builtin_format(&self, id: &str) -> bool {
        self.builtin(id).is_some()
    }

    fn builtin(&self, id: &str) -> Option<&Format> {
        self.card_formats.iter().find(|f| f.id == id)
    }

    fn asset_write<T>(
        &self,
        path: &Path,
        now_ms: i64,
        op: impl FnOnce(&Connection, &str) -> Result<T>,
    ) -> Result<T> {
        if !std::fs::symlink_metadata(path)
            .map_err(PrepareError::from)?
            .is_file()
        {
            return Err(PrepareError::Version.into());
        }
        let now = timestamp(now_ms).map_err(PrepareError::from)?;
        let mut db = writer(path).map_err(PrepareError::from)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        self.check(&tx)?;
        let result = op(&tx, &now)?;
        tx.commit()?;
        Ok(result)
    }

    pub fn card_formats(&self, path: &Path, now_ms: i64) -> Result<Vec<Format>> {
        self.asset_write(path, now_ms, |tx, now| {
            for builtin in &self.card_formats {
                if Format::load(tx, &builtin.id)?.is_none_or(|f| {
                    !f.user_modified && f.template_version < builtin.template_version
                }) {
                    builtin.write(tx, now)?;
                }
            }
            let mut stmt = tx.prepare("SELECT * FROM anki_card_formats ORDER BY id")?;
            Ok(stmt
                .query_map([], Format::read)?
                .collect::<rusqlite::Result<Vec<_>>>()?)
        })
    }

    pub fn save_card_format(&self, path: &Path, mut format: Format, now_ms: i64) -> Result<Format> {
        format.normalize()?;
        if let Some(issue) = render::issues(&format)?.first() {
            return Err(FormatError::Invalid(format!("卡片模板校验未通过：{issue}")));
        }
        self.asset_write(path, now_ms, |tx, now| {
            let stored = Format::load(tx, &format.id)?;
            let prev = stored.as_ref().or_else(|| self.builtin(&format.id));
            let expected = format.template_version;
            format.user_modified = true;
            if let Some(old) = prev {
                if format.deck_name.is_none() {
                    format.deck_name.clone_from(&old.deck_name);
                }
                if format.model_name.is_none() {
                    format.model_name.clone_from(&old.model_name);
                }
                format.template_version = old.template_version;
                if old == &format && old.fields.keys().eq(format.fields.keys()) {
                    return Ok(format);
                }
            }
            if expected != prev.map_or(0, |f| f.template_version) {
                return Err(FormatError::Conflict);
            }
            format.template_version = expected.checked_add(1).ok_or(FormatError::Conflict)?;
            format.write(tx, now)?;
            Ok(format)
        })
    }

    pub fn reset_card_format(
        &self,
        path: &Path,
        id: &str,
        expected: u32,
        now_ms: i64,
    ) -> Result<Format> {
        let builtin = self
            .builtin(id)
            .ok_or_else(|| FormatError::Invalid("自定义模板没有内置版本可恢复".into()))?;
        self.asset_write(path, now_ms, |tx, now| {
            let prev = Format::load(tx, id)?;
            if prev.as_ref() == Some(builtin) {
                return Ok(builtin.clone());
            }
            if prev.is_none_or(|f| f.template_version != expected) {
                return Err(FormatError::Conflict);
            }
            builtin.write(tx, now)?;
            Ok(builtin.clone())
        })
    }
}
