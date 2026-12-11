use cr_core::{CoreError, Result, SearchConfig, SearchEngineKind, ToolDefinition};
use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{LazyLock, OnceLock};
use std::time::Duration;
use url::Url;

const MAX_FETCH_BODY_BYTES: usize = 4 * 1024 * 1024;
static BROWSER_HTTP_CLIENT: OnceLock<Client> = OnceLock::new();

fn shared_browser_http_client() -> Result<Client> {
    if let Some(client) = BROWSER_HTTP_CLIENT.get() {
        return Ok(client.clone());
    }
    let built = Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::limited(8))
        .pool_max_idle_per_host(8)
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15")
        .build()
        .map_err(|e| CoreError::Tool(format!("browser client init: {e}")))?;
    Ok(BROWSER_HTTP_CLIENT.get_or_init(|| built).clone())
}

async fn read_response_text_capped(resp: &mut reqwest::Response, max_bytes: usize) -> Result<String> {
    let initial_cap = resp
        .content_length()
        .and_then(|n| usize::try_from(n).ok())
        .map(|n| n.min(max_bytes))
        .unwrap_or(0)
        .min(64 * 1024);
    let mut body = Vec::with_capacity(initial_cap);
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| CoreError::Tool(format!("read response body: {e}")))?
    {
        let remaining = max_bytes.saturating_sub(body.len());
        if remaining == 0 {
            break;
        }
        let take = chunk.len().min(remaining);
        body.extend_from_slice(&chunk[..take]);
        if body.len() >= max_bytes {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&body).into_owned())
}

static TITLE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<title[^>]*>(.*?)</title>").expect("valid title regex"));
static LINK_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)<a\s[^>]*href\s*=\s*["']([^"']+)["'][^>]*>(.*?)</a>"#)
        .expect("valid link regex")
});
static DDG_RESULT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?is)<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)</a>"#)
        .expect("valid ddg regex")
});
static COMMENT_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<!--.*?-->").expect("valid comment regex"));
static STRIP_BLOCKS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?is)<script\b[^>]*>.*?</script>|<style\b[^>]*>.*?</style>|<noscript\b[^>]*>.*?</noscript>|<svg\b[^>]*>.*?</svg>",
    )
    .expect("valid strip regex")
});
static UNCLOSED_BLOCKS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?is)<(?:script|style|noscript|svg)\b[^>]*>.*$")
        .expect("valid unclosed block regex")
});
static TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<[^>]+>").expect("valid tag regex"));
static ENTITY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"&(?:#x([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([a-zA-Z]{2,8}));")
        .expect("valid entity regex")
});

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PageLink {
    pub text: String,
    pub href: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserPageSnapshot {
    pub url: String,
    pub title: String,
    pub status: u16,
    pub text_excerpt: String,
    pub links: Vec<PageLink>,
}

pub struct BrowserController {
    client: Client,
}

fn normalize_and_validate_url(raw_url: &str) -> Result<Url> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err(CoreError::Tool("URL cannot be empty".into()));
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("javascript:") || lower.starts_with("data:") || lower.starts_with("file:")
    {
        return Err(CoreError::Tool(format!(
            "unsupported URL scheme in '{raw_url}': only http and https are allowed"
        )));
    }
    if let Some(idx) = lower.find("://") {
        let scheme = &lower[..idx];
        if scheme != "http" && scheme != "https" {
            return Err(CoreError::Tool(format!(
                "unsupported URL scheme '{scheme}' in '{raw_url}': only http and https are allowed"
            )));
        }
    } else if let Some(colon) = lower.find(':') {
        let before_colon = &lower[..colon];
        let after_colon = &lower[colon + 1..];
        let looks_like_host_port = !after_colon.is_empty()
            && after_colon
                .chars()
                .take_while(|c| !matches!(c, '/' | '?' | '#'))
                .all(|c| c.is_ascii_digit());
        let is_scheme = !before_colon.is_empty()
            && before_colon
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic())
            && before_colon
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
            && !before_colon.contains('.');
        if is_scheme && !looks_like_host_port {
            return Err(CoreError::Tool(format!(
                "unsupported URL scheme '{before_colon}' in '{raw_url}': only http and https are allowed"
            )));
        }
    }

    let normalized = if lower.starts_with("http://") || lower.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };

    let parsed = Url::parse(&normalized)
        .map_err(|e| CoreError::Tool(format!("invalid URL '{raw_url}': {e}")))?;

    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(CoreError::Tool(format!(
            "unsupported URL scheme '{}' in '{raw_url}'",
            parsed.scheme()
        )));
    }
    if parsed.host_str().is_none_or(|h| h.is_empty()) {
        return Err(CoreError::Tool(format!(
            "invalid URL '{raw_url}': missing host"
        )));
    }

    Ok(parsed)
}

