mod assessment;
mod bank;
mod catalog;
mod connection;
mod core_pack;
mod dictionary;
mod formats;
mod forms;
pub mod icons;
mod indicators;
mod layout;
mod letters;
mod materials;
mod memory;
mod navigation;
mod overview;
mod panels;
mod passage;
mod question_tasks;
mod resume;
pub(crate) use resume::Startup;
mod review;
mod scan;
mod split;
mod syllabus;
mod templates;
#[cfg(all(test, feature = "ui-tests"))]
mod tests;
pub mod theme;
mod toolbar;
mod tools;
mod transfers;
mod tutor;
mod updates;
mod voice;
mod word_detail;

use crate::{
    preferences::Preferences,
    workspace::{self, Action, Content, Loaded, Panel, Route, Write},
};
use gpui_kit::{
    component::{
        Disableable, Sizable,
        button::{Button, ButtonVariants},
        h_flex, v_flex,
    },
    prelude::FluentBuilder as _,
    *,
};
use lexdistill_core::fsrs::Rating;
use lexdistill_storage::desktop::cards::Language;
use std::{path::PathBuf, time::Duration};
use theme::Ink;

fn slot(lang: Language) -> usize {
    match lang {
        Language::En => 0,
        Language::Ja => 1,
        Language::Ko => 2,
    }
}

struct Request {
    _pending: Task<()>,
    writing: bool,
}

pub struct StudyApp {
    tutors: tutor::Tutors,
    memory: memory::Home,
    schedules: [Option<tutor::schedule::Run>; 3],
    recaps: [Option<tutor::schedule::Totals>; 3],
    tutor_expanded: bool,
    resizing: bool,
    transfers: transfers::Transfers,
    speech: voice::Speech,
    preview: updates::Preview,
    scans: scan::Scans,
    question_tasks: question_tasks::Tasks,
    material: Option<materials::Editor>,
    model_fields: Option<question_tasks::Fields>,
    connection: Option<connection::Form>,
    format: Option<formats::Editor>,
    dir: PathBuf,
    prefs: Preferences,
    route: Route,
    reopen: Option<resume::Position>,
    saved_on_close: bool,
    loaded: Option<Loaded>,
    request: Option<Request>,
    wake: Option<Task<()>>,
    focus: FocusHandle,
    flipped: bool,
    page: usize,
    scope: catalog::Scope,
    word_detail: Option<word_detail::Detail>,
    reading_focus: bool,
    passage_selection: Option<passage::Selection>,
    fields: Option<forms::Fields>,
    answers: Vec<String>,
    template: Option<templates::Form>,
    syllabus: Option<syllabus::Form>,
    last_syllabus: [Option<std::sync::Arc<crate::assessment::syllabus::Spec>>; 3],
    sheet: assessment::Sheet,
    show_results: bool,
    error: Option<String>,
    notice: Option<String>,
    scroll: ScrollHandle,
    nav_scroll: ScrollHandle,
}

