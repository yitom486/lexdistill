//! The desktop host supplies the store, owner and clock for curriculum operations.
use crate::{
    gateway_db_path,
    local_review::{catalog, now, OWNER},
};
use lexdistill_storage::desktop::{
    cards::Language,
    catalog::{Catalog, PrepareError},
    curriculum::{Answer, Completion, Hangul, Kana, Lesson, Queue, Receipt, Word, WordRequest},
    evidence::{
        AssessmentRead, AssessmentWrite, GenerationAnswer, GenerationAudioRead, GenerationRead,
        Goal, PresetError, ReadingTemplate,
    },
    notebook::{Mistake, Question, QuizSubmission, Receipt as RetryReceipt, Retry},
    planning::{Level, Route, StepCommand, WarmupCommand},
    practice_plan::{
        AssessmentItem, ContentRequest, ObjectiveAnswer, SaveDraft, StartRun, SubjectiveAnswers,
        TemplateChange,
    },
    progress::StudyRequest,
    textbooks::{ImportRead, Request as TextbookRequest, Write as TextbookWrite},
    Error,
};
use serde::Serialize;
use std::path::Path;
use tauri::AppHandle;

async fn run<T: Send + 'static>(
    app: AppHandle,
    op: impl FnOnce(&Catalog, &Path, i64) -> Result<T, PrepareError> + Send + 'static,
) -> Result<T, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        op(catalog()?, &path, now()?).map_err(|e| {
            if let PrepareError::Placement(message) = e {
                return message;
            }
            match e {
                PrepareError::TextImport(message) => message,
                PrepareError::EmptyLesson => {
                    "本课暂无可用题目。请确认课文已导入、有足够的不同译文，或先核对原书答案。"
                }
                PrepareError::QuestionFormat => {
                    "题库格式无法解析，请检查 JSON 或 CSV 的引号和换行。"
                }
                PrepareError::QuestionHeader => "CSV 表头缺失、重复或包含未知列。",
                PrepareError::QuestionCount => "每次需导入 1 至 500 条题目。",
                PrepareError::DuplicateExcerpt => "选段内容重复，请移除重复的段落。",
                PrepareError::KnownMaterial => {
                    "至少一段原文已有题目，请检查待审核列表和题库，或选择另一段。"
                }
                PrepareError::BankAnswer => "作答与本卷或已有记录不符，请重新打开试卷后再提交。",
                PrepareError::SavedAudio => "本卷音频缺失、已变化或格式异常，请重新打开试卷。",
                PrepareError::Version => "学习库版本不匹配，请先以完整模式打开。",
                PrepareError::Storage(Error::NotFound) => {
                    "没有符合条件的课程内容，请刷新列表或安装对应语种的词典包。"
                }
                PrepareError::Storage(Error::Stale) => "学习记录已变化，请刷新后重试。",
                PrepareError::Storage(Error::Invalid) => "课程内容或练习记录无效，请重新读取。",
                _ => "本机课程读写失败，请检查学习库后重试。",
            }
            .to_string()
        })
    })
    .await
    .map_err(|_| "课程任务异常结束。")?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LessonResult<T> {
    user_id: &'static str,
    language: Language,
    data: T,
}
#[tauri::command]
pub async fn local_practice_history(
    app: AppHandle,
    language: Language,
    offset: u32,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, _| {
        let data = c.practice_history(path, OWNER, language, offset)?;
        Ok(serde_json::json!({"offset":offset,"data":data}))
    })
    .await
}

#[tauri::command]
pub fn local_news_topics() -> Result<&'static serde_json::Value, String> {
    Ok(catalog()?.news_topics())
}

#[tauri::command]
pub fn local_generation_presets() -> Result<&'static serde_json::Value, String> {
    Ok(catalog()?.generation_presets())
}

#[tauri::command]
pub async fn local_generation_suggestion(
    app: AppHandle,
    language: Option<Language>,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, _| {
        let data = c.generation_suggestion(path, OWNER, language)?;
        Ok(serde_json::json!({"userId":OWNER,"data":data}))
    })
    .await
}