fn unwrap_ddg_href(raw_href: &str) -> String {
    let decoded = decode_entities(raw_href.trim());
    let candidate = if decoded.starts_with("//") {
        format!("https:{decoded}")
    } else {
        decoded
    };
    if let Ok(parsed) = Url::parse(&candidate)
        && let Some((_, target)) = parsed.query_pairs().find(|(k, _)| k == "uddg")
        && !target.is_empty()
    {
        return target.into_owned();
    }
    candidate
}

impl BrowserController {
    pub fn new() -> Result<Self> {
        let client = shared_browser_http_client()?;
        Ok(Self { client })
    }

    pub async fn fetch_page(&self, raw_url: &str) -> Result<BrowserPageSnapshot> {
        let parsed = normalize_and_validate_url(raw_url)?;
        let normalized = parsed.as_str().to_string();

        let mut resp = self
            .client
            .get(parsed.clone())
            .send()
            .await
            .map_err(|e| CoreError::Tool(format!("fetch '{normalized}' failed: {e}")))?;

        let status = resp.status().as_u16();
        let final_parsed = resp.url().clone();
        let final_url = final_parsed.to_string();
        let html = read_response_text_capped(&mut resp, MAX_FETCH_BODY_BYTES).await?;

        let title = extract_title(&html).unwrap_or_else(|| final_url.clone());
        let links = extract_links(&html, &final_parsed);
        let text_excerpt = html_to_clean_text(&html);

        Ok(BrowserPageSnapshot {
            url: final_url,
            title,
            status,
            text_excerpt,
            links,
        })
    }

    pub async fn web_search(&self, query: &str) -> Result<String> {
        self.search_duckduckgo(query, 8).await
    }

