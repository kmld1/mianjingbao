//! 网络与地址安全：HTTPS 强制、SSRF 防护、重定向禁用、DNS 固定。
//!
//! - 云端只允许 https。
//! - 本地只允许 loopback/私网 literal；`localhost` 归一为 `127.0.0.1`。
//! - 禁止 URL 内凭证、fragment 与凭证类查询参数。
//! - DNS 解析后校验所有地址，并把选中的 IP 固定到 reqwest Client，防止 DNS rebinding。
//! - 禁止代理（本机 shell 可能设置 HTTP 代理，导致本地模型请求被劫持）。

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use reqwest::Url;
use reqwest::redirect::Policy;
use tokio::net::lookup_host;

use super::errors::{AiError, AiErrorCode, AiResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UrlScope {
    Local,
    Cloud,
}

const CREDENTIAL_QUERY_KEYS: [&str; 8] = [
    "apikey",
    "api_key",
    "key",
    "token",
    "secret",
    "password",
    "access_token",
    "auth",
];

pub fn on_device(url: &Url) -> bool {
    url.host_str()
        .and_then(|host| host.trim_matches(['[', ']']).parse::<IpAddr>().ok())
        .is_some_and(|ip| ip.is_loopback())
}

pub fn validate_base_url(raw: &str, scope: UrlScope) -> AiResult<Url> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err(
            AiError::new(AiErrorCode::NotConfigured).with_message("模型 Base URL 不能为空。")
        );
    }
    let mut url = Url::parse(raw).map_err(|_| {
        AiError::new(AiErrorCode::NotConfigured).with_message("模型 Base URL 格式无效。")
    })?;
    match url.scheme() {
        "https" => {}
        "http" if scope == UrlScope::Local => {}
        "http" => {
            return Err(
                AiError::new(AiErrorCode::NotConfigured).with_message("云端模型必须使用 HTTPS。")
            );
        }
        _ => {
            return Err(AiError::new(AiErrorCode::NotConfigured)
                .with_message("模型 Base URL 只支持 http/https。"));
        }
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AiError::new(AiErrorCode::NotConfigured)
            .with_message("Base URL 不得包含用户名或密码。"));
    }
    if url.fragment().is_some() {
        return Err(
            AiError::new(AiErrorCode::NotConfigured).with_message("Base URL 不得包含 #fragment。")
        );
    }
    if url.query_pairs().any(|(key, _)| {
        CREDENTIAL_QUERY_KEYS
            .iter()
            .any(|name| key.eq_ignore_ascii_case(name))
    }) {
        return Err(AiError::new(AiErrorCode::NotConfigured)
            .with_message("Base URL 不得在查询参数中携带凭证。"));
    }
    let host = url
        .host_str()
        .ok_or_else(|| {
            AiError::new(AiErrorCode::NotConfigured).with_message("Base URL 缺少主机名。")
        })?
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    match scope {
        UrlScope::Local => {
            if host.eq_ignore_ascii_case("localhost") {
                url.set_host(Some("127.0.0.1")).map_err(|_| {
                    AiError::new(AiErrorCode::NotConfigured)
                        .with_message("本地 Base URL 无法归一化。")
                })?;
            } else {
                let ip: IpAddr = host.parse().map_err(|_| {
                    AiError::new(AiErrorCode::NotConfigured).with_message(
                        "本地模型只允许 localhost 或字面私网 IP；不允许域名或公网地址。",
                    )
                })?;
                if !is_private_or_local(&ip) {
                    return Err(AiError::new(AiErrorCode::NotConfigured)
                        .with_message("本地模型只允许回环或私网地址。"));
                }
            }
        }
        UrlScope::Cloud => {
            if let Ok(ip) = host.parse::<IpAddr>()
                && is_private_or_local(&ip)
            {
                return Err(AiError::new(AiErrorCode::NotConfigured)
                    .with_message("云端模型不允许指向回环或私网地址。"));
            }
        }
    }
    Ok(url)
}

pub fn is_private_or_local(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => is_private_v4(ip),
        IpAddr::V6(ip) => is_private_v6(ip),
    }
}

fn is_private_v4(ip: &Ipv4Addr) -> bool {
    let octets = ip.octets();
    ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || (octets[0] == 100 && (64..=127).contains(&octets[1]))
        || (octets[0] == 192 && octets[1] == 0 && octets[2] == 0)
        || (octets[0] == 198 && (18..=19).contains(&octets[1]))
}

fn is_private_v6(ip: &Ipv6Addr) -> bool {
    ip.to_ipv4_mapped()
        .is_some_and(|mapped| is_private_v4(&mapped))
        || ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_unique_local()
        || ip.is_unicast_link_local()
        || ip.is_multicast()
}

pub fn validate_resolved_ips(scope: UrlScope, ips: &[IpAddr]) -> AiResult<()> {
    if ips.is_empty() {
        return Err(
            AiError::new(AiErrorCode::ProviderUnreachable).with_message("模型服务地址无法解析。")
        );
    }
    match scope {
        UrlScope::Local => {
            if ips.iter().any(|ip| !is_private_or_local(ip)) {
                return Err(AiError::new(AiErrorCode::NotConfigured)
                    .with_message("本地模型解析到了非私网地址，已拒绝。"));
            }
        }
        UrlScope::Cloud => {
            if ips.iter().any(is_private_or_local) {
                return Err(AiError::new(AiErrorCode::NotConfigured)
                    .with_message("云端模型解析到了回环/私网地址，已拒绝。"));
            }
        }
    }
    Ok(())
}

