//! Text-mode subset of packages/content/src/pdf/markdown-to-ast.ts. No PDF
//! layout, model classifications or generated translations enter this path.
use super::{PrepareError, prefix};
use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

macro_rules! pattern {
    ($source:literal) => {{
        static RE: LazyLock<Regex> = LazyLock::new(|| Regex::new($source).unwrap());
        &*RE
    }};
}

fn language(text: &str) -> &'static str {
    let kana = pattern!(r"[぀-ヿｦ-ﾟ]").find_iter(text).count();
    let hangul = pattern!(r"[가-힣ㄱ-ㅎㅏ-ㅣ]").find_iter(text).count();
    if hangul > kana {
        "KO"
    } else if kana > 0 {
        "JA"
    } else if text.bytes().any(|b| b.is_ascii_alphabetic()) {
        "EN"
    } else {
        "JA"
    }
}

fn number(s: &str) -> Option<u64> {
    if let Ok(n) = s.parse() {
        return Some(n);
    }
    let digit = |v: &str| {
        "一二三四五六七八九"
            .chars()
            .position(|c| v.starts_with(c) && v.len() == c.len_utf8())
            .map(|n| n as u64 + 1)
    };
    if s.contains('百') {
        return None;
    }
    if let Some((a, b)) = s.split_once('十') {
        Some(digit(a).unwrap_or(1) * 10 + digit(b).unwrap_or(0))
    } else {
        digit(s)
    }
}

#[derive(PartialEq)]
enum Key {
    Number(u64),
    Review(String),
}
fn key(title: &str) -> Option<Key> {
    if let Some(c) =
        pattern!(r"第\s*([0-9一二三四五六七八九十百]+)\s*[課课章节節回話话]").captures(title)
        && let Some(n) = number(&c[1])
    {
        return Some(Key::Number(n));
    }
    pattern!(r"(?:復習|复习)\s*[A-Z]?")
        .find(title)
        .map(|v| Key::Review(v.as_str().split_whitespace().collect()))
}

fn header(line: &str) -> Option<&str> {
    let c = pattern!(r"^#{1,6}\s+(.+)$").captures(line.trim())?;
    let t = c.get(1)?.as_str().trim();
    pattern!(r"(?i)第\s*[0-9一二三四五六七八九十百]+\s*[課课章节節回話话]|(?:lesson|unit)\s*[0-9]+|(?:復習|复习)").is_match(t).then_some(t)
}
fn normalized(t: &str) -> &str {
    if pattern!(r"(?i)(?:lesson|unit)\s*[0-9]+$").is_match(t) {
        return t;
    }
    pattern!(r"[\s…·.．]*[0-9]{1,4}$")
        .find(t)
        .map_or(t, |m| t[..m.start()].trim())
}
struct Group<'a> {
    title: &'a str,
    key: Option<Key>,
    lines: Vec<&'a str>,
}
fn groups(text: &str) -> Result<Vec<Group<'_>>, PrepareError> {
    // Only numbered chapters and review units suppress the opening cover.
    let has_key = text
        .split('\n')
        .filter_map(header)
        .any(|h| key(h).is_some());
    let mut groups: Vec<Group> = vec![];
    let mut last = None;
    let mut current = None;
    for line in text.split('\n') {
        let heading = header(line);
        if let Some(t) = heading {
            let norm = normalized(t);
            if last == Some(norm) {
                continue;
            }
            last = Some(norm);
        }
        if heading.is_some() || current.is_none() {
            let title = heading.unwrap_or_default();
            let k = key(title);
            if has_key && k.is_none() && groups.is_empty() {
                continue;
            }
            if k.is_some()
                && let Some(i) = groups.iter().position(|g| g.key == k)
            {
                let bare = pattern!(r"^第\s*[0-9一二三四五六七八九十百]+\s*[課课章节節回話话]$");
                if bare.is_match(title) && !bare.is_match(groups[i].title) {
                    groups[i].title = title
                }
                current = Some(i);
            } else {
                if groups.len() >= 64 {
                    return Err(PrepareError::TextImport("课文超过 64 课，请分批导入。"));
                }
                current = Some(groups.len());
                groups.push(Group {
                    title,
                    key: k,
                    lines: vec![],
                });
            }
        }
        if heading.is_none()
            && !line.trim().is_empty()
            && let Some(i) = current
        {
            groups[i].lines.push(line)
        }
    }
    Ok(groups)
}

fn clean(line: &str) -> Option<String> {
    let line = line.trim();
    if line.is_empty()
        || line.starts_with("```")
        || pattern!(r"(?i)^<!--\s*Page\s+[0-9]+\s*-->$").is_match(line)
    {
        return None;
    }
    let stripped = pattern!(r"^(?:(?:[-*+]|[0-9]+[.)])\s+|[0-9]+・)").replace(line, "");
    let stripped = pattern!(r"^#{1,6}\s+").replace(stripped.trim(), "");
    let s = stripped.trim();
    if pattern!(r"(?i)^(?:目录|目次|contents?|index)$|\.\.\.|……|^!\[.*\]\(.*\)$|^https?://\S+$")
        .is_match(s)
    {
        return None;
    }
    let plain = pattern!(r"[\s|]+").replace_all(s, " ");
    let text = plain
        .trim()
        .strip_prefix('>')
        .unwrap_or(plain.trim())
        .trim()
        .replace(['*', '_', '~'], "");
    let t = text.trim();
    if pattern!(r"^[0-9\s.,;:!?。，；：！？、…—·\-–]+$").is_match(t)
        || t.matches('�').count() * 10 > t.encode_utf16().count()
        || pattern!(r"[一-鿿぀-ヿｦ-ﾟ가-힣ㄱ-ㅎㅏ-ㅣA-Za-z0-9]")
            .find_iter(t)
            .take(2)
            .count()
            < 2
    {
        return None;
    }
    Some(t.into())
}