    pub async fn web_search_with_config(
        &self,
        query: &str,
        cfg: &SearchConfig,
    ) -> Result<String> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Err(CoreError::Tool("web_search query cannot be empty".into()));
        }
        let max_results = cfg.max_results.clamp(1, 20);
        match cfg.engine {
            SearchEngineKind::Serper => {
                if cfg.serper_api_key.trim().is_empty() {
                    return self.search_duckduckgo(trimmed, max_results).await;
                }
                self.search_serper(trimmed, cfg, max_results).await
            }
            SearchEngineKind::Tavily => {
                if cfg.tavily_api_key.trim().is_empty() {
                    return Err(CoreError::Config(
                        "Tavily API key is not configured. Open Settings -> 联网搜索 to add it."
                            .into(),
                    ));
                }
                self.search_tavily(trimmed, cfg, max_results).await
            }
            SearchEngineKind::Brave => {
                if cfg.brave_api_key.trim().is_empty() {
                    return Err(CoreError::Config(
                        "Brave Search API key is not configured. Open Settings -> 联网搜索 to add it."
                            .into(),
                    ));
                }
                self.search_brave(trimmed, cfg, max_results).await
            }
            SearchEngineKind::Duckduckgo => self.search_duckduckgo(trimmed, max_results).await,
        }
    }

    async fn search_serper(
        &self,
        query: &str,
        cfg: &SearchConfig,
        max_results: usize,
    ) -> Result<String> {
        let endpoint = cfg
            .custom_endpoint
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("https://google.serper.dev/search");
        let parsed = normalize_and_validate_url(endpoint)?;

        let mut payload = json!({
            "q": query,
            "num": max_results,
        });
        if !cfg.country.trim().is_empty() {
            payload["gl"] = json!(cfg.country.trim());
        }
        if !cfg.language.trim().is_empty() {
            payload["hl"] = json!(cfg.language.trim());
        }

        let resp = self
            .client
            .post(parsed)
            .header("X-API-KEY", cfg.serper_api_key.trim())
            .header("Content-Type", "application/json")
            .json(&payload)
            .send()
            .await
            .map_err(|e| CoreError::Tool(format!("serper request failed: {e}")))?;

        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|e| CoreError::Tool(format!("read serper response: {e}")))?;
        if !status.is_success() {
            return Err(CoreError::Tool(format!(
                "serper returned HTTP {}: {}",
                status.as_u16(),
                body.chars().take(300).collect::<String>()
            )));
        }
        let val: Value = serde_json::from_str(&body)
            .map_err(|e| CoreError::Tool(format!("parse serper JSON: {e}")))?;
        Ok(format_serper_results(query, &val, max_results))
    }

    async fn search_tavily(
        &self,
        query: &str,
        cfg: &SearchConfig,
        max_results: usize,
    ) -> Result<String> {
        let endpoint = cfg
            .custom_endpoint
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("https://api.tavily.com/search");
        let parsed = normalize_and_validate_url(endpoint)?;
        let payload = json!({
            "api_key": cfg.tavily_api_key.trim(),
            "query": query,
            "max_results": max_results,
            "include_answer": true,
        });
        let resp = self
            .client
            .post(parsed)
            .header("Content-Type", "application/json")
            .json(&payload)
            .send()
            .await
            .map_err(|e| CoreError::Tool(format!("tavily request failed: {e}")))?;
        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|e| CoreError::Tool(format!("read tavily response: {e}")))?;
        if !status.is_success() {
            return Err(CoreError::Tool(format!(
                "tavily returned HTTP {}: {}",
                status.as_u16(),
                body.chars().take(300).collect::<String>()
            )));
        }
        let val: Value = serde_json::from_str(&body)
            .map_err(|e| CoreError::Tool(format!("parse tavily JSON: {e}")))?;
        let mut lines = Vec::new();
        if let Some(ans) = val.get("answer").and_then(|v| v.as_str()).filter(|s| !s.trim().is_empty()) {
            lines.push(format!("Answer: {}", ans.trim()));
        }
        if let Some(arr) = val.get("results").and_then(|v| v.as_array()) {
            for (idx, item) in arr.iter().take(max_results).enumerate() {
                let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled");
                let url = item.get("url").and_then(|v| v.as_str()).unwrap_or("");
                let content = item.get("content").and_then(|v| v.as_str()).unwrap_or("").trim();
                let excerpt: String = content.chars().take(240).collect();
                lines.push(format!("{}. {} — {}\n   {}", idx + 1, title, url, excerpt));
            }
        }
        if lines.is_empty() {
            Ok(format!("No Tavily results for '{query}'."))
        } else {
            Ok(lines.join("\n"))
        }
    }

    async fn search_brave(
        &self,
        query: &str,
        cfg: &SearchConfig,
        max_results: usize,
    ) -> Result<String> {
        let base = cfg
            .custom_endpoint
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("https://api.search.brave.com/res/v1/web/search");
        let mut parsed = normalize_and_validate_url(base)?;
        parsed
            .query_pairs_mut()
            .append_pair("q", query)
            .append_pair("count", &max_results.to_string());
        let resp = self
            .client
            .get(parsed)
            .header("X-Subscription-Token", cfg.brave_api_key.trim())
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|e| CoreError::Tool(format!("brave search request failed: {e}")))?;
        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|e| CoreError::Tool(format!("read brave response: {e}")))?;
        if !status.is_success() {
            return Err(CoreError::Tool(format!(
                "brave search returned HTTP {}: {}",
                status.as_u16(),
                body.chars().take(300).collect::<String>()
            )));
        }
        let val: Value = serde_json::from_str(&body)
            .map_err(|e| CoreError::Tool(format!("parse brave JSON: {e}")))?;
        let mut lines = Vec::new();
        if let Some(arr) = val
            .get("web")
            .and_then(|w| w.get("results"))
            .and_then(|v| v.as_array())
        {
            for (idx, item) in arr.iter().take(max_results).enumerate() {
                let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled");
                let url = item.get("url").and_then(|v| v.as_str()).unwrap_or("");
                let desc = item.get("description").and_then(|v| v.as_str()).unwrap_or("").trim();
                lines.push(format!("{}. {} — {}\n   {}", idx + 1, title, url, desc));
            }
        }
        if lines.is_empty() {
            Ok(format!("No Brave Search results for '{query}'."))
        } else {
            Ok(lines.join("\n"))
        }
    }

    async fn search_duckduckgo(&self, query: &str, max_results: usize) -> Result<String> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Err(CoreError::Tool("web_search query cannot be empty".into()));
        }
        let url = format!(
            "https://html.duckduckgo.com/html/?q={}",
            url::form_urlencoded::byte_serialize(trimmed.as_bytes()).collect::<String>()
        );
        let resp = self
            .client
            .get(&url)
            .send()
            .await
            .map_err(|e| CoreError::Tool(format!("web_search request failed: {e}")))?;
        let status = resp.status();
        let html = resp
            .text()
            .await
            .map_err(|e| CoreError::Tool(format!("read search body: {e}")))?;
        if !status.is_success() {
            return Err(CoreError::Tool(format!(
                "duckduckgo returned HTTP {}: {}",
                status.as_u16(),
                html.chars().take(300).collect::<String>()
            )));
        }

        let mut results = Vec::new();
        for cap in DDG_RESULT_RE.captures_iter(&html) {
            if results.len() >= max_results {
                break;
            }
            let href_raw = cap.get(1).map(|m| m.as_str()).unwrap_or("");
            let title_raw = cap.get(2).map(|m| m.as_str()).unwrap_or("");
            let title = decode_entities(&TAG_RE.replace_all(title_raw, " "))
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if !title.is_empty() {
                let href = unwrap_ddg_href(href_raw);
                results.push(format!("{}. {} — {}", results.len() + 1, title, href));
            }
        }
        if results.is_empty() {
            Ok(format!("No web results parsed for '{trimmed}'."))
        } else {
            Ok(results.join("\n"))
        }
    }
}

