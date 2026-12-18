use crate::store::{self, Card, Deck, Review};
use std::sync::Mutex;
use tauri::Manager;
use tauri::State;

type Db = Mutex<rusqlite::Connection>;
const READ_ERROR: &str = "无法读取本机卡片，请重新打开应用。";
const WRITE_ERROR: &str = "无法确认保存结果，请重新读取卡片并检查系统时间。";

#[tauri::command]
async fn open_deck(db: State<'_, Db>, starters: Vec<Card>) -> Result<Deck, String> {
    let mut db = db.lock().map_err(|_| READ_ERROR)?;
    let deck = store::read(&db).map_err(|_| READ_ERROR)?;
    if !deck.cards.is_empty() {
        return Ok(deck);
    }
    store::insert(&mut db, &starters).map_err(|_| WRITE_ERROR)?;
    store::read(&db).map_err(|_| READ_ERROR.to_owned())
}

#[tauri::command]
async fn add_card(db: State<'_, Db>, card: Card) -> Result<(), String> {
    let mut db = db.lock().map_err(|_| WRITE_ERROR)?;
    store::insert(&mut db, &[card]).map_err(|_| WRITE_ERROR.to_owned())
}

#[tauri::command]
async fn rate_card(db: State<'_, Db>, review: Review) -> Result<(), String> {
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
        .invoke_handler(tauri::generate_handler![open_deck, add_card, rate_card])
        .run(tauri::generate_context!())
        .expect("LexDistill failed to start");
}
