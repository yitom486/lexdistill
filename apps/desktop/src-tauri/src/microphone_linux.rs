//! Linux WebKitGTK has no built-in user prompt for getUserMedia.
//! Resolve the native request asynchronously, bound to the initiating document.
use gtk::{glib, prelude::*, MessageDialog, MessageType, ResponseType};
use std::{
    cell::Cell,
    rc::Rc,
    time::{Duration, Instant},
};
use tauri::Manager;
use webkit2gtk::{
    LoadEvent, PermissionRequestExt, UserMediaPermissionRequest, UserMediaPermissionRequestExt,
    WebViewExt,
};

// Finish before the web recorder's 20-second permission deadline.
const PROMPT_LIMIT: Duration = Duration::from_secs(15);

fn can_prompt(page: &str, dev: bool, audio: bool, video: bool, display: bool) -> bool {
    if !audio || video || display {
        return false;
    }
    let Ok(url) = tauri::Url::parse(page) else {
        return false;
    };
    let local = url.host_str() == Some("localhost")
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(url.path(), "" | "/" | "/index.html");
    local
        && ((url.scheme() == "tauri" && url.port().is_none())
            || (dev && url.scheme() == "http" && url.port() == Some(3000)))
}

fn may_capture(accepted: bool, same_page: bool, visible: bool, on_time: bool) -> bool {
    accepted && same_page && visible && on_time
}

pub fn install(app: &tauri::App) -> tauri::Result<()> {
    let main = app
        .get_webview_window("main")
        .ok_or(tauri::Error::WebviewNotFound)?;
    main.with_webview(|platform| {
        let view = platform.inner();
        let pending = Rc::new(Cell::new(false));
        let document = Rc::new(Cell::new(0_u64));
        let generation = Rc::clone(&document);
        view.connect_load_changed(move |_, state| {
            if state == LoadEvent::Started {
                generation.set(generation.get().wrapping_add(1));
            }
        });
        view.connect_permission_request(move |view, request| {
            let Some(media) = request.downcast_ref::<UserMediaPermissionRequest>() else {
                return false;
            };
            let page = view.uri().unwrap_or_default();
            // SAFETY: The GTK callback owns a live, type-checked media request on the
            // UI thread. This read-only WebKit 2.34+ property has no safe gtk-rs binding.
            let display = unsafe {
                webkit2gtk::ffi::webkit_user_media_permission_is_for_display_device(media.as_ptr()) != 0
            };
            let Some(parent) = view.toplevel().and_then(|w| w.downcast::<gtk::Window>().ok()) else {
                request.deny();
                return true;
            };
            if !can_prompt(&page, tauri::is_dev(), media.is_for_audio_device(), media.is_for_video_device(), display)
                || !view.is_mapped() || view.is_loading() || pending.replace(true) {
                request.deny();
                return true;
            }
            let dialog = MessageDialog::builder()
                .transient_for(&parent).modal(true).destroy_with_parent(true)
                .title("LexDistill").message_type(MessageType::Question)
                .text("允许 LexDistill 使用麦克风吗？")
                .secondary_text("仅在你主动录音时允许。当前窗口可能沿用本次许可，15 秒未选择将自动拒绝。跟读和设备测试在本机处理。发给助教的录音会交给所选模型。")
                .build();
            dialog.add_button("不允许", ResponseType::Cancel);
            dialog.add_button("允许录音", ResponseType::Accept);
            dialog.set_default_response(ResponseType::Cancel);

            let view = view.downgrade();
            let request = request.clone();
            let pending = Rc::clone(&pending);
            let document = Rc::clone(&document);
            let initial = document.get();
            let started = Instant::now();
            glib::MainContext::default().spawn_local(async move {
                let answer = glib::future_with_timeout(PROMPT_LIMIT, dialog.run_future()).await;
                let allow = view.upgrade().is_some_and(|view| {
                    may_capture(matches!(answer, Ok(ResponseType::Accept)),
                        document.get() == initial && view.uri().as_ref() == Some(&page) && !view.is_loading(),
                        view.is_mapped(), started.elapsed() < PROMPT_LIMIT)
                });
                dialog.close();
                pending.set(false);
                if allow { request.allow(); } else { request.deny(); }
            });
            true
        });
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_audio_requests_can_display_a_prompt() {
        for page in ["tauri://localhost/", "tauri://localhost/index.html#study"] {
            assert!(can_prompt(page, false, true, false, false));
            assert!(!can_prompt(page, false, true, true, false));
            assert!(!can_prompt(page, false, true, false, true));
            assert!(!can_prompt(page, false, false, false, false));
        }
        assert!(can_prompt(
            "http://localhost:3000/",
            true,
            true,
            false,
            false
        ));
        for page in [
            "",
            "about:blank",
            "file:///tmp/a",
            "tauri://localhost:7777/",
            "tauri://localhost.example/",
            "tauri://localhost@example/",
            "tauri://user@localhost/",
            "https://localhost/",
            "http://localhost:3000/",
            "tauri://localhost/preview.html",
        ] {
            assert!(!can_prompt(page, false, true, false, false), "{page}");
        }
    }

    #[test]
    fn only_positive_consent_on_the_same_page_can_start_recording() {
        assert!(may_capture(true, true, true, true));
        assert!(!may_capture(false, true, true, true));
        assert!(!may_capture(true, false, true, true));
        assert!(!may_capture(true, true, false, true));
        assert!(!may_capture(true, true, true, false));
    }
}
