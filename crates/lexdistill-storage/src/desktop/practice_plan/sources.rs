//! Sources are scoped by the stored run. Template and reading seeds also work
//! on a new desktop database before the first Gateway startup.
use super::{
    Error,
    assembly::{Picks, Source, field},
    decode, omit_nulls,
};
use crate::desktop::evidence::prefix;
use rusqlite::params;
use serde_json::{Value, json};

fn choices(raw: &Value) -> Result<Value, Error> {
    let Some(list) = raw.as_array() else {
        return Err(Error::Invalid);
    };
    let mut out = vec![];
    for v in list {
        out.push(if v.is_string() {
            v.clone()
        } else {
            json!(field(v, "text")?)
        });
    }
    Ok(Value::Array(out))
}

pub(super) fn pool_question(r: &rusqlite::Row<'_>) -> Result<Value, Error> {
    let mut q = json!({"id":r.get::<_,String>("id")?,"type":r.get::<_,String>("format")?,"prompt":r.get::<_,String>("prompt")?,
                "content":r.get::<_,String>("content")?,"correctAnswer":r.get::<_,String>("correct_answer")?,
                "explanation":r.get::<_,String>("explanation")?,"testedSkillId":r.get::<_,String>("tested_skill_id")?,
                "difficultyTier":r.get::<_,i64>("difficulty")?});
    if let Some(raw) = r
        .get::<_, Option<String>>("options")?
        .filter(|s| !s.is_empty())
    {
        q["options"] = choices(&decode(raw)?)?;
    }
    if let Some(raw) = r
        .get::<_, Option<String>>("extras_json")?
        .filter(|s| !s.is_empty())
    {
        let extras = decode(raw)?;
        for key in ["dictation", "reading", "acceptableVariants"] {
            if !extras[key].is_null() {
                q[key] = extras[key].clone();
            }
        }
    }
    Ok(q)
}

pub(super) fn content_templates(
    catalog: &super::Catalog,
    db: &rusqlite::Connection,
    lang: &str,
    action: &str,
) -> Result<Vec<Value>, Error> {
    let mut stmt = db.prepare(
        "SELECT id,payload,genre,difficulty,format,skill_id FROM learning_content_templates
          WHERE language=?1 AND action=?2 ORDER BY sort_order,id",
    )?;
    let mut rows = stmt.query(params![lang, action])?;
    let mut entries = vec![];
    while let Some(r) = rows.next()? {
        entries.push(json!({"id":r.get::<_,String>(0)?,"payload":decode(r.get(1)?)?,"genre":r.get::<_,Option<String>>(2)?,"difficulty":r.get::<_,i64>(3)?,"format":r.get::<_,Option<String>>(4)?,"skillId":r.get::<_,Option<String>>(5)?}));
    }
    if entries.is_empty()
        && !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM learning_content_templates)",
            [],
            |r| r.get::<_, bool>(0),
        )?
    {
        entries.extend(
            catalog.assembly["templates"]
                .as_array()
                .ok_or(Error::Invalid)?
                .iter()
                .filter(|v| v["language"] == lang && v["action"] == action)
                .cloned(),
        );
    }
    Ok(entries)
}

pub(super) fn template_question(action: &str, data: &Value) -> Value {
    match action {
        "dictation" => {
            let d = &data["item"];
            json!({"type":"LISTENING_DICTATION","prompt":d["blankPrompt"],"content":d["clozeDisplay"],"correctAnswer":d["targetWord"],
                        "explanation":d["grammarExplanation"],"testedSkillId":d["testedSkillId"],"dictation":omit_nulls(json!({
                            "fullJapanese":d["fullJapanese"],"speaker":d["speaker"],"chinese":d["chinese"],"furiganaHint":d["furiganaHint"]}))})
        }
        "generate_writing_prompt" => {
            let w = &data["prompt"];
            json!({"type":"TRANSLATION","prompt":w["chinesePrompt"],"content":w["chinesePrompt"],"correctAnswer":w["standardAnswer"],
                        "explanation":w["grammarFocus"],"testedSkillId":w["testedSkillId"]})
        }
        _ => data["question"].clone(),
    }
}

