use super::super::{
    live::sleep_before_frame,
    reveal::{Pace, Reveal},
};
use std::time::Duration;
use unicode_segmentation::UnicodeSegmentation;

#[test]
fn sparse_unicode_waits_for_a_complete_grapheme() {
    let mut reveal = Reveal::default();
    let text = "学👩‍💻";
    let now = Duration::ZERO;
    assert_eq!(reveal.step(text, now, Pace::Live), "学".len());
    let delay = reveal
        .pause(now)
        .expect("no frame can show half a grapheme");
    assert!(delay > Duration::from_secs_f64(1.0 / 60.0));
    assert!(delay <= Duration::from_millis(110));
    assert_eq!(reveal.step(text, delay, Pace::Live), text.len());
    assert!(reveal.pause(delay).is_none());
}

#[test]
fn bursts_are_paced_on_graphemes_and_stop_without_lag() {
    let mut r = Reveal::default();
    let frame = |r: &mut Reveal, text: &str, t, pace| r.step(text, Duration::from_millis(t), pace);
    let text = "学e\u{301}👩‍💻🇰🇷语こんにちは";
    let start = frame(&mut r, text, 0, Pace::Live);
    assert!(start > 0 && start < text.len());
    let mut previous = start;
    for t in (8..=144).step_by(8) {
        let shown = frame(&mut r, text, t, Pace::Live);
        assert!(shown >= previous && shown <= text.len());
        assert!(
            ["学", "学e\u{301}", "学e\u{301}👩‍💻", "学e\u{301}👩‍💻🇰🇷"].contains(&&text[..shown])
                || text[..shown].contains("语")
        );
        previous = shown;
    }
    assert_eq!(previous, text.len());
    let next = format!("{text}{}", "世界".repeat(30));
    let a = frame(&mut r, &next, 155, Pace::Live);
    let b = frame(&mut r, &next, 171, Pace::Live);
    assert!(a >= text.len() && a < b && b < next.len());
    assert_eq!(frame(&mut r, &next, 172, Pace::Instant), next.len());
    assert_eq!(frame(&mut r, "", 173, Pace::Live), 0);
    assert_eq!(frame(&mut r, "new", 174, Pace::Instant), 3);
}

#[test]
fn markdown_prefix_has_a_deadline_and_never_loses_plain_text() {
    let mut r = Reveal::default();
    let mut step = |text: &str, ms, pace| r.step(text, Duration::from_millis(ms), pace);
    assert_eq!(
        step("##", 0, Pace::Live),
        0,
        "an isolated heading marker flashed"
    );
    assert_eq!(step("## ", 85, Pace::Live), 0);
    let heading = "## 词义";
    assert_eq!(step(heading, 190, Pace::Live), 0);
    assert_eq!(step(heading, 290, Pace::Live), heading.len());
    let prefix = "## 词义\n\n";
    step(prefix, 320, Pace::Live);
    let marked = "## 词义\n\n**wa";
    step(marked, 430, Pace::Live);
    assert_eq!(step(marked, 520, Pace::Live), prefix.len());
    assert_eq!(step(marked, 750, Pace::Live), marked.len());
    assert_eq!(step("**", 800, Pace::Instant), 2);
}

#[test]
fn incomplete_table_row_waits_briefly_then_releases() {
    let mut reveal = Reveal::default();
    let line = "| 水 | water";
    assert_eq!(reveal.step(line, Duration::ZERO, Pace::Live), 0);
    assert_eq!(reveal.step(line, Duration::from_millis(110), Pace::Live), 0);
    assert_eq!(
        reveal.pause(Duration::from_millis(110)),
        Some(Duration::from_millis(90))
    );
    assert_eq!(
        reveal.step(line, Duration::from_millis(240), Pace::Live),
        line.len()
    );
    assert!(reveal.pause(Duration::from_millis(240)).is_none());
}

