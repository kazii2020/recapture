import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { useApp } from "./store/app";
import { t } from "./locales";
import { AccountMenu } from "./components/AccountMenu";
import { ErrorBanner } from "./components/ErrorBanner";
import { AppLogo } from "./components/Icons";
import { CenterMessage } from "./components/Spinner";
import { Home } from "./screens/Home";
import { Login } from "./screens/Login";
import { Recording } from "./screens/Recording";
import { Result } from "./screens/Result";
import { Exporting, Review } from "./screens/Review";
import { TestResult, TestRun } from "./screens/Test";
import { PreflightDialog } from "./components/PreflightDialog";
import { RecoveryDialog } from "./components/RecoveryDialog";
import { FeedbackButton, FeedbackPanel } from "./components/FeedbackPanel";
import { CountdownOverlay } from "./components/CountdownOverlay";
import { LibraryButton, LibraryPanel } from "./components/LibraryPanel";
import { DiagnosePanel } from "./components/DiagnosePanel";
import { ReportPanel } from "./components/ReportCard";
import { UpdateBanner } from "./components/UpdateBanner";
import { WhatsNewPanel } from "./components/WhatsNewPanel";

export default function App() {
  const phase = useApp((s) => s.phase);
  const authPhase = useApp((s) => s.authPhase);
  const init = useApp((s) => s.init);
  const [version, setVersion] = useState("");

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    void getVersion().then(setVersion).catch(() => {});
  }, []);

  // চলমান রেকর্ডিং বা তার ফলাফল কখনো লগইন স্ক্রিনের নিচে চাপা পড়বে না
  const recordingFlow =
    phase === "starting" ||
    phase === "countdown" ||
    phase === "recording" ||
    phase === "finalizing" ||
    phase === "recovering" ||
    phase === "review" ||
    phase === "exporting" ||
    phase === "done" ||
    phase === "testing" ||
    phase === "analyzing" ||
    phase === "testResult";
  const showLogin = (authPhase === "signedOut" || authPhase === "signingIn") && !recordingFlow;

  return (
    <div className="relative flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-slate-900 px-5 py-3">
        <AppLogo className="h-7 w-7" />
        <h1 className="font-semibold">{t.appName}</h1>
        {version && (
          <span className="rounded-md bg-slate-800 px-1.5 py-0.5 text-[11px] font-medium text-slate-400">
            v{version}
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <LibraryButton />
          <FeedbackButton />
          <AccountMenu />
        </div>
      </header>

      <UpdateBanner />
      <ErrorBanner />

      {authPhase === "checking" && !recordingFlow ? (
        <CenterMessage title="" />
      ) : showLogin ? (
        <Login />
      ) : (
        <>
          {phase === "loading" && <CenterMessage title={t.login.preparing} />}
          {phase === "probing" && (
            <CenterMessage title={t.probe.title} subtitle={t.probe.subtitle} />
          )}
          {(phase === "ready" || phase === "starting") && <Home />}
          {phase === "recording" && <Recording />}
          {phase === "finalizing" && (
            <CenterMessage title={t.finalizing.title} subtitle={t.finalizing.subtitle} />
          )}
          {phase === "recovering" && (
            <CenterMessage title={t.recovery.recovering} subtitle={t.recovery.recoveringHint} />
          )}
          {phase === "review" && <Review />}
          {phase === "exporting" && <Exporting />}
          {phase === "done" && <Result />}
          {phase === "testing" && <TestRun />}
          {phase === "analyzing" && <CenterMessage title={t.test.analyzing} />}
          {phase === "testResult" && <TestResult />}
        </>
      )}
      <PreflightDialog />
      <RecoveryDialog />
      <FeedbackPanel />
      <LibraryPanel />
      <DiagnosePanel />
      <ReportPanel />
      <WhatsNewPanel />
      <CountdownOverlay />
    </div>
  );
}
