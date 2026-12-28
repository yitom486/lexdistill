//! The desktop coach uses the same material and receipts as offline practice.
use super::{Answer, Catalog, PrepareError, Queue, WordRequest};
use crate::desktop::{Error, cards::Language};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Query {
    Generate {
        request: Box<crate::desktop::practice_plan::ContentRequest>,
    },
    Kana {
        kind: Option<String>,
    },
    Hangul {
        kind: Option<String>,
    },
    Queue {
        request: Queue,
    },
    Drill {
        language: Language,
        answer: Answer,
    },
    Words {
        request: WordRequest,
    },
    Lessons {
        language: Language,
    },
    Complete {
        language: Language,
        skill_id: String,
    },
    ReadingTemplate {
        request: crate::desktop::evidence::ReadingTemplate,
    },
    Readings {
        language: Option<Language>,
        origin: Option<String>,
    },
    Save {
        set: Value,
    },
}

impl Catalog {
    pub(in crate::desktop) fn coach_curriculum(
        &self,
        path: &Path,
        user: &str,
        query: Query,
        now: i64,
    ) -> Result<Value, PrepareError> {
        Ok(match query {
            Query::ReadingTemplate { request } => {
                self.generate_reading(path, user, request, now)?
            }
            Query::Generate { request } => self.generate_content(path, user, *request, now)?,
            Query::Kana { kind } => {
                json!({"userId":user,"action":"kana","data":self.kana(path,kind.as_deref())?})
            }
            Query::Hangul { kind } => {
                json!({"userId":user,"action":"hangul","data":self.hangul(path,kind.as_deref())?})
            }
            Query::Words { request } => {
                json!({"userId":user,"language":request.language,"items":self.drill_words(path,request)?})
            }
            Query::Queue { request } => {
                json!({"userId":user,"request":request,"items":self.kana_queue(path,user,&request,now)?})
            }
            Query::Drill { language, answer } => {
                if language != answer.language() {
                    return Err(Error::Invalid.into());
                }
                json!(self.record_drill(path, user, answer, now)?)
            }
            Query::Lessons { language } => {
                json!({"userId":user,"language":language,"data":self.lessons(path,user,language)?})
            }
            Query::Complete { language, skill_id } => {
                json!({"userId":user,"language":language,"data":self.complete_lesson(path,user,language,&skill_id,now)?})
            }
            Query::Readings { language, origin } => {
                json!({"userId":user,"action":"readings","language":language,"origin":origin,"data":self.reading_sets(path,user,language,origin.as_deref(),now)?})
            }
            Query::Save { set } => {
                json!({"userId":user,"action":"save","data":self.save_passage(path,user,&set,now)?})
            }
        })
    }
}
