//! A route belongs to exactly one language. Only the native host knows about GPUI.
use crate::assessment::suggestions::evidence::{Page as EvidencePage, Position};
use crate::{activity, books, profile, reading, study, words};
use lexdistill_runtime::{curriculum, practice, review};
use lexdistill_storage::desktop::card_formats::apkg::ImportControl;
use lexdistill_storage::desktop::{Review, cards::Language};
use serde_json::json;
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Panel {
    Review,
    Plan,
    Lessons,
    Books,
    Reading,
    Words,
    Dictionary,
    Vocabulary,
    Drafts,
    Lookups,
    Terms,
    Practice,
    Plans,
    Mistakes,
    Questions,
    Assessments,
    Generation,
    Records,
    Skills,
    Analysis,
    History,
    Settings,
}

impl Panel {
    pub const GROUPS: &'static [(&'static str, &'static [Panel])] = &[
        (
            "学习",
            &[
                Self::Review,
                Self::Plan,
                Self::Lessons,
                Self::Books,
                Self::Reading,
            ],
        ),
        (
            "词汇",
            &[
                Self::Words,
                Self::Dictionary,
                Self::Vocabulary,
                Self::Drafts,
                Self::Lookups,
                Self::Terms,
            ],
        ),
        (
            "练习",
            &[
                Self::Practice,
                Self::Plans,
                Self::Mistakes,
                Self::Questions,
                Self::Assessments,
                Self::Generation,
                Self::Records,
            ],
        ),
        ("学情", &[Self::Skills, Self::Analysis, Self::History]),
    ];

    pub fn title(self) -> &'static str {
        match self {
            Self::Review => "本地复习",
            Self::Plan => "今日计划",
            Self::Lessons => "本地课程",
            Self::Books => "本地教材",
            Self::Reading => "阅读练习",
            Self::Words => "单词表",
            Self::Dictionary => "本地查词",
            Self::Vocabulary => "词汇库",
            Self::Drafts => "生词草稿",
            Self::Lookups => "最近查词",
            Self::Terms => "相遇词",
            Self::Practice => "练习队列",
            Self::Plans => "练习计划",
            Self::Assessments => "测评题库",
            Self::Generation => "出题历史",
            Self::Mistakes => "错题本",
            Self::Questions => "本地题库",
            Self::Records => "练习记录",
            Self::Skills => "技能画像",
            Self::Analysis => "学习分析",
            Self::History => "学习历史",
            Self::Settings => "学习设置",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Route {
    Main(Panel),
    Search(String),
    Unit(String, u32),
    Alphabet,
    Letter(crate::alphabet::Letter),
    Question(String),
    Mistake(String),
    Passage(String),
    Papers(String),
    Templates,
    Template(Option<String>),
    DeleteTemplate(Arc<serde_json::Value>),
    Run(String),
    RunItem(String, String),
    Syllabus(Option<Arc<crate::assessment::syllabus::Spec>>),
    Coverage(Arc<crate::assessment::syllabus::Spec>),
    FillGaps(Arc<crate::assessment::syllabus::Spec>, String),
    Materials,
    Material(Option<Arc<crate::assessment::materials::Heading>>),
    EditMaterial(Arc<crate::assessment::materials::Draft>),
    CheckMaterial(Arc<crate::assessment::materials::Draft>),
    Blind(String),
    Pending,
    Inspect(String),
    QuestionImport,
    QuestionPreview(PathBuf, crate::question_file::Rights),
    Suggestions,
    NextPractice,
    ReadingReport,
    Evidence(EvidencePage),
    Focus(Position),
    ReviewAnswer(Position, EvidencePage),
    PaperHistory,
    Paper(String),
    Lesson(String),
    Collection(String),
    Directory(books::Title),
    Chapter(books::Title, String),
    NewCard,
    Anki,
    AnkiCards,
    AnkiFormat(String),
    AnkiPreview(String, String),
    Formats,
    Format(String),
    ResetFormat(String, u32),
    ImportText,
    Scan,
}

impl Route {
    pub fn panel(&self) -> Panel {
        match self {
            Self::Main(p) => *p,
            Self::Unit(..) => Panel::Words,
            Self::Alphabet | Self::Letter(_) => Panel::Lessons,
            Self::Search(_) => Panel::Dictionary,
            Self::Passage(_) => Panel::Reading,
            Self::Question(_) => Panel::Questions,
            Self::Mistake(_) => Panel::Mistakes,
            Self::Run(_)
            | Self::RunItem(..)
            | Self::Templates
            | Self::Template(_)
            | Self::DeleteTemplate(_) => Panel::Plans,
            Self::Evidence(EvidencePage::Records(_))
            | Self::ReviewAnswer(_, EvidencePage::Records(_)) => Panel::Records,
            Self::Evidence(_)
            | Self::Focus(_)
            | Self::ReviewAnswer(..)
            | Self::Syllabus(_)
            | Self::Coverage(_)
            | Self::FillGaps(..)
            | Self::Materials
            | Self::Material(_)
            | Self::EditMaterial(_)
            | Self::CheckMaterial(_)
            | Self::Blind(_)
            | Self::Pending
            | Self::Inspect(_)
            | Self::QuestionImport
            | Self::QuestionPreview(..)
            | Self::Suggestions
            | Self::NextPractice
            | Self::ReadingReport
            | Self::PaperHistory
            | Self::Paper(_) => Panel::Assessments,
            Self::Papers(_) => Panel::Generation,
            Self::Lesson(_) => Panel::Lessons,
            Self::Collection(_) => Panel::Practice,
            Self::NewCard => Panel::Review,
            Self::Anki
            | Self::AnkiCards
            | Self::AnkiFormat(_)
            | Self::AnkiPreview(..)
            | Self::Formats
            | Self::Format(_)
            | Self::ResetFormat(..) => Panel::Vocabulary,
            Self::Directory(_) | Self::Chapter(..) | Self::ImportText | Self::Scan => Panel::Books,
        }
    }
    pub fn parent(&self) -> Option<Self> {
        match self {
            Self::Main(_) | Self::Search(_) => None,
            Self::Format(_) | Self::ResetFormat(..) => Some(Self::Formats),
            Self::AnkiFormat(_) => Some(Self::AnkiCards),
            Self::AnkiPreview(id, _) => Some(Self::AnkiFormat(id.clone())),
            Self::AnkiCards => Some(Self::Anki),
            Self::Unit(..) => Some(Self::Main(Panel::Plan)),
            Self::DeleteTemplate(_) | Self::Template(Some(_)) => Some(Self::Templates),
            Self::RunItem(run, _) => Some(Self::Run(run.clone())),
            Self::QuestionPreview(..) => Some(Self::QuestionImport),
            Self::Paper(_) => Some(Self::PaperHistory),
            Self::Evidence(EvidencePage::Records(_)) => None,
            Self::Focus(_) => Some(Self::Evidence(EvidencePage::Stages)),
            Self::ReviewAnswer(_, page) => Some(Self::Evidence(*page)),
            Self::NextPractice | Self::ReadingReport | Self::Evidence(_) => Some(Self::Suggestions),
            Self::FillGaps(spec, _) => Some(Self::Coverage(spec.clone())),
            Self::Coverage(spec) => Some(Self::Syllabus(Some(spec.clone()))),
            Self::Material(_) | Self::EditMaterial(_) => Some(Self::Materials),
            Self::CheckMaterial(draft) => Some(Self::EditMaterial(draft.clone())),
            Self::Blind(id) => Some(Self::Inspect(id.clone())),
            Self::Inspect(_) => Some(Self::Pending),
            Self::Letter(_) => Some(Self::Alphabet),
            Self::Chapter(book, _) => Some(Self::Directory(book.clone())),
            _ => Some(Self::Main(self.panel())),
        }
    }
}

pub enum RowData {
    Glyph(&'static str, Option<usize>),
    Pronunciation(String),
    Plain,
    Question(String),
    Passage {
        attempted: bool,
    },
    Word {
        id: String,
        info: String,
        reading: Option<String>,
        collected: bool,
    },
    Skill {
        correct: u32,
        attempts: u32,
    },
    Step {
        current: u32,
        goal: u32,
    },
}
pub struct Row {
    pub data: RowData,
    pub title: String,
    pub detail: String,
    pub note: String,
    pub actions: Vec<(&'static str, Action)>,
}
impl Row {
    pub fn new(title: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            data: RowData::Plain,
            title: title.into(),
            detail: detail.into(),
            note: String::new(),
            actions: vec![],
        }
    }
    pub fn with_data(mut self, data: RowData) -> Self {
        self.data = data;
        self
    }
    pub fn note(mut self, note: impl Into<String>) -> Self {
        self.note = note.into();
        self
    }
    pub fn action(mut self, label: &'static str, action: Action) -> Self {
        self.actions.push((label, action));
        self
    }
}

pub const PAGE: usize = 16;

pub struct List {
    pub dictionary: Option<Box<crate::dictionary::Package>>,
    pub core: Option<lexdistill_storage::desktop::wordlists::everyday::State>,
    // Some when the database has already filtered and paged the result.
    pub counts: Option<lexdistill_storage::desktop::vocabulary::page::Counts>,
    pub page_size: usize,
    pub description: String,
    pub empty: &'static str,
    pub rows: Vec<Row>,
}
impl List {
    pub fn with_dictionary(mut self, db: &Path, lang: Language) -> Result<Self, String> {
        self.dictionary = Some(Box::new(crate::dictionary::status(db, lang)?));
        Ok(self)
    }
    pub fn total(&self) -> usize {
        self.counts.as_ref().map_or(self.rows.len(), |c| c.total)
    }

    pub fn new(description: impl Into<String>, empty: &'static str, rows: Vec<Row>) -> Self {
        Self {
            core: None,
            dictionary: None,
            counts: None,
            page_size: PAGE,
            description: description.into(),
            empty,
            rows,
        }
    }
}

pub enum Content {
    Review(study::Queue),
    Anki(lexdistill_storage::desktop::card_formats::anki::Settings),
    Format(Box<lexdistill_storage::desktop::card_formats::Format>),
    Scan,
    Material(Option<Arc<crate::assessment::materials::Draft>>),
    Consent(Arc<lexdistill_storage::desktop::evidence::QuestionPreview>),
    List(List),
    Settings(profile::Settings),
    Passage(reading::Passage),
    Paper(crate::assessment::Paper),
    Syllabus(Vec<crate::assessment::syllabus::Slot>),
    Template(Box<crate::plan::templates::Draft>),
    Exercise(crate::exercise::Exercise),
    Form,
}

pub struct Loaded {
    pub progress: profile::Progress,
    pub content: Content,
}

pub fn load(
    path: &Path,
    lang: Language,
    route: &Route,
    page: usize,
    collected: Option<bool>,
) -> Result<Loaded, String> {
    let progress = profile::load(path, Some(lang))?;
    let content = match route {
        Route::Main(Panel::Review) => Content::Review(study::queue(path, lang)?),
        Route::Main(Panel::Settings) => {
            Content::Settings(profile::Settings::open(path, &progress.profile.goals)?)
        }
        Route::Main(Panel::Plan) => Content::List(activity::plan(path, lang)?),
        Route::Main(Panel::Skills) => Content::List(activity::skills(path, lang)?),
        Route::Main(Panel::Analysis) => Content::List(activity::analysis(path, lang)?),
        Route::Main(Panel::History) => Content::List(activity::history(path, lang)?),
        Route::Alphabet => Content::List(crate::alphabet::chart(path, lang)?),
        Route::Letter(item) => Content::List(crate::alphabet::answer(path, lang, item)?),
        Route::Unit(id, count) => Content::List(words::unit(path, lang, id, *count)?),
        Route::Main(Panel::Words) => Content::List(words::wordlists(path, lang)?),
        Route::Main(Panel::Vocabulary) => {
            Content::List(words::vocabulary(path, lang, page, collected)?)
        }
        Route::Main(Panel::Lookups) => Content::List(words::lookups(path, lang)?),
        Route::Main(Panel::Terms) => Content::List(words::encounters(path, lang)?),
        Route::Main(Panel::Drafts) => Content::List(words::drafts(path, lang)?),
        Route::Main(Panel::Dictionary) => Content::List(
            List::new(
                "输入词语、读音或中文释义，回车查找。用「中：银行」只查中文释义。",
                "也可以从带中文释义的主题词包开始。",
                vec![],
            )
            .with_dictionary(path, lang)?,
        ),
        Route::Search(query) => Content::List(words::lookup(path, lang, query)?),
        Route::Main(Panel::Reading) => Content::List(reading::list(path, lang)?),
        Route::Passage(id) => Content::Passage(reading::open(path, lang, id)?),
        Route::Main(Panel::Lessons) => Content::List(books::lessons(path, lang, None)?),
        Route::Lesson(id) => Content::List(books::lessons(path, lang, Some(id))?),
        Route::Main(Panel::Books) => Content::List(books::shelf(path, lang)?),
        Route::Directory(book) => Content::List(books::directory(path, lang, book)?),
        Route::Chapter(book, node) => Content::List(books::chapter(path, lang, book, node)?),
        Route::Templates => Content::List(crate::plan::templates::manage(path, lang)?),
        Route::Template(id) => Content::Template(Box::new(crate::plan::templates::open(
            path,
            lang,
            id.as_deref(),
        )?)),
        Route::DeleteTemplate(t) => Content::List(crate::plan::templates::deletion(t)?),
        Route::Run(id) => Content::List(crate::plan::detail(path, lang, id)?),
        Route::RunItem(run, item) => {
            Content::Exercise(crate::plan::open_item(path, lang, run, item)?)
        }
        Route::Syllabus(_) => Content::Syllabus(crate::assessment::syllabus::options(path, lang)?),
        Route::Coverage(spec) => {
            Content::List(crate::assessment::syllabus::coverage(path, lang, spec)?)
        }
        Route::FillGaps(spec, token) => Content::Consent(Arc::new(
            crate::assessment::syllabus::supplement(path, lang, spec, token)?,
        )),
        Route::Materials => Content::List(crate::assessment::materials::library(path, lang)?),
        Route::Material(h) => Content::Material(
            h.as_ref()
                .map(|h| crate::assessment::materials::load(path, lang, h).map(Arc::new))
                .transpose()?,
        ),
        Route::EditMaterial(d) if d.lang == lang => Content::Material(Some(d.clone())),
        Route::EditMaterial(_) => return Err("原文与当前语种不符。".into()),
        Route::CheckMaterial(d) => Content::Consent(Arc::new(d.preview(path, lang)?)),
        Route::Blind(id) => Content::Consent(Arc::new(crate::assessment::materials::blind(
            path, lang, id,
        )?)),
        Route::Pending => Content::List(crate::assessment::review::library(path, lang)?),
        Route::Inspect(id) => Content::List(crate::assessment::review::inspect(path, lang, id)?),
        Route::QuestionImport => Content::List(crate::question_file::sources()),
        Route::QuestionPreview(file, rights) => {
            Content::List(crate::question_file::preview(path, lang, file, *rights)?)
        }
        Route::Suggestions => {
            Content::List(crate::assessment::suggestions::suggestions(path, lang)?)
        }
        Route::NextPractice => Content::List(crate::assessment::suggestions::next(path, lang)?),
        Route::ReadingReport => Content::List(crate::assessment::suggestions::report(path, lang)?),
        Route::Evidence(page) => Content::List(page.load(path, lang)?),
        Route::Focus(target) => Content::Consent(Arc::new(
            crate::assessment::suggestions::evidence::focus::preview(path, lang, target)?,
        )),
        Route::ReviewAnswer(target, _) => {
            let paper = crate::assessment::read(path, lang, &target.paper_id)?;
            if paper.review.is_none() || target.ordinal >= paper.items.len() {
                return Err("原题位置已经变化，请重新读取作答依据。".into());
            }
            Content::Paper(paper)
        }
        Route::PaperHistory => Content::List(crate::assessment::history(path, lang)?),
        Route::Paper(id) => Content::Paper(crate::assessment::read(path, lang, id)?),
        Route::Main(Panel::Plans) => Content::List(crate::plan::plans(path, lang)?),
        Route::Main(Panel::Assessments) => Content::List(crate::assessment::library(path, lang)?),
        Route::Main(Panel::Generation) => Content::List(crate::practice::history(path, lang)?),
        Route::Papers(id) => Content::List(crate::practice::papers(path, lang, id)?),
        Route::Main(Panel::Practice) => Content::List(activity::collections(path, lang)?),
        Route::Collection(id) => Content::List(activity::items(path, lang, id)?),
        Route::Main(Panel::Mistakes) => Content::List(crate::exercise::notebook(path, lang)?),
        Route::Main(Panel::Questions) => Content::List(crate::exercise::bank(path, lang)?),
        Route::Question(id) => Content::Exercise(crate::exercise::question(path, lang, id)?),
        Route::Mistake(id) => Content::Exercise(crate::exercise::retry(path, lang, id)?),
        Route::Main(Panel::Records) => Content::List(EvidencePage::Records(page).load(path, lang)?),
        Route::Anki => Content::Anki(lexdistill_runtime::anki::read_settings(path)?),
        Route::AnkiCards => Content::List(crate::anki::connect::cards(path, lang, page)?),
        Route::AnkiFormat(id) => Content::List(crate::anki::formats::list(path, Some(id))?),
        Route::AnkiPreview(card, format) => {
            Content::List(crate::anki::connect::preview(path, lang, card, format)?)
        }
        Route::Formats => Content::List(crate::anki::formats::list(path, None)?),
        Route::Format(id) => Content::Format(Box::new(crate::anki::formats::get(path, id)?)),
        Route::ResetFormat(id, v) => {
            Content::List(crate::anki::formats::reset_prompt(path, id, *v)?)
        }
        Route::Scan => Content::Scan,
        Route::NewCard | Route::ImportText => Content::Form,
    };
    Ok(Loaded { progress, content })
}

#[derive(Clone)]
pub enum Action {
    Open(Route),
    PushAnki(Arc<lexdistill_runtime::anki::push::Confirmation>),
    ResetFormat(String, u32),
    Assemble(Arc<crate::assessment::syllabus::Assembly>),
    Recommended(Arc<crate::assessment::suggestions::Start>),
    Decide(Arc<crate::assessment::review::Decision>),
    Template(Arc<crate::plan::templates::Edit>),
    Run(crate::plan::Command),
    Pick(String),
    ChooseBank(crate::question_file::Rights),
    ImportBank(Arc<crate::question_file::Import>),
    Collect(String),
    Drill(crate::alphabet::Letter, String, bool),
    AddWord(String),
    Accept(String, String),
    FinishStep {
        plan: String,
        date: String,
        step: String,
    },
    FinishLesson(String),
    ToCard(String, String),
}

pub enum Write {
    CorePack(Language),
    Dictionary(crate::dictionary::Command),
    Archive(Box<crate::assessment::materials::Draft>),
    Grade(Review),
    SaveDraft(crate::exercise::Exercise, String),
    OpenPaper(crate::assessment::Open),
    AnswerPaper(crate::assessment::Submission),
    Row(Action),
    AddCard(String, String, String),
    Import(String, String, String),
    Anki(crate::anki::connect::Command),
    Format(Box<lexdistill_storage::desktop::card_formats::Format>),
    BookFile(PathBuf, String),
    Scan(books::scan::Selection, Vec<String>),
    ExportAnki(PathBuf),
    ImportAnki(Arc<crate::anki::Package>, Option<String>, ImportControl),
    Exercise(crate::exercise::Exercise, String, String),
    Settings(Box<profile::Settings>, String, [u32; 3]),
    Reading(reading::Submission),
}

// Emitted only after the local operation and its receipt have succeeded.
pub enum Activity {
    Collect,
    Review,
    Reading { correct: u32, total: u32 },
    Quiz(bool),
    Letter(bool),
}

impl Write {
    pub fn commit(self, path: &Path, lang: Language) -> Result<(String, Option<Route>), String> {
        self.commit_tracked(path, lang, &mut None)
    }

    pub fn commit_tracked(
        self,
        path: &Path,
        lang: Language,
        activity: &mut Option<Activity>,
    ) -> Result<(String, Option<Route>), String> {
        use crate::study::project;
        let message: Result<String, String> = match self {
            Self::Archive(draft) => return Ok((draft.save(path, lang)?, Some(Route::Materials))),
            Self::OpenPaper(request) => {
                let id = request.execute(path, lang)?;
                return Ok(("试卷已打开。".into(), Some(Route::Paper(id))));
            }
            Self::SaveDraft(item, text) => item.save_draft(path, lang, &text),
            Self::AnswerPaper(answer) => answer.commit(path, lang),
            Self::Grade(grade) => {
                review::review_grade(path, grade)?;
                *activity = Some(Activity::Review);
                Ok("评分已保存".into())
            }
            Self::Settings(settings, name, goals) => {
                settings.save(path, lang, &name, goals)?;
                Ok("学习设置已保存".into())
            }
            Self::Exercise(item, id, answer) => {
                let report = item.submit(path, lang, &id, &answer)?;
                *activity = report.correct.map(Activity::Quiz);
                Ok(report.message)
            }
            Self::Reading(answers) => {
                let a = answers.submit(path, lang)?;
                let total = u32::try_from(a.answers.len()).map_err(|_| "阅读题数无效。")?;
                *activity = Some(Activity::Reading {
                    correct: a.score,
                    total,
                });
                Ok(format!(
                    "第 {} 轮已保存 · 答对 {} / {}",
                    a.round, a.score, total
                ))
            }
            Self::Scan(sel, pages) => {
                return Ok((
                    sel.save(path, lang, pages)?,
                    Some(Route::Main(Panel::Books)),
                ));
            }
            Self::Anki(cmd) => return cmd.run(path, lang),
            Self::Format(draft) => {
                let saved = lexdistill_runtime::card_formats::save_card_format(path, *draft)?;
                return Ok((
                    format!("已保存「{}」 · v{}", saved.name, saved.template_version),
                    Some(Route::Formats),
                ));
            }
            Self::BookFile(file, id) => books::import_file(path, &file, id),
            Self::ExportAnki(file) => crate::anki::export(path, lang, file),
            Self::ImportAnki(pkg, selected, control) => pkg.import(path, lang, selected, control),
            Self::Import(id, filename, text) => books::import(path, id, filename, text),
            Self::AddCard(id, front, back) => {
                let card = project(
                    json!({"id":id,"type":"VOCABULARY","front":front.trim(),"back":back.trim(),"tags":[],"examples":[]}),
                )?;
                review::add_cards(path, lang, vec![card])?;
                Ok("卡片已加入复习".into())
            }
            Self::Dictionary(cmd) => cmd.run(path, lang),
            Self::CorePack(expected) => {
                if lang != expected {
                    return Err("语种已变化，请重新选择词包。".into());
                }
                lexdistill_runtime::catalog()?
                    .install_core_words(
                        path,
                        lexdistill_runtime::OWNER,
                        lang,
                        lexdistill_runtime::now()?,
                    )
                    .map_err(|_| "离线词包安装失败，请检查词库冲突和磁盘空间。原有词条已保留。")?;
                Ok("日常核心词已安装，可按主题学习或在本地查词中搜索。".into())
            }
            Self::Row(action) => {
                let message = match action {
                    Action::PushAnki(note) => {
                        return crate::anki::connect::Command::Send(note).run(path, lang);
                    }
                    Action::ResetFormat(id, v) => {
                        lexdistill_runtime::card_formats::reset_card_format(path, id, v)?;
                        return Ok(("已恢复内置模板。".into(), Some(Route::Formats)));
                    }
                    Action::Decide(d) => return d.commit(path, lang),
                    Action::Recommended(plan) => {
                        return Ok((
                            "已打开试卷。".into(),
                            Some(Route::Paper(plan.execute(path, lang)?)),
                        ));
                    }
                    Action::Assemble(spec) => {
                        return Ok((
                            "已按大纲组卷。".into(),
                            Some(Route::Paper(spec.execute(path, lang)?)),
                        ));
                    }
                    Action::Template(edit) => {
                        return Ok((edit.commit(path, lang)?, Some(Route::Templates)));
                    }
                    Action::Run(command) => {
                        let (notice, route) = command.execute(path, lang)?;
                        return Ok((notice, Some(route)));
                    }
                    Action::ImportBank(import) => {
                        return Ok((
                            import.commit(path, lang)?,
                            Some(Route::Main(Panel::Assessments)),
                        ));
                    }
                    Action::ChooseBank(_) | Action::Open(_) | Action::Pick(_) => {
                        return Err("此操作只能打开学习面板。".into());
                    }
                    Action::Drill(item, token, correct) => {
                        let message = crate::alphabet::record(path, lang, item, token, correct)?;
                        *activity = Some(Activity::Letter(correct));
                        message
                    }
                    Action::Collect(entry) => {
                        review::collect_dictionary_entry(
                            path,
                            project(json!({"entryId":entry,"language":lang,"requestId":new_id()}))?,
                        )?;
                        *activity = Some(Activity::Collect);
                        "已收藏到生词本"
                    }
                    Action::AddWord(id) => {
                        review::collect_vocabulary(
                            path,
                            project(json!({"vocabularyId":id,"language":lang,"scope":{}}))?,
                        )?;
                        "已加入复习"
                    }
                    Action::Accept(id, updated) => {
                        review::change_card_draft(
                            path,
                            project(
                                json!({"language":lang,"draftId":id,"expectedUpdatedAt":updated,"action":"accept"}),
                            )?,
                        )?;
                        "草稿已收录"
                    }
                    Action::FinishStep { plan, date, step } => {
                        curriculum::complete_plan_step(
                            path,
                            project(
                                json!({"language":lang,"planId":plan,"date":date,"stepId":step}),
                            )?,
                        )?;
                        "已记录本次活动"
                    }
                    Action::FinishLesson(skill) => {
                        curriculum::complete_lesson(path, lang, skill)?;
                        "已完成本课"
                    }
                    Action::ToCard(collection, item) => {
                        practice::practice_to_cards(path, lang, collection, vec![item])?;
                        "练习已处理，请在复习队列中核对"
                    }
                };
                Ok(message.into())
            }
        };
        Ok((message?, None))
    }
}
pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}
