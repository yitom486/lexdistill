use super::*;
use crate::anki::{self, Package};
use gpui_kit::component::select::{SearchableVec, Select, SelectState};
use lexdistill_storage::desktop::card_formats::apkg::ImportControl;
use std::sync::Arc;

#[derive(Clone, Copy)]
enum Pick {
    Book,
    Dictionary(Language),
    Chinese(Language),
    Scan,
    Anki,
    Questions(crate::question_file::Rights),
    Export,
}

enum Selection {
    Preview(Package),
    Chinese(Language, std::path::PathBuf),
    Scan(crate::books::scan::Source),
    Questions(Route),
    Write(Write),
}

#[derive(Default)]
pub(super) struct Transfers {
    preview: Option<Arc<Package>>,
    decks: Option<Entity<SelectState<SearchableVec<String>>>>,
    pub(super) control: Option<ImportControl>,
    pub(super) show_dictionary: bool,
    pub(super) download: Option<super::dictionary::Transfer>,
}

impl StudyApp {
    pub(super) fn choose_questions(
        &mut self,
        rights: crate::question_file::Rights,
        cx: &mut Context<Self>,
    ) {
        self.choose_file(Pick::Questions(rights), cx)
    }
    pub(super) fn choose_dictionary(&mut self, lang: Language, cx: &mut Context<Self>) {
        if self.selected_dictionary(lang).is_some() {
            self.choose_file(Pick::Dictionary(lang), cx);
        }
    }
    pub(super) fn choose_chinese(&mut self, lang: Language, cx: &mut Context<Self>) {
        if self.selected_dictionary(lang).is_some() {
            self.choose_file(Pick::Chinese(lang), cx);
        }
    }
    pub(super) fn choose_scan(&mut self, cx: &mut Context<Self>) {
        self.choose_file(Pick::Scan, cx);
    }
    fn choose_file(&mut self, kind: Pick, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        self.error = None;
        self.notice = None;
        let dir = self.dir.clone();
        let previous = if let Pick::Dictionary(lang) = kind {
            self.selected_dictionary(lang)
                .and_then(|p| p.installed_at.clone())
        } else {
            None
        };
        let task = cx.spawn(async move |this, cx| {
            let dropped = "文件选择窗口已关闭。";
            let failed = "无法打开系统文件选择器，请检查桌面文件服务。";
            let pick = async {
                let file = match kind {
                    Pick::Export => {
                        let home = directories::BaseDirs::new();
                        let parent = home.as_ref().map(|d| d.home_dir()).unwrap_or(&dir);
                        let picker =
                            cx.update(|cx| cx.prompt_for_new_path(parent, Some("LexDistill.apkg")));
                        picker.await.map_err(|_| dropped)?.map_err(|_| failed)?
                    }
                    _ => {
                        let picker = cx.update(|cx| {
                            cx.prompt_for_paths(PathPromptOptions {
                                files: true,
                                directories: false,
                                multiple: false,
                                prompt: Some(
                                    if matches!(kind, Pick::Questions(_)) {
                                        "选择 CSV 或 JSON 题库"
                                    } else if matches!(kind, Pick::Scan) {
                                        "选择扫描或图文 PDF"
                                    } else if matches!(kind, Pick::Chinese(_)) {
                                        "选择 Kaikki 中文版 raw-wiktextract-data.jsonl.gz"
                                    } else if matches!(kind, Pick::Dictionary(_)) {
                                        "选择官方词典原包"
                                    } else if matches!(kind, Pick::Book) {
                                        "选择教材"
                                    } else {
                                        "分析牌组"
                                    }
                                    .into(),
                                ),
                            })
                        });
                        match picker.await.map_err(|_| dropped)?.map_err(|_| failed)? {
                            None => None,
                            Some(mut paths) if paths.len() == 1 => paths.pop(),
                            _ => return Err("请选择一个本机文件。".to_string()),
                        }
                    }
                };
                let Some(file) = file else { return Ok(None) };
                if matches!(kind, Pick::Anki) {
                    let _ = this.update(cx, |s, cx| {
                        s.transfers = Transfers::default();
                        s.notice = Some("正在检查牌组与媒体文件…".into());
                        cx.notify();
                    });
                    let package = cx
                        .background_spawn(async move { anki::inspect(file) })
                        .await?;
                    return Ok(Some(Selection::Preview(package)));
                }
                let op = match kind {
                    Pick::Questions(rights) => {
                        return Ok(Some(Selection::Questions(Route::QuestionPreview(
                            file, rights,
                        ))));
                    }
                    Pick::Scan => {
                        return Ok(Some(Selection::Scan(
                            cx.background_spawn(
                                async move { crate::books::scan::Source::read(&file) },
                            )
                            .await?,
                        )));
                    }
                    Pick::Chinese(lang) => return Ok(Some(Selection::Chinese(lang, file))),
                    Pick::Dictionary(lang) => {
                        Write::Dictionary(crate::dictionary::Command::Install(
                            lang,
                            previous,
                            crate::dictionary::Input::File(file),
                        ))
                    }
                    Pick::Book => Write::BookFile(file, workspace::new_id()),
                    Pick::Export => Write::ExportAnki(file),
                    _ => unreachable!(),
                };
                Ok::<_, String>(Some(Selection::Write(op)))
            }
            .await;
            let _ = this.update(cx, |s, cx| {
                s.request = None;
                s.notice = None;
                match pick {
                    Ok(None) => {}
                    Ok(Some(Selection::Chinese(lang, file))) => {
                        s.prepare_chinese(lang, Some(file), cx)
                    }
                    Ok(Some(Selection::Scan(source))) => s.scans.picked(s.prefs.lang, source),
                    Ok(Some(Selection::Preview(preview))) => {
                        s.transfers = Transfers {
                            preview: Some(Arc::new(preview)),
                            ..Default::default()
                        };
                    }
                    Ok(Some(Selection::Questions(route))) => s.open(route, cx),
                    Ok(Some(Selection::Write(write))) => s.save(write, cx),
                    Err(e) => s.error = Some(e),
                }
                cx.notify();
            });
        });
        self.request = Some(Request {
            _pending: task,
            writing: true,
        });
        cx.notify();
    }

