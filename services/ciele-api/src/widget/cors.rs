//! `widgetCors` from `apps/web/src/lib/widget-db.ts`, header for header.

use axum::http::HeaderMap;
use serde_json::Value;

use crate::js::js_trim;

/// The three CORS headers every widget response carries.
pub type Cors = [(&'static str, String); 3];

pub fn origin(headers: &HeaderMap) -> Option<&str> {
    headers.get("origin").and_then(|value| value.to_str().ok())
}

/// `allowedDomainHost` in `packages/core/src/allowed-domains.ts`: one entry of
/// the list as the host name it names. A Publication is an immutable snapshot,
/// so a list frozen before the write side normalised still holds what was
/// typed: a scheme, a path, a port, capital letters or a `*.` prefix.
pub fn allowed_domain_host(entry: &str) -> Option<String> {
    let entry = js_trim(entry);
    let bare = strip_scheme(entry);
    let bare = bare.strip_prefix("*.").unwrap_or(bare);
    let url = url::Url::parse(&format!("https://{bare}")).ok()?;
    let host = url.host_str()?;
    is_host_name(host).then(|| host.to_owned())
}

/// `/^[a-z][a-z0-9+.-]*:\/\//i`, removed.
fn strip_scheme(entry: &str) -> &str {
    let Some((scheme, rest)) = entry.split_once("://") else {
        return entry;
    };
    let mut chars = scheme.chars();
    let named = chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'));
    if named { rest } else { entry }
}

/// `/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/` with no empty label.
fn is_host_name(host: &str) -> bool {
    let edge = |c: Option<char>| c.is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
    edge(host.chars().next())
        && edge(host.chars().last())
        && host
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '-'))
        && !host.contains("..")
}

/// `allowsEveryWebsite`: the list is empty, or holds only blank entries. The
/// write side drops a blank entry, so a Publication frozen before it did must
/// not read `[""]` as a list that no website is in.
fn allows_every_website(allowed_domains: &[Value]) -> bool {
    allowed_domains
        .iter()
        .all(|entry| entry.as_str().is_some_and(|text| js_trim(text).is_empty()))
}

/// `originAllowed`: an empty list covers every address. Otherwise the
/// address's host must be a listed host name or a subdomain of one, and an
/// entry that names no host covers nothing.
pub fn origin_allowed(origin: &str, allowed_domains: &[Value]) -> bool {
    if allows_every_website(allowed_domains) {
        return true;
    }
    let Ok(url) = url::Url::parse(origin) else {
        return false;
    };
    let host = url.host_str().unwrap_or("");
    allowed_domains.iter().any(|entry| {
        entry
            .as_str()
            .and_then(allowed_domain_host)
            .is_some_and(|domain| host == domain || host.ends_with(&format!(".{domain}")))
    })
}

/// `widgetOriginPermitted` in `apps/web/src/lib/widget-db.ts`: a request from
/// another website that the allowed domains do not cover is refused before
/// its route runs. No `Origin` is not a browser on another website, and the
/// Widget's own requests are same-origin: the browser says so in
/// `Sec-Fetch-Site`, and the origin's host is the one the request was sent to
/// (`Host`, or `X-Forwarded-Host` when the web app rewrote it here).
pub fn origin_permitted(headers: &HeaderMap, allowed_domains: &[Value]) -> bool {
    if allows_every_website(allowed_domains) {
        return true;
    }
    let Some(origin) = headers.get("origin") else {
        return true;
    };
    let text = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    if text("sec-fetch-site") == Some("same-origin") {
        return true;
    }
    // A header that is not text names no origin this can read: `Headers.get`
    // would hand JavaScript its bytes, and no listed host matches them.
    let Ok(origin) = origin.to_str() else {
        return false;
    };
    if let Some(own) = address_host(origin)
        && (text("host") == Some(own.as_str()) || text("x-forwarded-host") == Some(own.as_str()))
    {
        return true;
    }
    origin_allowed(origin, allowed_domains)
}

/// `new URL(address).host`: the host, with the port when it is not the scheme's own.
fn address_host(address: &str) -> Option<String> {
    let url = url::Url::parse(address).ok()?;
    let host = url.host_str()?;
    Some(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    })
}

/// An empty allow-list allows every origin and echoes it (`*` without one).
/// Otherwise the Origin's hostname must be a listed domain or a subdomain of
/// one; a refused origin gets the literal `null`.
pub fn widget_cors(origin: Option<&str>, allowed_domains: &[Value]) -> Cors {
    let allowed = allows_every_website(allowed_domains)
        || origin.is_some_and(|origin| origin_allowed(origin, allowed_domains));
    [
        (
            "access-control-allow-origin",
            if allowed {
                origin.unwrap_or("*").to_owned()
            } else {
                "null".to_owned()
            },
        ),
        (
            "access-control-allow-methods",
            "GET, POST, DELETE, OPTIONS".to_owned(),
        ),
        ("access-control-allow-headers", "Content-Type".to_owned()),
    ]
}

