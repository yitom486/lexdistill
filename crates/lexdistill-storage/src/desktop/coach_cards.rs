//! Card requests from the desktop Gateway share storage and scheduling with local review.
use super::{
    Error,
    card_drafts::{DraftChange, Proposal},
    card_formats::{self, FormatError},
    cards::{self, Language, PageRequest},
    catalog::{Catalog, PrepareError},
    progress::active,
    timestamp,
};
use rusqlite::OptionalExtension;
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
    List {
        language: Option<Language>,
        due_only: bool,
        limit: u32,
    },
    Count {
        language: Language,
    },
    Get {
        card_id: String,
    },
    Studied {
        card_id: String,
    },
    Preview {
        request: Box<card_formats::Request>,
    },
    Drafts {
        language: Language,
        status: String,
        limit: u8,
    },
    Propose {
        drafts: Vec<Proposal>,
    },
    Change {
        draft_id: String,
        change: DraftChange,
    },
    Collect {
        entry_id: String,
        request_id: String,
    },
}

impl Catalog {
    pub(super) fn coach_cards(
        &self,
        path: &Path,
        user: &str,
        query: Query,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let mut data = match query {
            Query::List {
                language,
                due_only,
                limit,
            } => {
                let mut db = self.checked_reader(path)?;
                let tx = db.transaction()?;
                let language = match language {
                    Some(l) => l,
                    None => active(&tx, user)?.unwrap_or(Language::En),
                };
                let req = PageRequest {
                    language,
                    due_only,
                    limit,
                    offset: 0,
                };
                let page = cards::page_in(&tx, user, req, ms)?;
                // An empty due queue does not mean an empty deck. Match the existing
                // starter policy and recheck emptiness under the writer lock.
                let page = if page.total == 0 && self.starter_due(&tx, user, language)? > 0 {
                    tx.commit()?;
                    self.checked_transaction(path, user, |tx| {
                        self.seed(tx, user, language, ms)?;
                        Ok(cards::page_in(tx, user, req, ms)?)
                    })?
                } else {
                    page
                };
                json!({"action":"list","language":language,"dueOnly":due_only,"limit":limit,"asOf":timestamp(ms)?,"cards":page.cards})
            }
            Query::Count { language } => {
                let total = cards::count_in(&self.checked_reader(path)?, user, language, ms)?;
                json!({"action":"count","language":language,"total":total})
            }
            Query::Get { card_id } => {
                let card = cards::get_in(&self.checked_reader(path)?, user, &card_id)?;
                json!({"action":"get","card":card})
            }
            Query::Studied { card_id } => {
                let code = self
                    .checked_reader(path)?
                    .query_row(
                        "SELECT language FROM flashcards WHERE id=?1 AND user_id=?2",
                        [&card_id, user],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()?
                    .ok_or(Error::NotFound)?;
                let receipt =
                    self.mark_card_studied(path, user, Language::parse(&code)?, &card_id, ms)?;
                json!({"action":"studied","receipt":receipt})
            }
            Query::Preview { request } => {
                let preview = self.preview_card(path, *request).map_err(|e| match e {
                    FormatError::Store(e) => e,
                    FormatError::Sql(e) => e.into(),
                    FormatError::Invalid(_) | FormatError::Conflict => Error::Invalid.into(),
                })?;
                json!({"action":"preview","preview":preview})
            }
            Query::Drafts {
                language,
                status,
                limit,
            } => {
                let list = self.drafts_by_status(path, user, language, &status, limit)?;
                json!({"action":"drafts","language":language,"status":status,"limit":limit,"drafts":list.drafts})
            }
            Query::Propose { drafts } => {
                let created = self.propose_card_drafts(path, user, drafts, ms)?;
                json!({"action":"propose","drafts":created})
            }
            Query::Change { draft_id, change } => {
                let draft = self.coach_change_draft(path, user, &draft_id, change, ms)?;
                json!({"action":"change","draft":draft})
            }
            Query::Collect {
                entry_id,
                request_id,
            } => {
                let result = self.coach_collect(path, user, entry_id, request_id.clone(), ms)?;
                json!({"action":"collect","requestId":request_id,"result":result})
            }
        };
        data["operation"] = json!("studyCards");
        data["userId"] = json!(user);
        Ok(data)
    }
}
