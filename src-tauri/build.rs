use std::fs;

/// `.env` থেকে Rust-এর লাগবে এমন চাবি (Google OAuth)। `VITE_` ছাড়া নাম, তাই Vite এগুলো
/// JavaScript bundle-এ দেয় না। আসল environment variable থাকলে সেটাই আগে (CI-এর জন্য)।
const RUST_KEYS: [&str; 2] = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"];

fn main() {
    println!("cargo:rerun-if-changed=../.env");
    let dotenv = fs::read_to_string("../.env").unwrap_or_default();

    for key in RUST_KEYS {
        println!("cargo:rerun-if-env-changed={key}");
        let value = std::env::var(key).ok().filter(|v| !v.is_empty()).or_else(|| {
            dotenv.lines().find_map(|line| {
                let (k, v) = line.trim().split_once('=')?;
                (k.trim() == key).then(|| v.trim().trim_matches(['"', '\'']).to_string())
            })
        });
        if let Some(value) = value.filter(|v| !v.is_empty()) {
            println!("cargo:rustc-env={key}={value}");
        }
    }

    tauri_build::build()
}
