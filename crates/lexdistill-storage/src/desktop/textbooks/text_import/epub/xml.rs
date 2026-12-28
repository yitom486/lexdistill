use super::{Result, archive::resolve, invalid};
use roxmltree::{Document, Node, ParsingOptions};
use std::collections::HashMap;

pub(super) fn parse(raw: &str) -> Result<Document<'_>> {
    // EPUB 2 commonly has a public DOCTYPE. Never load an external DTD or accept
    // custom entities, including internal subsets.
    if raw.contains("<!ENTITY") {
        return Err(invalid("EPUB 不支持自定义 XML 实体。"));
    }
    let doc = Document::parse_with_options(
        raw,
        ParsingOptions {
            allow_dtd: true,
            nodes_limit: 150_000,
            entity_resolver: None,
        },
    )
    .map_err(|_| invalid("EPUB XML 结构无效，请检查目录和章节。"))?;
    if doc.descendants().any(|n| n.ancestors().nth(64).is_some()) {
        return Err(invalid("EPUB XML 嵌套过深。"));
    }
    Ok(doc)
}

fn inline(n: Node<'_, '_>) -> String {
    let raw: String = n
        .descendants()
        .filter(|c| c.is_text())
        .filter_map(|c| c.text())
        .collect();
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn child<'a, 'b>(n: Node<'a, 'b>, tag: &str) -> Option<Node<'a, 'b>> {
    n.children().find(|x| x.has_tag_name(tag))
}

pub(super) struct Package {
    pub title: String,
    pub chapters: Vec<String>,
    pub ncx: Option<String>,
    pub nav: Option<String>,
}

fn skip(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or_default();
    matches!(
        name.split(['.', '_', '-'])
            .next()
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "cover" | "nav" | "toc" | "contents"
    )
}

pub(super) fn package(xml: &str, base: &str) -> Result<Package> {
    let doc = parse(xml)?;
    let root = doc.root_element();
    let missing = || invalid("EPUB 清单或阅读顺序缺失。");
    let metadata = child(root, "metadata");
    let title = metadata
        .and_then(|m| child(m, "title"))
        .map(inline)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "未命名电子书".into());
    let mut files = HashMap::new();
    let mut ncx = None;
    let mut nav = None;
    let spine = child(root, "spine").ok_or_else(missing)?;
    for e in child(root, "manifest")
        .ok_or_else(missing)?
        .children()
        .filter(|n| n.has_tag_name("item"))
    {
        let id = e.attribute("id").ok_or_else(missing)?;
        let href = e.attribute("href").ok_or_else(missing)?;
        let kind = e.attribute("media-type").unwrap_or_default();
        if files.insert(id, (href, kind)).is_some() || files.len() > 10_000 {
            return Err(invalid("EPUB 清单过大或编号重复。"));
        }
        if kind == "application/x-dtbncx+xml"
            && (ncx.is_none() || spine.attribute("toc") == Some(id))
        {
            ncx = Some(resolve(base, href)?);
        }
        if e.attribute("properties")
            .is_some_and(|p| p.split_whitespace().any(|s| s == "nav"))
        {
            nav = Some(resolve(base, href)?);
        }
    }
    let mut chapters = vec![];
    for e in spine.children().filter(|n| n.has_tag_name("itemref")) {
        if e.attribute("linear")
            .is_some_and(|v| v.eq_ignore_ascii_case("no"))
        {
            continue;
        }
        let &(href, kind) = files
            .get(e.attribute("idref").ok_or_else(missing)?)
            .ok_or_else(missing)?;
        let path = resolve(base, href)?;
        if Some(&path) == nav.as_ref() || skip(&path) || kind.starts_with("image/") {
            continue;
        }
        if !matches!(kind, "" | "application/xhtml+xml" | "text/html") {
            return Err(invalid("EPUB 含不支持的章节类型。"));
        }
        if chapters.len() >= 200 {
            return Err(invalid("EPUB 超过 200 个章节文件，请分册导入。"));
        }
        chapters.push(path);
    }
    Ok(Package {
        title,
        chapters,
        ncx,
        nav,
    })
}

pub(super) fn labels(xml: &str, base: &str, ncx: bool) -> Result<HashMap<String, String>> {
    let doc = parse(xml)?;
    let root = doc.descendants().find(|n| {
        if ncx {
            n.has_tag_name("navMap")
        } else {
            n.has_tag_name("nav")
                && n.attributes()
                    .any(|a| a.name() == "type" && a.value().split_whitespace().any(|s| s == "toc"))
        }
    });
    let Some(root) = root else {
        return Ok(HashMap::new());
    };
    let mut best = HashMap::new();
    for n in root.descendants() {
        let (Some(label), Some(href)) = (if ncx && n.has_tag_name("navPoint") {
            (
                child(n, "navLabel"),
                child(n, "content").and_then(|c| c.attribute("src")),
            )
        } else if !ncx && n.has_tag_name("a") {
            (Some(n), n.attribute("href"))
        } else {
            continue;
        }) else {
            continue;
        };
        if href.starts_with('#') {
            continue;
        }
        let path = resolve(base, href)?;
        let rank = (href.contains('#'), n.ancestors().count());
        if best.get(&path).is_some_and(|(r, _)| *r <= rank) {
            continue;
        }
        let text = inline(label);
        if !text.is_empty() {
            best.insert(path, (rank, text));
        }
    }
    Ok(best.into_iter().map(|(p, (_, s))| (p, s)).collect())
}

fn render(node: Node<'_, '_>, out: &mut String) {
    if node.is_text() {
        out.push_str(node.text().unwrap_or_default());
        return;
    }
    let tag = node.tag_name().name();
    match tag {
        "head" | "script" | "style" | "nav" | "svg" | "noscript" | "template" => return,
        "br" => out.push('\n'),
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
            out.push('\n');
            out.push_str(&"#".repeat((tag.as_bytes()[1] - b'0') as usize));
            out.push(' ');
        }
        _ => {}
    }
    for c in node.children() {
        render(c, out);
    }
    if matches!(
        tag,
        "p" | "div" | "section" | "article" | "li" | "tr" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
    ) {
        out.push('\n');
    }
}

pub(super) fn markdown(xml: &str, label: Option<&String>) -> Result<String> {
    let doc = parse(xml)?;
    let mut raw = String::new();
    render(doc.root_element(), &mut raw);
    let mut text = String::new();
    for line in raw.lines() {
        let mut words = line.split_whitespace();
        let Some(first) = words.next() else { continue };
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(first);
        for word in words {
            text.push(' ');
            text.push_str(word);
        }
    }
    if !text.is_empty()
        && let Some(label) = label
        && !text.lines().any(|l| l.starts_with("# "))
    {
        text = format!("# {label}\n\n{text}");
    }
    Ok(text)
}
