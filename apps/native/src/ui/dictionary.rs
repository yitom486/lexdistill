use super::*;
use crate::dictionary::{Command, Package, chinese};
mod transfer;
pub(super) use transfer::Transfer;

impl StudyApp {
    pub(super) fn selected_dictionary(&self, lang: Language) -> Option<&Package> {
        let Content::List(list) = self.content()? else {
            return None;
        };
        list.dictionary.as_deref().filter(|p| {
            p.language == lang && self.prefs.lang == lang && self.route.panel() == Panel::Dictionary
        })
    }
    fn chinese_bar(&self, package: &Package, cx: &Context<Self>) -> Div {
        let lang = package.language;
        let ink = self.ink();
        let status = package.chinese.status(lang);
        let state = match status {
            Some((n, enabled)) => {
                format!("{}  ·  {n} 条", if enabled { "已启用" } else { "已停用" })
            }
            None => "可选".to_owned(),
        };
        let mut actions = h_flex().flex_wrap().gap_2();
        if let Some((_, enabled)) = status {
            actions = actions.child(
                Button::new("toggle-chinese")
                    .small()
                    .outline()
                    .label(if enabled {
                        "停用中文释义"
                    } else {
                        "启用中文释义"
                    })
                    .disabled(self.busy())
                    .on_click(cx.listener(move |s, _, _, cx| {
                        if let Some(edit) = s
                            .selected_dictionary(lang)
                            .and_then(|p| p.chinese.toggle(lang))
                        {
                            s.save(Write::Dictionary(Command::ToggleChinese(lang, edit)), cx);
                        }
                    })),
            );
        }
        actions = actions
            .child(
                Button::new("download-chinese")
                    .small()
                    .primary()
                    .label(if status.is_some() {
                        "更新三语包"
                    } else {
                        "下载三语包"
                    })
                    .disabled(self.busy())
                    .on_click(cx.listener(move |s, _, _, cx| s.prepare_chinese(lang, None, cx))),
            )
            .child(
                Button::new("import-chinese")
                    .small()
                    .outline()
                    .label("从文件安装")
                    .tooltip("选择 Kaikki 中文版 raw-wiktextract-data.jsonl.gz")
                    .disabled(self.busy())
                    .on_click(cx.listener(move |s, _, _, cx| s.choose_chinese(lang, cx))),
            );
        let links = h_flex()
            .flex_wrap()
            .gap_1()
            .child(
                Button::new("chinese-source")
                    .small()
                    .ghost()
                    .label("Kaikki 原包")
                    .on_click(|_, _, cx| {
                        cx.open_url("https://kaikki.org/zhwiktionary/rawdata.html")
                    }),
            )
            .child(
                Button::new("chinese-license")
                    .small()
                    .ghost()
                    .label("CC BY-SA 4.0")
                    .on_click(|_, _, cx| cx.open_url(chinese::LICENSE)),
            );
        v_flex()
            .gap_2()
            .pt_3()
            .mt_1()
            .border_t_1()
            .border_color(ink.line)
            .child(
                h_flex()
                    .flex_wrap()
                    .gap_2()
                    .child(
                        div()
                            .text_color(ink.active)
                            .font_weight(FontWeight::SEMIBOLD)
                            .child("中文维基词典  ·  中文释义"),
                    )
                    .child(div().text_sm().text_color(ink.muted).child(state)),
            )
            .child(
                div().text_sm().text_color(ink.muted).child(
                    "约 220 MiB  ·  英、日、韩一起安装或更新，可分语种停用。释义含简繁中文。",
                ),
            )
            .child(
                h_flex()
                    .flex_wrap()
                    .justify_between()
                    .gap_2()
                    .child(actions)
                    .child(links),
            )
    }

    pub(super) fn dictionary_bar(&self, package: &Package, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let lang = package.language;
        let installed = package.installed_at.is_some();
        if let Some(transfer) = &self.transfers.download {
            return transfer.view(ink, cx);
        }
        let state = match (package.entry_count, package.enabled) {
            (Some(n), Some(enabled)) => {
                format!("{}  ·  {n} 条", if enabled { "已启用" } else { "已停用" })
            }
            _ => "尚未安装".into(),
        };
        let version = if lang == Language::Ja {
            "每日版"
        } else {
            &package.version
        };
        let license = package.license_url.clone();
        let mut actions = h_flex().flex_wrap().gap_2();
        if package.enabled.is_some() {
            actions = actions.child(
                Button::new("toggle-dictionary")
                    .small()
                    .outline()
                    .label(if package.enabled == Some(true) {
                        "停用"
                    } else {
                        "启用"
                    })
                    .disabled(self.busy())
                    .on_click(cx.listener(move |s, _, _, cx| {
                        if let Some(cmd) = s.selected_dictionary(lang).and_then(Package::toggle) {
                            s.save(Write::Dictionary(cmd), cx);
                        }
                    })),
            );
        }
        if !installed || lang == Language::Ja {
            actions = actions
                .child(
                    Button::new("download-dictionary")
                        .small()
                        .primary()
                        .label(if installed {
                            "下载更新"
                        } else {
                            "下载并安装"
                        })
                        .disabled(self.busy())
                        .on_click(cx.listener(move |s, _, _, cx| s.download_dictionary(lang, cx))),
                )
                .child(
                    Button::new("import-dictionary")
                        .small()
                        .outline()
                        .label(if installed {
                            "从文件更新"
                        } else {
                            "从文件安装"
                        })
                        .disabled(self.busy())
                        .on_click(cx.listener(move |s, _, _, cx| s.choose_dictionary(lang, cx))),
                );
        }
        let hint = if installed && lang != Language::Ja {
            "英文释义  ·  可离线查询，停用不影响已收藏的卡片。".into()
        } else {
            let note = if installed {
                "更新将替换原词典，保留收藏。"
            } else {
                "安装后可离线查词，不加入复习。"
            };
            format!("英文释义  ·  {note}  本地文件选用 {}", package.filename())
        };
        let mut links = h_flex().flex_wrap().gap_1().child(
            Button::new("dictionary-license")
                .small()
                .ghost()
                .label(package.license_name.clone())
                .on_click(move |_, _, cx| cx.open_url(&license)),
        );
        if lang == Language::Ja {
            links = links.child(
                Button::new("jmdict-info")
                    .small()
                    .ghost()
                    .label("EDRDG 使用说明")
                    .on_click(|_, _, cx| cx.open_url("https://www.edrdg.org/edrdg/licence.html")),
            );
        }
        v_flex()
            .w_full()
            .gap_2()
            .p_4()
            .bg(ink.subtle)
            .rounded_lg()
            .child(
                h_flex()
                    .flex_wrap()
                    .gap_2()
                    .child(
                        div()
                            .text_color(ink.active)
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(format!("{}  ·  {version}", package.provider)),
                    )
                    .child(div().text_sm().text_color(ink.muted).child(state)),
            )
            .child(div().text_sm().text_color(ink.muted).child(hint))
            .child(
                h_flex()
                    .flex_wrap()
                    .gap_2()
                    .justify_between()
                    .child(actions)
                    .child(links),
            )
            .child(self.chinese_bar(package, cx))
    }
}
