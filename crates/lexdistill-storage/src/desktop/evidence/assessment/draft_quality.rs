use super::*;
use regex::Regex;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

// Only the bundled catalog supplies patterns, never the learner database or IPC.
#[derive(Deserialize)]
#[serde(try_from = "String")]
struct Pattern(Regex);

impl TryFrom<String> for Pattern {
    type Error = regex::Error;
    fn try_from(source: String) -> Result<Self, Self::Error> {
        Regex::new(&source).map(Self)
    }
}

#[derive(Deserialize)]
struct Categories {
    direct: Pattern,
    indirect: Pattern,
    marker: Option<Pattern>,
    when: Option<Pattern>,
    #[serde(rename = "where")]
    location: Pattern,
    time: Pattern,
    place: Pattern,
    weekday: Pattern,
    clock: Pattern,
}

#[derive(Deserialize)]
pub(in crate::desktop::evidence) struct DraftRules {
    key: Pattern,
    marked: Pattern,
    #[serde(flatten)]
    categories: HashMap<String, Categories>,
}

fn visible(v: &Value) -> Result<String, Error> {
    static HIDDEN: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\p{Default_Ignorable_Code_Point}").unwrap());
    let normalized = text(v)?.nfkc().collect::<String>();
    Ok(HIDDEN
        .replace_all(&normalized, "")
        .split(js_space)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" "))
}

impl DraftRules {
    pub(super) fn conflict(
        &self,
        q: &Value,
        evidence: &Value,
        lang: Language,
    ) -> Result<Option<String>, Error> {
        static LETTER_OR_NUMBER: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"[\p{L}\p{N}]").unwrap());
        let prompt = visible(&q["prompt"])?;
        if prompt.is_empty() {
            return Ok(Some("题干没有可见文字。".into()));
        }
        let quote = &evidence["quote"];
        if !quote.is_null() && !LETTER_OR_NUMBER.is_match(&visible(quote)?) {
            return Ok(Some("引用缺少可核对的文字或数字。".into()));
        }
        if q["type"] == "fill" {
            for answer in array(&q["answers"])? {
                if visible(answer)?.chars().all(|c| c == '_' || js_space(c)) {
                    return Ok(Some("填空答案只有空白或占位符。".into()));
                }
            }
            return Ok(None);
        }
        if self.key.0.is_match(&prompt) {
            return Ok(Some("题干中标出了答案。".into()));
        }
        let options = array(&q["options"])?;
        let values = options.iter().map(visible).collect::<Result<Vec<_>, _>>()?;
        if values.iter().any(String::is_empty) {
            return Ok(Some("选项没有可见内容。".into()));
        }
        if values.iter().collect::<HashSet<_>>().len() != values.len() {
            return Ok(Some("选项去除不可见字符后重复。".into()));
        }
        if values
            .iter()
            .any(|s| self.key.0.is_match(s) || self.marked.0.is_match(s))
        {
            return Ok(Some("选项中带有答案标记。".into()));
        }
        if !text(&q["skillId"])?.starts_with(&format!("{}.reading.", prefix(lang))) {
            return Ok(None);
        }
        let rules = self.categories.get(lang.code()).ok_or(Error::Invalid)?;
        rules.mismatch(&assessment_text(text(&q["prompt"])?), options)
    }
}

impl Categories {
    fn mismatch(&self, prompt: &str, options: &[Value]) -> Result<Option<String>, Error> {
        if !self.direct.0.is_match(prompt)
            || prompt
                .split_once(['?', '。'])
                .is_some_and(|(_, rest)| !rest.is_empty())
        {
            return Ok(None);
        }
        let tail = if let Some(marker) = &self.marker {
            if marker.0.find_iter(prompt).count() != 1 {
                return Ok(None);
            }
            prompt
        } else {
            prompt.split_once(' ').ok_or(Error::Invalid)?.1
        };
        if self.indirect.0.is_match(tail) {
            return Ok(None);
        }
        let place = self.location.0.is_match(prompt);
        let clock = self.time.0.is_match(prompt);
        if !place
            && !clock
            && self
                .when
                .as_ref()
                .is_some_and(|when| !when.0.is_match(prompt))
        {
            return Ok(None);
        }
        for (i, raw) in options.iter().enumerate() {
            let value = assessment_text(text(raw)?);
            let option = value.strip_suffix(['.', '!', '。']).unwrap_or(&value);
            let label = char::from(b'A' + i as u8);
            if place && (self.weekday.0.is_match(option) || self.clock.0.is_match(option)) {
                return Ok(Some(format!("题干问地点，选项 {label} 只给出了时间。")));
            }
            if !place && self.place.0.is_match(option) {
                return Ok(Some(format!("题干问时间，选项 {label} 只给出了地点。")));
            }
            if clock && self.weekday.0.is_match(option) {
                return Ok(Some(format!("题干问具体时刻，选项 {label} 只给出了星期。")));
            }
        }
        Ok(None)
    }
}
