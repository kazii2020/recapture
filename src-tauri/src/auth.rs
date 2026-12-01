//! Google লগইন: OAuth 2.0 + PKCE, ব্রাউজারে লগইন আর 127.0.0.1 (loopback)-এ redirect।
//!
//! ```text
//! অ্যাপ ──► ব্রাউজারে Google লগইন ──► http://127.0.0.1:<port>/?code=… ──► Rust
//!   Rust: code + PKCE verifier ──► Google token ──► refresh token: Windows Credential Manager
//!                                                 └► id/access token ──► UI ──► Firebase
//! ```
//!
//! refresh token কখনো webview-এ যায় না। পরের বার অ্যাপ খুললে Rust এটা দিয়ে নতুন token
//! আনে, তাই logout না করা পর্যন্ত আবার লগইন করতে হয় না।
//!
//! Client ID আর secret build-এর সময় `.env` থেকে আসে (build.rs দেখুন)। Desktop অ্যাপের
//! client secret আসলে গোপন থাকে না (Google নিজেও তা-ই বলে), নিরাপত্তা আসে PKCE থেকে।

use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
use url::Url;

use crate::error::{AppError, AppResult};

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const SCOPES: &str = "openid email profile";

const KEYRING_SERVICE: &str = "com.recapture.desktop";
const KEYRING_USER: &str = "google-refresh-token";

/// ব্রাউজারে লগইন শেষ করার জন্য সর্বোচ্চ সময়
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);

/// Firebase-এ লগইনের জন্য UI-তে যা পাঠানো হয়
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleTokens {
    pub id_token: Option<String>,
    pub access_token: String,
}

#[derive(Default)]
pub struct AuthState {
    /// চলমান লগইন বাতিল করার জন্য
    cancel: Mutex<Option<Arc<AtomicBool>>>,
}

struct Client {
    id: &'static str,
    secret: &'static str,
}

fn client() -> AppResult<Client> {
    match (option_env!("GOOGLE_CLIENT_ID"), option_env!("GOOGLE_CLIENT_SECRET")) {
        (Some(id), Some(secret)) if !id.is_empty() && !secret.is_empty() => Ok(Client { id, secret }),
        _ => Err(AppError::new(
            "auth_not_configured",
            "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET .env-এ নেই। .env.example দেখুন, তারপর আবার build করুন।",
        )),
    }
}

// ---------------------------------------------------------------- commands

/// ব্রাউজারে Google লগইন খোলে আর লগইন শেষ হওয়া পর্যন্ত অপেক্ষা করে
#[tauri::command]
pub async fn auth_sign_in(app: AppHandle, state: State<'_, AuthState>) -> AppResult<GoogleTokens> {
    let client = client()?;
    let cancel = Arc::new(AtomicBool::new(false));
    if let Some(previous) = state.cancel.lock().unwrap().replace(cancel.clone()) {
        previous.store(true, Ordering::SeqCst); // আগের অসমাপ্ত চেষ্টা বাতিল
    }

    let flag = cancel.clone();
    let result = tauri::async_runtime::spawn_blocking(move || sign_in_blocking(&app, &client, &flag))
        .await
        .map_err(AppError::internal)?;

    let mut slot = state.cancel.lock().unwrap();
    if slot.as_ref().is_some_and(|c| Arc::ptr_eq(c, &cancel)) {
        *slot = None;
    }
    result
}

#[tauri::command]
pub fn auth_cancel(state: State<'_, AuthState>) {
    if let Some(cancel) = state.cancel.lock().unwrap().take() {
        cancel.store(true, Ordering::SeqCst);
    }
}

/// সেভ করা refresh token দিয়ে নতুন token আনা। `None` = আগে লগইন করা হয়নি।
#[tauri::command]
pub async fn auth_restore() -> AppResult<Option<GoogleTokens>> {
    tauri::async_runtime::spawn_blocking(restore_blocking)
        .await
        .map_err(AppError::internal)?
}

/// token মুছে ফেলা আর Google-এ বাতিল করা। ইন্টারনেট না থাকলেও লোকালি logout হয়।
#[tauri::command]
pub async fn auth_sign_out() -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(|| {
        let token = load_refresh_token().ok().flatten();
        delete_refresh_token()?;
        if let Some(token) = token {
            let _ = post_form(REVOKE_URL, &[("token", token.as_str())]);
        }
        Ok(())
    })
    .await
    .map_err(AppError::internal)?
}

