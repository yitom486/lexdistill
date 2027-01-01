use super::*;
use gpui_kit::component::input::InputState;
pub(super) const TEMPLATES: [(&str, &str, &str); 3] = [
    (
        "口语陪练",
        "围绕真实生活场景，用正在学习的语言与我对话。每轮只问一个问题，等我回答后，先用中文指出一处最值得改进的表达，再继续对话。",
        "请扮演咖啡店店员，和我练习点单。",
    ),
    (
        "写作教练",
        "保留我的原意和语气，先给最小修改版，再解释语法和搭配，最后给一个更自然的表达。",
        "请帮我润色下面这段文字：",
    ),
    (
        "词汇导师",
        "先讲读音与核心义，再给两个常用搭配和短例句。最后给一道填空题，等我作答后再揭晓答案。",
        "请用两个场景帮我记住这个词：",
    ),
];

pub(in crate::ui::tutor) enum Page {
    List,
    Edit {
        index: Option<usize>,
        name: Entity<InputState>,
        instructions: Entity<TextareaState>,
        opening: Entity<InputState>,
    },
    Remove(usize),
}

impl Pane {
    pub(super) fn agent_page(&mut self, page: Option<Page>, cx: &mut Context<Self>) {
        self.models.agents = page;
        self.models.error = None;
        self.models
            .settings_scroll
            .set_offset(point(px(0.), px(0.)));
        cx.notify();
    }

    pub(super) fn edit_agent(
        &mut self,
        index: Option<usize>,
        template: (&str, &str, &str),
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let (name, instructions, opening) = match index {
            Some(i) => {
                let profile = &self.models.library.profiles[i];
                (
                    profile.role.name.clone(),
                    profile.role.instructions.clone(),
                    profile.opening.clone(),
                )
            }
            None => (
                template.0.to_owned(),
                template.1.to_owned(),
                template.2.to_owned(),
            ),
        };
        let name = cx.new(|cx| {
            InputState::new(w, cx)
                .placeholder("例如 旅行日语陪练")
                .default_value(name)
        });
        let instructions = cx.new(|cx| {
            TextareaState::new(w, cx)
                .rows(6)
                .placeholder("希望导师怎么讲解、提问和纠错？")
                .default_value(instructions)
        });
        let opening = cx.new(|cx| {
            InputState::new(w, cx)
                .placeholder("点击后填入草稿，留空则隐藏")
                .default_value(opening)
        });
        name.update(cx, |field, cx| field.focus(w, cx));
        self.agent_page(
            Some(Page::Edit {
                index,
                name,
                instructions,
                opening,
            }),
            cx,
        );
    }

    pub(super) fn save_agent(&mut self, cx: &mut Context<Self>) {
        let Some(Page::Edit {
            index,
            name,
            instructions,
            opening,
        }) = &self.models.agents
        else {
            return;
        };
        let (name, instructions) = (name.read(cx), instructions.read(cx));
        let opening = opening.read(cx);
        if name.is_composing() || instructions.is_composing() || opening.is_composing() {
            return;
        }
        let opening = opening.value().trim().to_owned();
        let role = Persona {
            name: name.value().trim().to_owned(),
            instructions: instructions.value().trim().to_owned(),
        };
        let mut next = self.models.library.clone();
        if let Some(i) = *index {
            next.profiles[i].role = role;
            next.profiles[i].opening = opening;
            next.active = i + 1;
        } else {
            let choice = next.choice().clone();
            next.profiles.push(library::Profile {
                role,
                choice,
                opening,
            });
            next.active = next.profiles.len();
        }
        self.apply_library(next, cx);
    }

    pub(super) fn apply_library(&mut self, next: Library, cx: &mut Context<Self>) {
        if self.bound() || self.task.is_some() || self.models.agents.is_none() {
            return;
        }
        self.models.error = self.models.persist(next).err();
        cx.notify();
    }

    pub(in crate::ui::tutor) fn opening(&self) -> Option<&str> {
        let library = &self.models.library;
        let profile = library.profiles.get(library.active.checked_sub(1)?)?;
        (!profile.opening.is_empty() && self.persona() == Some(&profile.role))
            .then_some(profile.opening.as_str())
    }
}
