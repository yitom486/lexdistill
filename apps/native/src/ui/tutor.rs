//! One session manager per application. The three views keep independent drafts.
//! Visibility controls only the read subscription. Turn ownership, approval and shutdown live in Rust.
use super::*;
mod composer;
mod live;
#[cfg(feature = "frame-profiler")]
mod profile;
mod reveal;
mod rich;
#[cfg(all(test, feature = "ui-tests"))]
mod tests;
mod view;
use gpui_kit::component::input::TextareaState;
use lexdistill_agent::tutor::{Phase, Snapshot};
use lexdistill_runtime::tutor::{Report, Request, Sessions};
use uuid::Uuid;

pub(super) struct Tutors {
    service: Sessions,
    panes: [Entity<Pane>; 3],
    visible: Option<usize>,
}

impl Tutors {
    pub fn new(dir: &std::path::Path, cx: &mut App) -> Self {
        let service = Sessions::default();
        let panes = [Language::En, Language::Ja, Language::Ko].map(|lang| {
            cx.new(|_| Pane {
                service: service.clone(),
                lang,
                db: dir.join("lexdistill.db"),
                visible: false,
                task: None,
                subscription: None,
                live: None,
                documents: Vec::new(),
                editor: None,
                scroll: ScrollHandle::new(),
                state: Snapshot::default(),
                saved: None,
                learning: false,
                error: None,
            })
        });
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
        self.panes.iter().any(|p| p.read(cx).task.is_some())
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
                p.subscription = None;
                p.live = None;
                // Sessions owns the transcript. Keep the draft and reading position only.
                p.documents.clear();
                p.state = Snapshot::default();
            });
        }
        self.visible = language.map(|lang| match lang {
            Language::En => 0,
            Language::Ja => 1,
            Language::Ko => 2,
        });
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
    service: Sessions,
    db: PathBuf,
    lang: Language,
    visible: bool,
    task: Option<Task<()>>,
    subscription: Option<Task<()>>,
    live: Option<Entity<live::LiveAnswer>>,
    documents: Vec<Entity<gpui_kit::component::text::TextViewState>>,
    editor: Option<Entity<TextareaState>>,
    scroll: ScrollHandle,
    state: Snapshot,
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
        self.saved = reply.saved_id;
        if !reply.state.turns.is_empty() || self.saved.is_some() {
            self.learning = reply.learning;
        }
        // A command can finish after the user has switched languages. The
        // next show reads the authoritative snapshot without replaying it.
        if !self.visible {
            return;
        }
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
        self.subscription = None;
        let reset = matches!(request, Request::Reset { .. } | Request::CloseSaved { .. });
        let clear = reset || matches!(request, Request::Send { .. } | Request::OpenSaved { .. });
        let (service, path, lang) = (self.service.clone(), self.db.clone(), self.lang);
        let job = cx.background_spawn(async move { service.apply(&path, lang, request) });
        self.task = Some(cx.spawn(async move |this, cx| {
            let result = job.await;
            let _ = this.update(cx, |p, cx| {
                p.task = None;
                match result {
                    Ok(reply) => {
                        if clear {
                            p.editor = None;
                        }
                        if reset {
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

    fn send(&mut self, cx: &mut Context<Self>) {
        let Some(editor) = &self.editor else {
            return;
        };
        if self.state.phase != Phase::Ready {
            return;
        }
        let text = editor.read(cx).value().to_string();
        self.request(
            Request::Send {
                saved_id: self.saved,
                learning: self.learning,
                previous: self.state.turns.last().map(|t| t.id),
                text,
                runtime_id: "codex-native".into(),
                model: None,
                effort: None,
            },
            cx,
        );
    }
}
