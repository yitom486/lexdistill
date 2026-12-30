use crate::learning_db_path;
use crate::store_task::run as run_store;
use lexdistill_runtime::curriculum::{self, KanaQueue, LessonResult, Words};
use lexdistill_storage::desktop::{
    cards::Language,
    curriculum::{Answer, Completion, Hangul, Kana, Lesson, Queue, Receipt, WordRequest},
    evidence::{
        AssessmentRead, AssessmentWrite, GenerationAnswer, GenerationAudioRead, GenerationRead,
        Goal, ReadingTemplate,
    },
    notebook::{Mistake, Question, QuizSubmission, Receipt as RetryReceipt, Retry},
    planning::{Level, Route, StepCommand, WarmupCommand},
    practice_plan::{
        AssessmentItem, ContentRequest, ObjectiveAnswer, SaveDraft, StartRun, SubjectiveAnswers,
        TemplateChange,
    },
    textbooks::{ImportRead, Request as TextbookRequest, Write as TextbookWrite},
};
use std::path::Path;
use tauri::AppHandle;

const FAILURE: &str = "课程任务异常结束。";

crate::store_task::commands! {
    local_practice_history(language: Language, offset: u32) -> serde_json::Value
        => curriculum::practice_history, FAILURE;
    local_generation_suggestion(language: Option<Language>) -> serde_json::Value
        => curriculum::generation_suggestion, FAILURE;
    local_submit_generation_objective(
        language: Language, request: GenerationAnswer
    ) -> serde_json::Value
        => curriculum::submit_generation_objective, FAILURE;
    local_submit_generation_subjective(
        language: Language, request: GenerationAnswer
    ) -> serde_json::Value
        => curriculum::submit_generation_subjective, FAILURE;
    local_generation(language: Language, request: GenerationRead) -> serde_json::Value
        => curriculum::generation, FAILURE;
    local_textbooks(request: TextbookRequest) -> serde_json::Value
        => curriculum::textbooks, FAILURE;
    local_textbook_write(request: TextbookWrite) -> serde_json::Value
        => curriculum::textbook_write, FAILURE;
    local_assessment(language: Language, request: AssessmentRead) -> serde_json::Value
        => curriculum::assessment, FAILURE;
    local_assessment_write(language: Language, request: AssessmentWrite) -> serde_json::Value
        => curriculum::assessment_write, FAILURE;
    local_generate_reading(request: ReadingTemplate) -> serde_json::Value
        => curriculum::generate_reading, FAILURE;
    local_reading_sets(language: Option<Language>, origin: Option<String>) -> serde_json::Value
        => curriculum::reading_sets, FAILURE;
    local_submit_reading(
        language: Language, request: serde_json::Value
    ) -> LessonResult<serde_json::Value>
        => curriculum::submit_reading, FAILURE;
    local_review_reading(
        language: Language, request: serde_json::Value
    ) -> LessonResult<serde_json::Value>
        => curriculum::review_reading, FAILURE;
    local_exam_board(goal: Goal) -> LessonResult<serde_json::Value>
        => curriculum::exam_board, FAILURE;
    local_submit_exam(goal: Goal, request: serde_json::Value) -> LessonResult<serde_json::Value>
        => curriculum::submit_exam, FAILURE;
    local_exam_review(goal: Goal, item_id: String, round: u32) -> LessonResult<serde_json::Value>
        => curriculum::exam_review, FAILURE;
    local_change_practice_template(
        language: Language, change: TemplateChange
    ) -> LessonResult<serde_json::Value>
        => curriculum::change_practice_template, FAILURE;
    local_practice_templates(language: Language) -> LessonResult<Vec<serde_json::Value>>
        => curriculum::practice_templates, FAILURE;
    local_start_placement(language: Language, target_level: String) -> LessonResult<serde_json::Value>
        => curriculum::start_placement, FAILURE;
    local_submit_placement_answer(
        language: Language, request: ObjectiveAnswer
    ) -> LessonResult<serde_json::Value>
        => curriculum::submit_placement_answer, FAILURE;
    local_finish_placement(
        language: Language, exam_id: String, run_id: String
    ) -> LessonResult<serde_json::Value>
        => curriculum::finish_placement, FAILURE;
    local_start_practice_run(language: Language, request: StartRun) -> LessonResult<serde_json::Value>
        => curriculum::start_practice_run, FAILURE;
    local_submit_practice_objective(
        language: Language, request: ObjectiveAnswer
    ) -> LessonResult<serde_json::Value>
        => curriculum::submit_practice_objective, FAILURE;
    local_submit_practice_subjective(
        language: Language, request: SubjectiveAnswers
    ) -> LessonResult<Vec<serde_json::Value>>
        => curriculum::submit_practice_subjective, FAILURE;
    local_finalize_practice_run(language: Language, run_id: String) -> LessonResult<serde_json::Value>
        => curriculum::finalize_practice_run, FAILURE;
    local_save_practice_draft(language: Language, request: SaveDraft) -> LessonResult<serde_json::Value>
        => curriculum::save_practice_draft, FAILURE;
    local_practice_runs(language: Language) -> LessonResult<Vec<serde_json::Value>>
        => curriculum::practice_runs, FAILURE;
    local_assemble_practice_run(language: Language, run_id: String) -> LessonResult<serde_json::Value>
        => curriculum::assemble_practice_run, FAILURE;
    local_practice_run(language: Language, run_id: String) -> LessonResult<serde_json::Value>
        => curriculum::practice_run, FAILURE;
    local_practice_run_items(language: Language, run_id: String) -> LessonResult<serde_json::Value>
        => curriculum::practice_run_items, FAILURE;
    local_practice_summary(language: Language, run_id: String) -> LessonResult<serde_json::Value>
        => curriculum::practice_summary, FAILURE;
    local_mistakes(language: Language) -> LessonResult<Vec<Mistake>>
        => curriculum::mistakes, FAILURE;
    local_retry_mistake(language: Language, retry: Retry) -> LessonResult<RetryReceipt>
        => curriculum::retry_mistake, FAILURE;
    local_questions(language: Language) -> LessonResult<Vec<Question>>
        => curriculum::questions, FAILURE;
    local_submit_quiz_answer(
        language: Language, request: QuizSubmission
    ) -> LessonResult<serde_json::Value>
        => curriculum::submit_quiz_answer, FAILURE;
    local_save_questions(language: Language, questions: Vec<Question>) -> LessonResult<Vec<String>>
        => curriculum::save_questions, FAILURE;
    local_level_info(language: Language) -> LessonResult<Level>
        => curriculum::level_info, FAILURE;
    local_course_route(language: Language) -> LessonResult<Route>
        => curriculum::course_route, FAILURE;
    local_daily_plan(language: Language, date: Option<String>) -> serde_json::Value
        => curriculum::daily_plan, FAILURE;
    local_update_warmup(command: WarmupCommand) -> serde_json::Value
        => curriculum::update_warmup, FAILURE;
    local_complete_plan_step(command: StepCommand) -> serde_json::Value
        => curriculum::complete_plan_step, FAILURE;
    local_lessons(language: Language) -> LessonResult<Vec<Lesson>>
        => curriculum::lessons, FAILURE;
    local_complete_lesson(language: Language, skill_id: String) -> LessonResult<Completion>
        => curriculum::complete_lesson, FAILURE;
    local_curriculum_kana(kind: Option<String>) -> Vec<Kana>
        => curriculum::curriculum_kana, FAILURE;
    local_curriculum_hangul(kind: Option<String>) -> Vec<Hangul>
        => curriculum::curriculum_hangul, FAILURE;
    local_practice_proposal(language: Language) -> serde_json::Value
        => curriculum::practice_proposal, FAILURE;
    local_assess_practice(items: Vec<AssessmentItem>) -> serde_json::Value
        => curriculum::assess_practice, FAILURE;
    local_generate_content(request: ContentRequest) -> serde_json::Value
        => curriculum::generate_content, FAILURE;
    local_record_drill(answer: Answer) -> Receipt
        => curriculum::record_drill, FAILURE;
    local_drill_words(request: WordRequest) -> Words
        => curriculum::drill_words, FAILURE;
    local_kana_queue(request: Queue) -> KanaQueue
        => curriculum::kana_queue, FAILURE;
}

