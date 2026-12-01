// আলো/অন্ধকার থিম। পছন্দটা এই ব্রাউজারেই জমা থাকে।
//
// "system" মানে কম্পিউটারের নিজের সেটিং অনুসরণ করা — সেটিং বদলালে পাতাও সাথে সাথে বদলায়।
// পাতা খোলার সময় থিমটা index.html-এর ছোট script আগেই বসিয়ে দেয়, তাই এক ঝলকের জন্যও
// ভুল রঙ দেখা যায় না।

import { useEffect, useState } from "react";

export type Theme = "light" | "dark" | "system";

const KEY = "recapture.admin.theme";
const query = () => window.matchMedia("(prefers-color-scheme: dark)");

export function storedTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // localStorage বন্ধ থাকলে system
  }
  return "system";
}

function apply(theme: Theme): void {
  const dark = theme === "dark" || (theme === "system" && query().matches);
  document.documentElement.classList.toggle("dark", dark);
}

export function useTheme(): [Theme, (next: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(storedTheme);

  useEffect(() => {
    apply(theme);
    if (theme !== "system") return;
    // system মোডে কম্পিউটারের সেটিং বদলালে সাথে সাথে মেনে চলা
    const mq = query();
    const onChange = () => apply("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [theme]);

  const choose = (next: Theme) => {
    try {
      if (next === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, next);
    } catch {
      // জমা না হলেও এই সেশনে কাজ করবে
    }
    setTheme(next);
  };

  return [theme, choose];
}
