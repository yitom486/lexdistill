//! Project only the chosen chapter, using the same precedence as the document model.
use super::{Catalog, Error, Language};
use crate::desktop::objective::field;
use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

pub(super) struct Lesson {
    pub book: String,
    pub title: String,
    pub exercises: Vec<Value>,
    pub words: Vec<(String, String, String)>,
    pub lines: Vec<(String, String, String)>,
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn rows<'a>(v: &'a Value, k: &str) -> impl Iterator<Item = &'a Value> {
    v[k].as_array().into_iter().flatten()
}

impl Lesson {
    pub fn read(
        catalog: &Catalog,
        book: &Value,
        lesson: &str,
        language: Language,
    ) -> Result<Self, Error> {
        let stored = book["kind"] == "stored";
        let (source, chapters) = if stored {
            catalog
                .evidence
                .validate("chapterManifest", &book["chapters"])?;
            (book, "chapters")
        } else {
            let ast = &book["ast"];
            catalog.evidence.validate("legacyTextbook", ast)?;
            if !field(ast, "language")?.eq_ignore_ascii_case(language.code()) {
                return Err(Error::Invalid);
            }
            (ast, "lessons")
        };
        let mut matches = rows(source, chapters).filter(|l| l["id"] == lesson);
        let node = matches.next().ok_or(Error::Stale)?;
        if matches.next().is_some() || matches!(text(node, "status"), "pending" | "failed") {
            return Err(Error::Stale);
        }
        let mut out = Lesson {
            book: field(source, "title")?.into(),
            title: field(node, "title")?.into(),
            exercises: Vec::new(),
            words: Vec::new(),
            lines: Vec::new(),
        };
        if stored {
            out.stored(catalog, book)?;
        } else if let Some(content) = node.get("content") {
            for e in rows(content, "exercises") {
                let mut item = e.clone();
                item["answer"] = e["answer"]["text"].clone();
                item["options"] =
                    Value::Array(rows(e, "options").map(|v| v["text"].clone()).collect());
                out.exercises.push(item);
            }
            for word in rows(content, "vocabularies") {
                out.word(
                    text(word, "surface"),
                    text(word, "reading"),
                    text(word, "gloss"),
                    text(word, "pos"),
                );
            }
            for line in rows(content, "blocks") {
                out.line(
                    text(line, "speaker"),
                    text(line, "text"),
                    text(line, "translation"),
                );
            }
        } else {
            out.exercises.extend(rows(node, "exercises").cloned());
            for word in rows(node, "vocabularies") {
                out.word(
                    text(word, "kanji"),
                    text(word, "kana"),
                    text(word, "chinese"),
                    word["pos"].as_str().unwrap_or("名词"),
                );
            }
            for line in rows(node, "dialogues") {
                out.line(
                    text(line, "speaker"),
                    text(line, "japanese"),
                    text(line, "chinese"),
                );
            }
        }
        Ok(out)
    }

    fn stored(&mut self, catalog: &Catalog, book: &Value) -> Result<(), Error> {
        let parse = |raw: &str| serde_json::from_str::<Value>(raw).map_err(|_| Error::Invalid);
        for row in rows(book, "exercises") {
            let Some(raw) = row["answerJson"].as_str() else {
                continue;
            };
            let answer = parse(raw)?;
            // A single input cannot represent matching pairs or multiple independent blanks.
            let answer = match &answer {
                Value::Array(a) if a.len() == 1 => &a[0],
                other => other,
            };
            if !answer.is_string() {
                continue;
            }
            let mut item = json!({"type":row["type"],"prompt":row["prompt"],"explanation":row["explanation"],"answer":answer});
            if let Some(options) = row["optionsJson"].as_str() {
                item["options"] = parse(options)?;
            }
            if row["type"] == "FILL_BLANK"
                && row["source"] == "TEXTBOOK"
                && !text(book, "sourceFingerprint").is_empty()
            {
                // The original PDF must have a confirmed key before any route can grade it.
                let Some(raw) = row["printedKeyJson"].as_str() else {
                    continue;
                };
                let key = catalog.evidence.parse("printedKey", raw.to_owned())?;
                if key["fingerprint"] != book["sourceFingerprint"]
                    || rows(&key, "slots").count() != 1
                {
                    return Err(Error::Stale);
                }
                let answers = key["slots"][0]["answers"]
                    .as_array()
                    .ok_or(Error::Invalid)?;
                item["answer"] = answers.first().ok_or(Error::Invalid)?.clone();
                if answers.len() > 1 {
                    item["acceptableVariants"] = json!(&answers[1..]);
                }
            }
            self.exercises.push(item);
        }
        for pair in rows(book, "vocabulary") {
            let (global, local) = (&pair["global"], &pair["local"]);
            self.word(
                text(global, "word"),
                text(global, "reading"),
                text(local, "meaning"),
                text(local, "partOfSpeech"),
            );
        }
        for article in rows(book, "articles") {
            self.article(text(article, "text"), text(article, "translation"));
        }
        for line in rows(book, "sentences") {
            self.line(
                text(line, "speaker"),
                text(line, "text"),
                text(line, "translation"),
            );
        }
        Ok(())
    }

    fn word(&mut self, word: &str, reading: &str, meaning: &str, pos: &str) {
        if word.trim().is_empty() || meaning.trim().is_empty() {
            return;
        }
        let content = if !reading.is_empty() && reading != word {
            format!("{word}（{reading}）")
        } else {
            word.into()
        };
        let mut why = format!("{} · {pos}", self.title);
        if !reading.is_empty() {
            why.push_str(&format!(" · {reading}"));
        }
        self.words.push((content, meaning.trim().into(), why));
    }

    fn line(&mut self, who: &str, line: &str, translation: &str) {
        let line = line.trim();
        if line.is_empty() || translation.trim().is_empty() {
            return;
        }
        let content = if who.is_empty() {
            line.into()
        } else {
            format!("{who}：{line}")
        };
        self.lines.push((
            content,
            translation.trim().into(),
            format!("出自{}课文", self.title),
        ));
    }

    fn article(&mut self, original: &str, translated: &str) {
        static SPEAKER: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"^(.{1,16})[：:]\s*(.+)$").unwrap());
        fn parts(s: &str) -> Option<(&str, &str)> {
            let c = SPEAKER.captures(s)?;
            Some((c.get(1)?.as_str().trim(), c.get(2)?.as_str().trim()))
        }
        fn speaker(s: &str) -> Option<(&str, &str)> {
            parts(s).filter(|(name, _)| !name.bytes().all(|c| c.is_ascii_digit()))
        }
        fn lines(s: &str) -> Vec<&str> {
            s.lines().map(str::trim).filter(|s| !s.is_empty()).collect()
        }
        let source = lines(original);
        if source
            .iter()
            .filter(|s| speaker(s).is_some())
            .take(2)
            .count()
            < source.len().min(2)
        {
            self.line("", original, translated);
            return;
        }
        for (line, translation) in source.into_iter().zip(lines(translated)) {
            if let Some((who, words)) = speaker(line) {
                self.line(
                    who,
                    words,
                    parts(translation).map_or(translation, |(_, t)| t),
                );
            } else {
                self.line("", line, translation);
            }
        }
    }
}