/// 解析并固定地址。返回 (host, 第一个地址)。
pub async fn resolve_and_pin(url: &Url, scope: UrlScope) -> AiResult<(String, SocketAddr)> {
    let host = url
        .host_str()
        .ok_or_else(|| AiError::new(AiErrorCode::NotConfigured).with_message("缺少主机名。"))?
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    let port = url
        .port_or_known_default()
        .ok_or_else(|| AiError::new(AiErrorCode::NotConfigured).with_message("无法确定端口。"))?;
    if let Ok(ip) = host.parse::<IpAddr>() {
        let ips = [ip];
        validate_resolved_ips(scope, &ips)?;
        return Ok((host, SocketAddr::new(ip, port)));
    }
    let addrs: Vec<SocketAddr> = lookup_host((host.as_str(), port))
        .await
        .map_err(|_| {
            AiError::new(AiErrorCode::ProviderUnreachable).with_message("无法解析模型服务地址。")
        })?
        .collect();
    let ips: Vec<IpAddr> = addrs.iter().map(|addr| addr.ip()).collect();
    validate_resolved_ips(scope, &ips)?;
    let first = *addrs.first().ok_or_else(|| {
        AiError::new(AiErrorCode::ProviderUnreachable).with_message("模型服务地址为空。")
    })?;
    Ok((host, first))
}

pub async fn build_client(
    url: &Url,
    scope: UrlScope,
    timeout: Duration,
) -> AiResult<reqwest::Client> {
    let (host, addr) = tokio::time::timeout(timeout, resolve_and_pin(url, scope))
        .await
        .map_err(|_| AiError::new(AiErrorCode::Timeout))??;
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(timeout)
        .connect_timeout(Duration::from_secs(10))
        .user_agent("MianJingBao/0.1");
    if host.parse::<IpAddr>().is_err() {
        builder = builder.resolve(&host, addr);
    }
    builder.build().map_err(|_| {
        AiError::new(AiErrorCode::ProviderError).with_message("无法初始化模型网络客户端。")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_local_loopback_and_normalizes_localhost() {
        let url = validate_base_url("http://127.0.0.1:11434/v1", UrlScope::Local).unwrap();
        assert_eq!(url.host_str(), Some("127.0.0.1"));
        let url = validate_base_url("http://localhost:1234/v1", UrlScope::Local).unwrap();
        assert_eq!(url.host_str(), Some("127.0.0.1"));
        assert!(validate_base_url("http://10.0.0.2:8000/v1", UrlScope::Local).is_ok());
        assert!(validate_base_url("http://[::1]:8000/v1", UrlScope::Local).is_ok());
    }

    #[test]
    fn local_scope_rejects_domains_and_public_ips() {
        assert!(validate_base_url("http://example.com/v1", UrlScope::Local).is_err());
        assert!(validate_base_url("http://8.8.8.8/v1", UrlScope::Local).is_err());
    }

    #[test]
    fn cloud_scope_requires_https_and_public_host() {
        assert!(validate_base_url("https://api.openai.com/v1", UrlScope::Cloud).is_ok());
        assert!(validate_base_url("http://api.openai.com/v1", UrlScope::Cloud).is_err());
        assert!(validate_base_url("https://127.0.0.1/v1", UrlScope::Cloud).is_err());
        assert!(validate_base_url("https://192.168.1.5/v1", UrlScope::Cloud).is_err());
        assert!(validate_base_url("https://10.0.0.1/v1", UrlScope::Cloud).is_err());
    }

    #[test]
    fn rejects_credentials_fragments_and_credential_query() {
        assert!(
            validate_base_url("https://user:pass@api.example.com/v1", UrlScope::Cloud).is_err()
        );
        assert!(validate_base_url("https://api.example.com/v1#frag", UrlScope::Cloud).is_err());
        assert!(
            validate_base_url("https://api.example.com/v1?api_key=sk-x", UrlScope::Cloud).is_err()
        );
        assert!(validate_base_url("https://api.example.com/v1?token=x", UrlScope::Cloud).is_err());
        assert!(validate_base_url("file:///etc/passwd", UrlScope::Cloud).is_err());
        assert!(validate_base_url("ftp://example.com", UrlScope::Cloud).is_err());
    }

    #[test]
    fn resolved_ip_policy_blocks_private_cloud_and_public_local() {
        let public = [IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8))];
        let private = [IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10))];
        assert!(validate_resolved_ips(UrlScope::Cloud, &public).is_ok());
        assert!(validate_resolved_ips(UrlScope::Cloud, &private).is_err());
        assert!(validate_resolved_ips(UrlScope::Local, &private).is_ok());
        assert!(validate_resolved_ips(UrlScope::Local, &public).is_err());
        assert!(validate_resolved_ips(UrlScope::Local, &[]).is_err());
    }

    #[test]
    fn private_ip_classification_covers_common_ranges() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.1.1",
            "100.64.0.1",
            "::1",
            "fc00::1",
            "fe80::1",
        ] {
            assert!(is_private_or_local(&ip.parse().unwrap()), "{ip}");
        }
        for ip in ["8.8.8.8", "1.1.1.1", "2001:4860:4860::8888"] {
            assert!(!is_private_or_local(&ip.parse().unwrap()), "{ip}");
        }
    }
}
