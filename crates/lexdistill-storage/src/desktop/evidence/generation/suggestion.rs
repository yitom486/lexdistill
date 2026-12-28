//! Read only the facts used by the preset recommendation. Never initialize a profile here.
use super::*;

impl Catalog {
    pub fn generation_suggestion(
        &self,
        path: &Path,
        user: &str,
        requested: Option<Language>,
    ) -> Result<Value, PrepareError> {
        check(valid_id(user))?;
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let profile: Option<String> = tx
            .query_row(
                "SELECT target_language FROM learner_profiles WHERE user_id=?",
                [user],
                |row| row.get(0),
            )
            .optional()?;
        let (lang, basis, reason) = if let Some(selected) = requested {
            (selected.code(), "user-selection", "当前学习轨道")
        } else if let Some(saved @ ("ja" | "en" | "ko")) = profile.as_deref() {
            (saved, "user-profile", "画像目标语种")
        } else {
            ("en", "visible-default", "画像缺失，用可见默认值")
        };
        let level = text(&self.evidence.preset_policy["levels"][lang][0])?;
        let books: u32 = tx.query_row(
            "SELECT count(*) FROM documents WHERE user_id=? AND language=?",
            params![user, lang],
            |row| row.get(0),
        )?;
        // Match the exact skill or a dot-delimited descendant, never a similar prefix.
        let (listening,invalid):(u32,u32)=tx.query_row(
            "WITH pending AS (
               SELECT json_extract(question,'$.testedSkillId') AS skill, last_grading, json_type(question) AS kind
               FROM mistakes WHERE user_id=?1 AND language=?2 AND is_resolved=0
             )
             SELECT count(*) FILTER (WHERE skill=?3 OR instr(skill,?3||'.')=1),
                    count(*) FILTER (WHERE kind='null' OR NOT json_valid(last_grading))
             FROM pending",params![user,lang,format!("{lang}.listening")],|r|Ok((r.get(0)?,r.get(1)?)))?;
        check(invalid == 0)?;
        tx.commit()?;
        let (id, source, explanation) = if listening > 0 {
            (
                "listening-focus",
                "recent-mistakes",
                format!("预设听力专项（有未解决的听力错题 {listening} 项）"),
            )
        } else {
            (
                "comprehensive",
                "visible-default",
                "预设综合练习（无定向弱项信号，用可见默认值）".into(),
            )
        };
        let result = json!({
            "language":lang, "languageBasis":basis, "targetLevel":level, "targetLevelBasis":"visible-default",
            "presetId":id, "presetBasis":source, "textbookCount":books,
            "reasons":[format!("语言 {lang}（{reason}）"),format!("等级 {level}（轨道默认值，非能力推断，需你确认）"),
                       explanation,format!("授权教材 {books} 本（本语种用户文档数）")]
        });
        self.evidence.validate("presetSuggestion", &result)?;
        Ok(result)
    }
}
