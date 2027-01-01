//! One session manager per application. The three views keep independent drafts.
//! Visibility controls only the read subscription. Turn ownership, approval and shutdown live in Rust.
use super::*;
mod actions;
mod card;
pub(super) use actions::Draft;
mod composer;
mod lesson;
mod live;
mod memory;
mod mode;
use mode::Mode;
mod models;
#[cfg(feature = "frame-profiler")]
mod profile;
mod reveal;
mod rich;
pub(super) mod schedule;
#[cfg(all(test, feature = "ui-tests"))]
mod tests;
mod transcript;
mod view;
mod weekly;
use gpui_kit::component::input::TextareaState;
use lexdistill_agent::tutor::{Persona, Phase, Snapshot};
use lexdistill_runtime::tutor::{Report, Request, Sessions};
use uuid::Uuid;

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Position {
    expanded: bool,
    mode: Mode,
    saved: bool,
    had_history: bool,
}

impl StudyApp {
    pub(super) fn tutor_position(&self, cx: &App) -> Option<Position> {
        let pane = self.tutors.selected()?;
        let p = pane.read(cx);
        Some(Position {
            expanded: self.tutor_expanded,
            mode: p.mode,
            saved: p.saved.is_some(),
            had_history: p.saved.is_some() && !p.state.turns.is_empty(),
        })
    }
    pub(super) fn restore_tutor(&mut self, pos: Position, cx: &mut Context<Self>) {
        self.tutor_expanded = pos.expanded;
        self.tutors.show(Some(self.prefs.lang), cx);
        if let Some(pane) = self.tutors.selected() {
            pane.update(cx, |p, cx| {
                p.mode = pos.mode;
                if pos.saved {
                    let name = format!("tutor-{}.json", schedule::code(p.lang));
                    if !pos.had_history || p.db.with_file_name(name).is_file() {
                        p.open_saved(cx);
                    } else {
                        p.error = Some("未找到上次的长期对话。当前为临时对话。");
                    }
                }
            });
        }
    }
}

impl Pane {
    pub(super) fn open_saved(&mut self, cx: &mut Context<Self>) {
        let (model, effort) = self.selection();
        self.request(
            Request::OpenSaved {
                persona: self.persona().cloned(),
                runtime_id: "codex-native".into(),
                model,
                effort,
            },
            cx,
        );
    }
}

pub(super) struct Tutors {
    service: Sessions,
    panes: [Entity<Pane>; 3],
    visible: Option<usize>,
}

impl Tutors {
    pub fn new(dir: &std::path::Path, window: &Window, cx: &mut Context<StudyApp>) -> Self {
        let service = Sessions::with_weekly_plans();
        let panes = [Language::En, Language::Ja, Language::Ko].map(|lang| {
            cx.new(|_| Pane {
                service: service.clone(),
                memory: memory::Memory::load(&dir.join("lexdistill.db"), lang),
                lang,
                models: models::Settings::load(dir, lang),
                db: dir.join("lexdistill.db"),
                visible: false,
                task: None,
                subscription: None,
                live: None,
                documents: Vec::new(),
                finder: None,
                card: None,
                mode: Mode::Chat,
                pick: None,
                suggestion: Default::default(),
                proposals: Default::default(),
                lessons: Default::default(),
                cards_added: Default::default(),
                editor: None,
                clear_sent: None,
                has_text: false,
                draft_error: None,
                scroll: ScrollHandle::new(),
                state: Snapshot::default(),
                session_persona: None,
                saved: None,
                learning: false,
                error: None,
            })
        });
        for pane in &panes {
            cx.subscribe(pane, StudyApp::save_answer_card).detach();
            cx.subscribe(pane, |app, _, event: &lesson::Recorded, cx| {
                if event.0 == app.prefs.lang {
                    app.refresh_lesson_advice(cx);
                }
            })
            .detach();
            cx.subscribe_in(pane, window, StudyApp::confirm_pick)
                .detach();
            cx.subscribe_in(pane, window, StudyApp::start_schedule)
                .detach();
        }
        Self {
            service,
            panes,
            visible: None,
        }
    }
    pub fn shutdown(&self) {
        self.service.shutdown();
    }
    pub fn busy(&self, cx: &App) -> bool {
        self.panes
            .iter()
            .any(|p| p.read(cx).task.is_some() || p.read(cx).models.loading.is_some())
    }
    pub fn open(&self) -> bool {
        self.visible.is_some()
    }
    pub fn selected(&self) -> Option<Entity<Pane>> {
        self.visible.map(|i| self.panes[i].clone())
    }
    pub fn show(&mut self, language: Option<Language>, cx: &mut App) {
        if let Some(old) = self.selected() {
            old.update(cx, |p, _| {
                p.visible = false;
                if !p.pick.as_ref().is_some_and(|v| v.saving_changes()) {
                    p.pick = None;
                }
                p.subscription = None;
                p.live = None;
                // Sessions owns the transcript. Keep local drafts and practice progress.
                p.finder = None;
                p.documents.clear();
                p.state = Snapshot::default();
            });
        }
        self.visible = language.map(super::slot);
        if let Some(next) = self.selected() {
            next.update(cx, |p, cx| {
                p.visible = true;
                if p.task.is_none() {
                    p.read(cx);
                }
            });
        }
    }
}

