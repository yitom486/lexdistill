//! The host constructs these private, per-session addresses.
use turnforge::native::{
    ClientError as Error,
    mcp::{McpServer, McpServerHttp},
};

pub(crate) const SESSION: &str = "lexdistill-session";
fn uuid(value: &str) -> bool {
    uuid::Uuid::parse_str(value).is_ok_and(|v| v.to_string() == value)
}

pub fn descriptor(raw: &str, chapter: Option<u8>) -> Result<(String, McpServer), Error> {
    let url = url::Url::parse(raw).map_err(|_| Error::Configuration)?;
    if url.scheme() != "http"
        || !matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
        || url.port().is_none_or(|p| p == 0)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.as_str() != raw
    {
        return Err(Error::Configuration);
    }
    let parts: Vec<_> = url.path().split('/').collect();
    let name = match (chapter, parts.as_slice()) {
        (None, ["", "mcp", "session", token]) if token.strip_prefix("st-").is_some_and(uuid) => {
            SESSION.to_owned()
        }
        (Some(index), ["", "mcp", "textbook", task, "w", worker, key])
            if index < 16
                && *worker == index.to_string()
                && task.len() == 32
                && task
                    .bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
                && uuid(key) =>
        {
            format!("lexdistill-textbook-w{index}")
        }
        _ => return Err(Error::Configuration),
    };
    let server = McpServer::Http(McpServerHttp::new(name.as_str(), raw));
    Ok((name, server))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transport_and_worker_must_match_the_lease() {
        let key = uuid::Uuid::new_v4();
        let url = format!(
            "http://127.0.0.1:1234/mcp/textbook/{}/w/2/{key}",
            uuid::Uuid::new_v4().simple()
        );
        assert_eq!(
            descriptor(&url, Some(2)).unwrap().0,
            "lexdistill-textbook-w2"
        );
        assert!(descriptor(&url, Some(1)).is_err());
        assert!(descriptor(&url, None).is_err());
        let chat = format!("http://127.0.0.1:1234/mcp/session/st-{key}");
        assert!(descriptor(&chat, Some(2)).is_err());
        for bad in [
            url.replace("127.0.0.1", "example.org"),
            url.replace("127.0.0.1", "a@localhost"),
            format!("{url}?x"),
            url.replace("/2/", "/02/"),
            format!("{url}/"),
            url.replace("/textbook/", "/textbook/../textbook/"),
        ] {
            assert!(descriptor(&bad, Some(2)).is_err());
        }
    }
}
