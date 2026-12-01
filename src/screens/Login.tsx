import { useApp } from "../store/app";
import { LANGUAGES, LOCALE, setLanguage, t } from "../locales";
import { Spinner } from "../components/Spinner";
import { AppLogo } from "../components/Icons";

export function Login() {
  const authPhase = useApp((s) => s.authPhase);
  const signIn = useApp((s) => s.signIn);
  const cancelSignIn = useApp((s) => s.cancelSignIn);
  const waiting = authPhase === "signingIn";

  return (
    <div className="relative flex flex-1 flex-col items-center justify-center gap-8 px-8 text-center">
      {/* প্রথমবার যে কেউ নিজের ভাষা বেছে নিতে পারে, লগইনের আগেই */}
      {!waiting && (
        <div
          className="absolute top-4 right-4 flex gap-1 rounded-lg bg-slate-900 p-0.5"
          role="radiogroup"
          aria-label={t.account.language}
        >
          {LANGUAGES.map((lang) => (
            <button
              key={lang.id}
              role="radio"
              aria-checked={LOCALE === lang.id}
              onClick={() => setLanguage(lang.id)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                LOCALE === lang.id ? "bg-slate-700 text-white" : "text-slate-400 hover:text-white"
              }`}
            >
              {lang.label}
            </button>
          ))}
        </div>
      )}

      <AppLogo className="h-20 w-20 drop-shadow-[0_10px_24px_rgba(190,18,60,0.45)]" />

      <div>
        <h2 className="text-2xl font-semibold">{t.login.title}</h2>
        <p className="mt-3 text-sm leading-relaxed text-slate-400">{t.login.subtitle}</p>
      </div>

      {waiting ? (
        <div className="flex flex-col items-center gap-4">
          <Spinner className="h-8 w-8" />
          <div>
            <p className="font-medium">{t.login.waiting}</p>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">{t.login.waitingHint}</p>
          </div>
          <button
            onClick={cancelSignIn}
            className="rounded-lg px-4 py-1.5 text-sm text-slate-400 hover:bg-slate-900 hover:text-white"
          >
            {t.login.cancel}
          </button>
        </div>
      ) : (
        <button
          onClick={() => void signIn()}
          className="flex w-full max-w-xs items-center justify-center gap-3 rounded-xl bg-white py-3 font-medium text-slate-900 shadow transition hover:bg-slate-100"
        >
          <GoogleLogo />
          {t.login.google}
        </button>
      )}

      <p className="max-w-xs text-xs leading-relaxed text-slate-500">{t.login.privacy}</p>
    </div>
  );
}

/** Google-এর সাইন-ইন বাটনের নির্দেশিকা অনুযায়ী চার রঙের "G" */
function GoogleLogo() {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5" aria-hidden>
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2c-2 1.5-4.5 2.4-7.2 2.4-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}