fn dialogue(line: &str) -> Option<Value> {
    let (speaker, text) = if let Some(c) = pattern!(r"^(.{1,12})[：:]\s*(.+)$").captures(line) {
        let name = c.get(1)?.as_str().trim();
        let text = c.get(2)?.as_str().trim();
        if name.bytes().all(|b| b.is_ascii_digit())
            || text.is_empty()
            || pattern!(r"(?i)^https?:").is_match(text)
        {
            return None;
        }
        (name, text)
    } else {
        let quoted = [('「', '」'), ('"', '"'), ('“', '”')]
            .into_iter()
            .find_map(|(a, b)| line.strip_prefix(a)?.strip_suffix(b))
            .filter(|s| !s.is_empty());
        if quoted.is_none() && line.encode_utf16().count() < 2 {
            return None;
        }
        ("课文", quoted.unwrap_or(line).trim())
    };
    let mut ja = text;
    let mut zh = "";
    let tail = text.trim_end_matches(['。', '！', '？']).trim_end();
    if let Some(t) = tail.strip_suffix(['）', ')'])
        && let Some((a, b)) = t.rsplit_once(['（', '('])
        && !a.trim().is_empty()
        && (2..=200).contains(&b.encode_utf16().count())
        && pattern!(r"[一-鿿]").is_match(b)
        && !pattern!(r"[぀-ヿｦ-ﾟA-Za-z()（）]").is_match(b)
    {
        ja = a.trim();
        zh = b.trim();
    }
    Some(json!({"speaker":speaker,"japanese":ja,"chinese":zh}))
}

fn split(line: &str) -> impl Iterator<Item = &str> {
    let mut start = 0;
    line.char_indices()
        .filter_map(move |(i, c)| {
            if !"。！？」!?.".contains(c) {
                return None;
            }
            let end = i + c.len_utf8();
            let rest = line[end..].trim_start();
            if (c != '」' && rest.starts_with(['「', '"', '“']))
                || pattern!(r"^[^\s。！？」!?.：:]{1,12}[：:]").is_match(rest)
            {
                Some(end)
            } else {
                None
            }
        })
        .chain([line.len()])
        .map(move |end| {
            let part = line[start..end].trim();
            start = end;
            part
        })
}

// EPUB files have real chapter boundaries. Preserve them for narrative titles
// while retaining the same numbered lesson splitting within each file.
fn chapter_groups(chapters: &[String]) -> Result<Vec<Group<'_>>, PrepareError> {
    let mut result = Vec::new();
    for chapter in chapters {
        let mut parts = groups(chapter)?;
        if let Some(first) = parts.first_mut()
            && first.title.is_empty()
            && let Some(title) = first.lines.first().and_then(|s| s.strip_prefix("# "))
        {
            first.title = title;
            first.lines.remove(0);
        }
        result.extend(parts.into_iter().filter(|p| !p.lines.is_empty()));
        if result.len() > 64 {
            return Err(PrepareError::TextImport("课文超过 64 课，请分批导入。"));
        }
    }
    Ok(result)
}

pub(super) fn parse(
    text: &str,
    title: &str,
    id: &str,
    publisher: &str,
    chapters: Option<&[String]>,
) -> Result<Value, PrepareError> {
    let groups = match chapters {
        Some(pages) if matches!(publisher, super::PDF_TEXT | super::PDF_SCAN) => pages
            .iter()
            .map(|page| {
                let mut lines = page.lines();
                Group {
                    title: lines.next().unwrap_or_default(),
                    key: None,
                    lines: lines.collect(),
                }
            })
            .collect(),
        Some(chapters) => chapter_groups(chapters)?,
        None => groups(text)?,
    };
    let mut lessons = vec![];
    for (index, group) in groups.into_iter().enumerate() {
        let mut lines = Vec::new();
        for line in group.lines.into_iter().filter_map(clean) {
            for d in split(&line).filter_map(dialogue) {
                if lines.len() >= 300 {
                    return Err(PrepareError::TextImport(
                        "单课超过 300 句，请分成多课再导入。",
                    ));
                }
                lines.push(d);
            }
        }
        if lines.is_empty() {
            if matches!(publisher, super::PDF_TEXT | super::PDF_SCAN) {
                return Err(PrepareError::TextImport(
                    "有页面缺少可学习的正文，未导入 PDF。",
                ));
            }
            continue;
        }
        // An EPUB chapter may start with a title and no prose before Unit 1.
        // Keep text imports compatible with the numbering used by existing books.
        let n = if chapters.is_some() {
            lessons.len() + 1
        } else {
            index + 1
        };
        let heading = if group.title.is_empty() {
            format!("第 {n} 课")
        } else {
            group.title.to_string()
        };
        lessons.push(
            json!({"id":format!("{id}-l{n}"),"lessonNumber":n,"title":heading,"dialogues":lines,
            "vocabularies":[],"grammarPoints":[],"exercises":[]}),
        );
    }
    if lessons.is_empty() {
        return Err(PrepareError::TextImport(
            "没有识别到可读的课文句子，请检查正文。",
        ));
    }
    Ok(
        json!({"id":id,"language":language(text),"title":title,"shortTitle":prefix(title,12),
        "level":"N5","publisher":publisher,"lessons":lessons}),
    )
}