// ---------------------------------------------------------------- লগইন

fn sign_in_blocking(app: &AppHandle, client: &Client, cancel: &AtomicBool) -> AppResult<GoogleTokens> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .and_then(|l| l.set_nonblocking(true).map(|_| l))
        .map_err(|e| AppError::new("auth_failed", format!("loopback: {e}")))?;
    let port = listener.local_addr().map_err(AppError::internal)?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}");

    let verifier = random_token(32)?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let state = random_token(16)?;

    let mut url = Url::parse(AUTH_URL).expect("valid url");
    url.query_pairs_mut()
        .append_pair("client_id", client.id)
        .append_pair("redirect_uri", &redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", SCOPES)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", &state)
        // refresh token পাওয়ার জন্য দুটোই লাগে
        .append_pair("access_type", "offline")
        .append_pair("prompt", "select_account consent");

    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|e| AppError::new("auth_browser_failed", e.to_string()))?;

    let deadline = Instant::now() + SIGN_IN_TIMEOUT;
    let code = loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(AppError::new("auth_cancelled", ""));
        }
        if Instant::now() > deadline {
            return Err(AppError::new("auth_timeout", "browser sign-in took longer than 5 minutes"));
        }
        match listener.accept() {
            Ok((stream, _)) => match handle_redirect(stream, &state) {
                Redirect::Code(code) => break code,
                Redirect::Denied(detail) => {
                    focus_main(app);
                    return Err(AppError::new("auth_denied", detail));
                }
                Redirect::Ignore => {}
            },
            Err(e) if e.kind() == ErrorKind::WouldBlock => thread::sleep(Duration::from_millis(100)),
            Err(e) => return Err(AppError::new("auth_failed", format!("accept: {e}"))),
        }
    };
    focus_main(app);

    let body = token_request(&[
        ("grant_type", "authorization_code"),
        ("code", &code),
        ("code_verifier", &verifier),
        ("redirect_uri", &redirect_uri),
        ("client_id", client.id),
        ("client_secret", client.secret),
    ])?;

    if let Some(refresh) = &body.refresh_token {
        // সেভ না হলেও লগইন চলবে, শুধু পরের বার আবার লগইন করতে হবে
        if let Err(e) = save_refresh_token(refresh) {
            eprintln!("[auth] refresh token সেভ হয়নি: {}", e.detail);
        }
    }
    Ok(body.into_tokens())
}

fn restore_blocking() -> AppResult<Option<GoogleTokens>> {
    let client = client()?;
    let Some(refresh) = load_refresh_token()? else {
        return Ok(None);
    };
    match token_request(&[
        ("grant_type", "refresh_token"),
        ("refresh_token", &refresh),
        ("client_id", client.id),
        ("client_secret", client.secret),
    ]) {
        Ok(body) => Ok(Some(body.into_tokens())),
        Err(e) => {
            if e.code == "session_expired" {
                let _ = delete_refresh_token();
            }
            Err(e)
        }
    }
}

enum Redirect {
    Code(String),
    Denied(String),
    /// favicon বা অন্য কোনো request; অপেক্ষা চলতে থাকবে
    Ignore,
}

fn handle_redirect(mut stream: TcpStream, expected_state: &str) -> Redirect {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));

    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") && buf.len() < 16 * 1024 {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
    }
    let request = String::from_utf8_lossy(&buf);
    let target = request
        .lines()
        .next()
        .and_then(|line| line.strip_prefix("GET "))
        .and_then(|rest| rest.split(' ').next())
        .unwrap_or("");

    let Ok(url) = Url::parse(&format!("http://127.0.0.1{target}")) else {
        respond(&mut stream, "400 Bad Request", "");
        return Redirect::Ignore;
    };
    let param = |key: &str| url.query_pairs().find(|(k, _)| k == key).map(|(_, v)| v.into_owned());

    if url.path() != "/" || (param("code").is_none() && param("error").is_none()) {
        respond(&mut stream, "404 Not Found", "");
        return Redirect::Ignore;
    }
    // অন্য কোনো পেজ থেকে পাঠানো ভুয়া redirect বাদ
    if param("state").as_deref() != Some(expected_state) {
        respond(&mut stream, "400 Bad Request", "");
        return Redirect::Ignore;
    }
    if let Some(error) = param("error") {
        respond(&mut stream, "200 OK", &result_page(false));
        return Redirect::Denied(error);
    }
    respond(&mut stream, "200 OK", &result_page(true));
    Redirect::Code(param("code").unwrap_or_default())
}

