//! Device-wide package status. Custom sources are outside the installable catalog.
#[cfg(feature = "native-dictionary")]
pub mod chinese;
pub mod install;
use super::{
    Error,
    cards::Language,
    catalog::{Catalog, PrepareError},
    millis,
};
use rusqlite::{Statement, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::Path};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    #[serde(skip_serializing)]
    parser: String,
    #[serde(skip_serializing)]
    min_entry_count: u32,
    id: String,
    language: Language,
    provider: String,
    version: String,
    source_url: String,
    license_name: String,
    license_url: String,
    attribution: String,
    description: String,
    installer_ready: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Installation {
    entry_count: u32,
    installed_at: String,
    #[serde(flatten)]
    config: Config,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    #[serde(flatten)]
    manifest: Manifest,
    install_mode: &'static str,
    installed: bool,
    #[serde(flatten)]
    installation: Option<Installation>,
}

#[derive(Serialize)]
pub struct Packages {
    packages: Vec<Package>,
}

impl Installation {
    fn read(query: &mut Statement<'_>, id: &str) -> Result<Option<Self>, Error> {
        let mut rows = query.query([id])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let entry_count = row.get(0)?;
        let installed_at: String = row.get(1)?;
        let enabled: u8 = row.get(2)?;
        let priority = row.get(3)?;
        if enabled > 1 || priority > 999 || millis(&installed_at).is_none() {
            return Err(Error::Invalid);
        }
        Ok(Some(Self {
            entry_count,
            installed_at,
            config: Config {
                enabled: enabled == 1,
                priority,
            },
        }))
    }
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Config {
    enabled: bool,
    priority: u16,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    id: String,
    expected: Config,
    #[serde(default, deserialize_with = "present")]
    enabled: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    priority: Option<u16>,
}

// Missing fields preserve the current setting. Explicit null is invalid.
pub(super) fn present<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Serialize)]
pub struct Saved {
    id: String,
    #[serde(flatten)]
    config: Config,
}

const INSTALLATION: &str =
    "SELECT entry_count, imported_at, enabled, priority FROM dictionary_sources WHERE id=?1";

impl Catalog {
    // Gateway patches have no expected snapshot. Capture it before the same
    // compare-and-update used by the UI, including for custom installations.
    pub(super) fn patch_dictionary_source(
        &self,
        path: &Path,
        id: String,
        enabled: Option<bool>,
        priority: Option<u16>,
    ) -> Result<Saved, PrepareError> {
        let db = self.checked_reader(path)?;
        let expected = Installation::read(&mut db.prepare(INSTALLATION)?, &id)?
            .ok_or(Error::NotFound)?
            .config;
        self.update_dictionary_source(
            path,
            Edit {
                id,
                expected,
                enabled,
                priority,
            },
        )
    }

    pub fn update_dictionary_source(&self, path: &Path, edit: Edit) -> Result<Saved, PrepareError> {
        let Edit {
            id,
            expected,
            enabled,
            priority,
        } = edit;
        if id.trim().is_empty()
            || (enabled.is_none() && priority.is_none())
            || expected.priority > 999
            || priority.is_some_and(|p| p > 999)
        {
            return Err(Error::Invalid.into());
        }
        if !std::fs::symlink_metadata(path)?.is_file() {
            return Err(PrepareError::Version);
        }
        let mut db = super::writer(path)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        self.check(&tx)?;
        let read = || -> Result<Config, Error> {
            Ok(Installation::read(&mut tx.prepare(INSTALLATION)?, &id)?
                .ok_or(Error::NotFound)?
                .config)
        };
        let current = read()?;
        let config = Config {
            enabled: enabled.unwrap_or(current.enabled),
            priority: priority.unwrap_or(current.priority),
        };
        // A replay after a lost receipt is safe. Only compare the fields being
        // edited, so changing priority never reverts a concurrent disable.
        if config != current {
            if (enabled.is_some() && expected.enabled != current.enabled)
                || (priority.is_some() && expected.priority != current.priority)
            {
                return Err(Error::Stale.into());
            }
            if config.enabled != current.enabled {
                super::changed(tx.execute(
                    "UPDATE dictionary_sources SET enabled=?1 WHERE id=?2",
                    params![config.enabled, id],
                )?)?;
            }
            if config.priority != current.priority {
                super::changed(tx.execute(
                    "UPDATE dictionary_sources SET priority=?1 WHERE id=?2",
                    params![config.priority, id],
                )?)?;
            }
            if read()? != config {
                return Err(Error::Stale.into());
            }
        }
        tx.commit()?;
        Ok(Saved { id, config })
    }

    pub fn dictionary_packages(&self, path: &Path) -> Result<Packages, PrepareError> {
        let mut db = self.checked_reader(path)?;
        // All packages must reflect the same commit, even during a Gateway install.
        let tx = db.transaction()?;
        self.read_packages(&tx)
    }

    fn read_packages(&self, tx: &rusqlite::Transaction<'_>) -> Result<Packages, PrepareError> {
        let mut query = tx.prepare(INSTALLATION)?;
        let mut packages = Vec::with_capacity(self.dictionaries.len());
        let mut ids = HashSet::new();
        for manifest in &self.dictionaries {
            if manifest.id.trim().is_empty() || !ids.insert(&manifest.id) {
                return Err(PrepareError::Catalog);
            }
            let installation = Installation::read(&mut query, &manifest.id)?;
            packages.push(Package {
                manifest: manifest.clone(),
                install_mode: "on_demand",
                installed: installation.is_some(),
                installation,
            });
        }
        if packages.is_empty() {
            return Err(PrepareError::Catalog);
        }
        Ok(Packages { packages })
    }
}
