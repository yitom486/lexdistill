use crate::{OWNER, catalog, now};
use lexdistill_storage::desktop::{
    Error,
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
};
use serde::Serialize;
use std::path::Path;

pub(crate) fn run<T>(
    path: &Path,
    op: impl FnOnce(&Catalog, &Path, i64) -> Result<T, PrepareError>,
) -> Result<T, String> {
    op(catalog()?, path, now()?).map_err(|e| {
        if let PrepareError::Placement(message) = e {
            return message;
        }
        match e {
            PrepareError::TextImport(message) => message,
            PrepareError::EmptyLesson => {
                "本课暂无可用题目。请确认课文已导入、有足够的不同译文，或先核对原书答案。"
            }
            PrepareError::QuestionFormat => "题库格式无法解析，请检查 JSON 或 CSV 的引号和换行。",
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
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LessonResult<T> {
    user_id: &'static str,
    language: Language,
    data: T,
}

pub fn practice_history(
    path: &Path,
    language: Language,
    offset: u32,
) -> Result<serde_json::Value, String> {
    run(path, |c, path, _| {
        let data = c.practice_history(path, OWNER, language, offset)?;
        Ok(serde_json::json!({"offset":offset,"data":data}))
    })
}

pub fn news_topics() -> Result<&'static serde_json::Value, String> {
    Ok(catalog()?.news_topics())
}

pub fn generation_presets() -> Result<&'static serde_json::Value, String> {
    Ok(catalog()?.generation_presets())
}

pub fn generation_suggestion(
    path: &Path,
    language: Option<Language>,
) -> Result<serde_json::Value, String> {
    run(path, |c, path, _| {
        let data = c.generation_suggestion(path, OWNER, language)?;
        Ok(serde_json::json!({"userId":OWNER,"data":data}))
    })
}

// Planning only needs the bundled catalogue. It never opens a database or a model session.
fn preset(
    input: serde_json::Value,
    resolve: fn(&Catalog, &serde_json::Value) -> Result<serde_json::Value, PresetError>,
) -> Result<serde_json::Value, String> {
    resolve(catalog()?, &input).map_err(|error| error.to_string())
}

pub fn generation_budget(input: serde_json::Value) -> Result<serde_json::Value, String> {
    preset(input, Catalog::generation_budget)
}

pub fn resolve_generation_preset(input: serde_json::Value) -> Result<serde_json::Value, String> {
    preset(input, Catalog::resolve_generation_preset)
}

pub fn generation_audio(path: &Path, request: GenerationAudioRead) -> Result<Vec<u8>, String> {
    run(path, |c, path, ms| {
        c.generation_audio(path, OWNER, request, ms)
    })
}

fn answer_error(err: PrepareError) -> PrepareError {
    match err {
        PrepareError::Storage(Error::NotFound | Error::Stale | Error::Invalid) => {
            PrepareError::BankAnswer
        }
        other => other,
    }
}

pub fn submit_generation_objective(
    path: &Path,
    language: Language,
    request: GenerationAnswer,
) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
        let echo = serde_json::json!(request);
        let data = c
            .submit_generation_objective(path, OWNER, language, request, ms)
            .map_err(answer_error)?;
        Ok(serde_json::json!({"userId":OWNER,"language":language,"request":echo,"data":data}))
    })
}

pub fn submit_generation_subjective(
    path: &Path,
    language: Language,
    request: GenerationAnswer,
) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
        let echo = serde_json::json!(request);
        let data = c
            .submit_generation_subjective(path, OWNER, language, request, ms)
            .map_err(answer_error)?;
        Ok(serde_json::json!({"userId":OWNER,"language":language,"request":echo,"data":data}))
    })
}

pub fn generation(
    path: &Path,
    language: Language,
    request: GenerationRead,
) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
        let scope = serde_json::json!(request);
        let data = c.generation_read(path, OWNER, language, request, ms)?;
        Ok(serde_json::json!({"userId":OWNER,"language":language,"request":scope,"data":data}))
    })
}

pub fn import_history(
    path: &Path,
    log: Option<&Path>,
    request: ImportRead,
) -> Result<serde_json::Value, String> {
    let Some(log) = log else {
        return Ok(serde_json::json!({"userId":OWNER,"source":"memory"}));
    };
    let data = catalog()?
        .import_history(path, log, OWNER, request)
        .map_err(|e| {
            match e {
                PrepareError::Storage(Error::NotFound) => "找不到当前教材或导入事件，请刷新记录。",
                PrepareError::Storage(Error::Stale) => "导入记录已变化，请重新读取。",
                PrepareError::Io(ref err) if err.kind() == std::io::ErrorKind::NotFound => {
                    "本机没有找到导入记录库，请在完整模式中核对。"
                }
                _ => "无法读取本机导入记录，请核对后重试。",
            }
            .to_string()
        })?;
    Ok(serde_json::json!({"userId":OWNER,"source":"file","data":data}))
}

