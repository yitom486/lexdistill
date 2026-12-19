use lexdistill_storage::mobile::{self as store, Card, Deck, Intervals, Review, ScheduledCard};
use std::sync::Mutex;
use tauri::Manager;
use tauri::State;

type Db = Mutex<store::Database>;
const READ_ERROR: &str = "无法读取本机卡片，请重新打开应用。";
const WRITE_ERROR: &str = "无法确认保存结果，请重新读取卡片并检查系统时间。";

#[tauri::command]
async fn open_deck(db: State<'_, Db>, starters: Vec<Card>) -> Result<Deck, String> {
    let mut db = db.lock().map_err(|_| READ_ERROR)?;
    store::open_deck(&mut db, &starters).map_err(|_| READ_ERROR.to_owned())
}

#[tauri::command]
async fn preview_card(
    db: State<'_, Db>,
    card_id: String,
    revision: u32,
) -> Result<Intervals, String> {
    let db = db.lock().map_err(|_| READ_ERROR)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| READ_ERROR)?;
    store::preview(&db, &card_id, revision, now.as_millis() as i64)
        .map_err(|_| READ_ERROR.to_owned())
}

#[tauri::command]
async fn add_card(db: State<'_, Db>, card: Card) -> Result<ScheduledCard, String> {
    let mut db = db.lock().map_err(|_| WRITE_ERROR)?;
    store::add(&mut db, &card).map_err(|_| WRITE_ERROR.to_owned())
}

#[tauri::command]
async fn rate_card(db: State<'_, Db>, review: Review) -> Result<ScheduledCard, String> {
    let mut db = db.lock().map_err(|_| WRITE_ERROR)?;
    store::record(&mut db, &review).map_err(|_| WRITE_ERROR.to_owned())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            app.manage(Mutex::new(store::open(&dir.join("review.sqlite"))?));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_deck,
            preview_card,
            add_card,
            rate_card
        ])
        .run(tauri::generate_context!())
        .expect("LexDistill failed to start");
}
