//! Desktop coach queries, explicit step completion, and learning records.
//! Only the host can bind these requests to a database and its owner.
use super::{Error, Language, active, analysis::counts, timestamp, with_activity, with_profile};
use crate::desktop::{
    catalog::{Catalog, PrepareError},
    notebook::CoachEvent,
    skills,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

#[derive(Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum StudyRequest {
    StudyAssess {
        user_id: String,
        items: Vec<crate::desktop::practice_plan::AssessmentItem>,
    },
    StudyAnalysis {
        user_id: String,
        language: Option<Language>,
    },
    StudyCurriculum {
        user_id: String,
        query: Box<crate::desktop::curriculum::Query>,
    },
    StudyAgent {
        user_id: String,
        query: Box<crate::desktop::agent::Query>,
    },
    StudyPreviewEvidence {
        user_id: String,
        query: Box<crate::desktop::evidence::Preview>,
    },
    StudyGrading {
        user_id: String,
        query: Box<crate::desktop::evidence::Grading>,
    },
    StudyGenerationTasks {
        user_id: String,
        query: Box<crate::desktop::evidence::GenerationTask>,
    },
    StudyImportJobs {
        user_id: String,
        query: Box<crate::desktop::textbooks::ImportJobs>,
    },
    StudyDirectory {
        user_id: String,
        query: Box<crate::desktop::textbooks::Directory>,
    },
    StudyPrinted {
        user_id: String,
        query: Box<crate::desktop::textbooks::Printed>,
    },
    StudyDictionary {
        user_id: String,
        query: Box<crate::desktop::coach_dictionary::Query>,
    },
    StudyCards {
        user_id: String,
        query: Box<crate::desktop::coach_cards::Query>,
    },
    StudyMistakes {
        user_id: String,
        language: Option<Language>,
        resolved: Option<bool>,
        limit: u8,
    },
    StudyResolve {
        user_id: String,
        mistake_id: String,
    },
    StudyRecord {
        user_id: String,
        request_id: String,
        event: Box<CoachEvent>,
    },
    StudyPreview {
        user_id: String,
        language: Option<Language>,
        date: Option<String>,
    },
    StudyCompletion {
        user_id: String,
        language: Option<Language>,
        date: Option<String>,
        step_id: String,
    },
    StudyRuns {
        user_id: String,
        language: Option<Language>,
    },
    StudyTemplates {
        user_id: String,
        language: Option<Language>,
        include_disabled: bool,
    },
    StudyTemplate {
        user_id: String,
        template_id: String,
    },
    StudyPlan {
        user_id: String,
        language: Option<Language>,
    },
    StudyProposal {
        user_id: String,
        language: Option<Language>,
    },
    StudyTopics {
        user_id: String,
        language: Language,
    },
}