pub fn textbooks(path: &Path, request: TextbookRequest) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
        let data = c.textbook_read(path, OWNER, request, ms)?;
        Ok(serde_json::json!({"userId":OWNER, "data":data}))
    })
}

pub fn textbook_write(path: &Path, request: TextbookWrite) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
        let lesson = matches!(&request, TextbookWrite::LessonQuiz(_));
        let data = match c.textbook_write(path, OWNER, request, ms) {
            Err(PrepareError::Storage(Error::NotFound)) if lesson => {
                return Err(PrepareError::EmptyLesson);
            }
            result => result?,
        };
        Ok(serde_json::json!({"userId":OWNER, "data":data}))
    })
}

pub fn assessment(
    path: &Path,
    language: Language,
    request: AssessmentRead,
) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
        let data = c.assessment_read(path, OWNER, language, request, ms)?;
        Ok(serde_json::json!({"userId":OWNER, "language":language, "data":data}))
    })
}

pub fn assessment_write(
    path: &Path,
    language: Language,
    request: AssessmentWrite,
) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
        let data = c.assessment_write(path, OWNER, language, request, ms)?;
        Ok(serde_json::json!({"userId":OWNER, "language":language, "data":data}))
    })
}

pub fn generate_reading(
    path: &Path,
    request: ReadingTemplate,
) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
        c.generate_reading(path, OWNER, request, ms)
    })
}

pub fn reading_sets(
    path: &Path,
    language: Option<Language>,
    origin: Option<String>,
) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
        let data = c.reading_sets(path, OWNER, language, origin.as_deref(), ms)?;
        Ok(serde_json::json!({"userId":OWNER, "language":language, "data":data}))
    })
}

pub fn submit_reading(
    path: &Path,
    language: Language,
    request: serde_json::Value,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.submit_reading(path, OWNER, language, request, ms)?,
        })
    })
}

pub fn review_reading(
    path: &Path,
    language: Language,
    request: serde_json::Value,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.review_reading(path, OWNER, language, request, ms)?,
        })
    })
}

pub fn exam_board(path: &Path, goal: Goal) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language: goal.language(),
            data: c.exam_board(path, OWNER, goal)?,
        })
    })
}

pub fn submit_exam(
    path: &Path,
    goal: Goal,
    request: serde_json::Value,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language: goal.language(),
            data: c.submit_exam(path, OWNER, goal, request, ms)?,
        })
    })
}

pub fn exam_review(
    path: &Path,
    goal: Goal,
    item_id: String,
    round: u32,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language: goal.language(),
            data: c.exam_review(path, OWNER, goal, &item_id, round)?,
        })
    })
}

pub fn change_practice_template(
    path: &Path,
    language: Language,
    change: TemplateChange,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.change_practice_template(path, OWNER, language, change, ms)?,
        })
    })
}

pub fn practice_templates(
    path: &Path,
    language: Language,
) -> Result<LessonResult<Vec<serde_json::Value>>, String> {
    run(path, |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.practice_templates(path, OWNER, language)?,
        })
    })
}

pub fn start_placement(
    path: &Path,
    language: Language,
    target_level: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.start_placement(path, OWNER, language, &target_level, ms)?,
        })
    })
}

pub fn submit_placement_answer(
    path: &Path,
    language: Language,
    request: ObjectiveAnswer,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.submit_placement_answer(path, OWNER, language, request, ms)?,
        })
    })
}

pub fn finish_placement(
    path: &Path,
    language: Language,
    exam_id: String,
    run_id: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: serde_json::json!({
                "examId": exam_id, "runId":run_id,
                "result": c.finish_placement(path, OWNER, language, &exam_id, &run_id, ms)?,
            }),
        })
    })
}

pub fn start_practice_run(
    path: &Path,
    language: Language,
    request: StartRun,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.start_practice_run(path, OWNER, language, request, ms)?,
        })
    })
}

pub fn submit_practice_objective(
    path: &Path,
    language: Language,
    request: ObjectiveAnswer,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.submit_practice_objective(path, OWNER, language, request, ms)?,
        })
    })
}

pub fn submit_practice_subjective(
    path: &Path,
    language: Language,
    request: SubjectiveAnswers,
) -> Result<LessonResult<Vec<serde_json::Value>>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.submit_practice_subjective(path, OWNER, language, request, ms)?,
        })
    })
}

pub fn finalize_practice_run(
    path: &Path,
    language: Language,
    run_id: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.finalize_practice_run(path, OWNER, language, &run_id, ms)?,
        })
    })
}

pub fn save_practice_draft(
    path: &Path,
    language: Language,
    request: SaveDraft,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.save_practice_draft(path, OWNER, language, request)?,
        })
    })
}

pub fn practice_runs(
    path: &Path,
    language: Language,
) -> Result<LessonResult<Vec<serde_json::Value>>, String> {
    run(path, |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.practice_runs(path, OWNER, language)?,
        })
    })
}

