//! Objective exercise rules for the saved textbook contract.
use super::Error;
use crate::desktop::vocabulary_card::trimmed;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

fn text(v: &Value) -> Result<&str, Error> {
    v.as_str()
        .filter(|s| !trimmed(s).is_empty())
        .ok_or(Error::Invalid)
}

fn strings(v: &Value) -> Result<Vec<&str>, Error> {
    if v.is_string() {
        return Ok(vec![text(v)?]);
    }
    v.as_array()
        .filter(|a| !a.is_empty())
        .ok_or(Error::Invalid)?
        .iter()
        .map(text)
        .collect()
}

fn matching(exercise: &Value, answer: &Value) -> Result<bool, Error> {
    let left = strings(&exercise["left"])?;
    let right = strings(&exercise["right"])?;
    if !unique(&left) || !unique(&right) {
        return Err(Error::Invalid);
    }
    let pairs = |value: &Value| -> Result<HashMap<String, String>, Error> {
        let rows = value.as_array().ok_or(Error::Invalid)?;
        let mut result = HashMap::new();
        for pair in rows {
            let a = text(&pair["left"])?;
            let b = text(&pair["right"])?;
            if !left.contains(&a)
                || !right.contains(&b)
                || result.insert(a.to_owned(), b.to_owned()).is_some()
            {
                return Err(Error::Invalid);
            }
        }
        if result.len() != left.len() {
            return Err(Error::Invalid);
        }
        Ok(result)
    };
    Ok(pairs(answer)? == pairs(&exercise["answer"])?)
}

fn printed(key: &Value, answers: &[&str]) -> Result<Value, Error> {
    let slots = key["slots"].as_array().ok_or(Error::Invalid)?;
    if slots.len() != answers.len() {
        return Err(Error::Invalid);
    }
    let page = key["page"].as_u64().ok_or(Error::Invalid)?;
    let pages = match key["endPage"].as_u64() {
        None => page.to_string(),
        Some(end) if page.checked_add(1) == Some(end) => format!("{page}–{end}"),
        _ => return Err(Error::Invalid),
    };
    let mut missed = vec![];
    let mut numbers = HashSet::new();
    for (slot, answer) in slots.iter().zip(answers) {
        let number = slot["number"].as_u64().ok_or(Error::Invalid)?;
        let alternatives = strings(&slot["answers"])?;
        if !numbers.insert(number) || !unique(&alternatives) {
            return Err(Error::Invalid);
        }
        if !alternatives.contains(answer) {
            missed.push(number.to_string());
        }
    }
    let total = slots.len();
    let hits = total - missed.len();
    let suggestions = if missed.is_empty() {
        vec![]
    } else {
        vec![format!("请复习原题 {}。", missed.join("、"))]
    };
    Ok(json!({"score":(hits*100+total/2)/total,"maxScore":100,
        "feedback":format!("答对 {hits} / {total} 空，依据已核对的 PDF 第 {pages} 页。"),"suggestions":suggestions}))
}

fn unique(items: &[&str]) -> bool {
    items.iter().collect::<HashSet<_>>().len() == items.len()
}

fn correct(exercise: &Value, answer: &Value) -> Result<bool, Error> {
    let kind = text(&exercise["type"])?;
    if kind == "MATCHING" {
        return matching(exercise, answer);
    }
    let mut actual = strings(answer)?;
    let mut expected = strings(&exercise["answer"])?;
    match kind {
        "FILL_BLANK" if actual.len() == expected.len() => {}
        "CHOICE" | "MULTI_CHOICE" | "ORDERING" => {
            let mut options = strings(&exercise["options"])?;
            if options.len() < 2 || actual.iter().chain(&expected).any(|x| !options.contains(x)) {
                return Err(Error::Invalid);
            }
            if kind == "ORDERING" {
                options.sort_unstable();
                for words in [&actual, &expected] {
                    let mut sorted = words.clone();
                    sorted.sort_unstable();
                    if sorted != options {
                        return Err(Error::Invalid);
                    }
                }
            } else {
                if !unique(&options)
                    || !unique(&expected)
                    || !unique(&actual)
                    || (kind == "CHOICE" && (actual.len() != 1 || expected.len() != 1))
                {
                    return Err(Error::Invalid);
                }
                actual.sort_unstable();
                expected.sort_unstable();
            }
        }
        _ => return Err(Error::Invalid),
    }
    Ok(actual == expected)
}

// A saved objective key must itself be a legal answer. Use the same
// option, multiplicity and matching checks as the local grader.
pub(super) fn validate_import(item: &Value) -> Result<(), Error> {
    if matches!(
        text(&item["type"])?,
        "TRANSLATION" | "SHORT_ANSWER" | "WRITING"
    ) {
        text(&item["gradingNotes"])?;
        if let Some(answer) = item.get("answer") {
            text(answer)?;
        }
    } else if !correct(item, &item["answer"])? {
        return Err(Error::Invalid);
    }
    Ok(())
}

pub(super) fn grade(exercise: &Value, answer: &Value) -> Result<Value, Error> {
    if let Some(key) = exercise.get("printedKey") {
        let actual = strings(answer)?;
        if exercise["type"] != "FILL_BLANK" || strings(&exercise["answer"])?.len() != actual.len() {
            return Err(Error::Invalid);
        }
        return printed(key, &actual);
    }
    let hit = correct(exercise, answer)?;
    let suggestions = exercise.get("explanation").into_iter().collect::<Vec<_>>();
    Ok(json!({"score":if hit{100}else{0},"maxScore":100,
        "feedback":if hit{"回答正确。"}else{"请对照本题答案和解析，再试一次。"},"suggestions":suggestions}))
}