impl Catalog {
    pub fn study_request(
        &self,
        path: &Path,
        owner: &str,
        request: StudyRequest,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let requested_user = match &request {
            StudyRequest::StudyAssess { user_id, .. }
            | StudyRequest::StudyAnalysis { user_id, .. }
            | StudyRequest::StudyCurriculum { user_id, .. }
            | StudyRequest::StudyAgent { user_id, .. }
            | StudyRequest::StudyPreviewEvidence { user_id, .. }
            | StudyRequest::StudyGrading { user_id, .. }
            | StudyRequest::StudyGenerationTasks { user_id, .. }
            | StudyRequest::StudyImportJobs { user_id, .. }
            | StudyRequest::StudyDirectory { user_id, .. }
            | StudyRequest::StudyPrinted { user_id, .. }
            | StudyRequest::StudyDictionary { user_id, .. }
            | StudyRequest::StudyCards { user_id, .. }
            | StudyRequest::StudyMistakes { user_id, .. }
            | StudyRequest::StudyResolve { user_id, .. }
            | StudyRequest::StudyRecord { user_id, .. }
            | StudyRequest::StudyPreview { user_id, .. }
            | StudyRequest::StudyCompletion { user_id, .. }
            | StudyRequest::StudyRuns { user_id, .. }
            | StudyRequest::StudyTemplates { user_id, .. }
            | StudyRequest::StudyTemplate { user_id, .. }
            | StudyRequest::StudyPlan { user_id, .. }
            | StudyRequest::StudyProposal { user_id, .. }
            | StudyRequest::StudyTopics { user_id, .. } => user_id,
        };
        if requested_user != owner || owner.trim().is_empty() {
            return Err(Error::Invalid.into());
        }
        let user = owner;
        let analysis = matches!(&request, StudyRequest::StudyAnalysis { .. });
        let (requested, proposal) = match request {
            StudyRequest::StudyAnalysis { language, .. } => (language, false),
            StudyRequest::StudyAssess { items, .. } => {
                return Ok(self.assess_practice(user, items)?);
            }
            StudyRequest::StudyCurriculum { query, .. } => {
                return self.coach_curriculum(path, owner, *query, ms);
            }
            StudyRequest::StudyAgent { query, .. } => {
                return self.agent_query(path, owner, *query, ms);
            }
            StudyRequest::StudyPreviewEvidence { query, .. } => {
                return self.coach_preview(path, owner, *query, ms);
            }
            StudyRequest::StudyGrading { query, .. } => {
                return self.grade_request(path, owner, *query, ms);
            }
            StudyRequest::StudyGenerationTasks { query, .. } => {
                return self.generation_task(path, owner, *query, ms);
            }
            StudyRequest::StudyImportJobs { query, .. } => {
                return self.import_jobs(path, owner, *query, ms);
            }
            StudyRequest::StudyDirectory { query, .. } => {
                return self.directory(path, owner, *query, ms);
            }
            StudyRequest::StudyPrinted { query, .. } => {
                return self.printed(path, owner, *query, ms);
            }
            StudyRequest::StudyDictionary { query, .. } => {
                return self.coach_dictionary(path, owner, *query, ms);
            }
            StudyRequest::StudyCards { query, .. } => {
                return self.coach_cards(path, owner, *query, ms);
            }
            StudyRequest::StudyMistakes {
                language,
                resolved,
                limit,
                ..
            } => return self.coach_mistakes(path, user, language, resolved, limit),
            StudyRequest::StudyResolve { mistake_id, .. } => {
                return self.coach_resolve(path, user, &mistake_id, ms);
            }
            StudyRequest::StudyRecord {
                request_id, event, ..
            } => return self.coach_record(path, user, &request_id, &event, ms),
            StudyRequest::StudyRuns { language, .. } => {
                let runs = self.active_practice_runs(path, user, language)?;
                return Ok(
                    json!({"operation":"studyRuns","userId":user,"language":language,"runs":runs}),
                );
            }
            StudyRequest::StudyPreview { language, date, .. } => {
                let plan = self.coach_daily(path, user, language, date.as_deref(), None, ms)?;
                return Ok(
                    json!({"operation":"studyPreview","userId":user,"language":plan["language"],"date":plan["planDate"],"plan":plan}),
                );
            }
            StudyRequest::StudyCompletion {
                language,
                date,
                step_id,
                ..
            } => {
                let plan =
                    self.coach_daily(path, user, language, date.as_deref(), Some(&step_id), ms)?;
                return Ok(
                    json!({"operation":"studyCompletion","userId":user,"language":plan["language"],"date":plan["planDate"],"stepId":step_id,"plan":plan}),
                );
            }
            StudyRequest::StudyTemplates {
                language,
                include_disabled,
                ..
            } => {
                let db = self.checked_reader(path)?;
                let templates =
                    self.filtered_templates(&db, user, language, None, include_disabled)?;
                return Ok(
                    json!({"operation":"studyTemplates","userId":user,"language":language,
                    "includeDisabled":include_disabled,"templates":templates}),
                );
            }
            StudyRequest::StudyTemplate { template_id, .. } => {
                if template_id.is_empty() {
                    return Err(Error::Invalid.into());
                }
                let db = self.checked_reader(path)?;
                let template = self
                    .filtered_templates(&db, user, None, Some(&template_id), true)?
                    .pop();
                return Ok(json!({"operation":"studyTemplate","userId":user,
                    "templateId":template_id,"template":template}));
            }
            StudyRequest::StudyTopics { language, .. } => {
                let mut db = self.checked_reader(path)?;
                let tx = db.transaction()?;
                self.check(&tx)?;
                if active(&tx, user)? != Some(language) {
                    return Err(Error::Stale.into());
                }
                let groups = self.evidence.topic_groups(&tx, user, language)?;
                tx.commit()?;
                return Ok(
                    json!({"operation":"studyTopics","userId":user,"language":language,"groups":groups}),
                );
            }
            StudyRequest::StudyPlan { language, .. } => (language, false),
            StudyRequest::StudyProposal { language, .. } => (language, true),
        };
        // A proposal or analysis may deliberately target an inactive language. For a
        // next-step query, bind to the active profile and check the caller's hint.
        self.verify(path)?;
        let track = if proposal || analysis {
            requested
        } else {
            None
        };
        let now = timestamp(ms)?;
        let result = with_profile(path, user, track, ms, |tx, profile, date| {
            self.check(tx).map_err(|_| Error::Invalid)?;
            let language = profile.settings.target_language;
            if requested.is_some_and(|hint| hint != language) {
                return Err(Error::Stale);
            }
            let radar = skills::read_in(tx, user, language)?;
            let (due, mistakes) = counts(tx, user, language, &now)?;
            if analysis {
                let snapshot = with_activity(tx, profile, date)?;
                return Ok(
                    json!({"operation":"studyAnalysis","userId":user,"language":language,
                    "assembledAt":now,"profile":snapshot.profile,"dailyTask":snapshot.daily_task,"radar":radar,
                    "dueCardsCount":due,"unresolvedMistakesCount":mistakes}),
                );
            }
            if proposal {
                return self
                    .evidence
                    .practice_proposal(user, language, &radar, due, mistakes);
            }
            let today = self.evidence.today_practice(tx, user, language, ms)?;
            let (attempts, observed) = radar.observed_weaknesses()?;
            let snapshot = with_activity(tx, profile, date)?;
            let activity = snapshot.daily_task.activity;
            Ok(json!({
                "operation":"studyPlan","userId":user,"language":language,"today":today,
                "studyGoal":snapshot.profile.settings.study_goal,
                "dailyTask":{"quizzesCount":activity.quizzes_count,"cardsReviewedCount":activity.cards_reviewed_count,
                    "mistakesResolvedCount":activity.mistakes_resolved_count,"readingCount":activity.reading_count},
                "observed":observed,"attempts":attempts,"dueCardsCount":due,"unresolvedMistakesCount":mistakes
            }))
        })?;
        Ok(result)
    }
}
