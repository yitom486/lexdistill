//! Japanese pitch graph for the {pitch-graph} field. Geometry follows the card renderer.
use crate::desktop::vocabulary_card::trimmed;
use std::fmt::Write;

pub(super) fn xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub(super) fn svg(reading: &str, nucleus: f64, label: &str) -> String {
    let mut units: Vec<String> = Vec::new();
    for ch in trimmed(reading).chars() {
        if "ゃゅょャュョぁぃぅぇぉァィゥェォゎヮ".contains(ch)
            && let Some(last) = units.last_mut()
            && !matches!(last.as_str(), "っ" | "ッ")
        {
            last.push(ch);
        } else {
            units.push(ch.to_string());
        }
    }
    if units.is_empty() {
        return String::new();
    }
    let width = 20 + 30 * units.len();
    let mut path = String::new();
    let mut dots = String::new();
    let mut labels = String::new();
    let mut prev = 0;
    const ACCENT: &str = "var(--card-pitch-accent, currentColor)";
    for (i, unit) in units.iter().enumerate() {
        let x = 25 + 30 * i;
        let pos = if unit == "ー" {
            i.saturating_sub(1)
        } else {
            i
        };
        let high = if nucleus == 1.0 {
            pos == 0
        } else {
            pos != 0 && (nucleus == 0.0 || (pos as f64) < nucleus)
        };
        let y = if high { 12 } else { 32 };
        if i == 0 {
            write!(path, "M {x} {y}").unwrap();
        } else {
            write!(path, " H {x}").unwrap();
            if y != prev {
                write!(path, " V {y}").unwrap();
            }
        }
        prev = y;
        let fill = if high {
            ACCENT
        } else {
            "var(--card-surface, Canvas)"
        };
        write!(dots,r#"<circle cx="{x}" cy="{y}" r="4.5" fill="{fill}" stroke="{ACCENT}" stroke-width="2"/>"#).unwrap();
        write!(
            labels,
            r#"<text x="{x}" y="52" text-anchor="middle" font-size="13">{}</text>"#,
            xml(unit)
        )
        .unwrap();
    }
    let title = if label.is_empty() {
        xml(reading)
    } else {
        xml(&format!("{reading} {label}"))
    };
    format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} 62" width="{width}" height="62" role="img"><title>{title}</title><path d="{path}" fill="none" stroke="{ACCENT}" stroke-width="2"/>{dots}{labels}</svg>"#
    )
}
