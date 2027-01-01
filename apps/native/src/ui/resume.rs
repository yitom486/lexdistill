//! Only destinations that can be re-read without replaying an action.
//! Never deserialize a general Route, which can contain files and confirmations.
use super::*;
mod window;
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use tutor::schedule::{Paused, Run};
use window::Geometry;
pub(crate) use window::Startup;

const FILE: &str = "native-workspace.json";
const LIMIT: u64 = 64 * 1024;

#[derive(Serialize, Deserialize)]
enum Location {
    Main(Panel),
    Unit(String, u32),
    Alphabet,
    Letter(crate::alphabet::Letter),
    Search(String),
    Question(String),
    Mistake(String),
    Passage(String),
    Lesson(String),
    Collection(String),
    Directory(crate::books::Title),
    Chapter(crate::books::Title, String),
    Paper(String),
    Papers(String),
    PaperHistory,
    Run(String),
    RunItem(String, String),
    Materials,
    Templates,
    Suggestions,
    ReadingReport,
    Pending,
    Formats,
}

impl Location {
    fn capture(route: &Route) -> Self {
        match route {
            Route::Unit(id, n) => Self::Unit(id.clone(), *n),
            Route::Alphabet => Self::Alphabet,
            Route::Letter(item) => Self::Letter(item.clone()),
            Route::Search(q) => Self::Search(q.clone()),
            Route::Question(id) => Self::Question(id.clone()),
            Route::Mistake(id) => Self::Mistake(id.clone()),
            Route::Passage(id) => Self::Passage(id.clone()),
            Route::Lesson(id) => Self::Lesson(id.clone()),
            Route::Collection(id) => Self::Collection(id.clone()),
            Route::Directory(book) => Self::Directory(book.clone()),
            Route::Chapter(book, node) => Self::Chapter(book.clone(), node.clone()),
            Route::Paper(id) => Self::Paper(id.clone()),
            Route::Papers(id) => Self::Papers(id.clone()),
            Route::PaperHistory => Self::PaperHistory,
            Route::Run(id) => Self::Run(id.clone()),
            Route::RunItem(run, item) => Self::RunItem(run.clone(), item.clone()),
            Route::Materials => Self::Materials,
            Route::Templates => Self::Templates,
            Route::Suggestions => Self::Suggestions,
            Route::ReadingReport => Self::ReadingReport,
            Route::Pending => Self::Pending,
            Route::Formats => Self::Formats,
            _ => Self::Main(route.panel()),
        }
    }
    fn route(self) -> Route {
        match self {
            Self::Main(panel) => Route::Main(panel),
            Self::Unit(id, n) => Route::Unit(id, n),
            Self::Alphabet => Route::Alphabet,
            Self::Letter(item) => Route::Letter(item),
            Self::Search(q) => Route::Search(q),
            Self::Question(id) => Route::Question(id),
            Self::Mistake(id) => Route::Mistake(id),
            Self::Passage(id) => Route::Passage(id),
            Self::Lesson(id) => Route::Lesson(id),
            Self::Collection(id) => Route::Collection(id),
            Self::Directory(book) => Route::Directory(book),
            Self::Chapter(book, node) => Route::Chapter(book, node),
            Self::Paper(id) => Route::Paper(id),
            Self::Papers(id) => Route::Papers(id),
            Self::PaperHistory => Route::PaperHistory,
            Self::Run(id) => Route::Run(id),
            Self::RunItem(run, item) => Route::RunItem(run, item),
            Self::Materials => Route::Materials,
            Self::Templates => Route::Templates,
            Self::Suggestions => Route::Suggestions,
            Self::ReadingReport => Route::ReadingReport,
            Self::Pending => Route::Pending,
            Self::Formats => Route::Formats,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Workspace {
    version: u8,
    geometry: Option<Geometry>,
    language: Language,
    location: Location,
    page: usize,
    scope: catalog::Scope,
    tutor: Option<tutor::Position>,
    #[serde(default)]
    hidden_advice: [Option<String>; 3],
    schedules: [Option<Paused>; 3],
    #[serde(default)]
    recaps: [Option<tutor::schedule::Totals>; 3],
    position: Position,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Position {
    word: Option<(String, f32)>,
    revealed: Option<String>,
    scroll: f32,
    nav_scroll: f32,
    focus: bool,
    question: usize,
    reading: Option<(u32, Vec<String>)>,
    results: bool,
}

fn offset(handle: &ScrollHandle, y: f32) {
    handle.set_offset(point(px(0.), px(y.clamp(-10_000_000., 0.))));
}

impl StudyApp {
    pub(super) fn save_position(&self, window: Option<&Window>, cx: &App) -> std::io::Result<()> {
        if self.loaded.is_none() {
            return Ok(());
        }
        let revealed = match self.content() {
            Some(Content::Review(q)) if self.flipped => {
                q.current.as_ref().map(|card| card.id.clone())
            }
            _ => None,
        };
        let reading = match self.content() {
            Some(Content::Passage(p)) => Some((
                p.last_attempt.as_ref().map_or(0, |a| a.round),
                self.answers.clone(),
            )),
            _ => None,
        };
        let saved = Workspace {
            version: 1,
            geometry: window.map(Geometry::capture),
            language: self.prefs.lang,
            location: Location::capture(&self.route),
            page: self.page,
            scope: self.scope,
            tutor: self.tutor_position(cx),
            hidden_advice: self.memory.hidden.clone(),
            recaps: self.recaps.clone(),
            schedules: self
                .schedules
                .each_ref()
                .map(|r| r.as_ref().map(Run::checkpoint)),
            position: Position {
                word: self.word_position(),
                revealed,
                scroll: self.scroll.offset().y.into(),
                nav_scroll: self.nav_scroll.offset().y.into(),
                focus: self.reading_focus,
                question: self.sheet.index,
                reading,
                results: self.show_results,
            },
        };
        let data = serde_json::to_vec(&saved)?;
        if data.len() as u64 > LIMIT {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        let mut temp = tempfile::NamedTempFile::new_in(&self.dir)?;
        temp.write_all(&data)?;
        temp.persist(self.dir.join(FILE))?;
        Ok(())
    }
}

impl Startup {
    fn read_workspace(dir: &std::path::Path, lang: Language) -> Result<Option<Workspace>, ()> {
        let f = match std::fs::File::open(dir.join(FILE)) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(()),
        };
        let mut bytes = Vec::new();
        f.take(LIMIT + 1).read_to_end(&mut bytes).map_err(|_| ())?;
        if bytes.len() as u64 > LIMIT {
            return Err(());
        }
        let saved: Workspace = serde_json::from_slice(&bytes).map_err(|_| ())?;
        if saved.version != 1 || saved.language != lang || saved.page > 1_000_000 {
            return Err(());
        }
        Ok(Some(saved))
    }
}

impl StudyApp {
    pub(super) fn startup(&mut self, initial: Startup, cx: &mut Context<Self>) {
        let saved = match initial.0 {
            Ok(Some(saved)) => saved,
            other => {
                self.refresh(cx);
                if other.is_err() {
                    self.notice = Some("上次的工作区记录不可用，已打开首页。".into());
                }
                return;
            }
        };
        for (lang, paused) in [Language::En, Language::Ja, Language::Ko]
            .into_iter()
            .zip(saved.schedules)
        {
            self.schedules[slot(lang)] = paused.and_then(|p| p.restore(lang));
        }
        self.memory.hidden = saved.hidden_advice;
        self.recaps = saved
            .recaps
            .map(|v| v.filter(tutor::schedule::Totals::valid));
        let route = saved.location.route();
        self.page = saved.page;
        if matches!(
            route,
            Route::Main(Panel::Words | Panel::Vocabulary | Panel::Skills)
        ) {
            self.scope = saved.scope;
        }
        if let Some(pos) = saved.tutor {
            self.restore_tutor(pos, cx);
        }
        self.run(route, None, None, cx);
        self.reopen = Some(saved.position);
    }

    pub(super) fn open_picked_word(&mut self, id: String, page: usize, cx: &mut Context<Self>) {
        self.open(Route::Main(Panel::Words), cx);
        self.page = page;
        self.reopen = Some(Position {
            word: Some((id, 0.)),
            nav_scroll: self.nav_scroll.offset().y.into(),
            ..Default::default()
        });
    }

    pub(super) fn finish_reopen(&mut self, cx: &mut Context<Self>) {
        let Some(pos) = self.reopen.take() else {
            return;
        };
        if self.loaded.is_none() {
            if !matches!(self.route, Route::Main(_)) {
                self.open(Route::Main(self.route.panel()), cx);
                self.notice = Some("上次的内容已不可用，已返回所属页面。".into());
            }
            return;
        }
        offset(&self.nav_scroll, pos.nav_scroll);
        if let Some((id, y)) = pos.word {
            offset(&self.scroll, y);
            if !self.reopen_word(&id, cx) {
                self.notice = Some("词表已变化，已返回列表。".into());
                return;
            }
        }
        match self.content() {
            Some(Content::Review(q)) => {
                self.flipped = q
                    .current
                    .as_ref()
                    .is_some_and(|card| Some(&card.id) == pos.revealed.as_ref());
            }
            Some(Content::Passage(p)) => {
                if let Some((round, answers)) = pos.reading
                    && round == p.last_attempt.as_ref().map_or(0, |a| a.round)
                    && answers.len() == p.questions.len()
                    && answers
                        .iter()
                        .zip(&p.questions)
                        .all(|(key, q)| key.is_empty() || q.options.iter().any(|o| o.key == *key))
                {
                    self.show_results = pos.results && p.last_attempt.is_some();
                    self.answers = answers;
                }
                self.reading_focus = pos.focus;
            }
            Some(Content::Paper(_)) => {
                self.sheet.index = pos.question.min(self.answers.len().saturating_sub(1))
            }
            _ => {}
        }
        offset(&self.scroll, pos.scroll);
    }
}
