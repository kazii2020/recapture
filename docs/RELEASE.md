# রিলিজ আর অটো-আপডেট

Recapture চালু থাকা অবস্থায় নিজে থেকে GitHub Releases-এ নতুন ভার্সন খোঁজে, signature
যাচাই করে, আর ব্যবহারকারীকে "আপডেট করে রিস্টার্ট" বোতাম দেখায়।

# ADMIN WEBSITE

https://screen-recorder-b7a54.web.app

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

| Secret                               | মান                                                   |
| ------------------------------------ | ----------------------------------------------------- |
| `TAURI_SIGNING_PRIVATE_KEY`          | `.tauri/updater.key` ফাইলের পুরো লেখা                 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | key-এর পাসওয়ার্ড (এই key-এ নেই → যোগ করার দরকার নেই) |
| `VITE_FIREBASE_API_KEY`              | `.env`-এর মান                                         |
| `VITE_FIREBASE_AUTH_DOMAIN`          | `.env`-এর মান                                         |
| `VITE_FIREBASE_PROJECT_ID`           | `.env`-এর মান                                         |
| `VITE_FIREBASE_APP_ID`               | `.env`-এর মান                                         |
| `GOOGLE_CLIENT_ID`                   | `.env`-এর মান                                         |
| `GOOGLE_CLIENT_SECRET`               | `.env`-এর মান                                         |

## রিলিজ নোট কোথায় লেখা হয়

সব রিলিজের তালিকা একটা জায়গাতেই: **`changelog.json`**। সেখানে প্রতিটা আইটেমের একটা `type`
থাকে (`new` / `improved` / `fixed`) আর ইংরেজি-বাংলা দুই ভাষার লেখা।

`npm run changelog` চালালে ওই একটা ফাইল থেকেই তৈরি হয় —

| কোথায় যায়                | কী                                                    |
| -------------------------- | ----------------------------------------------------- |
| `CHANGELOG.md`             | repo-তে পড়ার জন্য পুরো তালিকা                        |
| `src/lib/changelogData.ts` | অ্যাপের ভেতরের **"নতুন কী আছে"** পর্দা (অফলাইনেও চলে) |
| GitHub Release-এর লেখা     | CI নিজে `scripts/changelog.mjs notes` চালিয়ে বসায়   |
| `latest.json`-এর `notes`   | tauri-action release-এর লেখাটাই এখানে বসায়           |

অ্যাপে এটা তিন জায়গায় দেখা যায়: আপডেট banner-এর **"নতুন কী আছে"** বোতামে (তখন এখনো
ইনস্টল হয়নি এমন ভার্সনের লেখা `latest.json` থেকে), আপডেটের পর নতুন ভার্সনে প্রথমবার খুললে
নিজে থেকেই একবার, আর "সমস্যা খুঁজুন" পর্দার নিচের ভার্সন নম্বরে ক্লিক করলে।

`npm run build` নিজেই আগে `changelog` চালায়, তাই generated ফাইলগুলো পুরোনো থেকে যায় না।

## নতুন ভার্সন ছাড়া

1. `changelog.json`-এর **সবার উপরে** নতুন রিলিজের এন্ট্রি লিখুন (version, date, items)।
2. তিন জায়গায় একই ভার্সন বসান: `src-tauri/tauri.conf.json`, `package.json`,
   `src-tauri/Cargo.toml` (`version = "0.1.1"`)।
3. `npm run changelog && npm run release:check` — শেষেরটা দেখে নেয় ভার্সন আর নোট মিলছে কিনা।
4. commit করুন, তারপর ট্যাগ দিয়ে push করুন:
   ```sh
   git commit -am "v0.1.1"
   git tag v0.1.1
   git push origin main --tags
   ```
5. GitHub Actions ইনস্টলার বানিয়ে একটা **draft** release তৈরি করবে, লেখাসহ।
6. Repo → Releases → draft-টা দেখে **Publish** করুন। প্রকাশের পরই চালু থাকা অ্যাপগুলো
   পরের চালুতে আপডেটের খবর পাবে।

> `changelog.json`-এ এন্ট্রি না থাকলে CI `Check release notes` ধাপেই থেমে যাবে — তাই
> লেখা ছাড়া কোনো রিলিজ বেরোতে পারে না।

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
