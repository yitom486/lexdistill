pub mod scan;
use crate::{
    study::project,
    workspace::{Action, List, Route, Row},
};
use lexdistill_runtime::{curriculum, imports};
use lexdistill_storage::desktop::{cards::Language, textbooks::Request};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

pub fn lessons(path: &Path, lang: Language, selected: Option<&String>) -> Result<List, String> {
    #[derive(Deserialize)]
    struct Report {
        data: Vec<Lesson>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Lesson {
        skill_id: String,
        title: String,
        summary: String,
        sections: Vec<Section>,
        examples: Vec<Example>,
        pitfall: String,
        completed: bool,
    }
    #[derive(Deserialize)]
    struct Section {
        heading: String,
        body: Vec<String>,
    }
    #[derive(Deserialize)]
    struct Example {
        ja: String,
        reading: String,
        zh: String,
    }
    let report: Report = project(curriculum::lessons(path, lang)?)?;
    if let Some(id) = selected {
        let l = report
            .data
            .into_iter()
            .find(|l| &l.skill_id == id)
            .ok_or("课程已变化，请刷新。")?;
        let mut rows = vec![Row::new(&l.title, l.summary)];
        rows.extend(
            l.sections
                .into_iter()
                .map(|s| Row::new(s.heading, s.body.join("\n"))),
        );
        rows.extend(
            l.examples
                .into_iter()
                .map(|e| Row::new(e.ja, e.zh).note(e.reading)),
        );
        if !l.pitfall.is_empty() {
            rows.push(Row::new("易错点", l.pitfall));
        }
        if !l.completed {
            rows.push(
                Row::new("学习进度", "读完本课后可以记录学习进度。")
                    .action("完成本课", Action::FinishLesson(l.skill_id)),
            );
        }
        Ok(List::new(l.title, "本课暂无正文。", rows))
    } else {
        let mut rows: Vec<_> = report
            .data
            .into_iter()
            .map(|l| {
                Row::new(l.title, l.summary)
                    .note(if l.completed {
                        "已完成"
                    } else {
                        "待学习"
                    })
                    .action("打开课程", Action::Open(Route::Lesson(l.skill_id)))
            })
            .collect();
        if lang != Language::En {
            let title = if lang == Language::Ja {
                "假名认读"
            } else {
                "谚文认读"
            };
            rows.insert(
                0,
                Row::new(title, "回忆读音并核对，自评结果计入今日练习。")
                    .action("字母表", Action::Open(Route::Alphabet)),
            );
        }
        Ok(List::new(
            "按学习顺序浏览已安装课程",
            "没有当前语种的课程，可前往阅读练习或导入教材。",
            rows,
        ))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Title {
    document_id: String,
    title: String,
    language: String,
    revision: String,
    owned: bool,
}

fn data(path: &Path, request: Request) -> Result<Value, String> {
    let mut reply = curriculum::textbooks(path, request)?;
    if reply["userId"] != lexdistill_runtime::OWNER {
        return Err("教材与档案不符。".into());
    }
    Ok(reply["data"].take())
}

pub fn shelf(path: &Path, lang: Language) -> Result<List, String> {
    let books: Vec<Title> =
        serde_json::from_value(data(path, Request::ShelfTitles { language: lang })?)
            .map_err(|_| "书架信息无效。")?;
    let rows = books
        .into_iter()
        .map(|b| {
            Row::new(
                b.title.clone(),
                if b.owned {
                    "个人教材"
                } else {
                    "共享课程"
                },
            )
            .action("查看目录", Action::Open(Route::Directory(b)))
        })
        .collect();
    Ok(List::new(
        "按语种显示书架，打开教材后读取目录",
        "可导入 TXT、Markdown、EPUB、MOBI、AZW 或文字 PDF。扫描件请点「扫描识别」。",
        rows,
    ))
}

pub fn import(path: &Path, id: String, title: String, text: String) -> Result<String, String> {
    let request =
        project(json!({"text":text,"filename":format!("{}.txt",title.trim()),"requestId":id}))?;
    receipt(imports::text(path, request)?)
}

pub fn import_file(path: &Path, file: &Path, id: String) -> Result<String, String> {
    use lexdistill_storage::desktop::textbooks::DocumentImport;
    let book = if file
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
    {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| "无法启动 PDF 提取任务。")?;
        DocumentImport::from_pdf_file(file, id, |bytes| {
            let (_stop, cancel) = tokio::sync::watch::channel(false);
            runtime.block_on(lexdistill_runtime::pdf_worker::parse(bytes, None, cancel))
        })
    } else {
        DocumentImport::from_file(file, id)
    }
    .map_err(|e| e.to_string())?;
    receipt(imports::document(path, book)?)
}

fn receipt(result: Value) -> Result<String, String> {
    if result["userId"] != lexdistill_runtime::OWNER {
        return Err("教材回执与当前档案不符。".into());
    }
    let language = result["data"]["language"]
        .as_str()
        .ok_or("请在书架中核对导入结果。")?;
    let label = match language {
        "ja" => "日语",
        "en" => "英语",
        "ko" => "韩语",
        _ => return Err("教材回执缺少有效的语种，请核对书架。".into()),
    };
    Ok(format!("已保存至{label}书架"))
}

#[derive(Deserialize)]
struct Node {
    id: String,
    title: String,
}

fn nodes(path: &Path, lang: Language, book: &Title) -> Result<Vec<Node>, String> {
    let mut dir = data(
        path,
        Request::ShelfDirectory {
            document_id: book.document_id.clone(),
        },
    )?;
    let selected: Title = project(&dir)?;
    let code = match lang {
        Language::En => "EN",
        Language::Ja => "JA",
        Language::Ko => "KO",
    };
    if &selected != book || selected.language != code {
        return Err("教材或所属语种已变化，请重新打开书架。".into());
    }
    serde_json::from_value(dir["nodes"].take()).map_err(|_| "无法读取教材章节。".into())
}

pub fn directory(path: &Path, lang: Language, book: &Title) -> Result<List, String> {
    let rows = nodes(path, lang, book)?
        .into_iter()
        .enumerate()
        .map(|(i, n)| {
            Row::new(n.title, format!("第 {} 节", i + 1))
                .action("阅读", Action::Open(Route::Chapter(book.clone(), n.id)))
        })
        .collect();
    Ok(List::new(&book.title, "暂无可读章节。", rows))
}

pub fn chapter(path: &Path, lang: Language, book: &Title, id: &str) -> Result<List, String> {
    let node = nodes(path, lang, book)?
        .into_iter()
        .find(|n| n.id == id)
        .ok_or("章节已变化，请刷新。")?;
    let result = data(
        path,
        Request::ReadLesson {
            document_id: book.document_id.clone(),
            node_id: id.into(),
        },
    )?;
    let doc = &result["document"];
    if result["nodeId"] != id || doc["id"] != book.document_id || doc["owned"] != book.owned {
        return Err("教材归属或章节不匹配，请重新打开。".into());
    }
    let mut rows = vec![];
    match doc["kind"].as_str() {
        Some("legacy") => {
            let lesson = &doc["ast"]["lessons"][0];
            if lesson["id"] != id || doc["ast"]["language"] != book.language {
                return Err("章节与当前语种不匹配。".into());
            }
            for d in array(&lesson["dialogues"]) {
                rows.push(
                    Row::new(text(d, "speaker"), text(d, "japanese")).note(text(d, "chinese")),
                );
            }
            for v in array(&lesson["vocabularies"]) {
                rows.push(Row::new(text(v, "word"), text(v, "meaning")).note(text(v, "reading")));
            }
        }
        Some("stored") => {
            if !text(doc, "language").eq_ignore_ascii_case(&book.language) {
                return Err("教材语种已变化。".into());
            }
            for kind in ["articles", "sentences", "materials"] {
                for p in array(&doc[kind]) {
                    if p["chapterId"] != id {
                        return Err("段落与章节不匹配。".into());
                    }
                    let heading = p["title"]
                        .as_str()
                        .or_else(|| p["speaker"].as_str())
                        .unwrap_or("课文");
                    rows.push(Row::new(heading, text(p, "text")).note(text(p, "translation")));
                }
            }
            for v in array(&doc["vocabulary"]) {
                rows.push(
                    Row::new(text(&v["global"], "word"), text(&v["local"], "meaning"))
                        .note(text(&v["global"], "reading")),
                );
            }
        }
        _ => return Err("暂时无法识别这本教材的格式。".into()),
    }
    Ok(List::new(
        format!("{}   /   {}", book.title, node.title),
        "本章暂无可显示的段落和词语。",
        rows,
    ))
}
fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}
fn array(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paste_then_open_the_right_language_and_revision() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("study.db");
        crate::profile::load(&db, Some(Language::En)).unwrap();
        let id = crate::workspace::new_id();
        for _ in 0..2 {
            import(
                &db,
                id.clone(),
                "A short book".into(),
                "In spring, we walk to the library. Every book tells a story.".into(),
            )
            .unwrap();
        }
        let entries = shelf(&db, Language::En).unwrap().rows;
        assert_eq!(
            entries.iter().filter(|r| r.title == "A short book").count(),
            1
        );
        let row = entries
            .into_iter()
            .find(|r| r.title == "A short book")
            .unwrap();
        let Some((_, Action::Open(Route::Directory(mut book)))) = row.actions.into_iter().next()
        else {
            panic!()
        };
        assert!(directory(&db, Language::Ja, &book).is_err());
        let node = nodes(&db, Language::En, &book).unwrap().remove(0);
        let loaded = chapter(&db, Language::En, &book, &node.id).unwrap();
        assert!(loaded.rows[0].detail.contains("library"));
        book.revision.push('x');
        assert!(directory(&db, Language::En, &book).is_err());
    }
}
