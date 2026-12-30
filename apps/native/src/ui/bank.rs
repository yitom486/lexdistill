//! Selection is local to the question bank. Opening a paper is explicit.
use super::*;
use crate::assessment::{LIMIT, Mode, Open};

impl StudyApp {
    pub(super) fn pick(&mut self, id: String, cx: &mut Context<Self>) {
        if !matches!(self.route, Route::Main(Panel::Assessments)) {
            return;
        }
        let selected = &mut self.sheet.selected;
        if let Some(i) = selected.iter().position(|x| x == &id) {
            selected.remove(i);
        } else if selected.len() < LIMIT {
            selected.push(id);
        } else {
            self.error = Some(format!("每份试卷最多选 {LIMIT} 道题。"));
            cx.notify();
            return;
        }
        self.sheet.request = None;
        self.error = None;
        cx.notify();
    }

    fn start_paper(&mut self, mode: Mode, cx: &mut Context<Self>) {
        if self.busy() || self.route != Route::Main(Panel::Assessments) {
            return;
        }
        let key = self.sheet.request.get_or_insert_with(workspace::new_id);
        let suffix = match mode {
            Mode::Practice => "practice",
            Mode::Exam => "exam",
            Mode::Check => "check",
        };
        let request = Open {
            lang: self.prefs.lang,
            mode,
            origins: if mode == Mode::Check {
                vec![]
            } else {
                self.sheet.selected.clone()
            },
            request: format!("{suffix}-{key}"),
        };
        self.save(Write::OpenPaper(request), cx)
    }

    pub(super) fn paper_actions(&self, cx: &Context<Self>) -> Div {
        let n = self.sheet.selected.len();
        let button = |id: &'static str, label: &'static str, mode: Mode| {
            Button::new(id)
                .small()
                .label(label)
                .when_else(mode == Mode::Practice, |b| b.primary(), |b| b.outline())
                .disabled(self.busy() || (mode != Mode::Check && n == 0))
                .on_click(cx.listener(move |s, _, _, cx| s.start_paper(mode, cx)))
        };
        let selection = h_flex()
            .gap_2()
            .flex_wrap()
            .child(
                div()
                    .text_sm()
                    .text_color(self.ink().active)
                    .child(format!("已选 {n} / {LIMIT}")),
            )
            .child(button("make-practice", "自选练习", Mode::Practice))
            .child(button("make-exam", "模拟考试", Mode::Exam))
            .when(n > 0, |r| {
                r.child(
                    Button::new("clear-picked")
                        .ghost()
                        .small()
                        .label("清空")
                        .disabled(self.busy())
                        .on_click(cx.listener(|s, _, _, cx| {
                            s.sheet = Default::default();
                            s.error = None;
                            cx.notify();
                        })),
                )
            })
            .when(self.prefs.lang == Language::En, |r| {
                r.child(button("reading-check", "英语阅读检测", Mode::Check))
            });
        let sections = h_flex().gap_2().flex_wrap().children(
            [
                ("suggestions", "练习建议", Route::Suggestions),
                ("syllabus", "按大纲组卷", Route::Syllabus(None)),
                ("materials", "原文库 · AI 出题", Route::Materials),
                ("pending", "待审核", Route::Pending),
                ("question-import", "导入题库", Route::QuestionImport),
                ("paper-history", "试卷记录", Route::PaperHistory),
            ]
            .into_iter()
            .map(|(id, label, target)| {
                Button::new(id)
                    .small()
                    .outline()
                    .label(label)
                    .disabled(self.busy())
                    .on_click(cx.listener(move |s, _, _, cx| s.open(target.clone(), cx)))
            }),
        );
        v_flex().w_full().gap_2().child(selection).child(sections)
    }
}
