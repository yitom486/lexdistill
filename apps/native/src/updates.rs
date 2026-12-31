//! User-initiated checks only. No account data or learning profile is needed.
use semver::Version;
use serde::Deserialize;
use std::time::Duration;

const ENDPOINT: &str = "https://api.github.com/repos/yitom486/lexdistill/releases?per_page=30";
const INVALID: &str = "无法核对预览版信息，请稍后重试。";
const NETWORK: &str = "无法连接 GitHub，请检查网络后重试。";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    size: u64,
}

fn candidate(release: Release) -> Option<Version> {
    if release.draft || !release.prerelease {
        return None;
    }
    let version = Version::parse(release.tag_name.strip_prefix("gpui-v")?).ok()?;
    let n = version.pre.as_str().strip_prefix("preview.")?;
    if !version.build.is_empty()
        || !n.bytes().all(|b| b.is_ascii_digit())
        || n.parse::<u64>().ok()? == 0
    {
        return None;
    }
    let required = [
        format!(
            "lexdistill-native-preview_{}_amd64.deb",
            version.to_string().replace('-', "~")
        ),
        format!("LexDistill-GPUI-{version}-x64-setup.exe"),
        "SHA256SUMS".into(),
    ];
    required
        .iter()
        .all(|name| release.assets.iter().any(|a| a.name == *name && a.size > 0))
        .then_some(version)
}

fn newer(body: &[u8]) -> Result<Option<Version>, String> {
    let releases: Vec<Release> = serde_json::from_slice(body).map_err(|_| INVALID)?;
    let current = Version::parse(env!("CARGO_PKG_VERSION")).map_err(|_| INVALID)?;
    let newest = releases
        .into_iter()
        .filter_map(candidate)
        .max()
        .ok_or("最近的发布中还没有完整的 GPUI 预览包。")?;
    Ok((newest > current).then_some(newest))
}

pub fn page(version: &Version) -> String {
    format!("https://github.com/yitom486/lexdistill/releases/tag/gpui-v{version}")
}

pub async fn check() -> Result<Option<Version>, String> {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let mut response = reqwest::Client::builder()
        .user_agent(concat!("LexDistill-GPUI/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| NETWORK)?
        .get(ENDPOINT)
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if !response.status().is_success() {
        return Err(format!(
            "GitHub 返回 {}，请稍后重试。",
            response.status().as_u16()
        ));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        if body.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err(INVALID.into());
        }
        body.extend_from_slice(&chunk);
    }
    newer(&body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn release(v: &str) -> Value {
        json!({"tag_name":format!("gpui-v{v}"), "draft":false, "prerelease":true,
        "assets":[
            {"name":format!("lexdistill-native-preview_{}_amd64.deb", v.replace('-', "~")), "size":1},
            {"name":format!("LexDistill-GPUI-{v}-x64-setup.exe"), "size":1},
            {"name":"SHA256SUMS", "size":1}
        ]})
    }

    #[test]
    fn compares_preview_numbers_and_rejects_drafts_stable_or_incomplete_packages() {
        let mut draft = release("12.0.0-preview.1");
        draft["draft"] = json!(true);
        let mut stable = release("13.0.0-preview.1");
        stable["prerelease"] = json!(false);
        let mut partial = release("14.0.0-preview.1");
        partial["assets"][0]["size"] = json!(0);
        let list = [
            release("10.0.0-preview.10"),
            release("10.0.0-preview.9"),
            draft,
            stable,
            partial,
            release("15.0.0"),
            release("16.0.0-preview.1+untrusted"),
        ];
        let result = newer(&serde_json::to_vec(&list).unwrap()).unwrap().unwrap();
        assert_eq!(
            page(&result),
            "https://github.com/yitom486/lexdistill/releases/tag/gpui-v10.0.0-preview.10"
        );
    }

    #[test]
    fn no_downgrade_and_no_false_success_on_invalid_or_empty_data() {
        let list = [
            release(env!("CARGO_PKG_VERSION")),
            release("0.0.0-preview.1"),
        ];
        assert_eq!(newer(&serde_json::to_vec(&list).unwrap()).unwrap(), None);
        assert!(newer(b"[]").is_err());
        assert!(newer(b"invalid").is_err());
    }
}
