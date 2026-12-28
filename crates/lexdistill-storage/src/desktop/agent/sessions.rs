use super::*;
use std::collections::HashSet;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Header {
    id: String,
    user_id: String,
    lane: String,
    archived: bool,
    title: String,
    preview: String,
    created_at: i64,
    updated_at: i64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Scope {
    id: String,
    user_id: String,
    lane: String,
    archived: bool,
    updated_at: i64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Turn {
    role: Role,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Role {
    User,
    Assistant,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Item {
    id: String,
    message: String,
}
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Command {
    Items {
        turns: Vec<Turn>,
        limit: usize,
    },
    Rename {
        title: String,
    },
    Archive,
    Queue {
        items: Vec<Item>,
        limit: usize,
    },
    Enqueue {
        size: usize,
        message: String,
    },
    Remove {
        items: Vec<Item>,
        queued_id: String,
    },
    Select {
        items: Vec<Item>,
        queued_id: Option<String>,
    },
}

fn visible(id: &str, who: &str, lane: &str, archived: bool, owner: &str) -> bool {
    !archived && who == owner && lane == "coach" && !id.trim().is_empty() && id.len() <= 1024
}

pub(super) fn list(
    mut entries: Vec<Header>,
    owner: &str,
    limit: usize,
    search: Option<&str>,
    cursor: Option<&str>,
) -> Result<Value, Error> {
    let needle = search.unwrap_or_default().trim().to_lowercase();
    if entries.len() > 100 || needle.len() > 2048 {
        return Err(Error::Invalid);
    }
    entries.retain(|s| {
        visible(&s.id, &s.user_id, &s.lane, s.archived, owner)
            && (needle.is_empty()
                || s.title.to_lowercase().contains(&needle)
                || s.preview.to_lowercase().contains(&needle))
    });
    let mut ids = HashSet::new();
    if entries
        .iter()
        .any(|v| !ids.insert(&v.id) || v.created_at < 0 || v.updated_at < 0)
    {
        return Err(Error::Invalid);
    }
    entries.sort_by_key(|r| std::cmp::Reverse(r.updated_at));
    let start = if let Some(id) = cursor {
        entries
            .iter()
            .position(|v| v.id == id)
            .ok_or(Error::Stale)?
            + 1
    } else {
        0
    };
    let end = (start + limit.min(100)).min(entries.len());
    let next = if end > start && end < entries.len() {
        Some(&entries[end - 1].id)
    } else {
        None
    };
    let sessions=entries[start..end].iter().map(|s|json!({"id":s.id,"name":s.title,"preview":s.preview,"createdAt":s.created_at,"updatedAt":s.updated_at,"ephemeral":false})).collect::<Vec<_>>();
    Ok(json!({"sessions":sessions,"nextCursor":next}))
}

// Old clients count UTF-16 units. Keep a whole code point at the boundary.
fn clip(s: &str, max: usize) -> Result<String, Error> {
    let text = s.trim();
    if text.is_empty() {
        return Err(Error::Invalid);
    }
    let mut units = 0;
    for (i, c) in text.char_indices() {
        units += c.len_utf16();
        if units > max {
            return Ok(format!("{}…", &text[..i]));
        }
    }
    Ok(text.into())
}

fn queue(items: &[Item]) -> Result<(), Error> {
    let mut ids = HashSet::new();
    if items.len() > 20
        || items.iter().any(|i| {
            i.id.is_empty()
                || !ids.insert(&i.id)
                || i.message.trim().is_empty()
                || i.message.encode_utf16().count() > 4001
        })
    {
        return Err(Error::Invalid);
    }
    Ok(())
}

fn choose(items: Vec<Item>, id: Option<String>, kind: &str) -> Result<Value, Error> {
    queue(&items)?;
    let found = items
        .into_iter()
        .find(|i| id.as_ref().is_none_or(|v| v == &i.id))
        .ok_or(Error::Stale)?;
    Ok(json!({"kind":kind,"id":found.id,"text":found.message}))
}
impl Scope {
    pub(super) fn decide(self, owner: &str, cmd: Command) -> Result<Value, Error> {
        if !visible(&self.id, &self.user_id, &self.lane, self.archived, owner) {
            return Err(Error::NotFound);
        }
        let result = match cmd {
            Command::Items { turns, limit } => {
                if turns.len() > 100 {
                    return Err(Error::Invalid);
                }
                let start = turns.len().saturating_sub(limit);
                let items = turns
                    .into_iter()
                    .skip(start)
                    .enumerate()
                    .map(|(i, t)| {
                        let role = match t.role {
                            Role::User => "user_message",
                            Role::Assistant => "assistant_message",
                        };
                        json!({"turnId":format!("{}:t{i}",self.id),"type":role})
                    })
                    .collect::<Vec<_>>();
                json!({"kind":"items","items":items,"nextCursor":null})
            }
            Command::Rename { title } => json!({"kind":"rename","name":clip(&title,512)?}),
            Command::Archive => json!({"kind":"archive"}),
            Command::Enqueue { size, message } => {
                if size >= 20 {
                    json!({"kind":"enqueue","full":true})
                } else {
                    json!({"kind":"enqueue","text":clip(&message,4000)?})
                }
            }
            Command::Queue { items, limit } => {
                queue(&items)?;
                let out = items
                    .into_iter()
                    .take(limit)
                    .map(|i| json!({"id":i.id,"text":i.message,"clientUserMessageId":""}))
                    .collect::<Vec<_>>();
                json!({"kind":"queue","items":out})
            }
            Command::Select { items, queued_id } => choose(items, queued_id, "select")?,
            Command::Remove { items, queued_id } => choose(items, Some(queued_id), "remove")?,
        };
        Ok(json!({"sessionId":self.id,"updatedAt":self.updated_at,"result":result}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scope_and_exact_queue_identity() {
        let req = |owner: &str, command: Value| {
            let s: Scope = serde_json::from_value(
                json!({"id":"t","userId":"me","lane":"coach","archived":false,"updatedAt":42}),
            )
            .unwrap();
            s.decide(owner, serde_json::from_value(command).unwrap())
        };
        assert!(req("other", json!({"kind":"archive"})).is_err());
        let items = json!([{"id":"a","message":"first"},{"id":"b","message":"next"}]);
        let select = |id: &str| req("me", json!({"kind":"select","queuedId":id,"items":items}));
        assert!(select("lost").is_err());
        assert_eq!(select("b").unwrap()["result"]["text"], "next");
        assert_eq!(clip("ab👍c", 3).unwrap(), "ab…");
        assert_eq!(clip("ab👍", 4).unwrap(), "ab👍");
        assert_eq!(
            req("me", json!({"kind":"enqueue","size":20,"message":"more"})).unwrap()["result"]["full"],
            true
        );
    }
    #[test]
    fn owner_and_lane_filter_precede_cursor_limit() {
        let row = |id: &str, lane: &str, user: &str, updated: i64| json!({"id":id,"lane":lane,"userId":user,"preview":"Book","title":"ABC","archived":false,"createdAt":0,"updatedAt":updated});
        let entries = || {
            serde_json::from_value(json!([
                row("x", "coach", "other", 99),
                row("l", "learning", "me", 90),
                row("a", "coach", "me", 5),
                row("b", "coach", "me", 6)
            ]))
            .unwrap()
        };
        let first = list(entries(), "me", 1, Some("ab"), None).unwrap();
        assert_eq!(first["sessions"][0]["id"], "b");
        assert_eq!(first["nextCursor"], "b");
        assert_eq!(
            list(entries(), "me", 1, None, Some("b")).unwrap()["sessions"][0]["id"],
            "a"
        );
    }
}