impl StudyApp {
    pub fn new(
        dir: PathBuf,
        prefs: Preferences,
        initial: Startup,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        let weak = cx.weak_entity();
        window.on_window_should_close(cx, move |window, cx| {
            weak.update(cx, |s, cx| {
                if s.question_tasks.busy() {
                    s.notice =
                        Some("测评任务尚未结束，请在对应语种的测评题库中停止或等待完成。".into());
                    cx.notify();
                    false
                } else if s.scans.busy() {
                    s.notice = Some("扫描识别尚未结束，请先在本地教材中停止或等待完成。".into());
                    cx.notify();
                    false
                } else if s.writing() || s.tutors.busy(cx) {
                    s.notice = Some("正在保存学习记录，请稍后关闭窗口。".into());
                    cx.notify();
                    false
                } else if s.save_position(Some(window), cx).is_err() && !s.saved_on_close {
                    s.saved_on_close = true;
                    s.notice = Some("工作区位置保存失败。再次关闭将直接退出。".into());
                    cx.notify();
                    false
                } else {
                    s.saved_on_close = true;
                    true
                }
            })
            .unwrap_or(true)
        });
        let tutors = tutor::Tutors::new(&dir, window, cx);
        cx.on_release(|s, cx| {
            if !s.saved_on_close
                && let Err(error) = s.save_position(None, cx)
            {
                eprintln!("工作区位置保存失败：{error}");
            }
            s.tutors.shutdown();
        })
        .detach();
        let mut app = Self {
            tutors,
            memory: Default::default(),
            schedules: Default::default(),
            recaps: Default::default(),
            transfers: Default::default(),
            scans: Default::default(),
            question_tasks: Default::default(),
            material: None,
            model_fields: None,
            connection: None,
            format: None,
            speech: Default::default(),
            preview: Default::default(),
            tutor_expanded: false,
            resizing: false,
            dir,
            prefs,
            route: Route::Main(Panel::Review),
            reopen: None,
            saved_on_close: false,
            loaded: None,
            request: None,
            focus,
            wake: None,
            flipped: false,
            page: 0,
            scope: catalog::Scope::All,
            word_detail: None,
            reading_focus: false,
            passage_selection: None,
            fields: None,
            answers: vec![],
            template: None,
            syllabus: None,
            last_syllabus: Default::default(),
            sheet: Default::default(),
            show_results: false,
            error: None,
            notice: None,
            scroll: ScrollHandle::new(),
            nav_scroll: ScrollHandle::new(),
        };
        app.startup(initial, cx);
        app
    }
    fn writing(&self) -> bool {
        self.request.as_ref().is_some_and(|r| r.writing)
    }
    fn busy(&self) -> bool {
        self.request.is_some()
    }
    fn ink(&self) -> Ink {
        Ink::from(self.prefs)
    }
    fn content(&self) -> Option<&Content> {
        self.loaded.as_ref().map(|l| &l.content)
    }

    fn change_prefs(&mut self, p: Preferences, cx: &mut Context<Self>) {
        if self.writing() {
            return;
        }
        if let Err(error) = p.save(&self.dir) {
            self.error = Some(format!("界面偏好保存失败：{error}"));
            cx.notify();
            return;
        }
        let changed = p.lang != self.prefs.lang;
        let repaint = p.dark != self.prefs.dark || p.palette != self.prefs.palette;
        if changed && let Some(run) = &mut self.schedules[slot(self.prefs.lang)] {
            run.pause();
        }
        self.prefs = p;
        if changed {
            if self.tutors.open() {
                self.tutors.show(Some(p.lang), cx);
            }
            self.open(Route::Main(self.route.panel()), cx);
        } else {
            if repaint {
                theme::apply(p, cx);
            }
            cx.notify();
        }
    }
    fn refresh(&mut self, cx: &mut Context<Self>) {
        self.open(self.route.clone(), cx);
    }
    fn open(&mut self, route: Route, cx: &mut Context<Self>) {
        if self.writing() {
            return;
        }
        self.leave_word();
        self.transfers = Default::default();
        if !matches!(
            (&self.route, &route),
            (
                Route::Alphabet | Route::Letter(_),
                Route::Alphabet | Route::Letter(_)
            )
        ) {
            self.page = 0;
        }
        self.scope = catalog::Scope::All;
        self.reading_focus = false;
        self.scroll = ScrollHandle::new();
        self.run(route, None, None, cx);
    }
    fn act(&mut self, action: Action, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        match action {
            Action::Open(Route::Search(term)) => self.search(term, cx),
            Action::ChooseBank(rights) => self.choose_questions(rights, cx),
            Action::Pick(id) => self.pick(id, cx),
            Action::Open(route) => self.open(route, cx),
            other => self.save(Write::Row(other), cx),
        }
    }
    fn search(&mut self, term: String, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        self.run(Route::Search(term), None, Some(workspace::new_id()), cx);
    }
    fn save(&mut self, write: Write, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        if matches!(write, Write::Exercise(..))
            && let Some(run) = &self.schedules[slot(self.prefs.lang)]
        {
            match run.drill_submission(&self.route) {
                Ok(Some(next)) => {
                    self.run(next, Some(write), None, cx);
                    return;
                }
                Err(error) => {
                    self.notice = Some(error.into());
                    cx.notify();
                    return;
                }
                Ok(None) => {}
            }
        }
        let next = match self.route {
            Route::Letter(_) => Route::Alphabet,
            Route::RunItem(ref id, _) => Route::Run(id.clone()),
            Route::Question(_) | Route::Mistake(_) => Route::Main(self.route.panel()),
            Route::NewCard => Route::Main(Panel::Review),
            Route::ImportText => Route::Main(Panel::Books),
            _ => self.route.clone(),
        };
        self.run(next, Some(write), None, cx);
    }