#[test]
fn normal_completion_releases_syntax_without_a_second_timeout() {
    let mut r = Reveal::default();
    let t = Duration::from_millis(90);
    let text = "##";
    assert_eq!(r.step(text, Duration::ZERO, Pace::Live), 0);
    assert_eq!(r.step(text, t, Pace::Live), 0);
    assert!(r.pause(t).is_some());
    assert_eq!(r.step(text, t, Pace::Finishing), text.len());
    assert_eq!(r.pause(t), None);
}

#[test]
fn dense_replies_finish_at_the_same_deadline_across_refresh_rates() {
    let chunk = "中e\u{301}👩‍💻🇰🇷語あ한".repeat(16);
    let boundaries: Vec<_> = chunk
        .grapheme_indices(true)
        .map(|(i, _)| i)
        .chain([chunk.len()])
        .collect();
    for hz in [60, 120, 144, 180, 240] {
        let mut r = Reveal::default();
        let mut shown = r.step(&chunk, Duration::ZERO, Pace::Live);
        let mut frames = 0;
        assert_eq!(shown, "中".len());
        for i in 1..=hz {
            let t = Duration::from_secs_f64(i as f64 / hz as f64);
            let next = r.step(&chunk, t, Pace::Live);
            assert!(boundaries.contains(&next), "split a grapheme at {hz} Hz");
            assert!(next > shown, "dense stream stalled at {hz} Hz");
            shown = next;
            frames += 1;
            if shown == chunk.len() {
                assert_eq!(r.pause(t), None);
                assert!(t <= Duration::from_millis(72) + Duration::from_secs_f64(1. / hz as f64));
                break;
            }
        }
        assert_eq!(shown, chunk.len());
        assert_eq!(frames, (0.072 * hz as f64).ceil() as usize);
    }
}

#[test]
fn sparse_wake_uses_the_current_display_and_new_arrivals_override_it() {
    let ms = Duration::from_millis;
    let short = ms(15);
    assert_eq!(sleep_before_frame(short, None), None);
    assert_eq!(sleep_before_frame(short, Some(Duration::ZERO)), None);
    assert_eq!(
        sleep_before_frame(short, Some(Duration::from_secs_f64(1. / 60.))),
        None
    );
    let fast = Duration::from_secs_f64(1. / 180.);
    let wake = sleep_before_frame(short, Some(fast)).unwrap();
    assert!(wake < short && wake + fast >= short);

    let mut r = Reveal::default();
    r.step("学👩‍💻", ms(0), Pace::Live);
    let slow = r.pause(ms(0)).unwrap();
    let text = "学👩‍💻한국어".repeat(12);
    r.step(&text, ms(10), Pace::Live);
    assert!(r.pause(ms(10)).unwrap() + ms(10) < slow);
    assert!(r.step(&text, ms(22), Pace::Live) > "学".len());
    assert_eq!(r.step("", ms(23), Pace::Instant), 0);
    assert!(r.pause(ms(23)).is_none());
}

#[test]
fn split_graphemes_and_late_frames_preserve_the_full_reply() {
    let mut r = Reveal::default();
    let mut text = String::new();
    let mut displayed = String::new();
    let ms = Duration::from_millis;
    for (at, delta) in [
        (0, "👩"),
        (5, "\u{200d}"),
        (11, "💻中"),
        (16, "文e"),
        (30, "\u{301}"),
        (95, "🇰"),
        (97, "🇷"),
        (420, "\n\n**"),
        (438, "语法**"),
        (470, "。"),
    ] {
        text.push_str(delta);
        let end = r.step(&text, ms(at), Pace::Live);
        displayed.push_str(&text[displayed.len()..end]);
        assert!(text.starts_with(&displayed));
    }
    let end = r.step(&text, ms(900), Pace::Finishing);
    displayed.push_str(&text[displayed.len()..end]);
    assert_eq!(displayed, "👩‍💻中文e\u{301}🇰🇷\n\n**语法**。");
    assert_eq!(r.pause(ms(900)), None);
}