// Planning only needs the bundled catalogue. It never opens a database or a model session.
async fn preset(
    input: serde_json::Value,
    resolve: fn(&Catalog, &serde_json::Value) -> Result<serde_json::Value, PresetError>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        resolve(catalog()?, &input).map_err(|error| error.to_string())
    })
    .await
    .map_err(|_| "出题预算校验异常结束。")?
}

#[tauri::command]
pub async fn local_generation_budget(
    input: serde_json::Value,
) -> Result<serde_json::Value, String> {
    preset(input, Catalog::generation_budget).await
}

#[tauri::command]
pub async fn local_resolve_generation_preset(
    input: serde_json::Value,
) -> Result<serde_json::Value, String> {
    preset(input, Catalog::resolve_generation_preset).await
}

// Return raw bytes via Tauri IPC. The owner is fixed here, never supplied by the WebView.
#[tauri::command]
pub async fn local_generation_audio(
    app: AppHandle,
    request: GenerationAudioRead,
) -> Result<tauri::ipc::Response, String> {
    run(app, move |c, path, ms| {
        c.generation_audio(path, OWNER, request, ms)
            .map(tauri::ipc::Response::new)
    })
    .await
}

fn answer_error(err: PrepareError) -> PrepareError {
    match err {
        PrepareError::Storage(Error::NotFound | Error::Stale | Error::Invalid) => {
            PrepareError::BankAnswer
        }
        other => other,
    }
}

#[tauri::command]
pub async fn local_submit_generation_objective(
    app: AppHandle,
    language: Language,
    request: GenerationAnswer,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        let echo = serde_json::json!(request);
        let data = c
            .submit_generation_objective(path, OWNER, language, request, ms)
            .map_err(answer_error)?;
        Ok(serde_json::json!({"userId":OWNER,"language":language,"request":echo,"data":data}))
    })
    .await
}

#[tauri::command]
pub async fn local_submit_generation_subjective(
    app: AppHandle,
    language: Language,
    request: GenerationAnswer,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        let echo = serde_json::json!(request);
        let data = c
            .submit_generation_subjective(path, OWNER, language, request, ms)
            .map_err(answer_error)?;
        Ok(serde_json::json!({"userId":OWNER,"language":language,"request":echo,"data":data}))
    })
    .await
}

#[tauri::command]
pub async fn local_generation(
    app: AppHandle,
    language: Language,
    request: GenerationRead,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        let scope = serde_json::json!(request);
        let data = c.generation_read(path, OWNER, language, request, ms)?;
        Ok(serde_json::json!({"userId":OWNER,"language":language,"request":scope,"data":data}))
    })
    .await
}

// Same file resolution as deriveTelemetryDbPath in the Gateway. A process-local
// memory store can only be queried by the sidecar which owns it.
pub(super) fn telemetry_path(main: &Path, configured: Option<&str>) -> Option<std::path::PathBuf> {
    match configured.map(str::trim).filter(|v| !v.is_empty()) {
        None => Some(main.with_file_name("lexdistill-telemetry.db")),
        Some(":memory:") => None,
        Some(value) => {
            let path = std::path::PathBuf::from(value);
            if path.is_relative() {
                if let Some((_, _, dir)) = crate::dev_gateway_command() {
                    return Some(dir.join(path));
                }
            }
            Some(path)
        }
    }
}

