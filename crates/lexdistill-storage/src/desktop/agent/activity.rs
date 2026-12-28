//! Count follow-ups separately from assessment results. The application sends only
//! the stable topic and clock of a completed reply, never the underlying conversation.
use crate::desktop::{Error, evidence::topic, timestamp};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sample {
    topic: String,
    at: i64,
}

pub(super) fn summarize(samples: Vec<Sample>, now: i64) -> Result<Value, Error> {
    // The ledger retains at most 100 conversations of 100 messages each.
    if samples.len() > 10_000 {
        return Err(Error::Invalid);
    }
    let mut counts = BTreeMap::new();
    for sample in samples {
        let name = topic(&sample.topic).ok_or(Error::Invalid)?;
        if !(0..=now).contains(&sample.at) {
            continue;
        }
        let (count, last) = counts.entry(name).or_insert((0, 0));
        *count += 1;
        *last = sample.at.max(*last);
    }
    let mut rows: Vec<_> = counts.into_iter().collect();
    rows.sort_by_key(|(name, (_, at))| (std::cmp::Reverse(*at), *name));
    let mut data = Vec::with_capacity(rows.len());
    for (name, (count, at)) in rows {
        data.push(json!({"topic":name,"followUps":count,"lastTutoredAt":timestamp(at)?}));
    }
    Ok(Value::Array(data))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn topic_interest_is_time_bounded_sorted_and_does_not_accept_text() {
        let samples = serde_json::from_value(json!([
            {"topic":"LISTENING_DICTATION","at":999},
            {"topic":"DICTATION","at":1000},
            {"topic":"GRAMMAR","at":1000},
            {"topic":"READING","at":1001},
            {"topic":"SPEAKING","at":-1}
        ]))
        .unwrap();
        assert_eq!(
            summarize(samples, 1000).unwrap(),
            json!([
                {"topic":"DICTATION","followUps":2,"lastTutoredAt":"1970-01-01T00:00:01.000Z"},
                {"topic":"GRAMMAR","followUps":1,"lastTutoredAt":"1970-01-01T00:00:01.000Z"}
            ])
        );
        assert!(
            serde_json::from_value::<Sample>(json!({"topic":"READING","at":1,"message":"private"}))
                .is_err()
        );
        assert!(
            summarize(
                vec![Sample {
                    topic: "private".into(),
                    at: 0
                }],
                1000
            )
            .is_err()
        );
    }
}