fn respond(stream: &mut TcpStream, status: &str, html: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nConnection: close\r\n\r\n{html}",
        html.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn result_page(ok: bool) -> String {
    let (icon, en, bn) = if ok {
        ("✅", "Signed in. You can close this tab and go back to Recapture.", "লগইন হয়েছে। এই ট্যাব বন্ধ করে Recapture-এ ফিরে যান।")
    } else {
        ("⚠️", "Sign-in was cancelled. Go back to Recapture to try again.", "লগইন বাতিল হয়েছে। আবার চেষ্টা করতে Recapture-এ ফিরে যান।")
    };
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>Recapture</title></head>\
         <body style=\"font-family:system-ui,sans-serif;background:#020617;color:#e2e8f0;display:flex;\
         align-items:center;justify-content:center;height:100vh;margin:0;text-align:center\">\
         <div><div style=\"font-size:48px\">{icon}</div><p style=\"font-size:18px\">{en}</p>\
         <p style=\"color:#94a3b8\">{bn}</p></div></body></html>"
    )
}

fn focus_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn random_token(bytes: usize) -> AppResult<String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| AppError::internal(format!("getrandom: {e}")))?;
    Ok(URL_SAFE_NO_PAD.encode(buf))
}

// ---------------------------------------------------------------- HTTP

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    id_token: Option<String>,
    refresh_token: Option<String>,
}

impl TokenResponse {
    fn into_tokens(self) -> GoogleTokens {
        GoogleTokens {
            id_token: self.id_token,
            access_token: self.access_token,
        }
    }
}

#[derive(Deserialize)]
struct TokenError {
    error: String,
    error_description: Option<String>,
}

fn token_request(form: &[(&str, &str)]) -> AppResult<TokenResponse> {
    let (status, text) = post_form(TOKEN_URL, form)?;
    if status == 200 {
        return serde_json::from_str(&text).map_err(|e| AppError::new("auth_failed", format!("{e}: {text}")));
    }
    let err: TokenError = serde_json::from_str(&text).unwrap_or(TokenError {
        error: format!("http_{status}"),
        error_description: Some(text),
    });
    let detail = format!("{}: {}", err.error, err.error_description.unwrap_or_default());
    let code = match err.error.as_str() {
        // টোকেন মেয়াদোত্তীর্ণ বা ব্যবহারকারী Google অ্যাকাউন্ট থেকে access সরিয়ে নিয়েছেন
        "invalid_grant" => "session_expired",
        "invalid_client" | "unauthorized_client" => "auth_bad_client",
        _ => "auth_failed",
    };
    Err(AppError::new(code, detail))
}

/// (HTTP status, body)। নেটওয়ার্কের সমস্যা হলে `offline` error।
fn post_form(url: &str, form: &[(&str, &str)]) -> AppResult<(u16, String)> {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

    // Windows-এর নিজের TLS (SChannel) আর certificate store
    let tls = TlsConfig::builder()
        .provider(TlsProvider::NativeTls)
        .root_certs(RootCerts::PlatformVerifier)
        .build();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .tls_config(tls)
        .http_status_as_error(false)
        .timeout_global(Some(HTTP_TIMEOUT))
        .build()
        .into();

    let mut response = agent
        .post(url)
        .send_form(form.iter().copied())
        .map_err(|e| AppError::new("offline", e.to_string()))?;
    let status = response.status().as_u16();
    let text = response
        .body_mut()
        .read_to_string()
        .map_err(|e| AppError::new("offline", e.to_string()))?;
    Ok((status, text))
}

// ---------------------------------------------------------------- Credential Manager

fn entry() -> AppResult<keyring::Entry> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| AppError::new("keyring_failed", e.to_string()))
}

fn save_refresh_token(token: &str) -> AppResult<()> {
    entry()?
        .set_password(token)
        .map_err(|e| AppError::new("keyring_failed", e.to_string()))
}

fn load_refresh_token() -> AppResult<Option<String>> {
    match entry()?.get_password() {
        Ok(token) => Ok(Some(token)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(AppError::new("keyring_failed", e.to_string())),
    }
}

fn delete_refresh_token() -> AppResult<()> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(AppError::new("keyring_failed", e.to_string())),
    }
}

