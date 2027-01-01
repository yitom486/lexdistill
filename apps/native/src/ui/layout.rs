use super::*;
use gpui_kit::{
    assets::IconName as Symbol,
    component::{Icon, scroll::ScrollableElement as _},
};
impl StudyApp {
    fn review_banner(&self, compact: bool, image: Img, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let goal =
            self.loaded
                .as_ref()
                .map(|l| match l.progress.profile.goals.study_goal.as_str() {
                    "CET6" => "大学英语六级  ·  CET-6".into(),
                    "CET4" => "大学英语四级  ·  CET-4".into(),
                    "KAOYAN_EN" => "考研英语".into(),
                    "INTEREST_BASIC" => "兴趣入门".into(),
                    other => other.replace('_', " "),
                });
        let start = !self.tutors.open();
        let radius = px(18.);
        div()
            .relative()
            .flex_shrink_0()
            .w_full()
            .h(px(if compact { 102. } else { 148. }))
            .rounded(radius)
            .overflow_hidden()
            .bg(ink.night)
            .child(
                image
                    .absolute()
                    .top_0()
                    .left_0()
                    .size_full()
                    .rounded(radius)
                    .object_fit(ObjectFit::Cover),
            )
            .child(
                v_flex()
                    .relative()
                    .h_full()
                    .justify_center()
                    .px(px(if compact { 22. } else { 28. }))
                    .gap(px(if compact { 2. } else { 7. }))
                    .text_color(ink.on_night)
                    .when_some(goal.filter(|_| !compact || !start), |col, label| {
                        col.child(
                            h_flex()
                                .gap_2()
                                .text_sm()
                                .text_color(ink.mint)
                                .child(Icon::new(Symbol::GraduationCap).small())
                                .child(label)
                                .when_some(self.loaded.as_ref().filter(|_| start), |r, l| {
                                    let d = &l.progress.daily_task;
                                    r.child(format!(
                                        "  ·  已复习 {} / {}   答题 {} / {}   连续 {} 天",
                                        d.cards_reviewed_count,
                                        d.daily_goal_cards,
                                        d.quizzes_count,
                                        d.daily_goal_quizzes,
                                        d.streak_days
                                    ))
                                }),
                        )
                    })
                    .child(
                        div()
                            .text_size(px(if compact { 22. } else { 29. }))
                            .line_height(px(if compact { 30. } else { 40. }))
                            .font_weight(FontWeight::BOLD)
                            .child(if start {
                                match self.content() {
                                    Some(Content::Review(q)) if q.due > 0 => {
                                        format!("今天想学什么？   ·   {} 张待复习", q.due)
                                    }
                                    Some(Content::Review(q)) if q.total > 0 => {
                                        "本轮已完成，接下来学什么？".into()
                                    }
                                    _ => "今天想学什么？".into(),
                                }
                            } else {
                                match self.content() {
                                    Some(Content::Review(q)) if q.due > 0 => {
                                        format!("今天还有 {} 张待复习", q.due)
                                    }
                                    Some(Content::Review(q)) if q.total > 0 => {
                                        "已完成本轮复习".to_string()
                                    }
                                    _ => "今日复习".to_string(),
                                }
                            }),
                    )
                    .when(start, |col| col.child(self.home_actions(compact, cx)))
                    .when_some(self.loaded.as_ref().filter(|_| !start), |col, l| {
                        let d = &l.progress.daily_task;
                        col.child(
                            h_flex()
                                .gap_3()
                                .text_sm()
                                .child(format!(
                                    "已复习 {} / {}",
                                    d.cards_reviewed_count, d.daily_goal_cards
                                ))
                                .child(div().w(px(1.)).h(px(12.)).bg(ink.on_night.opacity(0.4)))
                                .child(format!(
                                    "答题 {} / {}",
                                    d.quizzes_count, d.daily_goal_quizzes
                                ))
                                .child(div().w(px(1.)).h(px(12.)).bg(ink.on_night.opacity(0.4)))
                                .child(format!("连续学习 {} 天", d.streak_days)),
                        )
                    }),
            )
    }

