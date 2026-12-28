use super::{
    super::{Format, anki, render},
    Catalog, Error, Result,
    archive::MAX_ENTRY,
};
use crate::desktop::cards::Language;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha1::{Digest, Sha1};
use sha2::Sha256;
use std::{io::Write, path::Path};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Export {
    pub language: Option<Language>,
    pub deck_name: Option<String>,
    format_id: Option<String>,
    max_cards: Option<usize>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exported {
    filename: String,
    note_count: usize,
    truncated: bool,
    language: Option<Language>,
    user_id: String,
    format_id: String,
}

const SCHEMA:&str="
PRAGMA page_size=4096;
PRAGMA max_page_count=38400;
CREATE TABLE col(id INTEGER PRIMARY KEY,crt INTEGER,mod INTEGER,scm INTEGER,ver INTEGER,dty INTEGER,usn INTEGER,ls INTEGER,conf TEXT,models TEXT,decks TEXT,dconf TEXT,tags TEXT);
CREATE TABLE notes(id INTEGER PRIMARY KEY,guid TEXT,mid INTEGER,mod INTEGER,usn INTEGER,tags TEXT,flds TEXT,sfld INTEGER,csum INTEGER,flags INTEGER,data TEXT);
CREATE TABLE cards(id INTEGER PRIMARY KEY,nid INTEGER,did INTEGER,ord INTEGER,mod INTEGER,usn INTEGER,type INTEGER,queue INTEGER,due INTEGER,ivl INTEGER,factor INTEGER,reps INTEGER,lapses INTEGER,left INTEGER,odue INTEGER,odid INTEGER,flags INTEGER,data TEXT);
CREATE TABLE revlog(id INTEGER PRIMARY KEY,cid INTEGER,usn INTEGER,ease INTEGER,ivl INTEGER,lastIvl INTEGER,factor INTEGER,time INTEGER,type INTEGER);
CREATE TABLE graves(usn INTEGER,oid INTEGER,type INTEGER);
CREATE INDEX ix_notes_csum ON notes(csum);
CREATE INDEX ix_cards_nid ON cards(nid);";

fn metadata(db: &Connection, format: &Format, deck: &str, now: i64) -> Result<()> {
    let fields:Vec<_>=format.fields.keys().enumerate().map(|(ord,name)|
        json!({"ord":ord,"name":name,"font":"Arial","size":20,"rtl":false,"sticky":false,"media":[]})).collect();
    let model = json!({"id":2,"name":format.model_name.as_deref().unwrap_or("LexDistill Basic"),
        "type":0,"mod":now/1000,"usn":-1,"sortf":0,"did":2,"flds":fields,"css":format.css,
        "tmpls":[{"name":"Card 1","ord":0,"qfmt":format.front_template,"afmt":format.back_template,"did":null,"bqfmt":"","bafmt":""}],
        "tags":[],"vers":[],"latexPre":"","latexPost":"","latexsvg":false,"req":[[0,"any",[0]]]});
    let decks = json!({"2":{"name":deck,"id":2,"mod":now/1000,"usn":-1,"desc":"","conf":1,"dyn":0,
        "collapsed":false,"browserCollapsed":false,"extendNew":0,"extendRev":0,
        "newToday":[0,0],"revToday":[0,0],"lrnToday":[0,0],"timeToday":[0,0]}});
    db.execute(
        "INSERT INTO col VALUES(1,?1,?2,?2,11,0,0,0,'{}',?3,?4,'{}','{}')",
        params![
            now / 1000,
            now,
            json!({"2":model}).to_string(),
            decks.to_string()
        ],
    )?;
    Ok(())
}

impl Catalog {
    pub fn export_apkg(
        &self,
        path: &Path,
        owner: &str,
        dest: &Path,
        req: Export,
        now: i64,
    ) -> Result<Exported> {
        if !dest.is_absolute()
            || !dest
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("apkg"))
            || dest.try_exists()?
        {
            return Err(Error::Destination);
        }
        let filename = dest
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(Error::Destination)?
            .to_owned();
        let max = req.max_cards.unwrap_or(10000);
        if !(1..=10000).contains(&max) || owner.trim().is_empty() {
            return Err(Error::Selection);
        }
        let mut source = self.checked_reader(path)?;
        let src = source.transaction()?;
        let mut format =
            self.resolve_format(&src, req.format_id.as_deref().unwrap_or("study-basic"))?;
        format.normalize()?;
        if !render::issues(&format)?.is_empty() {
            return Err(Error::Invalid);
        }
        let deck = req
            .deck_name
            .as_deref()
            .or(format.deck_name.as_deref())
            .unwrap_or("LexDistill");
        if deck.trim().is_empty()
            || deck.encode_utf16().count() > 80
            || deck.chars().any(char::is_control)
        {
            return Err(Error::Selection);
        }
        let collection = tempfile::NamedTempFile::new()?;
        let mut db = Connection::open(collection.path())?;
        db.execute_batch(SCHEMA)?;
        let tx = db.transaction()?;
        metadata(&tx, &format, deck, now)?;
        let mut query = src.prepare(
            "SELECT id,audio_url,source_entry_id,examples_json FROM flashcards
            WHERE user_id=?1 AND (?2 IS NULL OR language=?2) ORDER BY rowid LIMIT ?3",
        )?;
        let mut rows = query.query(params![
            owner,
            req.language.map(Language::code),
            max as i64 + 1
        ])?;
        let mut count = 0usize;
        let mut truncated = false;
        while let Some(row) = rows.next()? {
            if count == max {
                truncated = true;
                break;
            }
            let id: String = row.get(0)?;
            let (mut entry, _, _) = anki::source(&src, owner, &id)?;
            if entry.sentence.is_none() {
                entry.sentence =
                    serde_json::from_str::<serde_json::Value>(&row.get::<_, String>(3)?)
                        .ok()
                        .and_then(|v| v[0]["text"].as_str().map(str::to_owned));
            }
            let mut fields = render::render(&format, &entry)?.fields;
            if let Some(value) = fields.get_mut("Audio")
                && value.is_empty()
            {
                *value = row.get::<_, Option<String>>(1)?.unwrap_or_default();
            }
            let values: Vec<_> = fields
                .into_values()
                .map(|s| s.replace('\x1f', " "))
                .collect();
            let first = &values[0];
            let checksum =
                u32::from_be_bytes(Sha1::digest(first.as_bytes())[..4].try_into().unwrap());
            let guid = format!("ss{:.24}", format!("{:x}", Sha256::digest(id.as_bytes())));
            let tags = if row.get::<_, Option<String>>(2)?.is_some() {
                " lexdistill "
            } else {
                " lexdistill custom "
            };
            count += 1;
            let nid = now + count as i64;
            tx.execute(
                "INSERT INTO notes VALUES(?1,?2,2,?3,-1,?4,?5,?6,?7,0,'')",
                params![
                    nid,
                    guid,
                    now / 1000,
                    tags,
                    values.join("\x1f"),
                    first,
                    checksum
                ],
            )?;
            tx.execute(
                "INSERT INTO cards VALUES(?1,?1,2,0,?2,-1,0,0,?3,0,0,0,0,0,0,0,0,'')",
                params![nid, now / 1000, count as i64],
            )?;
        }
        tx.commit()?;
        db.close().map_err(|(_, e)| e)?;
        if collection.as_file().metadata()?.len() > MAX_ENTRY {
            return Err(Error::Archive);
        }
        let mut tmp = tempfile::NamedTempFile::new_in(dest.parent().ok_or(Error::Destination)?)?;
        let mut writer = ZipWriter::new(tmp.as_file_mut());
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        writer.start_file("collection.anki2", opts)?;
        std::io::copy(&mut std::fs::File::open(collection.path())?, &mut writer)?;
        writer.start_file("media", opts)?;
        writer.write_all(b"{}")?;
        writer.finish()?.sync_all()?;
        tmp.persist_noclobber(dest)
            .map_err(|e| Error::Io(e.error))?;
        Ok(Exported {
            filename,
            note_count: count,
            truncated,
            language: req.language,
            user_id: owner.into(),
            format_id: format.id,
        })
    }
}