pub fn format_serper_results(query: &str, val: &Value, max_results: usize) -> String {
    let mut sections = Vec::new();

    if let Some(ab) = val.get("answerBox") {
        let ans = ab
            .get("answer")
            .or_else(|| ab.get("snippet"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let title = ab
            .get("title")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(a) = ans {
            if let Some(t) = title {
                sections.push(format!("AnswerBox ({t}): {a}"));
            } else {
                sections.push(format!("AnswerBox: {a}"));
            }
        }
    }

    if let Some(kg) = val.get("knowledgeGraph") {
        let title = kg.get("title").and_then(|v| v.as_str()).unwrap_or("").trim();
        let desc = kg.get("description").and_then(|v| v.as_str()).unwrap_or("").trim();
        if !title.is_empty() && !desc.is_empty() {
            sections.push(format!("KnowledgeGraph ({title}): {desc}"));
        }
    }

    if let Some(arr) = val.get("organic").and_then(|v| v.as_array()) {
        for (idx, item) in arr.iter().take(max_results).enumerate() {
            let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("Untitled");
            let link = item.get("link").and_then(|v| v.as_str()).unwrap_or("");
            let snippet = item.get("snippet").and_then(|v| v.as_str()).unwrap_or("").trim();
            let date = item
                .get("date")
                .and_then(|v| v.as_str())
                .map(|d| format!(" ({d})"))
                .unwrap_or_default();
            if snippet.is_empty() {
                sections.push(format!("{}. {}{} — {}", idx + 1, title, date, link));
            } else {
                sections.push(format!(
                    "{}. {}{} — {}\n   {}",
                    idx + 1,
                    title,
                    date,
                    link,
                    snippet
                ));
            }
        }
    }

    if sections.is_empty() {
        format!("No Serper search results for '{query}'.")
    } else {
        sections.join("\n")
    }
}

fn extract_title(html: &str) -> Option<String> {
    let cap = TITLE_RE.captures(html)?;
    let raw = cap.get(1)?.as_str();
    let cleaned = decode_entities(raw)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn extract_links(html: &str, base: &Url) -> Vec<PageLink> {
    let mut out = Vec::new();
    for cap in LINK_RE.captures_iter(html) {
        if out.len() >= 40 {
            break;
        }
        let href_raw = decode_entities(cap.get(1).map(|m| m.as_str()).unwrap_or("").trim());
        let href_trimmed = href_raw.trim();
        let inner = cap.get(2).map(|m| m.as_str()).unwrap_or("");
        let text = decode_entities(&TAG_RE.replace_all(inner, " "))
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let href_lower = href_trimmed.to_ascii_lowercase();
        if text.is_empty()
            || href_trimmed.is_empty()
            || href_trimmed.starts_with('#')
            || href_lower.starts_with("javascript:")
            || href_lower.starts_with("data:")
            || href_lower.starts_with("vbscript:")
        {
            continue;
        }
        let resolved = base
            .join(href_trimmed)
            .map(|u| u.to_string())
            .unwrap_or_else(|_| href_trimmed.to_string());
        out.push(PageLink {
            text,
            href: resolved,
        });
    }
    out
}

fn html_to_clean_text(html: &str) -> String {
    let no_comments = COMMENT_RE.replace_all(html, " ");
    let no_blocks = STRIP_BLOCKS_RE.replace_all(&no_comments, " ");
    let no_unclosed = UNCLOSED_BLOCKS_RE.replace_all(&no_blocks, " ");
    let plain = TAG_RE.replace_all(&no_unclosed, " ");
    let decoded = decode_entities(&plain);
    let collapsed = decoded.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(12_000).collect()
}

fn decode_entities(s: &str) -> String {
    ENTITY_RE
        .replace_all(s, |caps: &regex::Captures<'_>| {
            if let Some(hex) = caps.get(1) {
                return u32::from_str_radix(hex.as_str(), 16)
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| caps[0].to_string());
            }
            if let Some(dec) = caps.get(2) {
                return dec
                    .as_str()
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| caps[0].to_string());
            }
            match caps.get(3).map(|m| m.as_str()) {
                Some("amp") => "&".to_string(),
                Some("lt") => "<".to_string(),
                Some("gt") => ">".to_string(),
                Some("quot") => "\"".to_string(),
                Some("apos") => "'".to_string(),
                Some("nbsp") => " ".to_string(),
                _ => caps[0].to_string(),
            }
        })
        .into_owned()
}

