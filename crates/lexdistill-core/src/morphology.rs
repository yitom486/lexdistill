//! Pure dictionary morphology. Rules arrive in the desktop build catalog,
//! in the same precedence order as the Gateway's analyzers.
mod english;
mod korean;

use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Pos {
    Verb,
    Adjective,
    Noun,
    Other,
}

impl Pos {
    pub fn of_label(label: &str) -> Self {
        let label = label.trim();
        let has = |parts: &[&str]| parts.iter().any(|part| label.contains(part));
        if has(&["助动词", "助動詞", "判断", "判斷"]) {
            return Self::Other;
        }
        if has(&["形容", "連体", "连体"]) {
            return Self::Adjective;
        }
        if has(&["动词", "動詞", "五段", "一段", "カ変", "サ変", "ザ変"]) {
            return Self::Verb;
        }
        if has(&[
            "名词", "名詞", "代词", "代詞", "数词", "數詞", "量词", "量詞",
        ]) {
            return Self::Noun;
        }
        let lower = label.to_ascii_lowercase();
        let mut words = lower.split(|c: char| !c.is_ascii_alphanumeric() && c != '_');
        if lower == "v" || words.clone().any(|w| w == "verb") {
            Self::Verb
        } else if matches!(lower.as_str(), "a" | "s") || lower.contains("adjectiv") {
            Self::Adjective
        } else if lower == "n" || words.any(|w| matches!(w, "noun" | "pronoun")) {
            Self::Noun
        } else {
            Self::Other
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Verb => "动词",
            Self::Noun => "名词",
            Self::Adjective => "形容词",
            Self::Other => "其他词性",
        }
    }
}

#[derive(Serialize, Debug)]
pub struct Candidate {
    pub base: String,
    pub note: String,
    pub depth: u8,
    pub pos: Pos,
}

#[derive(Deserialize)]
struct Suffix {
    suffix: String,
    replace: String,
    note: String,
    pos: Pos,
}

#[derive(Deserialize)]
struct Prefix {
    prefix: String,
    note: String,
}

#[derive(Deserialize)]
pub struct Rules {
    english: Vec<(String, String, String, Pos)>,
    japanese: Vec<Suffix>,
    korean: Vec<Suffix>,
    prefixes: Vec<Prefix>,
}

impl Rules {
    pub fn japanese(&self, text: &str) -> Vec<Candidate> {
        if !text
            .chars()
            .any(|c| matches!(c, '぀'..='ヿ' | 'ｦ'..='ﾟ' | '一'..='鿿'))
        {
            return Vec::new();
        }
        self.expand(text, &self.japanese, false)
    }

    pub fn korean(&self, text: &str) -> Vec<Candidate> {
        if !text.chars().any(|c| matches!(c, '가'..='힣')) {
            return Vec::new();
        }
        self.expand(text, &self.korean, true)
    }

    // Breadth-first traversal keeps the shortest path and the first rule's POS.
    // A Korean stem is expanded once even though it contributes two POS hints.
    fn expand(&self, text: &str, rules: &[Suffix], korean: bool) -> Vec<Candidate> {
        let cap = if korean { 24 } else { 16 };
        let mut seen = HashSet::from([text.to_owned()]);
        let mut queue = VecDeque::from([(text.to_owned(), String::new(), 0, None)]);
        let mut out = Vec::new();
        while let Some((form, path, depth, first)) = queue.pop_front() {
            if depth >= 3 || out.len() >= cap {
                break;
            }
            let mut push = |base: String, tag: &str, pos: Pos| {
                if out.len() >= cap || base.is_empty() || !seen.insert(base.clone()) {
                    return;
                }
                let note = if path.is_empty() {
                    tag.to_owned()
                } else {
                    format!("{path}+{tag}")
                };
                let pos = first.unwrap_or(pos);
                queue.push_back((base.clone(), note.clone(), depth + 1, Some(pos)));
                out.push(Candidate {
                    base: base.clone(),
                    note: note.clone(),
                    depth: depth + 1,
                    pos,
                });
                if korean {
                    out.push(Candidate {
                        base,
                        note,
                        depth: depth + 1,
                        pos: Pos::Adjective,
                    });
                }
            };
            if korean {
                for rule in &self.prefixes {
                    if let Some(stem) = form.strip_prefix(&rule.prefix) {
                        push(stem.to_owned(), &rule.note, Pos::Verb);
                    }
                }
            }
            for rule in rules {
                if let Some(stem) = form.strip_suffix(&rule.suffix) {
                    push(format!("{stem}{}", rule.replace), &rule.note, rule.pos);
                }
            }
            if korean {
                korean::irregular(&form, |base, tag| push(base, tag, Pos::Verb));
            }
        }
        out
    }
}