impl Source<'_> {
    pub(super) fn content_templates(&self, action: &str) -> Result<Vec<Value>, Error> {
        content_templates(self.catalog, self.db, self.lang.code(), action)
    }
    pub fn prefix(&self) -> &'static str {
        prefix(self.lang)
    }
    pub fn collect(&self, p: &mut Picks<'_>) -> Result<(), Error> {
        let kind = field(p.block, "kind")?;
        if matches!(kind, "VOCAB_REVIEW" | "VOCAB_NEW" | "TRANSLATION") {
            self.cards(p, kind)?;
            // An unrelated quiz question must never stand in for an unstudied word.
            if kind.starts_with("VOCAB_") {
                return Ok(());
            }
        }
        if kind == "READING"
            && p.formats
                .as_array()
                .is_some_and(|f| f.iter().any(|t| t == "MULTIPLE_CHOICE"))
        {
            self.reading(p)?;
        }
        if !p.full() {
            self.pool(p)?;
        }
        if !p.full() && kind != "READING" {
            self.templates(p, kind)?;
        }
        Ok(())
    }

    fn cards(&self, p: &mut Picks<'_>, kind: &str) -> Result<(), Error> {
        let sentence = kind == "TRANSLATION";
        let mut stmt=self.db.prepare("SELECT id,front,back,tags FROM flashcards
            WHERE user_id=?1 AND language=?2 AND trim(front)<>'' AND trim(back)<>''
            AND CASE WHEN ?3='TRANSLATION' THEN type='SENTENCE' ELSE type IN ('VOCAB','VOCABULARY') END
            AND CASE WHEN ?3='VOCAB_REVIEW' THEN julianday(json_extract(fsrs,'$.dueAt'))<=julianday(?4)
               ELSE julianday(studied_at) IS NOT NULL AND (?3!='VOCAB_NEW' OR json_extract(fsrs,'$.state')='NEW') END
            ORDER BY CASE WHEN ?3!='VOCAB_REVIEW' THEN julianday(json_extract(fsrs,'$.dueAt'))<=julianday(?4) END DESC,id LIMIT ?5")?;
        let mut rows = stmt.query(params![
            self.user,
            self.lang.code(),
            kind,
            self.now,
            (4 * p.count + 8 + p.used_count()) as i64
        ])?;
        let mut cards = vec![];
        while let Some(r) = rows.next()? {
            let tags: Vec<String> =
                serde_json::from_str(r.get_ref(3)?.as_str().map_err(|_| Error::Invalid)?)
                    .map_err(|_| Error::Invalid)?;
            cards.push((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                tags.into_iter()
                    .filter(|v| !v.is_empty())
                    .collect::<Vec<_>>()
                    .join(" · "),
            ));
        }
        p.study = kind == "VOCAB_NEW" && cards.is_empty();
        let (source, prompt, origin) = if sentence {
            ("sentence", "选出正确的翻译", "来自你的课文句子卡")
        } else {
            ("vocab", "选出正确的词义 / 用法", "来自你的 FSRS 生词本")
        };
        for (i, (id, front, answer, tags)) in cards.iter().enumerate() {
            if p.full() {
                break;
            }
            let mut options = vec![answer];
            for (_, other, back, _) in &cards {
                if other != front && !options.contains(&back) {
                    options.push(back);
                }
                if options.len() == 4 {
                    break;
                }
            }
            if options.len() < 3 {
                continue;
            }
            let n = options.len();
            options.rotate_left(i % n);
            p.take(self,json!({"id":format!("{source}_{id}"),"type":"MULTIPLE_CHOICE","prompt":prompt,"content":front,
                "options":options,"correctAnswer":answer,"explanation":if tags.is_empty(){origin}else{tags},
                "testedSkillId":format!("{}.{source}.review",self.prefix()),"difficultyTier":3}),true)?;
        }
        Ok(())
    }

    fn pool(&self, p: &mut Picks<'_>) -> Result<(), Error> {
        let mut stmt = self.db.prepare(
            "WITH pool AS (SELECT *,CASE type WHEN 'CHOICE' THEN 'MULTIPLE_CHOICE'
          WHEN 'FILL_BLANK' THEN 'FILL_IN_BLANK' WHEN 'REORDER' THEN 'SENTENCE_REORDER'
          WHEN 'DICTATION' THEN 'LISTENING_DICTATION' ELSE type END AS format
          FROM quiz_questions WHERE user_id IN (?1,'default_user') AND language=?2)
          SELECT * FROM pool WHERE format IN (SELECT value FROM json_each(?3))
          AND (json_array_length(?4)=0 OR tested_skill_id IN (SELECT value FROM json_each(?4)))
          ORDER BY difficulty IS ?5 DESC,created_at DESC,id",
        )?;
        let skills = if p.block["kind"] == "CLOZE" {
            json!([format!("{}.reading.cloze", self.prefix())])
        } else {
            p.block["skillIds"].clone()
        };
        let mut rows = stmt.query(params![
            self.user,
            self.lang.code(),
            p.formats.to_string(),
            skills.to_string(),
            p.block["difficulty"].as_i64()
        ])?;
        while !p.full() {
            let Some(r) = rows.next()? else { break };
            let q = pool_question(r)?;
            p.take(self, q, false)?;
        }
        Ok(())
    }

    fn reading(&self, p: &mut Picks<'_>) -> Result<(), Error> {
        let seeds = &self.catalog.assembly["readings"];
        let mut stmt=self.db.prepare("SELECT id,title,content,coalesce(difficulty,2),ast_json FROM documents
          WHERE lower(language)=?1 AND source_kind IN ('ai_generated','news','user_import') AND ast_json IS NOT NULL
            AND (user_id IN (?2,'system') OR (user_id='default_user' AND id IN
              (SELECT json_extract(value,'$.id') FROM json_each(?3)))) ORDER BY created_at DESC,id")?;
        let mut rows = stmt.query(params![self.lang.code(), self.user, seeds.to_string()])?;
        while let Some(r) = rows.next()? {
            let ast = decode(r.get(4)?)?;
            if ast["questions"].as_array().is_none_or(Vec::is_empty) {
                continue;
            }
            let tier: i64 = r.get(3)?;
            if tier > self.gate.cap {
                p.level = true;
                continue;
            }
            return self.passage(
                p,
                &json!({"id":r.get::<_,String>(0)?,"title":r.get::<_,String>(1)?,
                "body":r.get::<_,String>(2)?,"difficulty":tier,"questions":ast["questions"]}),
            );
        }
        for set in seeds.as_array().ok_or(Error::Invalid)? {
            if set["language"] == self.lang.code().to_uppercase()
                && set["difficulty"]
                    .as_i64()
                    .is_some_and(|d| d <= self.gate.cap)
            {
                return self.passage(p, set);
            }
        }
        Ok(())
    }
    fn passage(&self, p: &mut Picks<'_>, set: &Value) -> Result<(), Error> {
        for q in set["questions"].as_array().ok_or(Error::Invalid)? {
            if p.full() {
                break;
            }
            p.take(self,json!({"id":format!("read_{}",field(q,"id")?),"type":"MULTIPLE_CHOICE","prompt":q["prompt"],"content":"",
              "options":choices(&q["options"])?,"correctAnswer":q["correctAnswer"],"explanation":q["explanation"],
              "testedSkillId":format!("{}.reading.comprehension",self.prefix()),"difficultyTier":set["difficulty"],
              "reading":{"setId":set["id"],"title":set["title"],"body":set["body"]}}),false)?;
        }
        Ok(())
    }

    fn templates(&self, p: &mut Picks<'_>, kind: &str) -> Result<(), Error> {
        let action = match kind {
            "DICTATION" => "dictation",
            "WRITING" | "TRANSLATION" => "generate_writing_prompt",
            _ => "generate_quiz",
        };
        let mut entries = self.content_templates(action)?;
        let lang = self.lang.code();
        let defaults = &self.catalog.assembly["skills"][lang];
        let by_default = kind == "QUIZ" && p.block["skillIds"].as_array().is_none_or(Vec::is_empty);
        if by_default {
            entries.sort_by_key(|t| {
                defaults
                    .as_array()
                    .and_then(|d| {
                        d.iter()
                            .position(|v| v == &t["payload"]["question"]["testedSkillId"])
                    })
                    .unwrap_or(usize::MAX)
            });
        }
        let genre = if kind == "WRITING" {
            "diary"
        } else {
            "translation"
        };
        let exact = entries.iter().any(|v| v["genre"] == genre);
        for t in entries {
            if p.full() {
                break;
            }
            if action == "generate_writing_prompt" && exact && t["genre"] != genre {
                continue;
            }
            let data = &t["payload"];
            let mut q = template_question(action, data);
            if by_default
                && !defaults
                    .as_array()
                    .ok_or(Error::Invalid)?
                    .contains(&q["testedSkillId"])
            {
                continue;
            }
            if !q.is_object() {
                return Err(Error::Invalid);
            }
            q["id"] = json!(format!("template_{}", field(&t, "id")?));
            // A requested difficulty cannot relabel harder source material as beginner content.
            let tier = t["difficulty"]
                .as_i64()
                .ok_or(Error::Invalid)?
                .max(q["difficultyTier"].as_i64().unwrap_or(1));
            q["difficultyTier"] = json!(tier.max(p.block["difficulty"].as_i64().unwrap_or(1)));
            p.take(self, q, false)?;
        }
        Ok(())
    }
}
