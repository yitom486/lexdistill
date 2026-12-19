use lexdistill_core::fsrs::{Card, Error, ID, Rating, State, VERSION, schedule};

const START: i64 = 1_767_225_600_000;
const DAY: i64 = 86_400_000;

fn rate(input: Card, rating: Rating, at: i64) -> Card {
    let trace = schedule(ID, VERSION, input, rating, at).unwrap();
    assert_eq!(
        (trace.algorithm_id, trace.algorithm_version),
        ("fsrs", "6.0.1")
    );
    assert_eq!(
        (trace.input_state, trace.rating, trace.evaluated_at_ms),
        (input, rating, at)
    );
    trace.output_state
}

#[test]
fn good_progresses_from_ten_minutes_to_review() {
    let card = rate(Card::new(START), Rating::Good, START);
    assert_eq!(card.state, State::Learning);
    assert_eq!((card.stability, card.difficulty), (2.3065, 2.11810397));
    assert_eq!(card.due_at_ms, START + 600_000);
    assert_eq!(
        (card.learning_steps, card.scheduled_days),
        (Some(1), Some(0))
    );
    let next = rate(card, Rating::Good, card.due_at_ms);
    assert_eq!(next.state, State::Review);
    assert_eq!((next.reps, next.lapses), (2, 0));
    assert_eq!(next.last_reviewed_at_ms, Some(card.due_at_ms));
    assert!(next.due_at_ms >= card.due_at_ms + DAY);
}

#[test]
fn only_a_review_failure_adds_a_lapse() {
    let new = Card::new(START);
    let again = rate(new, Rating::Again, START);
    assert_eq!((again.due_at_ms, again.lapses), (START + 60_000, 0));
    let hard = rate(new, Rating::Hard, START);
    assert_eq!(hard.due_at_ms, START + 330_000);
    let easy = rate(new, Rating::Easy, START);
    assert_eq!(easy.due_at_ms, START + 8 * DAY);
    let failed = rate(easy, Rating::Again, easy.due_at_ms);
    assert_eq!((failed.state, failed.lapses), (State::Relearning, 1));
    assert_eq!(failed.due_at_ms, easy.due_at_ms + 600_000);
    let retry = rate(failed, Rating::Hard, failed.due_at_ms);
    assert_eq!(
        (retry.due_at_ms, retry.lapses),
        (failed.due_at_ms + 900_000, 1)
    );
}

#[test]
fn unknown_algorithm_is_rejected_before_calculation() {
    for (id, version) in [("sm2", VERSION), (ID, "1.0.0")] {
        assert_eq!(
            schedule(id, version, Card::new(START), Rating::Good, START),
            Err(Error::AlgorithmVersion)
        );
    }
}

#[test]
fn midnight_uses_the_utc_calendar_day() {
    let last = START + DAY - 1;
    let card = rate(Card::new(last), Rating::Easy, last);
    let same_day = rate(card, Rating::Good, last);
    let next_day = rate(card, Rating::Good, last + 1);
    assert!(next_day.stability > same_day.stability);
    // The result also preserves an instant before the Unix epoch.
    let old = rate(Card::new(-1), Rating::Easy, -1);
    assert_eq!(rate(old, Rating::Good, 0).stability, next_day.stability);
}

#[test]
fn optional_counters_can_be_absent_but_a_past_review_needs_its_time() {
    let mut card = rate(Card::new(START), Rating::Easy, START);
    let expected = rate(card, Rating::Again, card.due_at_ms);
    card.learning_steps = None;
    card.scheduled_days = None;
    assert_eq!(rate(card, Rating::Again, card.due_at_ms), expected);
    card.last_reviewed_at_ms = None;
    assert_eq!(
        schedule(ID, VERSION, card, Rating::Again, card.due_at_ms),
        Err(Error::InvalidInput)
    );
}

#[test]
fn malformed_memory_time_and_counter_overflows_are_rejected() {
    let card = rate(Card::new(START), Rating::Easy, START);
    for bad in [
        Card {
            last_reviewed_at_ms: Some(START + 1),
            ..card
        },
        Card {
            due_at_ms: i64::MAX,
            ..card
        },
        Card {
            stability: f64::NAN,
            ..card
        },
        Card {
            difficulty: f64::INFINITY,
            ..card
        },
        Card {
            stability: 0.0,
            ..card
        },
        Card {
            difficulty: 10.1,
            ..card
        },
        Card {
            reps: u32::MAX,
            ..card
        },
        Card {
            lapses: u32::MAX,
            ..card
        },
    ] {
        assert_eq!(
            schedule(ID, VERSION, bad, Rating::Again, START),
            Err(Error::InvalidInput)
        );
    }
    for time in [i64::MIN, i64::MAX, 8_640_000_000_000_000] {
        assert_eq!(
            schedule(ID, VERSION, card, Rating::Easy, time),
            Err(Error::InvalidInput)
        );
    }
}

#[test]
fn review_intervals_stay_ordered_and_capped() {
    let mut card = rate(Card::new(START), Rating::Easy, START);
    for stability in [0.001, 36_500.0] {
        card.stability = stability;
        let days = [Rating::Hard, Rating::Good, Rating::Easy]
            .map(|rating| rate(card, rating, START).scheduled_days.unwrap());
        assert_eq!(
            days,
            if stability < 1.0 {
                [1, 2, 3]
            } else {
                [36_500; 3]
            }
        );
    }
}
