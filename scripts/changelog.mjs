// changelog.json → CHANGELOG.md, অ্যাপের ভেতরের "নতুন কী আছে", আর GitHub Release-এর লেখা।
//
//   node scripts/changelog.mjs build          CHANGELOG.md + src/lib/changelogData.ts লেখে
//   node scripts/changelog.mjs notes [0.1.0]  ওই ভার্সনের রিলিজ-লেখা stdout-এ দেয়
//   node scripts/changelog.mjs check          tauri.conf.json-এর version-এর এন্ট্রি আছে কিনা দেখে
//
// রিলিজের লেখায় `<!--lang:en-->` আর `<!--lang:bn-->` চিহ্ন থাকে। GitHub এগুলো দেখায় না,
// কিন্তু অ্যাপ এগুলো দিয়ে ভাগ করে ব্যবহারকারীর ভাষার অংশটুকু দেখায় (src/lib/changelog.ts)।

import { readFileSync, writeFileSync } from "node:fs";

const TYPES = ["new", "improved", "fixed"];
const HEADING = {
  en: { new: "New", improved: "Improvements", fixed: "Fixes" },
  bn: { new: "নতুন", improved: "উন্নতি", fixed: "ঠিক করা হয়েছে" },
};

function load() {
  const data = JSON.parse(readFileSync("changelog.json", "utf8"));
  const releases = data.releases ?? [];
  if (!releases.length) fail("changelog.json-এ কোনো রিলিজ নেই।");
  for (const r of releases) {
    if (!r.version || !r.date) fail(`রিলিজে version/date নেই: ${JSON.stringify(r)}`);
    for (const it of r.items ?? []) {
      if (!TYPES.includes(it.type)) fail(`${r.version}: অজানা type "${it.type}"`);
      if (!it.en || !it.bn) fail(`${r.version}: একটা আইটেমে en বা bn নেই`);
    }
  }
  return releases;
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function appVersion() {
  return JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8")).version;
}

/** একটা রিলিজের এক ভাষার markdown */
function section(release, lang) {
  const lines = [];
  if (release.summary?.[lang]) lines.push(release.summary[lang], "");
  for (const type of TYPES) {
    const items = (release.items ?? []).filter((i) => i.type === type);
    if (!items.length) continue;
    lines.push(`### ${HEADING[lang][type]}`);
    for (const i of items) lines.push(`- ${i[lang]}`);
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

/** GitHub Release-এ যাবে এমন লেখা (দুই ভাষা, চিহ্ন দিয়ে আলাদা) */
function notes(release) {
  return [
    "<!--lang:en-->",
    section(release, "en"),
    "",
    "<!--lang:bn-->",
    section(release, "bn"),
    "",
  ].join("\n");
}

function buildMarkdown(releases) {
  const out = [
    "# Changelog",
    "",
    "এই ফাইলটা হাতে লিখবেন না — `changelog.json` বদলে `npm run changelog` চালান।",
    "",
  ];
  for (const r of releases) {
    out.push(`## v${r.version} — ${r.date}`, "");
    out.push(section(r, "en"), "");
    out.push("<details><summary>বাংলা</summary>", "");
    out.push(section(r, "bn"), "", "</details>", "");
  }
  return out.join("\n");
}

function buildTs(releases) {
  return `// scripts/changelog.mjs দিয়ে তৈরি — হাতে বদলাবেন না। উৎস: changelog.json
// অ্যাপের সাথে bundle হয়, তাই ইন্টারনেট ছাড়াও "নতুন কী আছে" দেখা যায়।

export type ChangeType = ${TYPES.map((t) => JSON.stringify(t)).join(" | ")};

export interface ChangeItem {
  type: ChangeType;
  en: string;
  bn: string;
}

export interface Release {
  version: string;
  date: string;
  summary: { en: string; bn: string };
  items: ChangeItem[];
}

/** নতুন রিলিজ আগে */
export const RELEASES: Release[] = ${JSON.stringify(
    releases.map((r) => ({
      version: r.version,
      date: r.date,
      summary: { en: r.summary?.en ?? "", bn: r.summary?.bn ?? "" },
      items: (r.items ?? []).map((i) => ({ type: i.type, en: i.en, bn: i.bn })),
    })),
    null,
    2,
  )};
`;
}

const cmd = process.argv[2] ?? "build";
const releases = load();

if (cmd === "build") {
  writeFileSync("CHANGELOG.md", buildMarkdown(releases));
  writeFileSync("src/lib/changelogData.ts", buildTs(releases));
  console.log(`তৈরি: CHANGELOG.md, src/lib/changelogData.ts (${releases.length}টা রিলিজ)`);
} else if (cmd === "notes") {
  const want = process.argv[3] ?? appVersion();
  const release = releases.find((r) => r.version === want);
  if (!release) fail(`changelog.json-এ v${want} নেই।`);
  process.stdout.write(notes(release));
} else if (cmd === "check") {
  const want = appVersion();
  if (!releases.some((r) => r.version === want)) {
    fail(`tauri.conf.json-এর version ${want}, কিন্তু changelog.json-এ এর এন্ট্রি নেই।`);
  }
  if (releases[0].version !== want) {
    fail(`changelog.json-এর সবার উপরে ${releases[0].version}, কিন্তু অ্যাপের version ${want}।`);
  }
  console.log(`ঠিক আছে: v${want}-এর রিলিজ নোট আছে।`);
} else {
  fail(`অজানা কমান্ড "${cmd}" (build | notes | check)`);
}
