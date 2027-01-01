//! Read the legacy JMdict and WN-LMF exports without expanding external entities.
use lexdistill_storage::desktop::{
    catalog::Catalog,
    dictionary_packages::install::{Content, Entry},
};
use quick_xml::{
    Reader, XmlVersion,
    events::{BytesStart, Event},
};
use std::{collections::HashMap, io::Read};

type Parse<T> = Result<T, Box<dyn std::error::Error>>;

fn clean(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn attribute(tag: &BytesStart<'_>, name: &[u8]) -> Parse<String> {
    match tag.try_get_attribute(name)? {
        Some(v) => Ok(clean(&v.normalized_value(XmlVersion::Implicit1_0)?)),
        None => Ok(String::new()),
    }
}

fn add_meaning(entry: &mut Entry, meaning: String) {
    if !meaning.is_empty() && entry.meanings.len() < 4 && !entry.meanings.contains(&meaning) {
        entry.meanings.push(meaning);
    }
}

pub fn parse(catalog: &Catalog, bytes: &[u8], japanese: bool) -> Parse<Content> {
    let mut xml = String::new();
    let max = if japanese { 128 } else { 512 } * 1024 * 1024;
    flate2::read::MultiGzDecoder::new(bytes)
        .take(max + 1)
        .read_to_string(&mut xml)?;
    if xml.len() as u64 > max {
        return Err("XML 过大".into());
    }
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().expand_empty_elements = true;
    let mut definitions = HashMap::new();
    let mut synset = String::new();
    let mut entry = Entry::default();
    let mut content = Content::default();
    let mut depth = 0usize;
    let mut capture = None;
    let mut value = String::new();
    loop {
        match reader.read_event()? {
            Event::Start(tag) => {
                depth += 1;
                if depth > 128 {
                    return Err("XML 嵌套过深".into());
                }
                let name = tag.name();
                let name = name.as_ref();
                if japanese {
                    if depth == 1 && name != b"JMdict" {
                        return Err("缺少 JMdict 根元素".into());
                    }
                    match name {
                        b"entry" => entry = Entry::default(),
                        b"ent_seq" | b"keb" | b"reb" | b"pos" => capture = Some(depth),
                        b"gloss" => {
                            if matches!(
                                attribute(&tag, b"xml:lang")?.to_lowercase().as_str(),
                                "" | "en" | "eng"
                            ) {
                                capture = Some(depth);
                            }
                        }
                        _ => {}
                    }
                } else {
                    match name {
                        b"LexicalEntry" => {
                            entry = Entry {
                                id: attribute(&tag, b"id")?,
                                ..Entry::default()
                            }
                        }
                        b"Lemma" if entry.word.is_empty() => {
                            entry.word = attribute(&tag, b"writtenForm")?;
                            entry.pos = attribute(&tag, b"partOfSpeech")?;
                        }
                        b"Sense" => entry.meanings.push(attribute(&tag, b"synset")?),
                        b"Synset" => synset = attribute(&tag, b"id")?,
                        b"Definition" | b"Pronunciation" => capture = Some(depth),
                        _ => {}
                    }
                }
                if capture == Some(depth) {
                    value.clear();
                }
            }
            Event::Text(t) if capture.is_some() => value.push_str(&t.decode()?),
            Event::CData(t) if capture.is_some() => value.push_str(&t.decode()?),
            Event::GeneralRef(r) if capture.is_some() => {
                if let Some(c) = r.resolve_char_ref()? {
                    value.push(c);
                } else {
                    let name = r.decode()?;
                    if let Some(text) = quick_xml::escape::resolve_xml_entity(&name) {
                        value.push_str(text);
                    } else {
                        value.push('&');
                        value.push_str(&name);
                        value.push(';');
                    }
                }
            }
            Event::End(tag) => {
                let name = tag.name();
                let name = name.as_ref();
                if capture == Some(depth) {
                    let s = clean(&value);
                    match name {
                        b"ent_seq" if !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()) => {
                            entry.id = format!("jmdict-{s}")
                        }
                        b"keb" if entry.word.is_empty() => entry.word = s,
                        b"reb" if entry.reading.is_empty() => entry.reading = s,
                        b"pos" if entry.pos.is_empty() => {
                            entry.pos = catalog.dictionary_pos(
                                "jmdict-xml",
                                s.trim_start_matches('&').trim_end_matches(';'),
                            )
                        }
                        b"gloss" => add_meaning(&mut entry, s),
                        b"Definition" if !synset.is_empty() => {
                            definitions.entry(synset.clone()).or_insert(s);
                        }
                        b"Pronunciation" if entry.ipa.is_empty() => entry.ipa = s,
                        _ => {}
                    }
                    capture = None;
                }
                if (japanese && name == b"entry") || (!japanese && name == b"LexicalEntry") {
                    if entry.word.is_empty() {
                        entry.word = std::mem::take(&mut entry.reading);
                    }
                    if entry.reading == entry.word {
                        entry.reading.clear();
                    }
                    if !entry.word.is_empty() && !entry.id.is_empty() && !entry.meanings.is_empty()
                    {
                        if japanese && content.entries.len() >= 400_000 {
                            return Err("JMdict 条数过多".into());
                        }
                        content.entries.push(std::mem::take(&mut entry));
                    }
                }
                depth = depth.checked_sub(1).ok_or("XML 标签不完整")?;
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if depth != 0 {
        return Err("XML 未闭合".into());
    }
    if !japanese {
        for item in &mut content.entries {
            for id in std::mem::take(&mut item.meanings) {
                if let Some(def) = definitions.get(&id) {
                    add_meaning(item, def.clone());
                }
                if item.meanings.len() == 4 {
                    break;
                }
            }
        }
        content.entries.retain(|item| !item.meanings.is_empty());
    }
    Ok(content)
}

pub fn korean(bytes: &[u8]) -> Parse<Content> {
    let mut content = Content::default();
    for (index, line) in std::str::from_utf8(bytes)?
        .trim_start_matches('\u{feff}')
        .lines()
        .filter(|s| !s.is_empty())
        .enumerate()
    {
        let mut cells = line.split('\t');
        let Some(id) = cells.next() else { continue };
        if id.is_empty() || (index == 0 && id == "id") {
            continue;
        }
        let word = cells.next().unwrap_or_default().trim();
        let meanings: Vec<_> = cells
            .nth(1)
            .unwrap_or_default()
            .split([';', '；'])
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .take(4)
            .map(str::to_owned)
            .collect();
        if !word.is_empty() && !meanings.is_empty() {
            content.entries.push(Entry {
                id: format!("kengdic-{id}"),
                word: word.into(),
                meanings,
                ..Entry::default()
            });
        }
    }
    Ok(content)
}
