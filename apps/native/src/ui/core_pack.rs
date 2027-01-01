use super::*;
use lexdistill_storage::desktop::wordlists::everyday::{COUNT, State, TOPICS};

impl StudyApp {
    pub(super) fn core_bar(&self, state: State, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let bar = h_flex().gap_2().flex_wrap();
        match state {
            State::Available => {
                let lang = self.prefs.lang;
                bar.p_3()
                    .rounded_lg()
                    .bg(ink.subtle)
                    .child(
                        v_flex()
                            .flex_1()
                            .min_w(px(200.))
                            .gap_1()
                            .child(
                                div()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child(format!("日常核心词  ·  {COUNT} 词")),
                            )
                            .child(div().text_sm().text_color(ink.muted).child(format!(
                                "{} 个主题，含中文释义。安装到当前语种，无需联网。",
                                TOPICS.len()
                            ))),
                    )
                    .child(
                        Button::new("install-core")
                            .small()
                            .primary()
                            .label("安装离线词包")
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, _, cx| {
                                if s.prefs.lang == lang && s.route == Route::Main(Panel::Words) {
                                    s.save(Write::CorePack(lang), cx);
                                }
                            })),
                    )
            }
            State::Installed => bar.children(TOPICS.iter().enumerate().map(|(i, &title)| {
                let selected = self.scope == catalog::Scope::Core && self.page == i;
                Button::new(("core-topic", i))
                    .small()
                    .label(title)
                    .when_else(selected, |b| b.primary(), |b| b.outline())
                    .disabled(self.busy())
                    .on_click(
                        cx.listener(move |s, _, _, cx| s.select_page(catalog::Scope::Core, i, cx)),
                    )
            })),
            State::Disabled => bar
                .text_sm()
                .text_color(ink.muted)
                .child("本语种的日常核心词包已停用。"),
            State::Conflict => bar
                .text_sm()
                .text_color(ink.danger)
                .child("日常核心词包与安装记录不符，已保留原数据。"),
        }
    }
}
