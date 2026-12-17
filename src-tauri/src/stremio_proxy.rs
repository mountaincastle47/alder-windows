use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Duration;

fn shared_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("AlderWindows/1.0")
            .pool_max_idle_per_host(12)
            .pool_idle_timeout(Duration::from_secs(90))
            .tcp_nodelay(true)
            .build()
            .expect("failed to build shared reqwest client")
    })
}

#[derive(Deserialize)]
pub struct HttpFetchRequest {
    pub url: String,
    pub method: Option<String>,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Serialize)]
pub struct HttpFetchResponse {
    pub status: u16,
    pub body: String,
}

#[derive(Serialize)]
pub struct StreamingServerStatus {
    pub running: bool,
    pub base_url: String,
}

#[tauri::command]
pub async fn http_fetch(req: HttpFetchRequest) -> Result<HttpFetchResponse, String> {
    let timeout = Duration::from_millis(req.timeout_ms.unwrap_or(10_000));
    let client = shared_client();

    let method = match req.method.as_deref().unwrap_or("GET").to_uppercase().as_str() {
        "POST" => reqwest::Method::POST,
        "PUT" => reqwest::Method::PUT,
        "DELETE" => reqwest::Method::DELETE,
        _ => reqwest::Method::GET,
    };

    let mut builder = client.request(method, &req.url).timeout(timeout);
    if let Some(headers) = req.headers {
        for (k, v) in headers {
            builder = builder.header(k, v);
        }
    }
    if let Some(body) = req.body {
        builder = builder.body(body);
    }

    let resp = builder.send().await.map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let body = resp.text().await.map_err(|e| e.to_string())?;
    Ok(HttpFetchResponse { status, body })
}

#[tauri::command]
pub async fn check_streaming_server(base_url: Option<String>) -> StreamingServerStatus {
    let base = base_url.unwrap_or_else(|| "http://127.0.0.1:11470".to_string());
    let probe = format!("{}/settings", base.trim_end_matches('/'));
    let running = shared_client()
        .get(&probe)
        .timeout(Duration::from_millis(1200))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false);
    StreamingServerStatus {
        running,
        base_url: base,
    }
}
