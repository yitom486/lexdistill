//! Local dictionary operations shared by the desktop and its Gateway tools.
use super::{
    Error,
    cards::Language,
    catalog::{Catalog, PrepareError},
    dictionary_history,
    dictionary_lookup::full::{Generated, Request, Term},
    dictionary_packages::present,
    encounters,
    textbooks::exposures::{self, Batch, Term as ReadingTerm},
    vocabulary::{Scope, learning::Submission},
    wordlists::daily_pick::{self, PickError},
};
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
    Word {
        language: Language,
        vocabulary_id: String,
    },
    ResolveWord {
        textbook_vocabulary_id: String,
    },
    Mastery {
        language: Language,
    },
    SaveLearning {
        input: Box<Submission>,
    },
    Reading {
        document_id: String,
        lesson_id: String,
        language: Language,
        terms: Vec<ReadingTerm>,
    },
    Vocabulary {
        language: Language,
        scope: Scope,
    },
    CollectVocabulary {
        vocabulary_id: String,
        scope: Scope,
    },
    DailyPick {
        request: daily_pick::Request,
    },
    Packages,
    Configure {
        id: String,
        #[serde(default, deserialize_with = "present")]
        enabled: Option<bool>,
        #[serde(default, deserialize_with = "present")]
        priority: Option<u16>,
    },
    Search {
        language: Language,
        query: String,
        limit: i64,
    },
    Sample {
        language: Language,
        limit: i64,
    },
    Lookup {
        request: Request,
        quote: Option<String>,
    },
    History {
        language: Language,
        limit: i64,
    },
    Terms {
        language: Language,
        limit: i64,
    },
    Hot {
        language: Language,
        min_exposures: u32,
        limit: usize,
    },
    Backfill {
        language: Language,
    },
    Wordlists {
        language: Language,
    },
    Examples {
        term: Term,
    },
    SaveExamples {
        term: Term,
        examples: Vec<Generated>,
    },
}

impl Catalog {
    pub(super) fn coach_dictionary(
        &self,
        path: &Path,
        user: &str,
        query: Query,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let (action, data) = match query {
            Query::Word {
                language,
                vocabulary_id,
            } => (
                "word",
                json!(self.word(path, user, language, vocabulary_id)?),
            ),
            Query::ResolveWord {
                textbook_vocabulary_id,
            } => (
                "resolveWord",
                self.resolve_word(path, user, &textbook_vocabulary_id)?,
            ),
            Query::Mastery { language } => (
                "mastery",
                json!({"language":language,"rows":self.vocabulary_mastery(path,user,language)?}),
            ),
            Query::SaveLearning { input } => {
                ("saveLearning", self.save_learning(path, user, &input, ms)?)
            }
            Query::Reading {
                document_id,
                lesson_id,
                language,
                terms,
            } => (
                "reading",
                self.checked_write(path, user, |tx| {
                    exposures::record(
                        tx,
                        user,
                        &document_id,
                        &lesson_id,
                        language,
                        Batch::Gateway(&terms),
                        ms,
                    )
                })?,
            ),
            Query::Vocabulary { language, scope } => (
                "vocabulary",
                json!(self.vocabulary(path, user, language, scope)?),
            ),
            Query::CollectVocabulary {
                vocabulary_id,
                scope,
            } => (
                "collectVocabulary",
                json!(self.collect_owned_vocabulary(path, user, vocabulary_id, scope, None, ms)?),
            ),
            Query::DailyPick { request } => (
                "dailyPick",
                match self.daily_pick(path, user, request) {
                    Ok(report) => json!(report),
                    Err(PickError::Store(error)) => return Err(error),
                    Err(PickError::Invalid) => return Err(Error::Invalid.into()),
                    Err(PickError::Unit) => json!({"blocked":"unit"}),
                    Err(PickError::Locked) => json!({"blocked":"bank"}),
                },
            ),
            Query::Packages => ("packages", json!(self.dictionary_packages(path)?)),
            Query::Configure {
                id,
                enabled,
                priority,
            } => (
                "configure",
                json!(self.patch_dictionary_source(path, id, enabled, priority)?),
            ),
            Query::Search {
                language,
                query,
                limit,
            } => (
                "search",
                json!(
                    self.dictionary_lookup(path, language, &query, limit)?
                        .entries
                ),
            ),
            Query::Sample { language, limit } => (
                "sample",
                json!(self.sample_dictionary(path, language, limit)?),
            ),
            Query::Lookup { request, quote } => (
                "lookup",
                json!(self.lookup_with_quote(path, user, request, quote, ms)?),
            ),
            Query::History { language, limit } => {
                self.verify(path)?;
                (
                    "history",
                    json!(dictionary_history::read(path, user, language, limit)?),
                )
            }
            Query::Terms { language, limit } => {
                self.verify(path)?;
                (
                    "terms",
                    json!(encounters::read(path, user, language, limit)?),
                )
            }
            Query::Hot {
                language,
                min_exposures,
                limit,
            } => {
                if !(1..=100).contains(&min_exposures) || !(1..=50).contains(&limit) {
                    return Err(Error::Invalid.into());
                }
                self.verify(path)?;
                (
                    "hot",
                    encounters::read(path, user, language, 100)?.summary(min_exposures, limit),
                )
            }
            Query::Backfill { language } => (
                "backfill",
                json!(self.backfill_encounters(path, user, language)?),
            ),
            Query::Wordlists { language } => {
                ("wordlists", json!(self.wordlists(path, user, language)?))
            }
            Query::Examples { term } => ("examples", json!(self.term_examples(path, term)?)),
            Query::SaveExamples { term, examples } => (
                "saveExamples",
                json!(self.save_term_examples(path, user, term, examples, ms)?),
            ),
        };
        Ok(json!({"operation":"studyDictionary","userId":user,"action":action,"data":data}))
    }
}
