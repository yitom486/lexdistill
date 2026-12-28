//! Hangul syllables are ordered by onset, vowel and final consonant.
const ONSETS: &str = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const VOWELS: &str = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
const FINALS: &str = " ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ";

struct Syllable {
    onset: char,
    vowel: char,
    end: char,
}

impl Syllable {
    fn parse(c: char) -> Option<Self> {
        if !('가'..='힣').contains(&c) {
            return None;
        }
        let offset = c as usize - '가' as usize;
        Some(Self {
            onset: ONSETS.chars().nth(offset / 28 / 21)?,
            vowel: VOWELS.chars().nth(offset / 28 % 21)?,
            end: FINALS.chars().nth(offset % 28)?,
        })
    }

    fn compose(&self, vowel: char, end: char) -> char {
        let index =
            |alphabet: &str, c| alphabet.chars().position(|x| x == c).expect("known jamo") as u32;
        let offset =
            (index(ONSETS, self.onset) * 21 + index(VOWELS, vowel)) * 28 + index(FINALS, end);
        char::from_u32('가' as u32 + offset).expect("Hangul syllable")
    }
}

pub(super) fn irregular(word: &str, mut emit: impl FnMut(String, &str)) {
    let mut chars = word.char_indices().rev();
    let Some((i, tail)) = chars.next() else {
        return;
    };
    let Some(last) = Syllable::parse(tail) else {
        return;
    };
    let prev = chars
        .next()
        .and_then(|(j, c)| Some((j, Syllable::parse(c)?)));

    // The formal ending attaches ㅂ directly to the stem (갑니다, 갑니까).
    if matches!(tail, '다' | '까')
        && matches!(
            prev,
            Some((
                _,
                Syllable {
                    onset: 'ㄴ',
                    vowel: 'ㅣ',
                    ..
                }
            ))
        )
        && let Some((k, c)) = chars.next()
        && let Some(stem) = Syllable::parse(c)
        && stem.end == 'ㅂ'
    {
        emit(
            format!("{}{}다", &word[..k], stem.compose(stem.vowel, ' ')),
            "现在时",
        );
    }
    if tail == '다' {
        return;
    }
    if last.end == 'ㅆ' {
        emit(
            format!("{}{}다", &word[..i], last.compose(last.vowel, ' ')),
            "过去时",
        );
    }

    if let Some((j, prev)) = prev {
        let head = &word[..j];
        match (prev.end, last.onset, last.vowel) {
            (' ', 'ㅇ', 'ㅝ' | 'ㅘ') => emit(
                format!("{head}{}다", prev.compose(prev.vowel, 'ㅂ')),
                "不规则（ㅂ）",
            ),
            ('ㄹ', 'ㅇ', 'ㅓ' | 'ㅏ') => emit(
                format!("{head}{}다", prev.compose(prev.vowel, 'ㄷ')),
                "不规则（ㄷ）",
            ),
            (' ', 'ㅇ', 'ㅓ' | 'ㅏ') => emit(
                format!("{head}{}다", prev.compose(prev.vowel, 'ㅅ')),
                "不规则（ㅅ）",
            ),
            ('ㄹ', 'ㄹ', 'ㅓ' | 'ㅏ' | 'ㅕ') => emit(
                format!("{head}{}르다", prev.compose(prev.vowel, ' ')),
                "不规则（르）",
            ),
            (_, 'ㄹ', 'ㅐ' | 'ㅔ') => emit(format!("{}랗다", &word[..i]), "不规则（허）"),
            _ => {}
        }
    }
    if last.end == ' ' && matches!(last.vowel, 'ㅓ' | 'ㅏ') && last.onset != 'ㅇ' {
        emit(
            format!("{}{}다", &word[..i], last.compose('ㅡ', ' ')),
            "不规则（으）",
        );
    }
}

#[test]
fn every_syllable_round_trips() {
    for c in '가'..='힣' {
        let s = Syllable::parse(c).unwrap();
        assert_eq!(s.compose(s.vowel, s.end), c);
    }
    assert!(Syllable::parse('🦀').is_none());
}