/// এই কম্পিউটারের নাম (সেটিংসে ডিভাইসের তালিকায় দেখানোর জন্য)
#[tauri::command]
pub fn computer_name() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_else(|_| "Windows PC".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_is_base64url_sha256() {
        // প্রত্যাশিত মান আলাদাভাবে বের করা:
        // printf %s <verifier> | openssl dgst -sha256 -binary | base64 | tr '+/' '-_' | tr -d '='
        let verifier = "dBjftJeZ4CVP-mJ92K1jAt1Ycq9Lf4Ex7Ga2fAXgDcU";
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        assert_eq!(challenge, "lqOpjnjG9hEVOgMI2D6rMiH_YEpHrssTBg45iBDXPlM");
    }

    #[test]
    fn random_token_is_url_safe_and_unique() {
        let a = random_token(32).unwrap();
        let b = random_token(32).unwrap();
        assert_eq!(a.len(), 43); // RFC 7636: verifier ৪৩-১২৮ অক্ষর
        assert_ne!(a, b);
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }

    /// ইন্টারনেট লাগে: `cargo test -- --ignored google_rejects_fake_client`
    /// Windows TLS দিয়ে Google-এ পৌঁছানো আর Google-এর error বোঝা যাচাই করে।
    #[test]
    #[ignore]
    fn google_rejects_fake_client() {
        let err = token_request(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", "fake"),
            ("client_id", "fake.apps.googleusercontent.com"),
            ("client_secret", "fake"),
        ])
        .err()
        .expect("fake client must fail");
        assert_eq!(err.code, "auth_bad_client", "{}", err.detail);
    }

    /// Windows Credential Manager-এ সত্যিই লেখা হয় কিনা (mock store নয়)
    #[test]
    #[ignore]
    fn keyring_round_trip_in_credential_manager() {
        let entry = keyring::Entry::new(KEYRING_SERVICE, "test-round-trip").unwrap();
        entry.set_password("hello-ক্রেডেনশিয়াল").unwrap();
        // নতুন Entry বানিয়ে পড়া, যাতে কোনো in-memory cache থেকে না আসে
        let again = keyring::Entry::new(KEYRING_SERVICE, "test-round-trip").unwrap();
        assert_eq!(again.get_password().unwrap(), "hello-ক্রেডেনশিয়াল");
        let listed = std::process::Command::new("cmdkey").arg("/list").output().unwrap();
        let listed = String::from_utf8_lossy(&listed.stdout);
        again.delete_credential().unwrap();
        assert!(listed.contains("test-round-trip"), "cmdkey-এ দেখা যায়নি:\n{listed}");
        assert!(matches!(again.get_password(), Err(keyring::Error::NoEntry)));
    }

    fn redirect_for(path: &str, state: &str) -> (Redirect, String) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let request = format!("GET {path} HTTP/1.1\r\nHost: {addr}\r\n\r\n");
        let client = thread::spawn(move || {
            let mut s = TcpStream::connect(addr).unwrap();
            s.write_all(request.as_bytes()).unwrap();
            let mut out = String::new();
            let _ = s.read_to_string(&mut out);
            out
        });
        let (stream, _) = listener.accept().unwrap();
        let result = handle_redirect(stream, state);
        (result, client.join().unwrap())
    }

    #[test]
    fn redirect_with_code_and_matching_state() {
        let (r, response) = redirect_for("/?state=abc&code=4%2F0Ab_x&scope=email", "abc");
        assert!(matches!(r, Redirect::Code(c) if c == "4/0Ab_x"));
        assert!(response.starts_with("HTTP/1.1 200 OK"));
    }

    #[test]
    fn redirect_with_wrong_state_is_ignored() {
        let (r, response) = redirect_for("/?state=evil&code=x", "abc");
        assert!(matches!(r, Redirect::Ignore));
        assert!(response.starts_with("HTTP/1.1 400"));
    }

    #[test]
    fn redirect_denied_and_favicon() {
        let (r, _) = redirect_for("/?state=abc&error=access_denied", "abc");
        assert!(matches!(r, Redirect::Denied(e) if e == "access_denied"));
        let (r, response) = redirect_for("/favicon.ico", "abc");
        assert!(matches!(r, Redirect::Ignore));
        assert!(response.starts_with("HTTP/1.1 404"));
    }
}
