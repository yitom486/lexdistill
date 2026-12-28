use super::*;
use icu_collator::CollatorBorrowed;
use indexmap::IndexMap;

// Gateway uses localeCompare for tied papers and practice group identifiers.
pub(in crate::desktop) fn collator() -> Result<CollatorBorrowed<'static>, Error> {
    icu_collator::Collator::try_new(Default::default(), Default::default())
        .map_err(|_| Error::Invalid)
}

const DAY: i64 = 86_400_000;

#[derive(Default, Serialize)]
struct Score {
    // Order is significant when serializing the practice-plan-v3 token.
    total: u64,
    correct: u64,
}
impl Score {
    fn add(&mut self, e: &Entry) -> Result<(), Error> {
        self.total += e.total;
        self.correct += e.correct.ok_or(Error::Invalid)?;
        Ok(())
    }
    fn meets(&self, minimum: usize) -> bool {
        self.total >= minimum as u64 && self.correct * 3 >= self.total * 2
    }
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Conditions {
    solo_new: Score,
    solo_known: Score,
    assisted: Score,
    unknown: Score,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Counts {
    first_recorded: Score,
    repeated: Score,
    uncertain: Score,
    #[serde(rename = "self")]
    self_count: u64,
    model: u64,
    ungraded: u64,
    failed: u64,
}

struct Attempt<'a> {
    target: &'a Target,
    correct: bool,
    task: &'a Task,
    solo: bool,
}
type Repeats<'a> = HashMap<&'a str, Vec<Attempt<'a>>>;

#[derive(Default)]
struct Group<'a> {
    counts: Counts,
    conditions: Conditions,
    independent: Vec<Attempt<'a>>,
    latest: &'a str,
}
impl<'a> Group<'a> {
    fn add(&mut self, e: &'a Entry, repeats: &mut Repeats<'a>) -> Result<(), Error> {
        self.latest = self.latest.max(&e.day);
        let c = &mut self.counts;
        match e.grading {
            "model" => c.model += e.total,
            "self" => c.self_count += e.total,
            "ungraded" => c.ungraded += e.total,
            "grading-failed" => c.failed += e.total,
            "key" if e.seen == "first-recorded" => c.first_recorded.add(e)?,
            "key" if e.seen == "repeat" => c.repeated.add(e)?,
            _ => c.uncertain.add(e)?,
        }
        if let (Some(task), Some(target)) = (&e.task, &e.target) {
            let attempt = Attempt {
                task,
                target,
                correct: e.correct == Some(1),
                solo: e.assistance == "declared-solo",
            };
            let bucket = match e.assistance.as_str() {
                "assisted" => &mut self.conditions.assisted,
                "declared-solo" if e.new_material == Some(true) => &mut self.conditions.solo_new,
                "declared-solo" => &mut self.conditions.solo_known,
                _ => &mut self.conditions.unknown,
            };
            bucket.add(e)?;
            if e.seen == "repeat" {
                repeats.entry(&target.version_id).or_default().push(attempt);
            } else if attempt.solo && e.new_material == Some(true) {
                self.independent.push(attempt);
            }
        }
        Ok(())
    }
}

pub(super) fn summarize(entries: &[Entry], minimum: usize) -> Result<Vec<Value>, Error> {
    check(minimum > 0)?;
    let mut groups = IndexMap::new();
    let mut repeats = HashMap::new();
    let mut seen = HashSet::new();
    for e in entries {
        check(seen.insert(&e.reference))?;
        groups
            .entry((e.source, &e.skill_id, &e.task))
            .or_insert_with(Group::default)
            .add(e, &mut repeats)?;
    }
    let order = collator()?;
    for rows in repeats.values_mut() {
        rows.sort_by(|a, b| {
            a.target
                .opened
                .cmp(&b.target.opened)
                .then(b.target.submitted.cmp(&a.target.submitted))
                .then_with(|| order.compare(&a.target.paper_id, &b.target.paper_id))
        });
    }
    groups
        .into_iter()
        .map(|((source, skill, task), group)| {
            let mut v = json!(group.counts);
            v["source"] = json!(source);
            v["skillId"] = json!(skill);
            v["latestDay"] = json!(group.latest);
            if let Some(task) = task {
                v["task"] = json!(task);
                v["conditions"] = json!(group.conditions);
                progress(&mut v, group.independent, &repeats, minimum, &order)?;
            }
            Ok(v)
        })
        .collect()
}

fn stamp(ms: i64) -> Result<String, Error> {
    super::super::timestamp(ms)
}

