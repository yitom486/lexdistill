use super::*;
use rusqlite::OptionalExtension;

const VERSION: &str = "1.1.0";

// Keep the gateway's event order and field order for outstanding advice previews.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Event {
    #[serde(rename = "ref")]
    pub reference: String,
    pub paper_id: String,
    pub ordinal: usize,
    pub opened_at: String,
    pub submitted_at: String,
    pub skill_id: String,
    pub material_key: String,
    pub item_key: String,
    pub version_id: String,
    pub correct: bool,
    pub seen: bool,
    pub new_material: bool,
    pub assistance: String,
    pub confusion: Option<&'static str>,
    pub state: String,
    pub task: Task,
    pub judgment: &'static str,
    #[serde(skip)]
    pub opened: i64,
    #[serde(skip)]
    pub submitted: i64,
}

#[derive(Default, Serialize)]
struct Score {
    correct: u32,
    total: u32,
}
impl Score {
    fn add(&mut self, correct: bool) {
        self.correct += u32::from(correct);
        self.total += 1;
    }
    fn estimate(&self) -> Value {
        if !(3..=100).contains(&self.total) {
            return Value::Null;
        }
        // Integer Beta CDF, with the same bounded search as reading-evidence 1.1.
        let n = self.total + 1;
        let a = self.correct + 1;
        let quantile = |target: f64| {
            let (mut lo, mut hi) = (0_f64, 1_f64);
            for _ in 0..48 {
                let x = (lo + hi) / 2.;
                let (mut cdf, mut combinations) = (0., 1.);
                for k in 0..=n {
                    if k >= a {
                        cdf += combinations * x.powi(k as i32) * (1. - x).powi((n - k) as i32);
                    }
                    combinations *= f64::from(n - k) / f64::from(k + 1);
                }
                if cdf < target {
                    lo = x;
                } else {
                    hi = x;
                }
            }
            (lo + hi) / 2.
        };
        json!({"mean":f64::from(a)/f64::from(n+1),"low":quantile(0.05),"high":quantile(0.95),"mass":0.9})
    }
}
#[derive(Default, Serialize)]
struct Window {
    first: Score,
    repeat: Score,
}

#[derive(Default)]
struct Measure {
    independent: Window,
    assisted: Score,
    unknown: Score,
    familiar: Score,
    delayed_new: Score,
    delayed_same: Score,
    excluded: usize,
    materials: usize,
    days: usize,
    supported: Score,
    contradicted: Score,
    missing: Score,
    missing_as_false: usize,
    false_as_missing: usize,
    latest: Option<i64>,
    refs: Vec<Value>,
    before: Window,
    after: Window,
}

fn measure(events: &[Event], anchor: Option<i64>) -> Result<Measure, Error> {
    let mut ordered: Vec<_> = events.iter().collect();
    ordered.sort_by_key(|e| (e.opened, &e.paper_id, e.ordinal));
    let mut m = Measure::default();
    let mut items = HashMap::new();
    let mut materials = HashSet::new();
    let mut days = HashSet::new();
    let mut prior = None;
    let mut paper = "";
    for e in ordered {
        if e.state != "approved" {
            m.excluded += 1;
            continue;
        }
        if paper != e.paper_id {
            prior = m.latest;
            paper = &e.paper_id;
        }
        let last = items.insert(&e.item_key, e.submitted);
        let fresh = materials.insert(&e.material_key);
        let (group, bucket, delay_from) = match e.assistance.as_str() {
            "assisted" => ("assisted", &mut m.assisted, None),
            "unknown" => ("unknown", &mut m.unknown, None),
            "declared-solo" if e.seen || last.is_some() => {
                ("repeat", &mut m.independent.repeat, last)
            }
            "declared-solo" if e.new_material && fresh => {
                ("first", &mut m.independent.first, prior)
            }
            "declared-solo" => ("familiar", &mut m.familiar, None),
            _ => return Err(Error::Invalid),
        };
        bucket.add(e.correct);
        let delayed = delay_from.is_some_and(|at| e.opened - at >= DAY);
        if group == "first" {
            match e.judgment {
                "supported" => m.supported.add(e.correct),
                "contradicted" => m.contradicted.add(e.correct),
                "missing" => m.missing.add(e.correct),
                _ => return Err(Error::Invalid),
            }
            m.missing_as_false += usize::from(e.confusion == Some("missing-as-false"));
            m.false_as_missing += usize::from(e.confusion == Some("false-as-missing"));
            if delayed {
                m.delayed_new.add(e.correct);
            }
        } else if delayed {
            m.delayed_same.add(e.correct);
        }
        if let Some(at) = anchor {
            let window = if e.submitted <= at {
                Some(&mut m.before)
            } else if e.opened >= at + DAY {
                Some(&mut m.after)
            } else {
                None
            };
            if let Some(w) = window {
                match group {
                    "first" => w.first.add(e.correct),
                    "repeat" => w.repeat.add(e.correct),
                    _ => (),
                }
            }
        }
        let d = day(&e.submitted_at)?;
        m.latest = m.latest.max(Some(e.submitted));
        m.refs.push(json!({"ref":e.reference,"paperId":paper,"ordinal":e.ordinal,"day":d,"group":group,"delayed":delayed,"correct":e.correct}));
        days.insert(d);
    }
    m.materials = materials.len();
    m.days = days.len();
    m.refs.reverse();
    m.refs.truncate(18);
    Ok(m)
}

