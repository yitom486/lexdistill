use super::*;
use crate::dictionary::{Preparation, Progress};
use tokio::sync::{oneshot, watch};

pub(in crate::ui) struct Transfer {
    _cancel: oneshot::Sender<()>,
    title: String,
    progress: Progress,
}

impl Transfer {
    pub(super) fn view(&self, ink: Ink, cx: &Context<StudyApp>) -> Div {
        let mib = |bytes: u64| bytes as f64 / (1024. * 1024.);
        let status = match self.progress {
            Progress::Connecting => "正在连接词典服务器…".to_owned(),
            Progress::Downloaded(n, Some(total)) => {
                format!("已下载 {:.1} / {:.1} MiB", mib(n), mib(total))
            }
            Progress::Downloaded(n, None) => format!("已下载 {:.1} MiB", mib(n)),
            Progress::Reading => "正在校验原包并提取英、日、韩中文释义…".to_owned(),
        };
        v_flex()
            .w_full()
            .gap_2()
            .p_4()
            .bg(ink.subtle)
            .rounded_lg()
            .child(
                div()
                    .text_color(ink.active)
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(self.title.clone()),
            )
            .child(
                div()
                    .text_sm()
                    .text_color(ink.muted)
                    .child(format!("{status}  ·  离开查词页会取消")),
            )
            .child(
                h_flex().child(
                    Button::new("cancel-dictionary")
                        .small()
                        .label("取消")
                        .on_click(cx.listener(|s, _, _, cx| {
                            s.transfers.download.take();
                            s.notice = Some("已取消，未修改词典。".into());
                            cx.notify();
                        })),
                ),
            )
    }
}

impl StudyApp {
    pub(super) fn download_dictionary(&mut self, lang: Language, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let Some(package) = self.selected_dictionary(lang) else {
            return;
        };
        self.prepare_dictionary(
            lang,
            Preparation::Original(package.installed_at.clone()),
            cx,
        )
    }

    pub(in crate::ui) fn prepare_chinese(
        &mut self,
        lang: Language,
        file: Option<std::path::PathBuf>,
        cx: &mut Context<Self>,
    ) {
        let Some(package) = self.selected_dictionary(lang) else {
            return;
        };
        self.prepare_dictionary(
            lang,
            Preparation::Chinese(package.chinese.revisions(), file),
            cx,
        )
    }

    fn prepare_dictionary(&mut self, lang: Language, job: Preparation, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let (cancel, stopped) = oneshot::channel();
        let title = match &job {
            Preparation::Chinese(..) => "中文维基词典  ·  三语包".to_owned(),
            Preparation::Original(_) => {
                let Some(package) = self.selected_dictionary(lang) else {
                    return;
                };
                package.provider.clone()
            }
        };
        let initial = if matches!(&job, Preparation::Chinese(_, Some(_))) {
            Progress::Reading
        } else {
            Progress::Connecting
        };
        let (progress, mut changes) = watch::channel(initial);
        self.transfers.download = Some(Transfer {
            _cancel: cancel,
            title,
            progress: initial,
        });
        self.notice = None;
        self.error = None;
        let pending = cx.spawn(async move |this, cx| {
            let prepared = cx.background_spawn(async move { job.run(lang, stopped, progress) });
            while changes.changed().await.is_ok() {
                let value = *changes.borrow_and_update();
                if this
                    .update(cx, |s, cx| {
                        if let Some(t) = s.transfers.download.as_mut() {
                            t.progress = value;
                            cx.notify();
                        }
                    })
                    .is_err()
                {
                    return;
                }
            }
            let result = prepared.await;
            let _ = this.update(cx, |s, cx| {
                s.request = None;
                // Cancel also wins a race with an already completed response.
                let active = s.transfers.download.take().is_some();
                if active && s.selected_dictionary(lang).is_some() {
                    match result {
                        Ok(Some(command)) => s.save(Write::Dictionary(command), cx),
                        Err(e) => s.error = Some(e),
                        Ok(None) => {}
                    }
                }
                cx.notify();
            });
        });
        // Navigating away drops the sender and stops the transfer. Only
        // the subsequent SQLite transaction needs to hold the write guard.
        self.request = Some(Request {
            _pending: pending,
            writing: false,
        });
        cx.notify();
    }
}