#[tauri::command]
pub async fn local_import_history(
    app: AppHandle,
    request: ImportRead,
) -> Result<serde_json::Value, String> {
    let path = gateway_db_path(&app)?;
    let configured = std::env::var("LEXDISTILL_TELEMETRY_DB").ok();
    let Some(log) = telemetry_path(&path, configured.as_deref()) else {
        return Ok(serde_json::json!({"userId":OWNER,"source":"memory"}));
    };
    tauri::async_runtime::spawn_blocking(move || {
        let data = catalog()?
            .import_history(&path, &log, OWNER, request)
            .map_err(|e| {
                match e {
                    PrepareError::Storage(Error::NotFound) => {
                        "找不到当前教材或导入事件，请刷新记录。"
                    }
                    PrepareError::Storage(Error::Stale) => "导入记录已变化，请重新读取。",
                    PrepareError::Io(ref err) if err.kind() == std::io::ErrorKind::NotFound => {
                        "本机没有找到导入记录库，请在完整模式中核对。"
                    }
                    _ => "无法读取本机导入记录，请核对后重试。",
                }
                .to_string()
            })?;
        Ok(serde_json::json!({"userId":OWNER,"source":"file","data":data}))
    })
    .await
    .map_err(|_| "导入记录读取异常结束。")?
}

#[test]
fn import_log_uses_the_sidecar_store() {
    let main = Path::new("data/lexdistill.db");
    assert_eq!(
        telemetry_path(main, None).unwrap(),
        Path::new("data/lexdistill-telemetry.db")
    );
    assert_eq!(telemetry_path(main, Some(" ")), telemetry_path(main, None));
    assert!(telemetry_path(main, Some(" :memory: ")).is_none());
    let custom = std::env::temp_dir().join("custom-log.db");
    assert_eq!(telemetry_path(main, custom.to_str()).unwrap(), custom);
}

pub(crate) mod imports;

#[tauri::command]
pub async fn local_textbooks(
    app: AppHandle,
    request: TextbookRequest,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        let data = c.textbook_read(path, OWNER, request, ms)?;
        Ok(serde_json::json!({"userId":OWNER, "data":data}))
    })
    .await
}

#[tauri::command]
pub async fn local_textbook_write(
    app: AppHandle,
    request: TextbookWrite,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        let lesson = matches!(&request, TextbookWrite::LessonQuiz(_));
        let data = match c.textbook_write(path, OWNER, request, ms) {
            Err(PrepareError::Storage(Error::NotFound)) if lesson => {
                return Err(PrepareError::EmptyLesson);
            }
            result => result?,
        };
        Ok(serde_json::json!({"userId":OWNER, "data":data}))
    })
    .await
}

#[tauri::command]
pub async fn local_assessment(
    app: AppHandle,
    language: Language,
    request: AssessmentRead,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        let data = c.assessment_read(path, OWNER, language, request, ms)?;
        Ok(serde_json::json!({"userId":OWNER, "language":language, "data":data}))
    })
    .await
}

#[tauri::command]
pub async fn local_assessment_write(
    app: AppHandle,
    language: Language,
    request: AssessmentWrite,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        let data = c.assessment_write(path, OWNER, language, request, ms)?;
        Ok(serde_json::json!({"userId":OWNER, "language":language, "data":data}))
    })
    .await
}

#[tauri::command]
pub async fn local_generate_reading(
    app: AppHandle,
    request: ReadingTemplate,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        c.generate_reading(path, OWNER, request, ms)
    })
    .await
}

#[tauri::command]
pub async fn local_reading_sets(
    app: AppHandle,
    language: Option<Language>,
    origin: Option<String>,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        let data = c.reading_sets(path, OWNER, language, origin.as_deref(), ms)?;
        Ok(serde_json::json!({"userId":OWNER, "language":language, "data":data}))
    })
    .await
}