pub fn assemble_practice_run(
    path: &Path,
    language: Language,
    run_id: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.assemble_practice_run(path, OWNER, language, &run_id, ms)?,
        })
    })
}

pub fn practice_run(
    path: &Path,
    language: Language,
    run_id: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.practice_run(path, OWNER, language, &run_id)?,
        })
    })
}

pub fn practice_run_items(
    path: &Path,
    language: Language,
    run_id: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: serde_json::json!({"runId":run_id,"items":c.practice_run_items(path,OWNER,language,&run_id)?}),
        })
    })
}

pub fn practice_summary(
    path: &Path,
    language: Language,
    run_id: String,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.practice_summary(path, OWNER, language, &run_id, ms)?,
        })
    })
}

pub fn mistakes(path: &Path, language: Language) -> Result<LessonResult<Vec<Mistake>>, String> {
    run(path, |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.mistakes(path, OWNER, language)?,
        })
    })
}

pub fn retry_mistake(
    path: &Path,
    language: Language,
    retry: Retry,
) -> Result<LessonResult<RetryReceipt>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.retry_mistake(path, OWNER, language, &retry, ms)?,
        })
    })
}

pub fn questions(path: &Path, language: Language) -> Result<LessonResult<Vec<Question>>, String> {
    run(path, |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.questions(path, OWNER, language)?,
        })
    })
}

pub fn submit_quiz_answer(
    path: &Path,
    language: Language,
    request: QuizSubmission,
) -> Result<LessonResult<serde_json::Value>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.submit_quiz_answer(path, OWNER, language, request, ms)?,
        })
    })
}

pub fn save_questions(
    path: &Path,
    language: Language,
    questions: Vec<Question>,
) -> Result<LessonResult<Vec<String>>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.save_questions(path, OWNER, language, &questions, ms)?,
        })
    })
}

pub fn level_info(path: &Path, language: Language) -> Result<LessonResult<Level>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.level_info(path, OWNER, language, ms)?,
        })
    })
}

pub fn course_route(path: &Path, language: Language) -> Result<LessonResult<Route>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.course_route(path, OWNER, language, ms)?,
        })
    })
}

pub fn daily_plan(
    path: &Path,
    language: Language,
    date: Option<String>,
) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
        c.daily_plan(path, OWNER, language, date.as_deref(), ms)
    })
}

pub fn update_warmup(path: &Path, command: WarmupCommand) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
        let mut receipt = serde_json::json!({
            "userId":OWNER,"language":command.language,"date":command.date,"planId":command.plan_id
        });
        receipt["data"] = c.update_warmup(path, OWNER, command, ms)?;
        Ok(receipt)
    })
}

pub fn complete_plan_step(path: &Path, command: StepCommand) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
        c.complete_plan_step(path, OWNER, command, ms)
    })
}

pub fn lessons(path: &Path, language: Language) -> Result<LessonResult<Vec<Lesson>>, String> {
    run(path, |c, path, _| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.lessons(path, OWNER, language)?,
        })
    })
}

pub fn complete_lesson(
    path: &Path,
    language: Language,
    skill_id: String,
) -> Result<LessonResult<Completion>, String> {
    run(path, |c, path, ms| {
        Ok(LessonResult {
            user_id: OWNER,
            language,
            data: c.complete_lesson(path, OWNER, language, &skill_id, ms)?,
        })
    })
}

pub fn curriculum_kana(path: &Path, kind: Option<String>) -> Result<Vec<Kana>, String> {
    run(path, |c, path, _| c.kana(path, kind.as_deref()))
}

pub fn curriculum_hangul(path: &Path, kind: Option<String>) -> Result<Vec<Hangul>, String> {
    run(path, |c, path, _| c.hangul(path, kind.as_deref()))
}

pub fn practice_proposal(path: &Path, language: Language) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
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
}

pub fn assess_practice(
    path: &Path,
    items: Vec<AssessmentItem>,
) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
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
}

pub fn generate_content(path: &Path, request: ContentRequest) -> Result<serde_json::Value, String> {
    run(path, |c, path, ms| {
        c.generate_content(path, OWNER, request, ms)
    })
}

pub fn record_drill(path: &Path, answer: Answer) -> Result<Receipt, String> {
    run(path, |c, path, ms| c.record_drill(path, OWNER, answer, ms))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Words {
    user_id: &'static str,
    language: Language,
    items: Vec<Word>,
}

pub fn drill_words(path: &Path, request: WordRequest) -> Result<Words, String> {
    let language = request.language;
    run(path, |c, path, _| {
        Ok(Words {
            user_id: OWNER,
            language,
            items: c.drill_words(path, request)?,
        })
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanaQueue {
    user_id: &'static str,
    request: Queue,
    items: Vec<Kana>,
}

pub fn kana_queue(path: &Path, request: Queue) -> Result<KanaQueue, String> {
    run(path, |c, path, ms| {
        let items = c.kana_queue(path, OWNER, &request, ms)?;
        Ok(KanaQueue {
            user_id: OWNER,
            request,
            items,
        })
    })
}
