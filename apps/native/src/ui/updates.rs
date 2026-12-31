use super::*;
use crate::updates;

#[derive(Default)]
pub(super) struct Preview {
    pending: Option<Task<()>>,
    result: Option<Result<Option<semver::Version>, String>>,
}

impl StudyApp {
    fn check_preview(&mut self, cx: &mut Context<Self>) {
        if self.preview.pending.is_some() {
            return;
        }
        self.preview.result = None;
        let request = cx.background_spawn(async { crate::on_worker(updates::check()) });
        self.preview.pending = Some(cx.spawn(async move |this, cx| {
            let result = request.await;
            let _ = this.update(cx, |s, cx| {
                s.preview.result = Some(result);
                s.preview.pending = None;
                cx.notify();
            });
        }));
        cx.notify();
    }

    pub(super) fn preview_info(&self, cx: &Context<Self>) -> Div {
        let pending = self.preview.pending.is_some();
        let label = if pending {
            "正在检查…"
        } else {
            "检查预览更新"
        };
        let mut info = v_flex().gap_2().child(
            h_flex()
                .gap_3()
                .flex_wrap()
                .child(
                    div()
                        .text_sm()
                        .text_color(self.ink().muted)
                        .child(concat!("GPUI · ", env!("CARGO_PKG_VERSION"))),
                )
                .child(
                    Button::new("check-preview")
                        .small()
                        .label(label)
                        .tooltip("仅在点击时访问 GitHub，不发送学习记录")
                        .disabled(pending)
                        .on_click(cx.listener(|s, _, _, cx| s.check_preview(cx))),
                ),
        );
        if let Some(result) = &self.preview.result {
            let message = match result {
                Ok(Some(version)) => {
                    let url = updates::page(version);
                    return info.child(
                        Button::new("open-preview")
                            .small()
                            .label(format!("查看 {version} 下载和验签说明"))
                            .on_click(move |_, _, cx| cx.open_url(&url)),
                    );
                }
                Ok(None) => "没有更新的预览版。",
                Err(reason) => reason,
            };
            info = info.child(
                div()
                    .text_sm()
                    .text_color(self.ink().muted)
                    .child(message.to_string()),
            );
        }
        info
    }
}
