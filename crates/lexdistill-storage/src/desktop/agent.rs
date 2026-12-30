//! Desktop agent policy. TurnForge and the live Gateway retain their handles;
//! no model credentials or provider sessions are stored in the learning database.
use super::{
    Error,
    catalog::{Catalog, PrepareError},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;
mod activity;
mod control;
mod dispatch;
mod finish;
mod runtime;
mod sessions;
mod turn;
use sessions::{Command, Header, Scope};

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Query {
    Finish {
        report: finish::Report,
    },
    Control {
        control: control::Control,
    },
    Status,
    CheckTrack {
        language: super::cards::Language,
    },
    Turn {
        turn: Box<turn::Turn>,
    },
    Activity {
        language: super::cards::Language,
        samples: Vec<activity::Sample>,
    },
    Runtime {
        command: Box<runtime::Runtime>,
    },
    Sessions {
        entries: Vec<Header>,
        limit: usize,
        search: Option<String>,
        cursor: Option<String>,
    },
    Conversation {
        scope: Scope,
        command: Command,
    },
}
impl Catalog {
    fn verify_agent_language(
        &self,
        path: &Path,
        owner: &str,
        language: super::cards::Language,
    ) -> Result<(), PrepareError> {
        self.checked_read(path, |tx| {
            if super::progress::active(tx, owner)? != Some(language) {
                return Err(Error::Stale.into());
            }
            Ok(())
        })
    }
    pub(super) fn agent_query(
        &self,
        path: &Path,
        owner: &str,
        query: Query,
        now: i64,
    ) -> Result<Value, PrepareError> {
        let (action, data) = match query {
            Query::Finish { report } => ("finish", report.settle()?),
            Query::Control { control } => ("control", control.target()?),
            Query::Runtime { command } => ("runtime", command.resolve()?),
            Query::CheckTrack { language } => {
                self.verify_agent_language(path, owner, language)?;
                ("checkTrack", json!({"language":language}))
            }
            Query::Turn { turn } => {
                self.verify_agent_language(path, owner, turn.language)?;
                ("turn", turn.decide(owner)?)
            }
            Query::Activity { language, samples } => {
                self.verify_agent_language(path, owner, language)?;
                let activity = activity::summarize(samples, now)?;
                ("activity", json!({"language":language,"activity":activity}))
            }
            Query::Status => {
                // The request has already completed the private Gateway round trip.
                // Require a readable local store as well. This makes no claim about login.
                self.checked_reader(path)?;
                (
                    "status",
                    json!({"available":true,"message":"桌面会话服务已就绪。"}),
                )
            }
            Query::Sessions {
                entries,
                limit,
                search,
                cursor,
            } => (
                "sessions",
                sessions::list(entries, owner, limit, search.as_deref(), cursor.as_deref())?,
            ),
            Query::Conversation { scope, command } => {
                ("conversation", scope.decide(owner, command, now)?)
            }
        };
        Ok(json!({"operation":"studyAgent","userId":owner,"action":action,"data":data}))
    }
}
