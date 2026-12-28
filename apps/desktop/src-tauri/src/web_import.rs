use crate::public_http;
use reqwest::{header, Client, Response, Url};
use std::{future::Future, net::IpAddr, time::Duration};

const MAX: usize = 5 * 1024 * 1024;
const TOO_LARGE: &str = "网页超过 5 MB。";
const INVALID: &str = "请输入不含登录信息的 HTTP 或 HTTPS 公网网址。";
const REDIRECT: &str = "网页重定向地址无效或跳转次数过多。";

pub(crate) struct Page {
    pub host: String,
    pub text: String,
    pub plain: bool,
}

async fn request(url: Url) -> Result<Response, String> {
    public_http::ensure_tls();
    let client = public_http::pin(
        Client::builder()
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(15))
            .user_agent("LexDistill/0.1 (language-learning reader; personal study)"),
        &url,
    )
    .await?
    .build()
    .map_err(|_| "网页读取器初始化失败。")?;
    client
        .get(url)
        .header(header::ACCEPT, "text/html,application/xhtml+xml,text/plain")
        .send()
        .await
        .map_err(|_| "无法连接网页服务器，请检查网络。".into())
}

pub(crate) async fn fetch(raw: &str) -> Result<Page, String> {
    tokio::time::timeout(Duration::from_secs(15), load(raw, request))
        .await
        .map_err(|_| "网页读取超时，请重试。")?
}

async fn load<F, Fut>(raw: &str, mut get: F) -> Result<Page, String>
where
    F: FnMut(Url) -> Fut,
    Fut: Future<Output = Result<Response, String>>,
{
    let mut url = Url::parse(raw.trim()).map_err(|_| INVALID)?;
    for hop in 0..=3 {
        let host = url.host_str().ok_or(INVALID)?.trim_matches(['[', ']']);
        if url.as_str().len() > 8192
            || !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port() == Some(0)
            || host.trim_end_matches('.').eq_ignore_ascii_case("localhost")
            || host
                .parse::<IpAddr>()
                .is_ok_and(|ip| !public_http::public(ip))
        {
            return Err(INVALID.into());
        }
        let mut response = get(url.clone()).await?;
        let status = response.status();
        if status.is_redirection() {
            if hop == 3 {
                return Err(REDIRECT.into());
            }
            let target = response
                .headers()
                .get(header::LOCATION)
                .and_then(|s| s.to_str().ok())
                .ok_or(REDIRECT)?;
            url = url.join(target).map_err(|_| REDIRECT)?;
            continue;
        }
        if status != reqwest::StatusCode::OK {
            return Err(format!("网页暂时不可用（HTTP {}）。", status.as_u16()));
        }
        let mime = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|s| s.to_str().ok())
            .unwrap_or_default()
            .split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        let plain = match mime.as_str() {
            "text/plain" => true,
            "text/html" | "application/xhtml+xml" => false,
            _ => return Err("只接受 HTML 网页或纯文本。".into()),
        };
        if response.content_length().is_some_and(|n| n > MAX as u64) {
            return Err(TOO_LARGE.into());
        }
        let mut data = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "网页读取中断。")? {
            if chunk.len() > MAX - data.len() {
                return Err(TOO_LARGE.into());
            }
            data.extend_from_slice(&chunk);
        }
        let text = String::from_utf8(data).map_err(|_| "网页需要使用 UTF-8 编码。")?;
        return Ok(Page {
            host: host.to_owned(),
            text,
            plain,
        });
    }
    Err(REDIRECT.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::ready;
    use tauri::http::Response as Http;
    fn reply(status: u16, kind: &str, body: Vec<u8>) -> reqwest::Response {
        Http::builder()
            .status(status)
            .header("Content-Type", kind)
            .body(body)
            .unwrap()
            .into()
    }
    fn redirect(to: &str) -> reqwest::Response {
        Http::builder()
            .status(302)
            .header("location", to)
            .body("")
            .unwrap()
            .into()
    }
    const START: &str = "https://example.org/lesson?token=never-log-me";
    #[test]
    fn private_or_credentialed_targets_are_refused_before_fetch() {
        tauri::async_runtime::block_on(async {
            for s in [
                "file:///tmp/a",
                "http://user:pass@site.test/",
                "http://127.1",
                "http://[::ffff:127.0.0.1]/",
                "http://10.1.2.3",
                "https://localhost./",
                "http://198.18.0.1",
                "http://169.254.169.254",
                "http://[::1]/",
            ] {
                let err = load(s, |_| ready(Err("must not issue request".into())))
                    .await
                    .err()
                    .unwrap();
                assert!(!err.contains("pass") && !err.contains("must not issue"));
            }
            let mut calls = 0;
            let result = load(START, |_| {
                calls += 1;
                ready(Ok(redirect("http://192.168.0.2/private")))
            })
            .await;
            assert_eq!(calls, 1);
            assert!(result.err().unwrap().contains("公网"));
            assert!(fetch("http://127.0.0.1/test").await.is_err());
        });
    }
    #[test]
    fn bounds_redirects_and_streams_and_extracts_only_from_an_accepted_response() {
        tauri::async_runtime::block_on(async {
            let mut calls = 0;
            let doc = load(START, |u| {
                calls += 1;
                ready(Ok(if calls == 1 {
                    redirect("/story")
                } else {
                    assert_eq!(u.as_str(), "https://example.org/story");
                    reply(
                        200,
                        "text/plain; charset=utf-8",
                        "A study page. ".repeat(24).into_bytes(),
                    )
                }))
            })
            .await
            .unwrap();
            assert_eq!(calls, 2);
            assert_eq!(doc.host, "example.org");
            assert!(doc.plain);
            assert!(doc.text.starts_with("A study"));
            let mut hops = 0;
            assert!(load(START, |_| {
                hops += 1;
                ready(Ok(redirect("/loop")))
            })
            .await
            .is_err());
            assert_eq!(hops, 4);
            for (status, kind, size) in [
                (200, "application/zip", 300),
                (200, "text/html", MAX + 1),
                (500, "text/html", 300),
            ] {
                let e = load(START, |_| ready(Ok(reply(status, kind, vec![b'x'; size]))))
                    .await
                    .err()
                    .unwrap();
                assert!(!e.contains("never-log-me"));
            }
        });
    }
}