pub fn browser_tool_definitions() -> Vec<ToolDefinition> {
    vec![
        ToolDefinition {
            name: "browser_open".into(),
            description: "Open a URL in the right-side embedded Browser workbench and extract readable page text and links.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "Web URL to open and inspect" }
                },
                "required": ["url"]
            }),
        },
        ToolDefinition {
            name: "web_search".into(),
            description: "Search the live web using the configured search engine (default: Serper Google API; also supports Tavily, Brave, DuckDuckGo) and return top results with URLs and snippets.".into(),
            input_schema: json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Search query" },
                    "engine": {
                        "type": "string",
                        "enum": ["serper", "tavily", "brave", "duckduckgo"],
                        "description": "Optional override to use a specific search engine for this query"
                    },
                    "num": {
                        "type": "integer",
                        "description": "Optional max results (1-20)"
                    }
                },
                "required": ["query"]
            }),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_title_handles_entities_multiline_and_utf8() {
        assert_eq!(
            extract_title("<html><head><title>Hello &amp; Welcome</title></head></html>"),
            Some("Hello & Welcome".into())
        );
        assert_eq!(
            extract_title("<TITLE lang=\"zh\">\n  深度研究   — 人工智能\n</TITLE>"),
            Some("深度研究 — 人工智能".into())
        );
        assert_eq!(extract_title("<title>   </title>"), None);
        assert_eq!(extract_title("<html><body>No title</body></html>"), None);
    }

    #[test]
    fn decode_entities_avoids_double_decoding_and_handles_numeric() {
        assert_eq!(
            decode_entities("&lt;div class=&quot;a&quot;&gt;Tom &amp; Jerry&#39;s&nbsp;&apos;ok&apos;&lt;/div&gt;"),
            "<div class=\"a\">Tom & Jerry's 'ok'</div>"
        );
        // Critical: &amp;lt; must decode to &lt;, NOT <
        assert_eq!(decode_entities("&amp;lt;script&amp;gt;"), "&lt;script&gt;");
        assert_eq!(decode_entities("&#x27;&#8212;&#x4E2D;"), "'—中");
        assert_eq!(decode_entities("&unknown;"), "&unknown;");
    }

    #[test]
    fn extract_links_resolves_urls_filters_noise_and_caps_after_filtering() {
        let base = Url::parse("https://example.com/docs/intro.html").unwrap();
        let html = r##"
            <a href="#top">Jump</a>
            <a href="javascript:void(0)">JS</a>
            <a href="JavaScript:alert(1)">UpperJS</a>
            <a href="/empty"><span>   </span></a>
            <a href="guide/start.html"><span>Getting</span> <b>Started</b></a>
            <a href="/api?a=1&amp;b=2">API Reference</a>
            <a href="//cdn.example.com/pkg.js">CDN Asset</a>
            <a href="https://rust-lang.org/">Rust 官网</a>
        "##;

        let links = extract_links(html, &base);
        assert_eq!(
            links,
            vec![
                PageLink {
                    text: "Getting Started".into(),
                    href: "https://example.com/docs/guide/start.html".into(),
                },
                PageLink {
                    text: "API Reference".into(),
                    href: "https://example.com/api?a=1&b=2".into(),
                },
                PageLink {
                    text: "CDN Asset".into(),
                    href: "https://cdn.example.com/pkg.js".into(),
                },
                PageLink {
                    text: "Rust 官网".into(),
                    href: "https://rust-lang.org/".into(),
                },
            ]
        );

        // Verify 40-link limit applies AFTER skipping invalid/empty links
        let mut noisy = String::new();
        for i in 0..50 {
            noisy.push_str(&format!("<a href=\"#sec-{i}\">Anchor {i}</a>"));
        }
        for i in 0..55 {
            noisy.push_str(&format!("<a href=\"/page-{i}\">Page {i}</a>"));
        }
        let capped = extract_links(&noisy, &base);
        assert_eq!(capped.len(), 40);
        assert_eq!(capped[0].href, "https://example.com/page-0");
        assert_eq!(capped[39].href, "https://example.com/page-39");
    }

    #[test]
    fn html_to_clean_text_strips_non_content_and_handles_malformed_html() {
        let html = r#"
            <html>
            <head>
                <style>.hidden { color: red; }</style>
                <script type="text/javascript">const secret = "do_not_show";</script>
            </head>
            <body>
                <!-- secret comment -->
                <noscript>Enable JS</noscript>
                <svg viewBox="0 0 100 100"><text>SVG_NOISE</text></svg>
                <h1>Main &amp; Title</h1>
                <p>First   paragraph&nbsp;with  <b>bold</b> text.</p>
                <script>unclosed script tail should also be stripped
        "#;
        let text = html_to_clean_text(html);
        assert_eq!(text, "Main & Title First paragraph with bold text.");
        assert!(!text.contains("do_not_show"));
        assert!(!text.contains("hidden"));
        assert!(!text.contains("Enable JS"));
        assert!(!text.contains("SVG_NOISE"));
        assert!(!text.contains("secret comment"));
        assert!(!text.contains("unclosed script"));
    }

    #[test]
    fn html_to_clean_text_truncates_safely_at_12000_chars_for_ascii_and_chinese_utf8() {
        let ascii_html = format!("<p>{}</p>", "a".repeat(15_000));
        let ascii_clean = html_to_clean_text(&ascii_html);
        assert_eq!(ascii_clean.chars().count(), 12_000);

        // 15,000 multibyte Chinese + emoji characters — must NEVER panic on char boundary!
        let zh_unit = "中文测试🎉";
        let zh_html = format!("<div>{}</div>", zh_unit.repeat(3_500)); // 17,500 chars
        let zh_clean = html_to_clean_text(&zh_html);
        assert_eq!(zh_clean.chars().count(), 12_000);
        assert!(zh_clean.starts_with("中文测试🎉"));
    }

    #[test]
    fn unwrap_ddg_href_decodes_redirect_targets() {
        assert_eq!(
            unwrap_ddg_href("//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fx%3D1&amp;rut=abc"),
            "https://example.com/a?x=1"
        );
        assert_eq!(
            unwrap_ddg_href("https://rust-lang.org/learn"),
            "https://rust-lang.org/learn"
        );
    }

    #[tokio::test]
    async fn browser_controller_validates_urls_and_empty_search() {
        let ctrl = BrowserController::new().expect("BrowserController::new should succeed");

        for bad in [
            "",
            "   ",
            "file:///etc/passwd",
            "ftp://example.com/file",
            "javascript:alert(1)",
            "data:text/html,<h1>x</h1>",
            "mailto:user@example.com",
            "vbscript:msgbox(1)",
            "about:blank",
            "http://[invalid-ipv6",
        ] {
            let err = ctrl.fetch_page(bad).await;
            assert!(
                err.is_err(),
                "expected invalid URL '{bad}' to fail, got: {err:?}"
            );
        }

        // Valid host:port without scheme still normalizes cleanly
        let normalized_hp = normalize_and_validate_url("localhost:8080/api").unwrap();
        assert_eq!(normalized_hp.as_str(), "https://localhost:8080/api");

        assert!(ctrl.web_search("   ").await.is_err());
    }

    #[test]
    fn browser_tool_definitions_schema_is_valid() {
        let defs = browser_tool_definitions();
        assert_eq!(defs.len(), 2);

        let open = defs.iter().find(|d| d.name == "browser_open").unwrap();
        assert_eq!(open.input_schema["type"], "object");
        assert_eq!(open.input_schema["required"], json!(["url"]));
        assert!(open.input_schema["properties"].get("url").is_some());

        let search = defs.iter().find(|d| d.name == "web_search").unwrap();
        assert_eq!(search.input_schema["type"], "object");
        assert_eq!(search.input_schema["required"], json!(["query"]));
        assert!(search.input_schema["properties"].get("query").is_some());
        assert!(search.input_schema["properties"].get("engine").is_some());
    }

    #[test]
    fn format_serper_results_renders_answer_box_kg_and_organic() {
        let payload = json!({
            "answerBox": { "title": "Rust", "answer": "Systems language" },
            "knowledgeGraph": { "title": "Rust", "description": "Memory-safe language" },
            "organic": [
                { "title": "Rust Lang", "link": "https://www.rust-lang.org/", "snippet": "A language empowering everyone.", "date": "2026" },
                { "title": "Cargo", "link": "https://doc.rust-lang.org/cargo/", "snippet": "Rust package manager." }
            ]
        });
        let formatted = format_serper_results("rust", &payload, 5);
        assert!(formatted.contains("AnswerBox (Rust): Systems language"));
        assert!(formatted.contains("KnowledgeGraph (Rust): Memory-safe language"));
        assert!(formatted.contains("1. Rust Lang (2026) — https://www.rust-lang.org/"));
        assert!(formatted.contains("2. Cargo — https://doc.rust-lang.org/cargo/"));
    }

    #[tokio::test]
    async fn search_config_defaults_to_serper_and_validates_missing_keys() {
        let ctrl = BrowserController::new().unwrap();
        let def = SearchConfig::default();
        assert_eq!(def.engine, SearchEngineKind::Serper);

        let tavily_err = ctrl
            .web_search_with_config(
                "rust",
                &SearchConfig {
                    engine: SearchEngineKind::Tavily,
                    tavily_api_key: String::new(),
                    ..Default::default()
                },
            )
            .await;
        assert!(tavily_err.is_err());

        let brave_err = ctrl
            .web_search_with_config(
                "rust",
                &SearchConfig {
                    engine: SearchEngineKind::Brave,
                    brave_api_key: String::new(),
                    ..Default::default()
                },
            )
            .await;
        assert!(brave_err.is_err());
    }

    #[tokio::test]
    async fn mock_http_tests_fetch_page_and_serper_tavily_brave_success_and_errors() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let path = req
                        .lines()
                        .next()
                        .and_then(|l| l.split_whitespace().nth(1))
                        .unwrap_or("/");
                    let (status, ctype, body) = match path {
                        "/page" => (
                            "200 OK",
                            "text/html; charset=utf-8",
                            r#"<html><head><title>测试页面 &amp; Demo</title></head><body><a href="/next">Next</a><a href="data:text/plain,hi">Skip</a><p>Hello 中文!</p></body></html>"#,
                        ),
                        "/serper-ok" => (
                            "200 OK",
                            "application/json",
                            r#"{"organic":[{"title":"Rust","link":"https://rust-lang.org","snippet":"Fast"}]}"#,
                        ),
                        "/tavily-ok" => (
                            "200 OK",
                            "application/json",
                            r#"{"answer":"Rust is great","results":[{"title":"Docs","url":"https://doc.rust-lang.org","content":"Official docs"}]}"#,
                        ),
                        p if p.starts_with("/brave-ok") => (
                            "200 OK",
                            "application/json",
                            r#"{"web":{"results":[{"title":"Brave Hit","url":"https://example.com","description":"Desc"}]}}"#,
                        ),
                        p if p.starts_with("/err-429") => {
                            ("429 Too Many Requests", "text/plain", "rate limit exceeded")
                        }
                        p if p.starts_with("/bad-json") => {
                            ("200 OK", "application/json", "{not valid json")
                        }
                        _ => ("404 Not Found", "text/plain", "missing"),
                    };
                    let resp = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.flush().await;
                });
            }
        });

        let ctrl = BrowserController::new().unwrap();
        let snap = ctrl
            .fetch_page(&format!("http://127.0.0.1:{port}/page"))
            .await
            .unwrap();
        assert_eq!(snap.status, 200);
        assert_eq!(snap.title, "测试页面 & Demo");
        assert!(snap.text_excerpt.contains("Hello 中文!"));
        assert_eq!(snap.links.len(), 1);
        assert_eq!(snap.links[0].href, format!("http://127.0.0.1:{port}/next"));

        // Serper OK + HTTP 429 + bad JSON
        let serper_ok = ctrl
            .web_search_with_config(
                "rust",
                &SearchConfig {
                    engine: SearchEngineKind::Serper,
                    serper_api_key: "test-key".into(),
                    custom_endpoint: Some(format!("http://127.0.0.1:{port}/serper-ok")),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert!(serper_ok.contains("https://rust-lang.org"));

        let serper_429 = ctrl
            .web_search_with_config(
                "rust",
                &SearchConfig {
                    engine: SearchEngineKind::Serper,
                    serper_api_key: "test-key".into(),
                    custom_endpoint: Some(format!("http://127.0.0.1:{port}/err-429")),
                    ..Default::default()
                },
            )
            .await
            .unwrap_err();
        assert!(serper_429.to_string().contains("429"));

        // Tavily OK + bad JSON error
        let tavily_ok = ctrl
            .web_search_with_config(
                "rust",
                &SearchConfig {
                    engine: SearchEngineKind::Tavily,
                    tavily_api_key: "test-key".into(),
                    custom_endpoint: Some(format!("http://127.0.0.1:{port}/tavily-ok")),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert!(tavily_ok.contains("Answer: Rust is great"));
        assert!(tavily_ok.contains("https://doc.rust-lang.org"));

        let tavily_bad = ctrl
            .web_search_with_config(
                "rust",
                &SearchConfig {
                    engine: SearchEngineKind::Tavily,
                    tavily_api_key: "test-key".into(),
                    custom_endpoint: Some(format!("http://127.0.0.1:{port}/bad-json")),
                    ..Default::default()
                },
            )
            .await;
        assert!(tavily_bad.is_err());

        // Brave OK + HTTP error
        let brave_ok = ctrl
            .web_search_with_config(
                "rust",
                &SearchConfig {
                    engine: SearchEngineKind::Brave,
                    brave_api_key: "test-key".into(),
                    custom_endpoint: Some(format!("http://127.0.0.1:{port}/brave-ok")),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert!(brave_ok.contains("Brave Hit"));

        let brave_err = ctrl
            .web_search_with_config(
                "rust",
                &SearchConfig {
                    engine: SearchEngineKind::Brave,
                    brave_api_key: "test-key".into(),
                    custom_endpoint: Some(format!("http://127.0.0.1:{port}/err-429")),
                    ..Default::default()
                },
            )
            .await
            .unwrap_err();
        assert!(brave_err.to_string().contains("429"));
    }

    #[tokio::test]
    async fn fetch_page_caps_oversized_response_body_at_4mb() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let Ok((mut socket, _)) = listener.accept().await else {
                return;
            };
            let mut req_buf = [0u8; 2048];
            let _ = socket.read(&mut req_buf).await;

            // Stream ~5 MB of HTML body; client must stop reading at 4 MB.
            let prefix = b"<html><head><title>Oversized</title></head><body><p>head_marker</p>";
            let filler = vec![b'A'; 64 * 1024];
            let tail = b"<p>tail_beyond_4mb_marker</p></body></html>";
            let total_len = prefix.len() + filler.len() * 80 + tail.len();
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {total_len}\r\nConnection: close\r\n\r\n"
            );
            if socket.write_all(head.as_bytes()).await.is_err() {
                return;
            }
            if socket.write_all(prefix).await.is_err() {
                return;
            }
            for _ in 0..80 {
                if socket.write_all(&filler).await.is_err() {
                    return;
                }
            }
            let _ = socket.write_all(tail).await;
            let _ = socket.flush().await;
        });

        let ctrl = BrowserController::new().unwrap();
        let snap = ctrl
            .fetch_page(&format!("http://127.0.0.1:{port}/huge"))
            .await
            .unwrap();
        assert_eq!(snap.status, 200);
        assert_eq!(snap.title, "Oversized");
        assert!(snap.text_excerpt.contains("head_marker"));
        assert!(!snap.text_excerpt.contains("tail_beyond_4mb_marker"));
    }

    #[tokio::test]
    async fn live_serper_search_when_env_configured() {
        let Ok(key) = std::env::var("TEST_SERPER_API_KEY") else {
            return;
        };
        if key.trim().is_empty() {
            return;
        }
        let ctrl = BrowserController::new().unwrap();
        let cfg = SearchConfig {
            engine: SearchEngineKind::Serper,
            serper_api_key: key,
            max_results: 5,
            ..Default::default()
        };
        let out = ctrl
            .web_search_with_config("Rust programming language", &cfg)
            .await
            .expect("live serper search should succeed");
        assert!(out.contains("http"), "expected URLs in serper output: {out}");
    }
}