    // One owner for storage work. Dropping a superseded read detaches its UI
    // callback. Writes run to completion before navigation or window close.
    fn run(
        &mut self,
        next: Route,
        write: Option<Write>,
        lookup_id: Option<String>,
        cx: &mut Context<Self>,
    ) {
        self.run_tracked(next, write, lookup_id, None, cx)
    }
    fn run_tracked(
        &mut self,
        next: Route,
        write: Option<Write>,
        lookup_id: Option<String>,
        ticket: Option<tutor::schedule::pick::Save>,
        cx: &mut Context<Self>,
    ) {
        self.reopen = None;
        let managing_dictionary = matches!(write, Some(Write::Dictionary(_)));
        let installing_dictionary = matches!(
            write,
            Some(Write::Dictionary(
                crate::dictionary::Command::Install(..) | crate::dictionary::Command::Chinese(..)
            ))
        );
        let installing_core = matches!(write, Some(Write::CorePack(_)));
        let saving_scan = matches!(write, Some(Write::Scan(..)));
        let writing = write.is_some() || lookup_id.is_some();
        let lang = self.prefs.lang;
        let page = self.page;
        let collected = self.scope.filter();
        let path = self.dir.join("lexdistill.db");
        let drill_number = if matches!(write, Some(Write::Exercise(..))) {
            self.current_drill().map(|(number, _)| number)
        } else {
            None
        };
        let follow_up = match &write {
            Some(Write::Exercise(item, ..)) if drill_number.is_some() => self.schedules[slot(lang)]
                .as_ref()
                .and_then(|run| item.follow_up(run.drill_tail()?)),
            _ => None,
        };
        if drill_number.is_none() {
            self.pause_if_away(&next);
        }
        self.speech.leave();
        self.wake = None;
        self.error = None;
        self.notice =
            installing_dictionary.then(|| "正在校验并安装词典，完成后可离线查词。".into());
        if !writing {
            self.memory.leave();
            self.route = next.clone();
            self.clear_view();
        }
        let pending = cx.spawn(async move |this, cx| {
            let route = next.clone();
            let result = cx
                .background_spawn(async move {
                    if let (Route::Search(query), Some(action_id)) = (&route, lookup_id) {
                        let list = crate::words::search_and_record(&path, lang, query, &action_id)?;
                        let progress = crate::profile::load(&path, Some(lang));
                        return Ok((
                            route,
                            None,
                            None,
                            progress.map(|progress| Loaded {
                                progress,
                                content: Content::List(list),
                            }),
                        ));
                    }
                    let mut activity = None;
                    let (notice, route) = match write {
                        Some(w) => {
                            let (message, target) = w.commit_tracked(&path, lang, &mut activity)?;
                            let mut destination = target.unwrap_or(route);
                            let mut message = match drill_number {
                                Some(number) => format!("第 {number} 题  ·  {message}"),
                                None => message,
                            };
                            if let (Some(options), Some(workspace::Activity::Quiz(correct))) =
                                (follow_up, &activity)
                                && let Some((id, reason)) = options.choose(*correct)
                            {
                                destination = Route::Question(id);
                                message.push_str(&format!("  ·  下一题{reason}"));
                            }
                            (Some(message), destination)
                        }
                        None => (None, route),
                    };
                    let load = workspace::load(&path, lang, &route, page, collected);
                    Ok::<_, String>((route, notice, activity, load))
                })
                .await;
            let _ = this.update(cx, |s, cx| {
                s.request = None;
                s.transfers.control = None;
                if let Some(ticket) = ticket {
                    ticket.finish(s, result.as_ref().err(), cx);
                }
                let initial_notice = s.notice.take();
                match result {
                    Err(err) => s.error = Some(err),
                    Ok((next, notice, activity, load)) => {
                        if let Some(activity) = activity
                            && let Some(run) = &mut s.schedules[slot(lang)]
                            && run.record(&s.route, activity, &next)
                        {
                            s.finish_schedule(cx);
                        }
                        let index = if next == s.route { s.sheet.index } else { 0 };
                        if next != s.route {
                            if !matches!((&s.route, &next), (Route::Letter(_), Route::Alphabet)) {
                                s.page = 0;
                            }
                            s.scroll = ScrollHandle::new();
                        }
                        let graded = matches!(next, Route::Passage(_)) && notice.is_some();
                        if saving_scan {
                            s.scans.clear(lang);
                        }
                        s.notice = notice;
                        s.route = next;
                        if writing {
                            s.transfers = Default::default();
                        }
                        let query = if managing_dictionary {s.fields.take()} else {None};
                        s.clear_view();
                        if load.is_ok() {s.fields=query;}
                        match load {
                            Ok(view) => {
                                let has_core = matches!(&view.content,Content::List(l) if l.core==Some(lexdistill_storage::desktop::wordlists::everyday::State::Installed));
                                if installing_core || (s.scope==catalog::Scope::Core && !has_core) {
                                    s.scope = if has_core {catalog::Scope::Core} else {catalog::Scope::All};
                                    s.page = 0;
                                    s.scroll = ScrollHandle::new();
                                }
                                if let Route::Coverage(spec) = &s.route {
                                    s.last_syllabus[slot(lang)] = Some(spec.clone());
                                }
                                if let Content::Paper(p) = &view.content {
                                    let index = match &s.route {
                                        Route::ReviewAnswer(target, _) if !writing => {
                                            target.ordinal
                                        }
                                        _ => index,
                                    };
                                    s.setup_sheet(p, index);
                                }
                                if let Content::Passage(p) = &view.content {
                                    s.passage_selection = Some(passage::Selection::new(cx));
                                    s.answers = vec![String::new(); p.questions.len()];
                                    s.show_results = graded;
                                }
                                if let Content::List(list) = &view.content
                                    && let Some(counts) = &list.counts
                                {
                                    s.page = counts.index;
                                }
                                if let Some(message) = s.question_tasks.take_result(lang, &s.route)
                                {
                                    s.notice.get_or_insert(message);
                                }
                                if s.schedules[slot(lang)]
                                    .as_ref()
                                    .is_some_and(|run| run.review_queue_empty(&view.content))
                                {
                                    s.finish_schedule(cx);
                                }
                                s.loaded = Some(view);
                                s.refresh_memory(cx);
                                s.schedule_due(cx);
                            }
                            Err(err) => s.error = Some(err),
                        }
                    }
                }
                s.finish_reopen(cx);
                if s.notice.is_none() && !writing {
                    s.notice = initial_notice;
                }
                cx.notify();
            });
        });
        self.request = Some(Request {
            _pending: pending,
            writing,
        });
        cx.notify();
    }

    fn clear_view(&mut self) {
        self.leave_word();
        self.loaded = None;
        self.fields = None;
        self.connection = None;
        self.format = None;
        self.template = None;
        self.syllabus = None;
        self.material = None;
        self.model_fields = None;
        self.flipped = false;
        self.answers.clear();
        self.passage_selection = None;
        self.sheet = Default::default();
        self.show_results = false;
    }
    fn schedule_due(&mut self, cx: &mut Context<Self>) {
        let Some(Content::Review(queue)) = self.content() else {
            return;
        };
        if queue.due > 0 {
            return;
        }
        let Some(next) = queue.next else {
            return;
        };
        let Ok(now) = lexdistill_runtime::now() else {
            return;
        };
        let delay = Duration::from_millis(next.saturating_sub(now).clamp(1000, 86_400_000) as u64);
        self.wake = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(delay).await;
            let _ = this.update(cx, |s, cx| s.refresh(cx));
        }));
    }
}
