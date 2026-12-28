//! A model-free preview and the final configuration use the same frozen catalogue and arithmetic.
use super::*;

#[derive(Debug, thiserror::Error)]
pub enum PresetError {
    #[error("预设参数无效，请检查题型、数量、等级和语音配置。")]
    Invalid(#[from] Error),
    #[error("预设不存在或版本已变化，请重新选择。")]
    Version,
    #[error("每张试卷需要 1 至 100 题。")]
    Items,
    #[error("听力题最多 20 题，请减少听力题量。")]
    AudioLimit,
    #[error("对话、短文和新闻的题量之和必须等于听力题数。")]
    Modes,
    #[error("此预设不允许写作答题格式，请使用综合练习或移除写作题。")]
    Writing,
    #[error("目标等级与当前语种不匹配。")]
    Level,
    #[error("听力需要完整的语音服务、模型和音色设置。")]
    Voices,
}

struct Plan<'a> {
    preset: &'a Value,
    blueprint: Value,
    max_audio: u64,
    attempts: u64,
    unchanged: bool,
}

impl Plan<'_> {
    fn receipt(&self) -> Value {
        let items = &self.blueprint["totalItems"];
        json!({
            "presetId":self.preset["id"], "presetVersion":self.preset["version"],
            "blueprint":self.blueprint, "budgetNote":{"newQuestionsMax":items,"finalPaperItems":items}
        })
    }

    fn objective(&self) -> Result<String, Error> {
        if self.unchanged {
            return Ok(text(&self.preset["objective"])?.into());
        }
        let name = text(&self.preset["name"])?;
        let total = &self.blueprint["totalItems"];
        Ok(format!(
            "{name}：按本次精确蓝图组卷 {total} 题：{}。题库复用优先，不足按冻结额度新出；阅读和完型题必须能由材料回答，听力音频就绪后再组卷。",
            self.blueprint
        ))
    }
}

impl Resources {
    pub(super) fn generation_level(&self, language: &str, level: &Value) -> Result<bool, Error> {
        Ok(array(&self.preset_policy["levels"][language])?.contains(level))
    }

    fn plan(&self, input: &Value) -> Result<Plan<'_>, PresetError> {
        let preset = array(&self.presets)?
            .iter()
            .find(|p| p["id"] == input["presetId"] && p["version"] == input["presetVersion"])
            .ok_or(PresetError::Version)?;
        // Preserve catalogue order in the JSON embedded in adjusted objectives.
        let mut counts = preset["categoryCounts"].clone();
        if let Some(overrides) = input["categoryCounts"].as_object() {
            for (key, value) in overrides {
                counts[key] = value.clone();
            }
        }
        let items = total(&counts)?;
        if !(1..=100).contains(&items) {
            return Err(PresetError::Items);
        }
        let max_audio = number(&counts["LISTENING"])?;
        if max_audio > 20 {
            return Err(PresetError::AudioLimit);
        }
        if number(&counts["WRITING"])? > 0
            && !array(&preset["allowedAnswerTypes"])?
                .iter()
                .any(|t| t == "WRITING")
        {
            return Err(PresetError::Writing);
        }
        let mut blueprint = json!({"totalItems":items,"categoryCounts":counts});
        if max_audio > 0 || input.get("listeningModes").is_some() {
            let mut modes = json!({});
            for key in array(&self.preset_policy["modes"])? {
                let key = text(key)?;
                let default = if max_audio > 0 {
                    preset["listeningModes"][key].as_u64().unwrap_or(0)
                } else {
                    0
                };
                modes[key] = json!(
                    input["listeningModes"]
                        .get(key)
                        .map(number)
                        .transpose()?
                        .unwrap_or(default)
                );
            }
            if total(&modes)? != max_audio {
                return Err(PresetError::Modes);
            }
            blueprint["listeningModes"] = modes;
        }
        let unchanged = counts == preset["categoryCounts"]
            && (preset["listeningModes"].is_null()
                || blueprint["listeningModes"] == preset["listeningModes"]);
        let attempts = max_audio
            .checked_mul(number(&self.preset_policy["audioAttemptsPerItem"])?)
            .ok_or(Error::Invalid)?;
        Ok(Plan {
            preset,
            blueprint,
            max_audio,
            attempts,
            unchanged,
        })
    }
}

impl Catalog {
    pub fn generation_budget(&self, input: &Value) -> Result<Value, PresetError> {
        self.evidence.validate("presetAdjustment", input)?;
        let plan = self.evidence.plan(input)?;
        let mut data = plan.receipt();
        data["maxAudio"] = json!(plan.max_audio);
        data["maxAudioAttempts"] = json!(plan.attempts);
        self.evidence.validate("presetBudget", &data)?;
        Ok(data)
    }

    pub fn resolve_generation_preset(&self, input: &Value) -> Result<Value, PresetError> {
        let rules = &self.evidence;
        rules.validate("presetResolution", input)?;
        let plan = rules.plan(input)?;
        let lang = text(&input["language"])?;
        if !rules.generation_level(lang, &input["targetLevel"])? {
            return Err(PresetError::Level);
        }
        let items = &plan.blueprint["totalItems"];
        let mut config = json!({
            "language":lang, "targetLevel":input["targetLevel"], "modelId":text(&input["modelId"])?.trim(),
            "promptVersion":plan.preset["promptVersion"], "allowedAnswerTypes":plan.preset["allowedAnswerTypes"],
            "maxQuestions":items, "categoryLimits":plan.blueprint["categoryCounts"],
            "maxDifficultyTier":rules.preset_policy["maxDifficultyTier"],
            "maxAudio":plan.max_audio, "maxAudioAttempts":plan.attempts,
            "maxPapers":rules.preset_policy["maxPapers"], "maxPaperItems":items, "textbookScopes":[]
        });
        if plan.max_audio > 0 {
            let mut audio = input["audio"].clone();
            for value in audio
                .as_object_mut()
                .ok_or(PresetError::Voices)?
                .values_mut()
            {
                if let Value::String(id) = value {
                    *id = id.trim().into();
                    if id.is_empty() {
                        return Err(PresetError::Voices);
                    }
                }
            }
            config["audio"] = audio;
        }
        let mut data = plan.receipt();
        data["config"] = config;
        data["objective"] = json!(plan.objective()?);
        rules.validate("resolvedPreset", &data)?;
        Ok(data)
    }
}