#[tauri::command]
pub async fn local_submit_reading(
    app: AppHandle,
    language: Language,
    request: serde_json::Value,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.submit_reading(path, OWNER, language, request, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_review_reading(
    app: AppHandle,
    language: Language,
    request: serde_json::Value,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.review_reading(path, OWNER, language, request, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_exam_board(
    app: AppHandle,
    goal: Goal,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language: goal.language(),
            data: c.exam_board(path, OWNER, goal)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_submit_exam(
    app: AppHandle,
    goal: Goal,
    request: serde_json::Value,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language: goal.language(),
            data: c.submit_exam(path, OWNER, goal, request, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_exam_review(
    app: AppHandle,
    goal: Goal,
    item_id: String,
    round: u32,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language: goal.language(),
            data: c.exam_review(path, OWNER, goal, &item_id, round)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_change_practice_template(
    app: AppHandle,
    language: Language,
    change: TemplateChange,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.change_practice_template(path, OWNER, language, change, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_practice_templates(
    app: AppHandle,
    language: Language,
) -> Result<LessonResult<Vec<serde_json::Value>>, String> {
    run(app, move |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.practice_templates(path, OWNER, language)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_start_placement(
    app: AppHandle,
    language: Language,
    target_level: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.start_placement(path, OWNER, language, &target_level, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_submit_placement_answer(
    app: AppHandle,
    language: Language,
    request: ObjectiveAnswer,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.submit_placement_answer(path, OWNER, language, request, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_finish_placement(
    app: AppHandle,
    language: Language,
    exam_id: String,
    run_id: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: serde_json::json!({
                "examId": exam_id, "runId":run_id,
                "result": c.finish_placement(path, OWNER, language, &exam_id, &run_id, ms)?,
            }),
        })
    })
    .await
}

#[tauri::command]
pub async fn local_start_practice_run(
    app: AppHandle,
    language: Language,
    request: StartRun,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.start_practice_run(path, OWNER, language, request, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_submit_practice_objective(
    app: AppHandle,
    language: Language,
    request: ObjectiveAnswer,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.submit_practice_objective(path, OWNER, language, request, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_submit_practice_subjective(
    app: AppHandle,
    language: Language,
    request: SubjectiveAnswers,
) -> Result<LessonResult<Vec<serde_json::Value>>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.submit_practice_subjective(path, OWNER, language, request, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_finalize_practice_run(
    app: AppHandle,
    language: Language,
    run_id: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.finalize_practice_run(path, OWNER, language, &run_id, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_save_practice_draft(
    app: AppHandle,
    language: Language,
    request: SaveDraft,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.save_practice_draft(path, OWNER, language, request)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_practice_runs(
    app: AppHandle,
    language: Language,
) -> Result<LessonResult<Vec<serde_json::Value>>, String> {
    run(app, move |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.practice_runs(path, OWNER, language)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_assemble_practice_run(
    app: AppHandle,
    language: Language,
    run_id: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.assemble_practice_run(path, OWNER, language, &run_id, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_practice_run(
    app: AppHandle,
    language: Language,
    run_id: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.practice_run(path, OWNER, language, &run_id)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_practice_run_items(
    app: AppHandle,
    language: Language,
    run_id: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: serde_json::json!({"runId":run_id,"items":c.practice_run_items(path,OWNER,language,&run_id)?}),
        })
    })
    .await
}

#[tauri::command]
pub async fn local_practice_summary(
    app: AppHandle,
    language: Language,
    run_id: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.practice_summary(path, OWNER, language, &run_id, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_mistakes(
    app: AppHandle,
    language: Language,
) -> Result<LessonResult<Vec<Mistake>>, String> {
    run(app, move |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.mistakes(path, OWNER, language)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_retry_mistake(
    app: AppHandle,
    language: Language,
    retry: Retry,
) -> Result<LessonResult<RetryReceipt>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.retry_mistake(path, OWNER, language, &retry, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_questions(
    app: AppHandle,
    language: Language,
) -> Result<LessonResult<Vec<Question>>, String> {
    run(app, move |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.questions(path, OWNER, language)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_submit_quiz_answer(
    app: AppHandle,
    language: Language,
    request: QuizSubmission,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.submit_quiz_answer(path, OWNER, language, request, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_save_questions(
    app: AppHandle,
    language: Language,
    questions: Vec<Question>,
) -> Result<LessonResult<Vec<String>>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.save_questions(path, OWNER, language, &questions, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_level_info(
    app: AppHandle,
    language: Language,
) -> Result<LessonResult<Level>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.level_info(path, OWNER, language, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_course_route(
    app: AppHandle,
    language: Language,
) -> Result<LessonResult<Route>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.course_route(path, OWNER, language, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_daily_plan(
    app: AppHandle,
    language: Language,
    date: Option<String>,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        c.daily_plan(path, OWNER, language, date.as_deref(), ms)
    })
    .await
}

#[tauri::command]
pub async fn local_update_warmup(
    app: AppHandle,
    command: WarmupCommand,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        let mut receipt = serde_json::json!({
            "userId":OWNER,"language":command.language,"date":command.date,"planId":command.plan_id
        });
        receipt["data"] = c.update_warmup(path, OWNER, command, ms)?;
        Ok(receipt)
    })
    .await
}

#[tauri::command]
pub async fn local_complete_plan_step(
    app: AppHandle,
    command: StepCommand,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        c.complete_plan_step(path, OWNER, command, ms)
    })
    .await
}

#[tauri::command]
pub async fn local_lessons(
    app: AppHandle,
    language: Language,
) -> Result<LessonResult<Vec<Lesson>>, String> {
    run(app, move |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.lessons(path, OWNER, language)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_complete_lesson(
    app: AppHandle,
    language: Language,
    skill_id: String,
) -> Result<LessonResult<Completion>, String> {
    run(app, move |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.complete_lesson(path, OWNER, language, &skill_id, ms)?,
        })
    })
    .await
}

#[tauri::command]
pub async fn local_curriculum_kana(
    app: AppHandle,
    kind: Option<String>,
) -> Result<Vec<Kana>, String> {
    run(app, move |c, path, _| c.kana(path, kind.as_deref())).await
}

#[tauri::command]
pub async fn local_curriculum_hangul(
    app: AppHandle,
    kind: Option<String>,
) -> Result<Vec<Hangul>, String> {
    run(app, move |c, path, _| c.hangul(path, kind.as_deref())).await
}

#[tauri::command]
pub async fn local_practice_proposal(
    app: AppHandle,
    language: Language,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        c.study_request(
            path,
            OWNER,
            StudyRequest::StudyProposal {
                user_id: OWNER.to_owned(),
                language: Some(language),
            },
            ms,
        )
    })
    .await
}

#[tauri::command]
pub async fn local_assess_practice(
    app: AppHandle,
    items: Vec<AssessmentItem>,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        c.study_request(
            path,
            OWNER,
            StudyRequest::StudyAssess {
                user_id: OWNER.to_owned(),
                items,
            },
            ms,
        )
    })
    .await
}

#[tauri::command]
pub async fn local_generate_content(
    app: AppHandle,
    request: ContentRequest,
) -> Result<serde_json::Value, String> {
    run(app, move |c, path, ms| {
        c.generate_content(path, OWNER, request, ms)
    })
    .await
}

#[tauri::command]
pub async fn local_record_drill(app: AppHandle, answer: Answer) -> Result<Receipt, String> {
    run(app, move |c, path, ms| {
        c.record_drill(path, OWNER, answer, ms)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Words {
    user_id: &'static str,
    language: Language,
    items: Vec<Word>,
}

#[tauri::command]
pub async fn local_drill_words(app: AppHandle, request: WordRequest) -> Result<Words, String> {
    let language = request.language;
    run(app, move |c, path, _| {
        Ok(Words {
            user_id: OWNER,
            language,
            items: c.drill_words(path, request)?,
        })
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanaQueue {
    user_id: &'static str,
    request: Queue,
    items: Vec<Kana>,
}
#[tauri::command]
pub async fn local_kana_queue(app: AppHandle, request: Queue) -> Result<KanaQueue, String> {
    run(app, move |c, path, ms| {
        let items = c.kana_queue(path, OWNER, &request, ms)?;
        Ok(KanaQueue {
            user_id: OWNER,
            request,
            items,
        })
    })
    .await
}
