use super::*;

fn request(rules: &Resources, key: &str, input: &Value) -> Result<(String, u32), Error> {
    rules.validate(key, input)?;
    let id = text(&input["setId"])?;
    check(id.encode_utf16().count() <= 256)?;
    let round = u32::try_from(number(&input["round"])?).map_err(|_| Error::Invalid)?;
    Ok((id.to_owned(), round))
}

fn validate_choice(q: &Value, answer: &Value) -> Result<(), Error> {
    let options = array(&q["options"])?;
    let keys = options
        .iter()
        .map(|o| text(&o["key"]))
        .collect::<Result<HashSet<_>, _>>()?;
    let key = text(answer)?;
    check(
        key.encode_utf16().count() <= 128
            && options.len() == keys.len()
            && keys.contains(key)
            && keys.contains(text(&q["correctAnswer"])?),
    )
}

impl Catalog {
    pub fn submit_reading(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        input: Value,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let rules = &self.evidence;
        let (id, round) = request(rules, "readAnswers", &input)?;
        let date = today(ms)?;
        let day = date.to_string();
        let iso = timestamp(ms)?;
        self.checked_write(path, user, |tx| {
            let set = self
                .passages(tx, user, Some(lang), None, Some(&id))?
                .pop()
                .ok_or(Error::Stale)?;
            let questions = array(&set["questions"])?;
            let answers = array(&input["answers"])?;
            check(answers.len() == questions.len())?;
            let mut score = 0;
            let mut review = None;
            for (i, (q, answer)) in questions.iter().zip(answers).enumerate() {
                validate_choice(q, answer)?;
                if *answer == q["correctAnswer"] {
                    score += 1;
                } else if lang == Language::Ja && review.is_none() && q["focus"] == "evidence" {
                    let mut question = rules.transfer.clone();
                    question["id"] = json!(format!("{id}-transfer-{round}"));
                    let plan = json!({"setId":id,"round":round,"day":day,"index":i,
                        "selected":answer,"question":question});
                    rules.validate("review", &plan)?;
                    review = Some(plan);
                }
            }
            let latest = rules.attempt(tx, user, &id, None, false)?;
            let previous = latest
                .as_ref()
                .map(|(r, _)| number(&r["round"]))
                .transpose()?
                .unwrap_or(0);
            if previous == u64::from(round) {
                let (receipt, _) = latest.ok_or(Error::Stale)?;
                if receipt["answers"] != input["answers"] || receipt["score"] != score {
                    return Err(Error::Stale);
                }
                return Ok(receipt);
            }
            if previous + 1 != u64::from(round) {
                return Err(Error::Stale);
            }
            let n = answers.len() as u32;
            let proficiency = skills::record_reading(tx, user, lang, n, score, &iso)?;
            let receipt = json!({"setId":id,"round":round,"day":day,"score":score,
                "proficiency":proficiency,"answers":answers});
            rules.validate("reading", &receipt)?;
            changed(tx.execute(
                "INSERT INTO reading_attempts(user_id,set_id,round,receipt_json,review_json)
                 VALUES(?,?,?,?,?)",
                params![
                    user,
                    id,
                    round,
                    receipt.to_string(),
                    review.map(|v| v.to_string())
                ],
            )?)?;
            activity::record(
                tx,
                user,
                lang.code(),
                date,
                &iso,
                activity::Kind::Reading(n),
                None,
            )?;
            Ok(receipt)
        })
    }

    pub fn review_reading(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        input: Value,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let rules = &self.evidence;
        let (id, round) = request(rules, "readReview", &input)?;
        let day = today(ms)?.to_string();
        let answer = &input["answer"];
        self.checked_write(path,user,|tx|{
            if lang!=Language::Ja || self.passages(tx,user,Some(lang),None,Some(&id))?.is_empty(){
                return Err(Error::Stale);
            }
            let Some((_,Some(mut review)))=rules.attempt(tx,user,&id,Some(round),true)? else{
                return Err(Error::Stale);
            };
            if day.as_str()<=text(&review["day"])? {return Err(Error::Stale);}
            validate_choice(&review["question"],answer)?;
            if let Some(result)=review.get("result"){
                if result["answer"]!=*answer{return Err(Error::Stale);}
                return Ok(review);
            }
            let correct=review["question"]["correctAnswer"]==*answer;
            review["result"]=json!({"answer":answer,"correct":correct,"day":day});
            rules.validate("review",&review)?;
            changed(tx.execute(
                "UPDATE reading_attempts SET review_json=?1 WHERE user_id=?2 AND set_id=?3 AND round=?4",
                params![review.to_string(),user,id,round],
            )?)?;
            Ok(review)
        })
    }
}
