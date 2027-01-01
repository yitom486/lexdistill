//! The tutor never supplies a route, file, answer or database identifier.
//! Resolve navigation from the current list only, when the learner asks.
use super::*;
use crate::workspace::RowData;

impl StudyApp {
    pub(super) fn guided_action(
        &self,
        step: &Step,
        attempts: usize,
        cx: &Context<Self>,
    ) -> Option<Button> {
        if !step.tool.contains(&self.route) {
            return None;
        }
        let lang = self.prefs.lang;
        let tool = step.tool;
        let goal = step.task.clone();
        let list = self.selected_word().is_none()
            && matches!(self.content(),Some(Content::List(l)) if l.total()>0)
            && !matches!(self.route, Route::Letter(_));
        if list {
            let label = match tool {
                Tool::Words => "选个词",
                Tool::Reading => "选篇阅读",
                Tool::Questions => "选道题",
                Tool::Alphabet => "认读",
                Tool::Review => return None,
            };
            return Some(
                Button::new("schedule-practice")
                    .small()
                    .outline()
                    .label(label)
                    .tooltip(match tool {
                        Tool::Questions => "仅在本机匹配薄弱技能，没有匹配项时按题库顺序选题",
                        Tool::Reading => "优先打开本页尚未作答的篇目",
                        Tool::Words => "优先打开本页未收藏的词",
                        _ => "打开当前列表中的学习材料，不提交答案",
                    })
                    .disabled(self.busy() || self.schedule_would_discard())
                    .on_click(cx.listener(move |s, _, w, cx| {
                        if s.prefs.lang == lang && !s.busy() && !s.schedule_would_discard() {
                            s.practice_from_list(tool, attempts, w, cx);
                        }
                    })),
            );
        }
        let empty = matches!(self.content(),Some(Content::Review(q)) if q.current.is_none())
            || matches!(self.content(),Some(Content::List(l)) if l.total()==0);
        Some(
            Button::new("schedule-coach")
                .small()
                .outline()
                .label(if empty { "AI 出题" } else { "AI 陪练" })
                .tooltip("预览当前材料和陪练要求，确认后再发送")
                .disabled(self.busy() || self.content().is_none())
                .on_click(cx.listener(move |s, _, w, cx| {
                    if s.prefs.lang != lang || !tool.contains(&s.route) || s.busy() {
                        return;
                    }
                    let Some(material) = s.step_material(tool, empty) else {
                        return;
                    };
                    let prompt = format!(
                        "{} · 本步目标：{}\n{}",
                        lesson::language(lang),
                        goal,
                        material
                    );
                    s.stage_tutor(lang, Draft::Session(&prompt, empty), w, cx);
                })),
        )
    }

    fn step_material(&self, tool: Tool, empty: bool) -> Option<String> {
        Some(match self.content()? {
            _ if empty => "请按目标设计练习，不假设我已掌握相关知识。".to_owned(),
            Content::Review(q) => format!(
                "请给我语境线索，等我回答再讲解，不要直接翻译。\n卡片正面：{}",
                q.current.as_ref()?.front
            ),
            Content::Passage(p) => format!(
                "请根据下文问一个理解问题，等我回答后提示原文依据，不代答课后题。\n正文：{}",
                p.body
            ),
            Content::Exercise(q) => format!(
                "请引导我分析题意，先问一个启发性问题，不给答案。\n题干：{}\n{}",
                q.prompt, q.text
            ),
            Content::List(_) if tool == Tool::Words => format!(
                "请给一个生活场景让我造句，等我作答再纠正。\n单词：{}",
                self.selected_word()?
            ),
            Content::List(l) if tool == Tool::Alphabet => format!(
                "请围绕这个字形做认读练习，一次一问，等我回答后讲解。\n字形和读音：{}",
                l.rows.first()?.title
            ),
            _ => return None,
        })
    }

    fn local_question(&mut self, attempts: usize, cx: &mut Context<Self>) {
        let Some(Content::List(list)) = self.content() else {
            return;
        };
        let candidates: Vec<_> = list
            .rows
            .iter()
            .filter_map(|row| {
                let RowData::Question(skill) = &row.data else {
                    return None;
                };
                let (_, Action::Open(Route::Question(id))) = row.actions.first()? else {
                    return None;
                };
                Some((id.clone(), skill.clone()))
            })
            .collect();
        let lang = self.prefs.lang;
        let path = self.dir.join("lexdistill.db");
        let pending = cx.spawn(async move |this, cx| {
            let selected = cx
                .background_spawn(async move {
                    crate::exercise::select_question(&path, lang, &candidates, attempts)
                })
                .await;
            let _ = this.update(cx, |s, cx| {
                s.request = None;
                if s.prefs.lang == lang
                    && s.route == Route::Main(Panel::Questions)
                    && s.schedules[slot(lang)]
                        .as_ref()
                        .is_some_and(|run| run.active(Tool::Questions))
                {
                    match selected {
                        Ok((id, weak)) => {
                            s.open(Route::Question(id), cx);
                            s.notice = Some(
                                if weak {
                                    "根据本机薄弱项选题，作答后可查看解析。"
                                } else {
                                    "没有匹配的薄弱项，本次按题库顺序选题。"
                                }
                                .into(),
                            );
                        }
                        Err(error) => s.error = Some(error),
                    }
                }
                cx.notify();
            });
        });
        self.request = Some(crate::ui::Request {
            _pending: pending,
            writing: false,
        });
        cx.notify();
    }

    fn practice_from_list(
        &mut self,
        tool: Tool,
        attempts: usize,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !tool.contains(&self.route) {
            return;
        }
        let Some(Content::List(list)) = self.content() else {
            return;
        };
        if tool == Tool::Questions {
            self.local_question(attempts, cx);
            return;
        }
        let unread = self.page_rows(list).2.find_map(|(_, row)| {
            if matches!(row.data, RowData::Passage { attempted: false })
                && let Some((_, Action::Open(route @ Route::Passage(_)))) = row.actions.first()
            {
                Some(route.clone())
            } else {
                None
            }
        });
        if tool == Tool::Reading
            && let Some(target) = unread
        {
            self.navigate(target, w, cx);
            return;
        }
        let (_, _, rows) = self.page_rows(list);
        if tool == Tool::Words {
            let page: std::rc::Rc<[usize]> = rows.map(|(index, _)| index).collect();
            let cursor = page
                .iter()
                .position(|&i| {
                    matches!(
                        list.rows[i].data,
                        RowData::Word {
                            collected: false,
                            ..
                        }
                    )
                })
                .unwrap_or(0);
            self.inspect_word(page, cursor, w, cx);
            return;
        }
        let choices = rows
            .filter_map(|(_, row)| {
                row.actions.iter().find_map(|(_, action)| match action {
                    Action::Open(route)
                        if matches!(
                            (tool, route),
                            (Tool::Reading, Route::Passage(_)) | (Tool::Alphabet, Route::Letter(_))
                        ) =>
                    {
                        Some(route)
                    }
                    _ => None,
                })
            })
            .collect::<Vec<_>>();
        if !choices.is_empty() {
            let target = choices[attempts % choices.len()].clone();
            self.navigate(target, w, cx);
        }
    }
}
