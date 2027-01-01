use super::*;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Profile {
    pub role: Persona,
    #[serde(default)]
    pub opening: String,
    pub choice: Choice,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Library {
    // Index zero is always the built-in tutor.
    pub active: usize,
    builtin: Choice,
    pub profiles: Vec<Profile>,
}

impl Choice {
    fn validate(&self) -> bool {
        self.model.as_deref().is_none_or(valid)
            && self.effort.as_deref().is_none_or(valid)
            && (self.model.is_some() || self.effort.is_none())
    }
}

impl Library {
    pub fn load(path: &Path) -> Result<Self, &'static str> {
        use std::io::{ErrorKind, Read};
        let bad = "智能体配置无法读取。";
        let file = match std::fs::File::open(path) {
            Ok(f) => f,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Self::default()),
            Err(_) => return Err(bad),
        };
        let mut data = Vec::new();
        file.take(512 * 1024 + 1)
            .read_to_end(&mut data)
            .map_err(|_| bad)?;
        if data.len() > 512 * 1024 {
            return Err(bad);
        }
        // Old per-language model settings become the built-in tutor's settings.
        let library: Self = serde_json::from_slice(&data)
            .or_else(|_| {
                serde_json::from_slice::<Choice>(&data).map(|builtin| Self {
                    builtin,
                    ..Self::default()
                })
            })
            .map_err(|_| bad)?;
        library.validate()?;
        Ok(library)
    }

    fn validate(&self) -> Result<(), &'static str> {
        if self.active > self.profiles.len() || !self.builtin.validate() {
            return Err("智能体或模型设置无效。");
        }
        let mut names = std::collections::HashSet::from(["通用导师"]);
        for p in &self.profiles {
            p.role.validate()?;
            if p.opening.chars().count() > 256 || p.opening.chars().any(char::is_control) {
                return Err("开场提问最多 256 字，仅支持单行。");
            }
            if !names.insert(&p.role.name) {
                return Err("该名称已在使用，请更换名称。");
            }
            if !p.choice.validate() {
                return Err("模型设置无效。");
            }
        }
        Ok(())
    }
    pub fn persona(&self) -> Option<&Persona> {
        self.active.checked_sub(1).map(|i| &self.profiles[i].role)
    }
    pub fn choice(&self) -> &Choice {
        match self.active.checked_sub(1) {
            Some(i) => &self.profiles[i].choice,
            None => &self.builtin,
        }
    }
    pub fn choice_mut(&mut self) -> &mut Choice {
        match self.active.checked_sub(1) {
            Some(i) => &mut self.profiles[i].choice,
            None => &mut self.builtin,
        }
    }
    pub fn remove(&mut self, index: usize) {
        self.profiles.remove(index);
        if self.active == index + 1 {
            self.active = 0;
        } else if self.active > index + 1 {
            self.active -= 1;
        }
    }
    pub fn write(&self, path: &Path) -> Result<(), &'static str> {
        self.validate()?;
        let err = "未能保存智能体，原有配置保持不变。";
        let bytes = serde_json::to_vec(self).map_err(|_| err)?;
        if bytes.len() > 512 * 1024 {
            return Err("智能体配置超过 512 KiB，请精简后重试。");
        }
        let mut temp =
            tempfile::NamedTempFile::new_in(path.parent().ok_or(err)?).map_err(|_| err)?;
        temp.write_all(&bytes).map_err(|_| err)?;
        temp.as_file().sync_all().map_err(|_| err)?;
        temp.persist(path).map_err(|_| err)?;
        Ok(())
    }
}