#[tauri::command]
pub fn local_news_topics() -> Result<&'static serde_json::Value, String> {
    curriculum::news_topics()
}

#[tauri::command]
pub fn local_generation_presets() -> Result<&'static serde_json::Value, String> {
    curriculum::generation_presets()
}

#[tauri::command]
pub async fn local_generation_budget(
    input: serde_json::Value,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || curriculum::generation_budget(input))
        .await
        .map_err(|_| "出题预算校验异常结束。")?
}

#[tauri::command]
pub async fn local_resolve_generation_preset(
    input: serde_json::Value,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || curriculum::resolve_generation_preset(input))
        .await
        .map_err(|_| "出题预算校验异常结束。")?
}

// Return raw bytes via Tauri IPC. The owner is fixed here, never supplied by the WebView.

#[tauri::command]
pub async fn local_generation_audio(
    app: AppHandle,
    request: GenerationAudioRead,
) -> Result<tauri::ipc::Response, String> {
    run_store(app, FAILURE, move |path| {
        curriculum::generation_audio(path, request)
    })
    .await
    .map(tauri::ipc::Response::new)
}

// Keep historical import logs beside the learning database.
pub(super) fn telemetry_path(main: &Path, configured: Option<&str>) -> Option<std::path::PathBuf> {
    match configured.map(str::trim).filter(|v| !v.is_empty()) {
        None => Some(main.with_file_name("lexdistill-telemetry.db")),
        Some(":memory:") => None,
        Some(value) => Some(value.into()),
    }
}

#[tauri::command]
pub async fn local_import_history(
    app: AppHandle,
    request: ImportRead,
) -> Result<serde_json::Value, String> {
    let path = learning_db_path(&app)?;
    let configured = std::env::var("LEXDISTILL_TELEMETRY_DB").ok();
    let log = telemetry_path(&path, configured.as_deref());
    tauri::async_runtime::spawn_blocking(move || {
        curriculum::import_history(&path, log.as_deref(), request)
    })
    .await
    .map_err(|_| "导入记录读取异常结束。")?
}

#[test]
fn import_log_keeps_published_path() {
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
