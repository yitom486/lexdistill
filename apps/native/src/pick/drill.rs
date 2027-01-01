//! Deliberately narrow local commands. Other requests stay in chat.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Drill {
    pub minutes: u8,
    pub(super) scope: Scope,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Scope {
    General,
    Personal,
    Weak { vocabulary: bool, recent: bool },
}

pub(super) fn number(text: &str) -> Option<u8> {
    if text.bytes().all(|b| b.is_ascii_digit()) {
        return text.parse::<u8>().ok().filter(|n| (1..=120).contains(n));
    }
    let digit = |s: &str| {
        ["一", "二", "三", "四", "五", "六", "七", "八", "九"]
            .iter()
            .position(|d| *d == s)
            .map(|n| n as u8 + 1)
    };
    if let Some((high, low)) = text.split_once('十') {
        let tens = if high.is_empty() { 1 } else { digit(high)? };
        let units = if low.is_empty() { 0 } else { digit(low)? };
        return Some(tens * 10 + units);
    }
    if text == "两" { Some(2) } else { digit(text) }
}
impl Drill {
    pub fn general(minutes: u8) -> Self {
        Self {
            minutes,
            scope: Scope::General,
        }
    }
    pub fn personal(minutes: u8) -> Self {
        Self {
            minutes,
            scope: Scope::Personal,
        }
    }
    pub fn parse(request: &str) -> Option<Self> {
        let raw = request.strip_suffix("分钟")?.trim_end();
        let pos =
            raw.rfind(|c: char| !c.is_ascii_digit() && !"一二两三四五六七八九十".contains(c))?;
        let (goal, time) = raw.split_at(pos + raw[pos..].chars().next()?.len_utf8());
        let minutes = number(time)?;
        let goal = goal.trim_end();
        if matches!(goal, "连续练习" | "题库练习" | "连练" | "刷题" | "练题") {
            return Some(Self::general(minutes));
        }
        if matches!(
            goal,
            "按最近表现练习" | "根据最近表现练习" | "按最近表现连练"
        ) {
            return Some(Self::personal(minutes));
        }
        let goal = goal.strip_prefix("针对").unwrap_or(goal);
        let goal = goal
            .strip_suffix("练习")
            .or_else(|| goal.strip_prefix("练习"))
            .or_else(|| goal.strip_prefix("练"))?;
        let recent = goal.starts_with("最近");
        let subject = goal
            .strip_prefix("最近的")
            .or_else(|| goal.strip_prefix("最近"))
            .unwrap_or(goal);
        let vocabulary = match subject {
            "薄弱词汇" | "薄弱单词" => true,
            "薄弱项" | "薄弱技能" => false,
            _ => return None,
        };
        Some(Self {
            minutes,
            scope: Scope::Weak { vocabulary, recent },
        })
    }
    pub fn label(self) -> &'static str {
        match self.scope {
            Scope::Personal => "按最近表现连练",
            Scope::General => "题库连练",
            Scope::Weak {
                vocabulary: true,
                recent: true,
            } => "近 30 天练过的薄弱词汇",
            Scope::Weak {
                vocabulary: false,
                recent: true,
            } => "近 30 天练过的薄弱项",
            Scope::Weak {
                vocabulary: true, ..
            } => "薄弱词汇",
            Scope::Weak {
                vocabulary: false, ..
            } => "薄弱项",
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn timed_drill_duration_and_intent_are_explicit() {
        for (text, n) in [
            ("针对最近的薄弱词汇练习十分钟", 10),
            ("薄弱项练习二十五分钟", 25),
            ("练题 120 分钟", 120),
            ("连练两分钟", 2),
        ] {
            assert_eq!(Drill::parse(text).unwrap().minutes, n);
        }
        for text in [
            "翻译薄弱项练习十分钟",
            "不要刷题十分钟",
            "练题0分钟",
            "连练121分钟",
            "题库练习1.5分钟",
            "连练十十分钟",
            "安排学习20分钟",
            "薄弱项练习一分钟再练两分钟",
        ] {
            assert!(Drill::parse(text).is_none(), "{text}");
        }
    }
}