pub(super) struct Pane {
    memory: memory::Memory,
    service: Sessions,
    models: models::Settings,
    db: PathBuf,
    lang: Language,
    visible: bool,
    task: Option<Task<()>>,
    subscription: Option<Task<()>>,
    live: Option<Entity<live::LiveAnswer>>,
    finder: Option<transcript::Finder>,
    card: Option<card::Editor>,
    mode: Mode,
    pick: Option<schedule::pick::Preview>,
    suggestion: mode::Suggestion,
    proposals: schedule::Proposals,
    lessons: lesson::Lessons,
    cards_added: std::collections::HashSet<Uuid>,
    documents: Vec<Entity<gpui_kit::component::text::TextViewState>>,
    editor: Option<Entity<TextareaState>>,
    clear_sent: Option<String>,
    has_text: bool,
    draft_error: Option<&'static str>,
    scroll: ScrollHandle,
    state: Snapshot,
    session_persona: Option<Persona>,
    saved: Option<Uuid>,
    learning: bool,
    error: Option<&'static str>,
}
impl Pane {
    fn running(&self) -> bool {
        matches!(self.state.phase, Phase::Running | Phase::Stopping)
    }

    fn receive(&mut self, reply: Report, cx: &mut Context<Self>) {
        if reply.user_id != lexdistill_runtime::OWNER || reply.language != self.lang {
            self.error = Some("会话与当前档案不符，请重新读取。");
            cx.notify();
            return;
        }
        self.error = None;
        if self.saved != reply.saved_id {
            self.lessons.end_sample();
        }
        self.saved = reply.saved_id;
        self.session_persona = reply.persona;
        if !reply.state.turns.is_empty() || self.saved.is_some() {
            self.learning = reply.learning;
        }
        // A command can finish after the user has switched languages. The
        // next show reads the authoritative snapshot without replaying it.
        if !self.visible {
            return;
        }
        self.finder = None;
        self.cards_added
            .retain(|id| reply.state.turns.iter().any(|t| t.id == *id));
        self.proposals.sync(self.lang, &reply.state);
        self.lessons.sync(self.lang, &reply.state);
        self.sync_documents(&reply.state, cx);
        self.state = reply.state;
        self.subscribe(cx);
        cx.notify();
    }

    fn read(&mut self, cx: &mut Context<Self>) {
        // Read clones a bounded in-memory snapshot. It never opens a provider.
        match self.service.apply(&self.db, self.lang, Request::Read) {
            Ok(r) => self.receive(r, cx),
            Err(e) => {
                self.error = Some(e);
                cx.notify();
            }
        }
    }
    fn request(&mut self, request: Request, cx: &mut Context<Self>) {
        if self.task.is_some() {
            return;
        }
        self.error = None;
        self.draft_error = None;
        self.subscription = None;
        let reset = matches!(request, Request::Reset { .. } | Request::CloseSaved { .. });
        let sent = match &request {
            Request::Send { .. } => self.editor.as_ref().map(|e| e.read(cx).value().to_string()),
            _ => None,
        };
        let clear = reset || sent.is_some() || matches!(request, Request::OpenSaved { .. });
        let (service, path, lang) = (self.service.clone(), self.db.clone(), self.lang);
        let notes = sent.as_ref().and_then(|_| self.memory.enabled().cloned());
        let job = cx.background_spawn(async move {
            service.apply_with_notes(&path, lang, request, notes.as_ref())
        });
        self.task = Some(cx.spawn(async move |this, cx| {
            let result = job.await;
            let _ = this.update(cx, |p, cx| {
                p.task = None;
                match result {
                    Ok(reply) => {
                        // Keep the same input (and keyboard focus). Only clear
                        // the draft actually accepted by the session.
                        if sent.is_some() {
                            p.clear_sent = sent;
                            p.mode = Mode::Chat;
                        }
                        if reset {
                            p.lessons.end_sample();
                            p.learning = false;
                        }
                        p.receive(reply, cx);
                        if clear {
                            p.scroll.scroll_to_bottom();
                        }
                    }
                    Err(error) => {
                        // A successful snapshot refresh must not hide the failed command.
                        p.read(cx);
                        p.error = Some(error);
                        cx.notify();
                    }
                }
            });
        }));
        cx.notify();
    }

    fn can_send(&self, editor: &TextareaState) -> bool {
        self.visible
            && self.task.is_none()
            && self.memory.editor.is_none()
            && self.card.is_none()
            && !self.lessons.is_open()
            && self.clear_sent.is_none()
            && self.state.phase == Phase::Ready
            && !self.models_block_send()
            && !editor.is_composing()
            && !editor.value().trim().is_empty()
    }

    fn send(&mut self, cx: &mut Context<Self>) {
        if self.pick.is_some() {
            return;
        }
        if self.local_request(cx) {
            self.preview_request(cx);
            return;
        }
        let Some(editor) = &self.editor else {
            return;
        };
        if !self.can_send(editor.read(cx)) {
            return;
        }
        let text = editor.read(cx).value().to_string();
        let text =
            match self
                .output_mode()
                .message(self.lang, text, self.learning && self.saved.is_none())
            {
                Ok(text) => text,
                Err(message) => {
                    self.draft_error = Some(message);
                    cx.notify();
                    return;
                }
            };
        let (model, effort) = self.selection();
        self.request(
            Request::Send {
                persona: self.persona().cloned(),
                saved_id: self.saved,
                learning: self.learning,
                previous: self.state.turns.last().map(|t| t.id),
                text,
                runtime_id: "codex-native".into(),
                model,
                effort,
            },
            cx,
        );
    }
}
