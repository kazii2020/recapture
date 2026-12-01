// হাতে রিলিজ করার সময় `latest.json` বানায় (CI-তে tauri-action নিজেই বানায়)।
//
// চালানোর আগে `npm run tauri build` করতে হবে (সই করা, TAURI_SIGNING_PRIVATE_KEY সহ),
// যাতে ইনস্টলার আর তার `.sig` তৈরি থাকে।
//
//   node scripts/make-latest-json.mjs ["রিলিজ নোট"]
//
// তারপর bundle/nsis/ থেকে তিনটে ফাইল GitHub Release-এ আপলোড করুন:
//   *-setup.exe, *-setup.exe.sig, latest.json

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const REPO = "kazii2020/recapture";
const BUNDLE_DIR = "src-tauri/target/release/bundle/nsis";

const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
const version = conf.version;

// নিজে লেখা না দিলে changelog.json থেকেই রিলিজ নোট (CI-ও এটাই করে)
const notes =
  process.argv[2] ??
  execFileSync(process.execPath, ["scripts/changelog.mjs", "notes", version], {
    encoding: "utf8",
  });

const files = readdirSync(BUNDLE_DIR);
const installer = files.find((f) => f.endsWith("-setup.exe"));
const sigFile = files.find((f) => f.endsWith("-setup.exe.sig"));

if (!installer || !sigFile) {
  console.error(`ইনস্টলার বা .sig পাওয়া যায়নি ${BUNDLE_DIR}-এ।`);
  console.error("আগে সই করা build চালান (docs/RELEASE.md দেখুন)।");
  process.exit(1);
}
if (!installer.includes(version)) {
  console.error(`সতর্কতা: ${installer} আর tauri.conf.json-এর version (${version}) মিলছে না।`);
  process.exit(1);
}

const manifest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    "windows-x86_64": {
      signature: readFileSync(join(BUNDLE_DIR, sigFile), "utf8").trim(),
      url: `https://github.com/${REPO}/releases/download/v${version}/${encodeURIComponent(installer)}`,
    },
  },
};

const out = join(BUNDLE_DIR, "latest.json");
writeFileSync(out, JSON.stringify(manifest, null, 2));
console.log(`তৈরি: ${out}`);
console.log(`  version : ${version}`);
console.log(`  url     : ${manifest.platforms["windows-x86_64"].url}`);
console.log(`\nএখন v${version} ট্যাগে একটা GitHub Release বানিয়ে আপলোড করুন:`);
console.log(`  ${installer}\n  ${sigFile}\n  latest.json`);
