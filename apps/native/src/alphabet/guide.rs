//! Project the selected script's cues only. Old stores can lack guide data.
use super::{Hangul, Kana, Row};
use serde::Deserialize;

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Script {
    recognition_cue: String,
    memory_tip: String,
    contrasts: Vec<Contrast>,
    example_words: Vec<Example>,
}
#[derive(Deserialize)]
struct Contrast {
    difference: String,
}
#[derive(Deserialize)]
struct Example {
    word: String,
    reading: String,
    meaning: String,
}

pub(super) struct Guide {
    pub glyph: String,
    pub reading: String,
    pub audio: String,
    pub details: Vec<Row>,
}

impl Guide {
    fn add(&mut self, title: &str, text: &str) {
        if !text.trim().is_empty() {
            self.details.push(Row::new(title, text.trim()));
        }
    }

    pub(super) fn kana(k: Kana, hira: bool) -> Self {
        let data = k.learning_guide;
        let key = if hira { "hiragana" } else { "katakana" };
        let script: Script =
            serde_json::from_value(data["scripts"][key].clone()).unwrap_or_default();
        let glyph = if hira { k.hiragana } else { k.katakana };
        let mut result = Self {
            audio: if k.audio_text.trim().is_empty() {
                glyph.clone()
            } else {
                k.audio_text
            },
            glyph,
            reading: k.romaji,
            details: vec![],
        };
        if let Some(tip) = data["pronunciationTip"].as_str() {
            result.add("发音要领", tip);
        }
        result.add("辨认要点", &script.recognition_cue);
        for contrast in script.contrasts.iter().take(2) {
            result.add("易混辨析", &contrast.difference);
        }
        for example in script.example_words.iter().take(2) {
            let Example {
                word,
                reading,
                meaning,
            } = example;
            let label = if word == reading {
                word.clone()
            } else {
                format!("{word}（{reading}）")
            };
            result.add("例词", &format!("{label}  ·  {meaning}"));
        }
        if script.memory_tip.is_empty() && hira {
            result.add("记忆提示", k.mnemonic.as_deref().unwrap_or_default());
        } else {
            result.add("记忆提示", &script.memory_tip);
        }
        result
    }

    pub(super) fn hangul(h: Hangul) -> Self {
        // A bare compatibility jamo can be read as the letter name. Provide
        // an audible syllable in the correct position unless the course does.
        let (position, syllable) = match h.kind.as_str() {
            "CONSONANT" => (
                "初声",
                compose(
                    "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ",
                    &h.jamo,
                    '가',
                    21 * 28,
                ),
            ),
            "CODA" => (
                "收音",
                compose(
                    "ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ",
                    &h.jamo,
                    '악',
                    1,
                ),
            ),
            _ => (
                "元音",
                compose(
                    "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ",
                    &h.jamo,
                    '아',
                    28,
                ),
            ),
        };
        let audio = if h.audio_text.trim().is_empty() || h.audio_text == h.jamo {
            syllable.map_or_else(|| h.jamo.clone(), |s| s.to_string())
        } else {
            h.audio_text
        };
        let sound = if h.jamo == "ㅇ" && h.kind == "CONSONANT" {
            "不发音"
        } else {
            &h.romanization
        };
        let reading = format!("{}   ·   {position} {sound}   ·   示范 {audio}", h.name);
        let mut result = Self {
            audio,
            glyph: h.jamo,
            reading,
            details: vec![],
        };
        let cue = match h.kind.as_str() {
            "CONSONANT" => "与元音 ㅏ 拼读，留意音节开头。",
            "CODA" => "对比 아 和示范音节，留意末尾的收音，不要再加元音。",
            _ => "用不发音的 ㅇ 作初声，听元音本身。",
        };
        if syllable.is_some_and(|s| s.to_string() == result.audio) {
            result.add("跟读方法", cue);
        }
        result.add("记忆提示", h.mnemonic.as_deref().unwrap_or_default());
        result
    }
}

// Unicode Hangul syllable order: 19 initials × 21 vowels × 28 finals.
fn compose(order: &str, jamo: &str, base: char, stride: u32) -> Option<char> {
    let mut chars = jamo.chars();
    let letter = chars.next()?;
    if chars.next().is_some() {
        return None;
    }
    let index = order.chars().position(|c| c == letter)?;
    char::from_u32(base as u32 + index as u32 * stride)
}
