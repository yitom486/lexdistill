//! Direct HTTP requests to user-specified destinations never use proxies or
//! automatic redirects. Resolve once and connect only to the addresses checked here.
use reqwest::{redirect::Policy, ClientBuilder, Url};
use std::{net::IpAddr, time::Duration};
pub(crate) fn ensure_tls() {
    // The review-only shell can download dictionaries before the updater initializes TLS.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}
pub(crate) fn public(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(addr) => {
            let [a, b, _, _] = addr.octets();
            !addr.is_private()
                && !addr.is_loopback()
                && !addr.is_link_local()
                && !addr.is_documentation()
                && a != 0
                && a < 224
                && !(a == 100 && (64..=127).contains(&b))
                && !(a == 198 && matches!(b, 18 | 19))
                && !(a == 192 && b == 0)
        }
        IpAddr::V6(addr) => {
            let [a, b, ..] = addr.segments();
            (0x2000..0x4000).contains(&a)
                && !(a == 0x2001 && (b == 0xdb8 || b < 0x200))
                && a != 0x2002
        }
    }
}

pub(crate) async fn pin(builder: ClientBuilder, url: &Url) -> Result<ClientBuilder, String> {
    let host = url
        .host_str()
        .ok_or("缺少主机名。")?
        .trim_matches(['[', ']']);
    let port = url.port_or_known_default().ok_or("网址端口无效。")?;
    let addrs: Vec<_> = tokio::time::timeout(
        Duration::from_secs(10),
        tokio::net::lookup_host((host, port)),
    )
    .await
    .map_err(|_| "域名解析超时。")?
    .map_err(|_| "无法解析域名。")?
    .collect();
    if addrs.is_empty() || addrs.iter().any(|a| !public(a.ip())) {
        return Err("只允许访问公网地址。".into());
    }
    Ok(builder
        .no_proxy()
        .redirect(Policy::none())
        .resolve_to_addrs(host, &addrs))
}
