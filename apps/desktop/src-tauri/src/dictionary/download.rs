use super::commands::MAX;
use reqwest::{redirect::Policy, Client, Url};
use std::time::Duration;

pub(super) async fn fetch(raw: &str, custom: bool) -> Result<Vec<u8>, String> {
    let url = Url::parse(raw).map_err(|_| "词典下载链接格式无效。")?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("请选择不含登录信息的 HTTP 或 HTTPS 词典直链。".into());
    }
    crate::public_http::ensure_tls();
    let mut builder = Client::builder()
        .timeout(Duration::from_secs(180))
        .connect_timeout(Duration::from_secs(15))
        .user_agent("LexDistill-Dictionary");
    // User-provided links are direct downloads. Pin the vetted addresses for this request.
    if custom {
        builder = crate::public_http::pin(builder, &url).await?;
    } else {
        builder = builder.redirect(Policy::limited(5));
    }
    let mut response = builder
        .build()
        .map_err(|_| "无法初始化下载。")?
        .get(url)
        .send()
        .await
        .map_err(|_| "无法连接词典服务器。")?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(format!(
            "词典下载失败（HTTP {}）。",
            response.status().as_u16()
        ));
    }
    if response.content_length().is_some_and(|n| n > MAX as u64) {
        return Err("词典包超过 500 MB。".into());
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "词典下载中断。")? {
        if chunk.len() > MAX - data.len() {
            return Err("词典包超过 500 MB。".into());
        }
        data.extend_from_slice(&chunk);
    }
    if data.is_empty() {
        return Err("下载的词典为空。".into());
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::fetch;

    #[test]
    fn download_without_updater_rejects_private_custom_sources() {
        tauri::async_runtime::block_on(async {
            let local = "http://127.0.0.1:0/bank";
            assert!(fetch(local, true).await.unwrap_err().contains("公网"));
            // Building the client must work before any updater check. Port 0 cannot serve HTTP.
            assert!(fetch(local, false).await.unwrap_err().contains("无法连接"));
        });
    }
}