/// `publication.config.assistant.allowedDomains`, `[]` when absent.
pub fn allowed_domains(assistant: &Value) -> &[Value] {
    assistant
        .get("allowedDomains")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn allow_origin(origin: Option<&str>, domains: Value) -> String {
        let domains = domains.as_array().unwrap().clone();
        widget_cors(origin, &domains)[0].1.clone()
    }

    #[test]
    fn an_empty_list_echoes_the_origin_or_answers_star() {
        assert_eq!(
            allow_origin(Some("https://a.test"), json!([])),
            "https://a.test"
        );
        assert_eq!(allow_origin(None, json!([])), "*");
    }

    #[test]
    fn a_listed_domain_and_its_subdomains_pass() {
        let list = json!(["school.edu"]);
        assert_eq!(
            allow_origin(Some("https://school.edu"), list.clone()),
            "https://school.edu"
        );
        assert_eq!(
            allow_origin(Some("https://www.school.edu:8443"), list.clone()),
            "https://www.school.edu:8443"
        );
        assert_eq!(
            allow_origin(Some("https://evilschool.edu"), list.clone()),
            "null"
        );
        assert_eq!(allow_origin(Some("null"), list.clone()), "null");
        assert_eq!(allow_origin(None, list), "null");
    }

    /// The table of `allowedDomainHost` in `packages/core/src/allowed-domains.test.ts`.
    #[test]
    fn reads_an_entry_as_the_host_the_typescript_parser_names() {
        for (entry, host) in [
            ("example.com", "example.com"),
            ("  Example.COM  ", "example.com"),
            ("https://www.Example.com/pricing?x=1#top", "www.example.com"),
            ("http://localhost:3000", "localhost"),
            ("*.acme.org", "acme.org"),
            ("shop.acme.org/", "shop.acme.org"),
            ("user@intranet.school.edu:8443/a", "intranet.school.edu"),
            ("127.0.0.1:8080", "127.0.0.1"),
            ("bücher.example", "xn--bcher-kva.example"),
        ] {
            assert_eq!(allowed_domain_host(entry).as_deref(), Some(host), "{entry}");
        }
        for entry in [
            "",
            "   ",
            "not a domain",
            "not_a_domain!!",
            "exa..mple.com",
            "-bad.com",
            "example.com.",
            "[::1]",
            "https://",
            "example.com:99999",
        ] {
            assert_eq!(allowed_domain_host(entry), None, "{entry}");
        }
    }

    #[test]
    fn an_entry_stored_with_its_scheme_still_names_its_host() {
        let list = json!(["https://www.Example.com/pricing", "my site"]);
        assert_eq!(
            allow_origin(Some("https://www.example.com"), list.clone()),
            "https://www.example.com"
        );
        assert_eq!(allow_origin(Some("https://other.example"), list), "null");
        // An entry that names no host covers no website.
        assert_eq!(
            allow_origin(Some("https://school.edu"), json!(["my site"])),
            "null"
        );
    }

    /// The same case as `allowed-domains.test.ts` in `packages/core`.
    #[test]
    fn a_list_of_blank_entries_is_an_empty_list() {
        let blank = json!(["", " \t"]);
        assert_eq!(
            allow_origin(Some("https://a.test"), blank.clone()),
            "https://a.test"
        );
        assert_eq!(allow_origin(None, blank.clone()), "*");
        assert!(permitted(&[("origin", "https://evil.example")], blank));
        // One entry that is not blank, readable or not, is a list.
        for list in [json!(["", "my site"]), json!(["", "school.edu"])] {
            assert!(!permitted(&[("origin", "https://evil.example")], list));
        }
    }

    fn permitted(pairs: &[(&'static str, &str)], domains: Value) -> bool {
        let mut headers = HeaderMap::new();
        for (name, value) in pairs {
            headers.insert(*name, value.parse().unwrap());
        }
        origin_permitted(&headers, domains.as_array().unwrap())
    }

    #[test]
    fn a_foreign_origin_outside_the_list_is_not_permitted() {
        let list = json!(["school.edu"]);
        assert!(!permitted(
            &[("origin", "https://evil.example")],
            list.clone()
        ));
        assert!(!permitted(&[("origin", "null")], list.clone()));
        assert!(permitted(
            &[("origin", "https://www.school.edu")],
            list.clone()
        ));
        // No list, or no Origin: nothing to hold the request to.
        assert!(permitted(&[("origin", "https://evil.example")], json!([])));
        assert!(permitted(&[], list));
    }

    #[test]
    fn the_widgets_own_requests_are_permitted_whatever_the_list() {
        let list = json!(["school.edu"]);
        assert!(permitted(
            &[
                ("origin", "https://ciele.app"),
                ("sec-fetch-site", "same-origin")
            ],
            list.clone()
        ));
        assert!(permitted(
            &[("origin", "https://ciele.app"), ("host", "ciele.app")],
            list.clone()
        ));
        assert!(permitted(
            &[
                ("origin", "http://localhost:3000"),
                ("host", "service.internal"),
                ("x-forwarded-host", "localhost:3000"),
            ],
            list.clone()
        ));
        // Another website cannot claim the fetch metadata of a same-site one.
        assert!(!permitted(
            &[
                ("origin", "https://evil.example"),
                ("sec-fetch-site", "cross-site")
            ],
            list.clone()
        ));
        assert!(!permitted(
            &[
                ("origin", "https://ciele.app.evil.example"),
                ("host", "ciele.app")
            ],
            list
        ));
    }
}