    fn workspace(
        &self,
        wide: bool,
        compact: bool,
        height: Pixels,
        columns: usize,
        banner: Img,
        cx: &Context<Self>,
    ) -> impl IntoElement {
        let ink = self.ink();
        let title = match self.route {
            Route::Alphabet | Route::Letter(_) => self.alphabet_title().unwrap_or("字母表"),
            Route::NewCard => "添加卡片",
            Route::ImportText => "导入文本",
            Route::Scan => "扫描教材",
            Route::Anki => "Anki 设置",
            Route::AnkiCards => "推送复习卡",
            Route::AnkiFormat(_) => "选择笔记模板",
            Route::AnkiPreview(..) => "核对推送",
            Route::Formats => "卡片模板",
            Route::Format(_) => "编辑卡片模板",
            Route::ResetFormat(..) => "恢复内置模板",
            Route::Syllabus(_) => "按大纲组卷",
            Route::Coverage(_) => "大纲匹配",
            Route::FillGaps(..) => "核对 AI 补题内容",
            Route::Materials => "原文库",
            Route::Material(None) => "添加原文",
            Route::Material(Some(_)) | Route::EditMaterial(_) => "编辑原文",
            Route::CheckMaterial(_) => "核对出题内容",
            Route::Blind(_) => "独立盲答",
            Route::Pending => "待审核题目",
            Route::Inspect(_) => "审核题目",
            Route::Templates => "管理模板",
            Route::Template(None) => "新建练习模板",
            Route::Template(Some(_)) => "编辑练习模板",
            Route::DeleteTemplate(_) => "删除模板",
            Route::Run(_) => "练习进度",
            Route::RunItem(..) => "练习作答",
            Route::Suggestions => "练习建议",
            Route::NextPractice => "推荐下一组",
            Route::ReadingReport => "英语阅读报告",
            Route::Evidence(page) => page.title(),
            Route::Focus(_) => "AI 定向练习",
            Route::ReviewAnswer(..) => "核对原题",
            Route::PaperHistory => "试卷记录",
            Route::Paper(_) => "测评试卷",
            Route::QuestionImport => "导入测评题",
            Route::QuestionPreview(..) => "核对题库",
            _ => self.route.panel().title(),
        };
        let header = h_flex()
            .gap_3()
            .min_h(px(36.))
            .flex_shrink_0()
            .when_some(self.route.parent(), |r, parent| {
                r.child(
                    Button::new("back")
                        .outline()
                        .small()
                        .icon(Symbol::ArrowLeft)
                        .accessibility_label("返回")
                        .disabled(self.writing())
                        .on_click(cx.listener(move |s, _, w, cx| {
                            w.focus(&s.focus, cx);
                            s.open(parent.clone(), cx);
                        })),
                )
            })
            .when(self.route.parent().is_none(), |r| {
                r.child(
                    h_flex()
                        .size(px(36.))
                        .justify_center()
                        .rounded_lg()
                        .bg(ink.subtle)
                        .text_color(ink.active)
                        .child(Icon::new(self.route.panel().icon())),
                )
            })
            .child(
                div()
                    .text_xl()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(title),
            )
            .child(div().flex_1())
            .when(matches!(self.route, Route::Passage(_)), |r| {
                r.child(
                    Button::new("reading-focus")
                        .small()
                        .outline()
                        .icon(Symbol::BookOpenText)
                        .label(if self.reading_focus {
                            "退出专注"
                        } else {
                            "专注阅读"
                        })
                        .on_click(cx.listener(|s, _, _, cx| {
                            s.reading_focus = !s.reading_focus;
                            cx.notify();
                        })),
                )
            })
            .when(
                matches!(self.route, Route::Main(Panel::Books | Panel::Vocabulary)),
                |r| r.child(self.file_buttons(cx)),
            );
        let header = self.word_header(cx).unwrap_or(header);
        let lang = slot(self.prefs.lang);
        let tight_review = self.route == Route::Main(Panel::Review)
            && height < px(860.)
            && (self.show_advice(compact) == Some(true)
                || self.schedules[lang].is_some()
                || self.recaps[lang].is_some());
        let content = v_flex()
            .flex_1()
            .min_w_0()
            .gap(px(if compact { 12. } else { 20. }))
            .when_else(
                self.route == Route::Main(Panel::Review),
                |col| col.child(self.review_banner(compact, banner, cx)),
                |col| col.child(header),
            )
            .when_some(self.notice.clone(), |col, text| {
                col.child(
                    div()
                        .rounded_lg()
                        .px_4()
                        .py_2()
                        .text_sm()
                        .text_color(ink.active)
                        .bg(ink.subtle)
                        .child(text),
                )
            })
            .when_some(self.error.clone(), |col, text| {
                col.child(
                    h_flex()
                        .gap_2()
                        .p_3()
                        .bg(ink.panel)
                        .rounded_lg()
                        .child(div().flex_1().text_sm().text_color(ink.danger).child(text))
                        .child(
                            Button::new("retry")
                                .outline()
                                .small()
                                .label("重新读取")
                                .disabled(self.busy())
                                .on_click(cx.listener(|s, _, _, cx| s.refresh(cx))),
                        ),
                )
            })
            .when(
                self.word_detail.is_none()
                    && self.current_drill().is_none()
                    && !self.prefs.pinned_nav
                    && !self.reading_focus
                    && !self.tutors.open()
                    && !compact,
                |v| v.children(self.action_strip(cx)),
            )
            .children(self.memory_row(compact, cx))
            .children(self.question_status(cx))
            .children(self.anki_preview(cx))
            .child(self.body(cx, compact || tight_review, columns));

        // A new page or card face enters once. Streaming and scroll redraws
        // retain the same key, and reduced motion leaves the content in place.
        let content = if cx.reduce_motion() {
            content.into_any_element()
        } else {
            use gpui_kit::component::ActiveTheme;
            let motion = cx.theme().motion_tokens();
            let easing = motion.easing_enter.clone();
            let key = self.route.panel() as usize * 2 + usize::from(self.flipped);
            content
                .with_animation(
                    ("study-surface", key),
                    Animation::new(motion.duration_normal).with_easing(move |t| easing.sample(t)),
                    |v, t| v.relative().top(px(6.) * (1. - t)).opacity(0.62 + 0.38 * t),
                )
                .into_any_element()
        };
        let columns = h_flex()
            .w_full()
            .min_w_0()
            .max_w(px(
                if !wide && matches!(self.route, Route::Main(Panel::Review) | Route::Passage(_)) {
                    940.
                } else {
                    1190.
                },
            ))
            .items_start()
            .gap_5()
            .child(content)
            .when(wide, |row| {
                row.when_some(self.loaded.as_ref(), |r, l| {
                    r.child(self.overview(&l.progress, cx))
                })
            });
        div()
            .id("workspace-scroll")
            .h_full()
            .min_w_0()
            .min_h_0()
            .flex_1()
            .overflow_y_scroll()
            .track_scroll(&self.scroll)
            .vertical_scrollbar(&self.scroll)
            .child(
                h_flex()
                    .w_full()
                    .min_w_0()
                    .justify_center()
                    .items_start()
                    .p(px(if compact { 14. } else { 24. }))
                    .child(columns),
            )
            .test_support()
    }
}
impl Render for StudyApp {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let ink = self.ink();
        let narrow = self.tutor_fills_body(w);
        if !narrow || !self.tutors.open() {
            self.prepare_fields(w, cx);
            self.prepare_decks(w, cx);
        }
        let (nav, tutor_alpha) = self.motion(w, cx);
        let body_width = w.viewport_size().width - self.nav_size(w);
        let wide = self.prefs.pinned_nav
            && body_width >= px(828.)
            && !self.tutors.open()
            && !self.reading_focus;
        let tutor_width = self.tutor_size(w);
        let room = body_width
            - if wide {
                px(258.)
            } else if self.tutors.open() {
                tutor_width
            } else {
                px(0.)
            };
        let columns = if room >= px(660.) { 2 } else { 1 };
        let compact = w.viewport_size().height < px(730.);
        // Keep one texture per window across navigation. A density change
        // drops the previous GPUI cache. Only the banner can populate it.
        let source = if w.scale_factor() > 1. {
            icons::RIDGE_HD
        } else {
            icons::RIDGE
        };
        let cache = w.use_keyed_state(source, cx, |_, cx| RetainAllImageCache::new(cx));
        let banner = img(source).image_cache(cache.read(cx));
        h_flex()
            .size_full()
            .bg(ink.canvas)
            .text_color(ink.text)
            .track_focus(&self.focus)
            .capture_key_down(cx.listener(|s, event: &KeyDownEvent, w, cx| {
                if !event.is_held
                    && event.keystroke.key == "k"
                    && event.keystroke.modifiers == Modifiers::control()
                {
                    cx.stop_propagation();
                    s.show_tools(w, cx);
                }
            }))
            .on_key_down(cx.listener(Self::keys))
            .on_drag_move(cx.listener(Self::resize))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|s, _, _, cx| s.finish_resize(cx)),
            )
            .on_mouse_up_out(
                MouseButton::Left,
                cx.listener(|s, _, _, cx| s.finish_resize(cx)),
            )
            .when(self.prefs.pinned_nav, |r| {
                r.child(
                    self.sidebar(nav, cx)
                        .relative()
                        .when(!self.prefs.compact_nav, |d| {
                            d.child(self.divider(split::Edge::Nav, cx))
                        }),
                )
            })
            .child(
                v_flex()
                    .flex_1()
                    .h_full()
                    .min_w_0()
                    .child(self.toolbar(w, cx))
                    .children(self.schedule_bar(cx))
                    .child(
                        h_flex()
                            .min_h_0()
                            .min_w_0()
                            .flex_1()
                            .w_full()
                            .when(!narrow || !self.tutors.open(), |r| {
                                r.child(self.workspace(
                                    wide,
                                    compact,
                                    w.viewport_size().height,
                                    columns,
                                    banner,
                                    cx,
                                ))
                            })
                            .when_some(self.tutors.selected(), |r, pane| {
                                r.child(
                                    div()
                                        .h_full()
                                        .flex_shrink_0()
                                        .relative()
                                        .when_else(narrow, |d| d.w_full(), |d| d.w(tutor_width))
                                        .child(
                                            div()
                                                .size_full()
                                                .relative()
                                                .left(px(12.) * (1. - tutor_alpha))
                                                .opacity(0.55 + 0.45 * tutor_alpha)
                                                .child(pane),
                                        )
                                        .when(!narrow, |d| {
                                            d.child(self.divider(split::Edge::Tutor, cx))
                                        }),
                                )
                            }),
                    ),
            )
    }
}
