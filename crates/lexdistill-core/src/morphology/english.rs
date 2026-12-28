use super::{Candidate, Pos, Rules};
use Pos::{Adjective, Noun, Verb};

fn consonant(byte: u8) -> bool {
    b"bcdfghjklmnpqrstvwxz".contains(&byte)
}

fn doubled(stem: &str) -> bool {
    matches!(stem.as_bytes(), [..,a,b] if a==b && consonant(*a))
}

impl Rules {
    pub fn english(&self, surface: &str) -> Vec<Candidate> {
        let text = surface.to_ascii_lowercase();
        let n = text.len();
        if n < 3
            || !text.as_bytes()[0].is_ascii_lowercase()
            || !text
                .bytes()
                .all(|b| b.is_ascii_lowercase() || matches!(b, b'\'' | b'-'))
        {
            return Vec::new();
        }
        let mut out = Vec::new();
        let mut push = |base: &str, note: &str, pos| {
            if out.len() < 12
                && !out
                    .iter()
                    .any(|c: &Candidate| c.base == base && c.note == note && c.pos == pos)
            {
                out.push(Candidate {
                    base: base.to_owned(),
                    note: note.to_owned(),
                    depth: 1,
                    pos,
                });
            }
        };
        for (word, base, note, pos) in &self.english {
            if *word == text {
                push(base, note, *pos);
            }
        }
        if n > 3
            && let Some(base) = text.strip_suffix("'s").or_else(|| text.strip_suffix("'"))
        {
            push(base, "所有格", Noun);
        }
        let ends = |tails: &[&str]| tails.iter().any(|tail| text.ends_with(tail));
        if n > 4 && text.ends_with("oes") {
            push(&text[..n - 2], "复数", Noun);
        } else if n > 3 && text.ends_with('s') && !ends(&["ss", "us", "is", "ous"]) {
            let stem = if n > 4 && text.ends_with("ies") {
                format!("{}y", &text[..n - 3])
            } else if n > 4 && ends(&["ses", "xes", "zes", "ches", "shes"]) {
                text[..n - 2].to_owned()
            } else {
                text[..n - 1].to_owned()
            };
            push(&stem, "复数", Noun);
            push(&stem, "三单", Verb);
        }

        if n > 4
            && let Some(stem) = text.strip_suffix("ed")
        {
            if text.ends_with("ied") {
                push(&format!("{}y", &text[..n - 3]), "过去式", Verb);
            } else if n > 5 && doubled(stem) {
                push(&text[..n - 3], "过去式", Verb);
            } else {
                if !text.ends_with("eed") {
                    push(stem, "过去式", Verb);
                }
                push(&text[..n - 1], "过去式", Verb);
            }
        }

        for (tail, tag, pos) in [
            ("ing", "现在分词", Verb),
            ("est", "最高级", Adjective),
            ("er", "比较级", Adjective),
        ] {
            let Some(stem) = text.strip_suffix(tail) else {
                continue;
            };
            if stem.len() <= 2 {
                continue;
            }
            let root = &stem[..stem.len() - 1];
            if tail == "ing" && stem.ends_with('y') {
                push(&format!("{root}ie"), tag, pos);
            } else if stem.ends_with('i')
                && (tail == "est" || (tail == "er" && consonant(root.as_bytes()[root.len() - 1])))
            {
                push(&format!("{root}y"), tag, pos);
            } else if stem.len() > 3 && doubled(stem) {
                push(root, tag, pos);
            } else {
                push(stem, tag, pos);
                push(&format!("{stem}e"), tag, pos);
            }
        }
        if n > 5
            && let Some(stem) = text.strip_suffix("ly")
        {
            push(stem, "副词", Adjective);
        }
        out
    }
}
