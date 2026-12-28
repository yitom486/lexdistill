//! Store an immutable reading exercise. A retry cannot replace an assessed passage.
use super::*;

impl Catalog {
    pub(in crate::desktop) fn save_passage(
        &self,
        path: &Path,
        user: &str,
        set: &Value,
        now: i64,
    ) -> Result<Value, PrepareError> {
        self.evidence.validate("passage", set)?;
        let id = text(&set["id"])?;
        let origin = text(&set["origin"])?;
        let detail = set["sourceKind"].as_str();
        let kind = match (origin, detail) {
            ("ai", None | Some("local_template" | "ai")) => "ai_generated",
            ("news", Some("rss_summary" | "offline_template")) => "news",
            ("user_import", None | Some("user_import")) => "user_import",
            _ => return Err(Error::Invalid.into()),
        };
        check(
            !id.trim().is_empty()
                && id.len() <= 256
                && set.get("lastAttempt").is_none()
                && set.get("review").is_none(),
        )?;
        let time = timestamp(now)?;
        let ast = json!({"questions":set["questions"]}).to_string();
        let language = text(&set["language"])?.to_ascii_lowercase();
        let values = params![
            id,
            user,
            text(&set["title"])?,
            kind,
            language,
            text(&set["body"])?,
            ast,
            text(&set["topic"])?,
            set["difficulty"].as_i64().ok_or(Error::Invalid)?,
            set["sourceUrl"].as_str(),
            text(&set["sourceLabel"])?,
            detail,
            set["fetchStatus"].as_str(),
            set["publisher"].as_str(),
            time
        ];
        self.checked_write(path,user,|tx|{
            let n=tx.execute("INSERT INTO documents(id,user_id,title,source_kind,language,content,ast_json,topic,difficulty,source_url,source_publisher,source_kind_detail,fetch_status,news_publisher,created_at,updated_at)
                VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?15)
                ON CONFLICT(id) DO NOTHING",values)?;
            if n==0 && !tx.query_row("SELECT EXISTS(SELECT 1 FROM documents WHERE id=?1 AND user_id=?2 AND title=?3 AND source_kind=?4 AND language=?5 AND content=?6 AND ast_json=?7 AND topic=?8 AND difficulty=?9 AND source_url IS ?10 AND source_publisher=?11 AND source_kind_detail IS ?12 AND fetch_status IS ?13 AND news_publisher IS ?14)",&values[..14],|r|r.get::<_,bool>(0))? {
                return Err(Error::Stale);
            }
            self.passages(tx,user,None,Some(origin),Some(id))?.pop().ok_or(Error::Invalid)
        })
    }
}
