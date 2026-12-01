# রিলিজ আর অটো-আপডেট

Recapture চালু থাকা অবস্থায় নিজে থেকে GitHub Releases-এ নতুন ভার্সন খোঁজে, signature
যাচাই করে, আর ব্যবহারকারীকে "আপডেট করে রিস্টার্ট" বোতাম দেখায়।

## কীভাবে কাজ করে

1. প্রতিটা রিলিজে থাকে: Windows ইনস্টলার (`*-setup.exe`), তার signature (`*-setup.exe.sig`),
   আর একটা `latest.json` (কোন ভার্সন, কোথায়, signature কী)।
2. অ্যাপ চালু হওয়ার কয়েক সেকেন্ড পর `latest.json` পড়ে
   (`github.com/kazii2020/recapture/releases/latest/download/latest.json`)।
3. নতুন ভার্সন থাকলে ও signature অ্যাপের ভেতরের **public key**-এর সাথে মিললে, উপরে একটা
   banner দেখায়। "আপডেট করে রিস্টার্ট" চাপলে নামিয়ে, যাচাই করে, ইনস্টল করে, নতুন ভার্সনে খোলে।
4. signature না মিললে Tauri আপডেট **ইনস্টল করবেই না** — তাই কেউ ভুয়া আপডেট গছাতে পারবে না।

> private key (`.tauri/updater.key`) কখনো git-এ যায় না। হারালে বা ফাঁস হলে আর সই করা
> যাবে না / নিরাপত্তা নষ্ট হবে। নিরাপদে ব্যাকআপ রাখুন।

## এক-বারের সেটআপ (GitHub)

Repo → **Settings → Secrets and variables → Actions** → New repository secret, এগুলো যোগ করুন:

| Secret | মান |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | `.tauri/updater.key` ফাইলের পুরো লেখা |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | key-এর পাসওয়ার্ড (এই key-এ নেই → খালি রাখুন) |
| `VITE_FIREBASE_API_KEY` | `.env`-এর মান |
| `VITE_FIREBASE_AUTH_DOMAIN` | `.env`-এর মান |
| `VITE_FIREBASE_PROJECT_ID` | `.env`-এর মান |
| `VITE_FIREBASE_APP_ID` | `.env`-এর মান |
| `GOOGLE_CLIENT_ID` | `.env`-এর মান |
| `GOOGLE_CLIENT_SECRET` | `.env`-এর মান |

## নতুন ভার্সন ছাড়া

1. তিন জায়গায় একই ভার্সন বসান: `src-tauri/tauri.conf.json`, `package.json`,
   `src-tauri/Cargo.toml` (`version = "0.1.1"`)।
2. commit করুন, তারপর ট্যাগ দিয়ে push করুন:
   ```sh
   git commit -am "v0.1.1"
   git tag v0.1.1
   git push origin main --tags
   ```
3. GitHub Actions ইনস্টলার বানিয়ে একটা **draft** release তৈরি করবে।
4. Repo → Releases → draft-টা দেখে **Publish** করুন। প্রকাশের পরই চালু থাকা অ্যাপগুলো
   পরের চালুতে আপডেটের খবর পাবে।

## হাতে (CI ছাড়া) রিলিজ করতে চাইলে

নিজের কম্পিউটারে (যেখানে `.env` আর key আছে):

```sh
export TAURI_SIGNING_PRIVATE_KEY="$(cat .tauri/updater.key)"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
npm run tauri build
```

তারপর `latest.json` বানান:

```sh
node scripts/make-latest-json.mjs "যা নতুন হলো"
```

শেষে `src-tauri/target/release/bundle/nsis/` থেকে এই তিনটে ফাইল একটা GitHub Release-এ
(ট্যাগ `v0.1.1`) আপলোড করুন:

- `Recapture_0.1.1_x64-setup.exe`
- `Recapture_0.1.1_x64-setup.exe.sig`
- `latest.json`

> `latest.json` অবশ্যই release-এর **asset** হিসেবে থাকতে হবে, নইলে অ্যাপ আপডেট খুঁজে পাবে না।