// Never split papers tied at the cutoff. Input is ordered by submission time, newest first.
fn recent<'a>(rows: impl Iterator<Item = &'a Attempt<'a>>, minimum: usize) -> (Score, Value, i64) {
    let mut score = Score::default();
    let mut cutoff = i64::MIN;
    let mut start = i64::MAX;
    let mut example = None;
    let mut missed = false;
    for a in rows {
        let t = a.target;
        if t.submitted < cutoff {
            break;
        }
        start = start.min(t.opened);
        score.total += 1;
        score.correct += u64::from(a.correct);
        if score.total == minimum as u64 {
            cutoff = t.submitted;
        }
        if example.is_none() || (!a.correct && !missed) {
            example = Some(json!({"paperId":t.paper_id,"ordinal":t.ordinal}));
            missed = !a.correct;
        }
    }
    (score, json!(example), start)
}
fn progress(
    v: &mut Value,
    mut first: Vec<Attempt<'_>>,
    repeats: &Repeats<'_>,
    minimum: usize,
    order: &CollatorBorrowed<'_>,
) -> Result<(), Error> {
    first.sort_by(|a, b| {
        b.target
            .submitted
            .cmp(&a.target.submitted)
            .then_with(|| order.compare(&a.target.paper_id, &b.target.paper_id))
            .then(a.target.ordinal.cmp(&b.target.ordinal))
    });
    let (score, example, start) = recent(first.iter(), minimum);
    let (prior, _, _) = recent(
        first.iter().filter(|a| a.target.submitted <= start - DAY),
        minimum,
    );
    let state = if score.total == 0 {
        "unknown"
    } else if score.total < minimum as u64 {
        "collect"
    } else if !score.meets(minimum) {
        "practice"
    } else if prior.meets(minimum) {
        "reproduced"
    } else {
        "retest"
    };
    v["stage"] = json!({"state":state,"recent":score,"earlier":(prior.total>=minimum as u64).then_some(prior),
        "example":example,"latestAt":first.first().map(|a|stamp(a.target.submitted)).transpose()?});
    if let Some(t) = follow_up(v, &first, repeats, order)? {
        let eligible = t.submitted + DAY;
        let (score, example, _) = recent(
            first
                .iter()
                .filter(|a| !a.target.archived && a.target.opened >= eligible),
            minimum,
        );
        let state = if score.total < minimum as u64 {
            "collect"
        } else if score.meets(minimum) {
            "met"
        } else {
            "practice"
        };
        v["transfer"] = json!({"anchor":{"paperId":t.paper_id,"ordinal":t.ordinal,"submittedAt":t.submitted_at},
            "eligibleAt":stamp(eligible)?,"state":state,"recent":score,"example":example});
    }
    Ok(())
}

fn follow_up<'a>(
    v: &mut Value,
    first: &[Attempt<'_>],
    repeats: &Repeats<'a>,
    order: &CollatorBorrowed<'_>,
) -> Result<Option<&'a Target>, Error> {
    let mut retention = Score::default();
    let (mut missed, mut tested, mut corrected) = (0, 0, 0);
    let mut last_miss = None;
    let mut next: Option<(i64, &Target)> = None;
    let mut anchor: Option<&Target> = None;
    for a in first {
        let t = a.target;
        let mut last = t.submitted;
        let mut latest = None;
        let mut success = None;
        for r in repeats.get(t.version_id.as_str()).into_iter().flatten() {
            if r.solo && r.task.kind == a.task.kind && r.target.opened >= last + DAY {
                latest = Some(r);
                success = if r.correct {
                    success.or(Some(r.target))
                } else {
                    None
                };
            }
            // An assisted attempt also restarts the spacing clock.
            last = last.max(r.target.submitted);
        }
        if let Some(s) = success
            && anchor.is_none_or(|old| {
                s.submitted
                    .cmp(&old.submitted)
                    .then_with(|| order.compare(&old.paper_id, &s.paper_id))
                    .then(old.ordinal.cmp(&s.ordinal))
                    .is_gt()
            })
        {
            anchor = Some(s);
        }
        if a.correct {
            if let Some(r) = latest {
                retention.total += 1;
                retention.correct += u64::from(r.correct);
            }
            continue;
        }
        missed += 1;
        if let Some(r) = latest {
            tested += 1;
            if r.correct {
                corrected += 1;
                continue;
            }
            last_miss = last_miss.max(Some(&r.target.submitted_at));
        }
        let at = last + DAY;
        if next.is_none_or(|(when, old)| (at, &t.origin_id) < (when, &old.origin_id)) {
            next = Some((at, t));
        }
    }
    let pending = if let Some((at, t)) = next {
        json!({"paperId":t.paper_id,"ordinal":t.ordinal,"originId":t.origin_id,"eligibleAt":stamp(at)?})
    } else {
        Value::Null
    };
    v["retention"] = json!(retention);
    v["followUp"] = json!({"missed":missed,"tested":tested,"corrected":corrected,"lastMissAt":last_miss,"next":pending});
    Ok(anchor)
}