pub(super) fn read(
    rules: &Resources,
    db: &Connection,
    user: &str,
    lang: Language,
    now: i64,
) -> Result<Value, Error> {
    check(lang == Language::En)?;
    let mut events = Vec::new();
    rules.scan(db, user, lang, Output::Reading(&mut events))?;
    let generated: Option<String> = db.query_row(
        "SELECT max(finished_at) FROM assessment_model_requests
        WHERE user_id=?1 AND language=?2 AND action='coach' AND status='completed'",
        params![user, lang.code()],
        |r| r.get(0),
    )?;
    let anchor = generated.as_deref().map(millis).transpose()?;
    let m = measure(&events, anchor)?;
    let comparison = if let Some(at) = anchor {
        json!({"generatedAt":generated,"eligibleAt":timestamp(at+DAY)?,"before":m.before,"after":m.after})
    } else {
        Value::Null
    };
    let open: Option<String> = db
        .query_row(
            "SELECT id FROM assessment_papers WHERE user_id=?1 AND language=?2
        AND mode='check' AND submitted_at IS NULL",
            params![user, lang.code()],
            |r| r.get(0),
        )
        .optional()?;
    let remaining = reading_check::unseen(rules, db, user)?.len();
    let input = hash((user, lang, &events, &open, remaining, &comparison, VERSION))?;
    let next = m.latest.max(anchor).map(|at| at + DAY);
    let untested = m.independent.first.total == 0;
    let recommendation = if open.is_some() {
        "resume"
    } else if remaining < 3 {
        "exhausted"
    } else if next.is_none() {
        "start"
    } else if untested && anchor.is_none() {
        "verify"
    } else if next.is_some_and(|at| at > now) {
        "wait"
    } else if untested {
        "verify"
    } else {
        "fresh"
    };
    let data = json!({
        "userId":user,"language":lang,"algorithmId":"reading-evidence","algorithmVersion":VERSION,"skillId":rules.reading_skill,
        "first":m.independent.first,"repeat":m.independent.repeat,"assisted":m.assisted,"unknown":m.unknown,"familiar":m.familiar,
        "delayedNew":m.delayed_new,"delayedSame":m.delayed_same,"excluded":m.excluded,"materials":m.materials,"days":m.days,
        "breakdown":{"supported":m.supported,"contradicted":m.contradicted,"missing":m.missing,
            "missingAsFalse":(m.missing.total>0).then_some(m.missing_as_false),
            "falseAsMissing":(m.contradicted.total>0).then_some(m.false_as_missing)},
        "estimate":m.independent.first.estimate(),"latestDay":m.latest.map(|ms|day(&timestamp(ms)?)).transpose()?,
        "nextCheckAt":next.map(timestamp).transpose()?,"refs":m.refs,"inputVersion":input,"openPaperId":open,
        "comparison":comparison,"remaining":remaining,"recommendation":recommendation
    });
    rules.validate("profile", &data)?;
    Ok(data)
}