    pub(super) fn prepare_decks(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(package) = self.transfers.preview.as_ref() else {
            return;
        };
        if self.transfers.decks.is_none() {
            let names: Vec<_> = package.decks.iter().map(|d| d.name.clone()).collect();
            let state = cx.new(|cx| {
                SelectState::new(SearchableVec::from(names), None, w, cx).searchable(true)
            });
            cx.observe(&state, |_, _, cx| cx.notify()).detach();
            self.transfers.decks = Some(state);
        }
    }

    fn import_decks(&mut self, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let (Some(p), Some(select)) = (&self.transfers.preview, &self.transfers.decks) else {
            return;
        };
        let control = ImportControl::default();
        let write = Write::ImportAnki(
            p.clone(),
            select.read(cx).selected_value().cloned(),
            control.clone(),
        );
        self.transfers.control = Some(control);
        self.save(write, cx);
        self.notice = Some("正在导入卡片与媒体文件…".into());
    }

    pub(super) fn file_buttons(&self, cx: &Context<Self>) -> Div {
        let button = |id: &'static str, label: &'static str, kind: Pick| {
            Button::new(id)
                .small()
                .outline()
                .label(label)
                .disabled(self.busy())
                .on_click(cx.listener(move |s, _, _, cx| s.choose_file(kind, cx)))
        };
        let row = h_flex().gap_2().flex_wrap();
        match self.route {
            Route::Main(Panel::Books) => row
                .child(button("import-book", "导入文件", Pick::Book))
                .child(
                    Button::new("scan-book")
                        .small()
                        .outline()
                        .label(self.scans.label(self.prefs.lang))
                        .disabled(self.busy())
                        .on_click(cx.listener(|s, _, _, cx| s.open(Route::Scan, cx))),
                )
                .child(
                    Button::new("add")
                        .small()
                        .outline()
                        .label("粘贴文本")
                        .disabled(self.busy())
                        .on_click(cx.listener(|s, _, _, cx| s.open(Route::ImportText, cx))),
                ),
            Route::Main(Panel::Vocabulary) => row
                .child(button("analyze-anki", "导入 Anki", Pick::Anki))
                .child(button("export-anki", "导出 Anki", Pick::Export)),
            _ => row,
        }
    }

    pub(super) fn anki_preview(&self, cx: &Context<Self>) -> Option<Div> {
        let p = self.transfers.preview.as_ref()?;
        let decks = self.transfers.decks.as_ref()?;
        let count = decks
            .read(cx)
            .selected_value()
            .and_then(|v| p.decks.iter().find(|d| &d.name == v))
            .map_or(p.note_count, |d| d.notes);
        let lang = match self.prefs.lang {
            Language::En => "英语",
            Language::Ja => "日语",
            Language::Ko => "韩语",
        };
        let ink = self.ink();
        let summary = format!(
            "{} 个牌组　{} 条笔记　{} 个媒体文件",
            p.decks.len(),
            p.note_count,
            p.media_file_count
        );
        let description = format!(
            "已选 {count} 条笔记，导入至{lang}复习库。每次最多处理 5,000 条，跳过本学员所有语种中正面相同的卡片。"
        );
        let preview = v_flex()
            .p_4()
            .gap_3()
            .rounded_xl()
            .bg(ink.panel)
            .border_1()
            .border_color(ink.line)
            .child(
                div()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(format!("Anki · {}", p.file_label)),
            )
            .child(div().text_sm().text_color(ink.muted).child(summary))
            .child(
                Select::new(decks)
                    .cleanable(true)
                    .disabled(self.busy())
                    .placeholder("全部牌组")
                    .search_placeholder("搜索牌组"),
            )
            .child(div().text_sm().child(description))
            .child(self.transfer_actions(cx));
        Some(preview)
    }

    fn transfer_actions(&self, cx: &Context<Self>) -> Div {
        let actions = h_flex().gap_2();
        if self.transfers.control.is_some() {
            return actions.child(
                Button::new("stop-anki")
                    .outline()
                    .label("取消导入")
                    .on_click(cx.listener(|s, _, _, cx| {
                        if let Some(stop) = s.transfers.control.take() {
                            let status = if stop.cancel() {
                                "正在取消并清理…"
                            } else {
                                "正在提交，请稍候…"
                            };
                            s.notice = Some(status.into());
                            cx.notify();
                        }
                    })),
            );
        }
        actions
            .child(
                Button::new("confirm-anki")
                    .primary()
                    .label("确认导入")
                    .disabled(self.busy())
                    .on_click(cx.listener(|s, _, _, cx| s.import_decks(cx))),
            )
            .child(
                Button::new("discard-anki")
                    .ghost()
                    .label("取消")
                    .disabled(self.busy())
                    .on_click(cx.listener(|s, _, _, cx| {
                        s.transfers = Transfers::default();
                        cx.notify();
                    })),
            )
    }
}
