use super::*;
use crate::pick::command::Change;

impl Preview {
    pub(super) fn change(&self) -> Option<&Change> {
        let item = self.result.as_ref()?.as_ref().ok()?.get(self.index)?;
        match &item.target {
            Target::Change(change) => Some(change),
            _ => None,
        }
    }
}

impl Pane {
    pub(super) fn confirm_change(&mut self, full: bool, cx: &mut Context<Self>) -> Option<Launch> {
        let preview = self.pick.as_mut()?;
        let Source::Draft(text) = &preview.source else {
            return None;
        };
        let ticket = Save {
            pane: cx.entity(),
            token: preview.token,
            text: text.clone(),
            full,
        };
        let action = Box::new(preview.change()?.action.clone());
        preview.saving = true;
        preview.failure = None;
        self.draft_error = None;
        cx.notify();
        Some(Launch::Save(action, ticket))
    }
}

// Keep the preview and the original draft until the workspace write completes.
// A subsequent page-load error must not cause a second write.
pub(in crate::ui) struct Save {
    pub(super) pane: Entity<Pane>,
    pub(super) token: Uuid,
    pub(super) text: String,
    pub(super) full: bool,
}
impl Save {
    pub(in crate::ui) fn finish(self, app: &mut StudyApp, error: Option<&String>, cx: &mut App) {
        let close = self.pane.update(cx, |p, cx| {
            let Some(preview) = p
                .pick
                .as_mut()
                .filter(|v| v.token == self.token && v.saving)
            else {
                return false;
            };
            if let Some(error) = error {
                preview.saving = false;
                preview.failure = Some(error.clone());
            } else {
                p.pick = None;
                p.clear_sent = Some(self.text);
                p.suggestion = Default::default();
                p.draft_error = None;
            }
            cx.notify();
            error.is_none() && self.full && p.visible
        });
        if close && app.tutors.selected().as_ref() == Some(&self.pane) {
            app.tutor_expanded = false;
            app.tutors.show(None, cx);
        }
    }
}
