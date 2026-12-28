use super::*;
use unicode_normalization::UnicodeNormalization;

fn evaluate(item: &Value, lang: Language, response: &str) -> Result<(Value, bool), Error> {
    let answer = &item["answer"];
    let skill = text(&item["skillIds"][0])?;
    check(
        !text(&item["prompt"])?.trim().is_empty() && !text(&item["explanation"])?.trim().is_empty(),
    )?;
    let mut q = json!({
        "id": item["id"], "type": null, "prompt": "自适应客观题", "content": item["prompt"],
        "correctAnswer": null, "explanation": item["explanation"], "testedSkillId": skill, "difficultyTier": 3
    });
    let (kind, key) = match text(&answer["type"])? {
        "MULTIPLE_CHOICE" => {
            let key = text(&answer["correctKey"])?;
            let mut keys = HashSet::new();
            let mut texts = HashSet::new();
            for option in array(&answer["options"])? {
                let k = text(&option["key"])?;
                check(
                    valid_id(k)
                        && keys.insert(k)
                        && texts.insert(text(&option["text"])?.nfkc().collect::<String>()),
                )?;
            }
            check(keys.contains(key))?;
            q["options"] = answer["options"].clone();
            ("MULTIPLE_CHOICE", key.to_owned())
        }
        "FILL_BLANK" => {
            let (key, others) = array(&answer["acceptedAnswers"])?
                .split_first()
                .ok_or(Error::Invalid)?;
            q["acceptableVariants"] = json!(others);
            ("FILL_IN_BLANK", text(key)?.to_owned())
        }
        "REORDER" => {
            let chunks = array(&answer["chunks"])?;
            let order = array(&answer["correctOrder"])?;
            check(chunks.len() == order.len())?;
            let mut seen = HashSet::new();
            let mut words = Vec::new();
            for index in order {
                let i = usize::try_from(number(index)?).map_err(|_| Error::Invalid)?;
                check(seen.insert(i))?;
                let word = text(chunks.get(i).ok_or(Error::Invalid)?)?;
                check(!word.trim().is_empty())?;
                words.push(word);
            }
            ("SENTENCE_REORDER", words.join(" "))
        }
        _ => return Err(Error::Invalid),
    };
    q["type"] = json!(kind);
    q["correctAnswer"] = json!(key);
    let correct = grade(&q, lang, response)?;
    // Match the learning engine's mistake snapshot. No choice lists or raw scripts are stored.
    let fields = q.as_object_mut().ok_or(Error::Invalid)?;
    fields.shift_remove("options");
    fields.shift_remove("acceptableVariants");
    Ok((q, correct))
}

pub(super) fn submit(tx: &Transaction<'_>, submission: &Submission<'_>) -> Result<Value, Error> {
    let (q, correct) = evaluate(
        submission.item,
        submission.progress.language,
        submission.answer,
    )?;
    if let Some(previous) = submission.replay(tx)? {
        if previous["status"] != "GRADED"
            || previous["isCorrect"] != correct
            || previous["score"].as_f64() != Some(f64::from(u8::from(correct)))
        {
            return Err(Error::Stale);
        }
    } else {
        submission.insert(tx, Some(correct))?;
        submission
            .progress
            .record(tx, &q, submission.attempt(correct))?;
    }
    Ok(json!({
        "submissionId": submission.input.submission_id, "questionId": submission.input.question_id,
        "isCorrect": correct, "score": u8::from(correct), "correctAnswer": q["correctAnswer"],
        "explanation": submission.item["explanation"], "persistedToDb": true
    }))
}
