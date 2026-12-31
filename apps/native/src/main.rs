#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
#[cfg(feature = "ui-tests")]
extern crate gpui_kit as gpui;
mod activity;
mod alphabet;
mod anki;
mod assessment;
mod books;
mod exercise;
mod launch;
mod plan;
mod practice;
mod preferences;
mod profile;
mod question_file;
mod reading;
mod study;
#[cfg(test)]
mod tests;
mod ui;
mod updates;
mod voice;
mod words;
mod workspace;

use gpui_kit::*;
use preferences::Preferences;

// Only called on a GPUI background thread for bounded, one-shot services.
fn on_worker<T>(job: impl std::future::Future<Output = Result<T, String>>) -> Result<T, String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "无法启动本地任务。".to_string())?
        .block_on(job)
}

fn main() -> Result<(), String> {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--version")) {
        println!("lexdistill-native {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if matches!(
        std::env::args_os()
            .nth(1)
            .as_deref()
            .and_then(std::ffi::OsStr::to_str),
        Some("--help" | "-h")
    ) {
        println!("{}", launch::HELP);
        return Ok(());
    }
    // Worker processes must not open a window or select a learning profile.
    if let Some(success) = lexdistill_runtime::pdf_worker::run_if_requested() {
        if !success {
            std::process::exit(1);
        }
        return Ok(());
    }
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--agent-stdio")) {
        if !lexdistill_agent::run_stdio() {
            std::process::exit(1);
        }
        return Ok(());
    }
    let Some(dir) = launch::directory()? else {
        return Ok(());
    };
    let prefs = Preferences::load(&dir)?;
    gpui_kit::application()
        .with_assets(ui::icons::Icons)
        .run(move |cx| {
            cx.set_app_identity("com.lexdistill.native", "LexDistill");
            gpui_kit::init(cx);
            ui::theme::apply(prefs, cx);
            cx.on_window_closed(|cx, _| {
                if cx.windows().is_empty() {
                    cx.quit();
                }
            })
            .detach();
            let options = WindowOptions {
                app_id: Some("com.lexdistill.native".into()),
                titlebar: Some(TitlebarOptions {
                    title: Some("LexDistill · 原生试用（独立档案）".into()),
                    ..Default::default()
                }),
                window_bounds: Some(WindowBounds::Windowed(Bounds::centered(
                    None,
                    size(px(1160.), px(780.)),
                    cx,
                ))),
                window_min_size: Some(size(px(820.), px(580.))),
                ..Default::default()
            };
            let opening = gpui_kit::open_window(options, cx, move |window, cx| {
                cx.new(|cx| ui::StudyApp::new(dir, prefs, window, cx))
            });
            cx.spawn(async move |cx| {
                if let Err(error) = opening.await {
                    eprintln!("无法打开原生窗口：{error}");
                    cx.update(|cx| cx.quit());
                }
            })
            .detach();
        });
    Ok(())
}
